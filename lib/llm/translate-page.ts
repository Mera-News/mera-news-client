// Page text for the in-app browser, translated by a NEAR TEE model over the gateway's E2EE path.
// One call per batch on the `translate` lane. The caller's signal is the only deadline, so a page
// that is closed or slow never counts against a model. Logs carry counts and lengths, never text.
import logger from '../logger';
import { useNetworkStore } from '../stores/network-store';
import { cloudComplete, RateLimitedError } from './cloudComplete';
import { useChatReadiness } from './prewarm';
import { buildTranslatePrompt, buildTranslateRetryPrompt } from './translate-prompt';

/** The most nodes and characters one call carries; the head that fits is sent, the rest is null. */
export const TRANSLATE_MAX_ITEMS = 40;
export const TRANSLATE_MAX_CHARS = 4000;
const MIN_TOKENS = 1024;
const MAX_TOKENS = 8192;

export type CloudTranslateFailure = 'failed' | 'offline' | 'busy';

/** Not one node came back. `cause` holds the underlying error, a caller abort included. */
export class CloudTranslateError extends Error {
  constructor(readonly reason: CloudTranslateFailure, options?: { cause?: unknown }) {
    super(`Page translation ${reason}`, options);
    this.name = 'CloudTranslateError';
  }
}

/** Indexes of the head of `texts` that fits the caps. */
function headThatFits(texts: readonly string[]): number {
  let chars = 0;
  for (let i = 0; i < texts.length && i < TRANSLATE_MAX_ITEMS; i++) {
    chars += texts[i].length;
    if (chars > TRANSLATE_MAX_CHARS) return i;
  }
  return Math.min(texts.length, TRANSLATE_MAX_ITEMS);
}

// A key and its string value, followed by the next key or the end: a value with a stray quote does not match.
const KEYED_STRING = /"(\d+)"\s*:\s*("(?:[^"\\]|\\.)*")(?=\s*(?:,|}|$))/g;

/** Each key read on its own: a whole object when the reply parses, else every well-formed pair (a cut reply keeps its head). */
function readKeyed(reply: string): Map<number, unknown> {
  const out = new Map<number, unknown>();
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const obj: unknown = JSON.parse(reply.slice(start, end + 1));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) if (/^\d+$/.test(k)) out.set(Number(k), v);
        return out;
      }
    } catch {
      // Fall through to the pair scan.
    }
  }
  for (const m of reply.matchAll(KEYED_STRING)) {
    try {
      out.set(Number(m[1]), JSON.parse(m[2]));
    } catch {
      // That pair alone is unreadable.
    }
  }
  return out;
}

/** A reply far shorter or longer than its source is not its translation ("OK", an appended instruction). */
function plausible(source: string, out: unknown): out is string {
  if (typeof out !== 'string' || out.trim() === '') return false;
  if (source.length >= 24 && out.length * 8 < source.length) return false;
  return out.length <= source.length * 6 + 40;
}

/** A long source that came back as itself was left untranslated (a name or a short label may stay). */
const untranslated = (source: string, out: string | null): boolean =>
  out !== null && out.trim() === source.trim() && source.length >= 20 && source.trim().split(/\s+/).length >= 3;

const tokensFor = (prompt: string) => Math.min(MAX_TOKENS, Math.max(MIN_TOKENS, prompt.length));

/**
 * Translates page text nodes from `source` to `target`, one result per input: the translation, or
 * null to keep the original. Throws CloudTranslateError only when not one node came back:
 * 'offline' (no network, or the readiness ping failed; no call is made), 'busy' (throttled),
 * else 'failed'. An abort of `opts.signal` is 'failed' with the abort as its cause. Keys the first
 * reply lost or left untranslated get ONE follow-up call with their neighbours as context; a
 * follow-up that fails leaves them null.
 */
export async function translatePageCloud(
  texts: string[],
  source: string,
  target: string,
  opts: { signal: AbortSignal },
): Promise<(string | null)[]> {
  const results: (string | null)[] = texts.map(() => null);
  const n = headThatFits(texts);
  if (n === 0) return results;
  const started = Date.now();
  const log = (outcome: string, translated = 0, length = 0) =>
    logger.info('[translate-page] batch', { items: texts.length, sent: n, outcome, translated, length, ms: Date.now() - started });

  if (!useNetworkStore.getState().isConnected || useChatReadiness.getState().status === 'error') {
    log('offline');
    throw new CloudTranslateError('offline');
  }

  const head = texts.slice(0, n);
  const { system, prompt } = buildTranslatePrompt(head, source, target);
  let reply: string;
  try {
    reply = await cloudComplete(
      { systemPrompt: system, prompt, route: 'translate', temperature: 0.2, maxTokens: tokensFor(prompt) },
      { lane: 'interactive', signal: opts.signal },
    );
  } catch (err) {
    const busy = err instanceof RateLimitedError || (err as { statusCode?: unknown } | null)?.statusCode === 429;
    log(busy ? 'busy' : opts.signal.aborted ? 'aborted' : 'failed');
    throw new CloudTranslateError(busy ? 'busy' : 'failed', { cause: err });
  }

  let translated = 0;
  for (const [i, value] of readKeyed(reply)) {
    if (i < n && plausible(head[i], value)) {
      results[i] = value;
      translated++;
    }
  }
  if (translated === 0) {
    log('unreadable', 0, reply.length);
    throw new CloudTranslateError('failed');
  }

  // Pieces of a sentence split around a link come back merged or empty; asked again beside their neighbours, they translate.
  const lost = head.map((_, i) => i).filter((i) => results[i] === null || untranslated(head[i], results[i]));
  let retried = 0;
  if (lost.length > 0 && !opts.signal.aborted) {
    try {
      const again = buildTranslateRetryPrompt(head, lost, source, target);
      const reply2 = await cloudComplete(
        { systemPrompt: again.system, prompt: again.prompt, route: 'translate', temperature: 0.2, maxTokens: tokensFor(again.prompt) },
        { lane: 'interactive', signal: opts.signal },
      );
      for (const [i, raw] of readKeyed(reply2)) {
        // The model sometimes echoes the {"text": ...} shape back.
        const value = raw !== null && typeof raw === 'object' ? (raw as { text?: unknown }).text : raw;
        if (!lost.includes(i) || !plausible(head[i], value) || (results[i] !== null && untranslated(head[i], value))) continue;
        if (results[i] === null) translated++;
        results[i] = value;
        retried++;
      }
    } catch {
      // The first reply stands.
    }
  }
  logger.info('[translate-page] batch', { items: texts.length, sent: n, outcome: 'ok', translated, retried: lost.length, recovered: retried, length: reply.length, ms: Date.now() - started });
  return results;
}
