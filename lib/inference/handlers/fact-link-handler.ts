// Handler for fact_link jobs: one cloud call when a fact is added, linking it to the reader's
// other facts in both directions (lib/mera-harness/core/fact-link-call.ts). Cloud only: on
// device the lists stay empty. A failed or unreadable answer leaves them empty; topic generation
// never waits on it beyond queue order.

import { enqueueJob, hasPendingJob } from '../../database/services/inference-job-service';
import { getFacts, writeFactLinks } from '../../database/services/fact-service';
import { regenerateFactTopics } from '../../database/services/topic-regeneration-service';
import {
  FACT_LINK_MAX_TOKENS,
  buildFactLinkUserMessage,
  factLinkSystemPrompt,
  parseFactLinkAnswer,
} from '../../mera-harness/core/fact-link-call';
import { cloudComplete } from '../../llm/cloudComplete';
import { isOnDeviceMode } from '../../llm/on-device-gate';
import { isDeferrableError } from '../job-defer';
import logger from '../../logger';
import { getSetting, setSetting } from '../../database/services/setting-service';
import { meraAiAllowed } from '../../subscription/ai-access-gate';
import { platform } from '../../platform';

export interface FactLinkPayload {
  factId: string;
  /** False when only this fact's own list is wanted (the upgrade backfill, where every fact runs). */
  supports?: boolean;
}

export type FactLinkOutcome = 'linked' | 'skipped' | 'error';

export interface FactLinkResult {
  outcome: FactLinkOutcome;
  readWith: number;
  grown: number;
}

export async function handleFactLinkJob(payload: FactLinkPayload): Promise<FactLinkResult> {
  const none = (outcome: FactLinkOutcome): FactLinkResult => ({ outcome, readWith: 0, grown: 0 });
  const facts = await getFacts();
  const fact = facts.find((f) => f.id === payload.factId);
  const others = facts.filter((f) => f.id !== payload.factId);
  if (!fact || others.length === 0) return none('skipped');
  if (await isOnDeviceMode()) return none('skipped');

  let text: string;
  try {
    text = await cloudComplete(
      {
        systemPrompt: factLinkSystemPrompt(),
        prompt: buildFactLinkUserMessage(fact.statement, others.map((f) => f.statement)),
        route: 'topics',
        temperature: 0,
        maxTokens: FACT_LINK_MAX_TOKENS,
      },
      { lane: 'background' },
    );
  } catch (err) {
    if (isDeferrableError(err)) throw err;
    logger.warn('[fact-link] call failed', {
      factId: payload.factId,
      error: err instanceof Error ? err.name : typeof err,
      status: (err as { statusCode?: unknown } | null)?.statusCode,
    });
    return none('error');
  }

  const answer = parseFactLinkAnswer(typeof text === 'string' ? text : '', others.length);
  if (!answer) {
    logger.warn('[fact-link] unreadable answer', { factId: payload.factId, length: String(text ?? '').length });
    return none('error');
  }
  const readWith = answer.readWith.map((i) => others[i].id);
  const supports = payload.supports === false ? [] : answer.supports.map((i) => others[i].id);
  const grown = await writeFactLinks(fact.id, readWith, supports);
  // A fact that is now read with this one asks for its topics again (the combination pass follows).
  for (const id of grown) await regenerateFactTopics(id);
  logger.info('[fact-link] linked', { factId: fact.id, readWith: readWith.length, grown: grown.length });
  return { outcome: 'linked', readWith: readWith.length, grown: grown.length };
}

/**
 * One fact_link job per fact, ahead of its topic generation (queue priority). Skipped when the
 * reader has no other fact, on device, and while one is already waiting for the fact.
 */
export async function queueFactLinks(factIds: string[], opts: { supports?: boolean } = {}): Promise<number> {
  if (factIds.length === 0) return 0;
  if (await isOnDeviceMode()) return 0;
  if ((await getFacts()).length < 2) return 0;
  let queued = 0;
  for (const factId of factIds) {
    if (await hasPendingJob('fact_link', 'factId', factId)) continue;
    const id = await enqueueJob('fact_link', { factId, ...(opts.supports === false ? { supports: false } : {}) });
    if (id) queued++;
  }
  return queued;
}

/** Device setting: the facts saved before links existed have been sent for linking once. */
export const FACT_LINKS_BACKFILLED_KEY = 'fact_links_backfilled';

let backfill: Promise<number> | null = null;

/**
 * Once per install, before the topic regeneration sweep: one fact_link job per fact saved before
 * links existed, so the regeneration reads them. Only the last fact also asks which facts it
 * supports; every other fact's own answer already fills its list, so N facts cost N calls. Skipped
 * while paired (the pod runs it), and left unstamped without Mera AI or on device, so it runs once
 * either changes. Returns the number queued. Never throws.
 */
export function ensureFactLinksBackfilled(): Promise<number> {
  if (backfill) return backfill;
  const run = (async () => {
    try {
      if (platform('lib/inference/handlers/fact-link-handler').podCommand) return 0;
      if (await getSetting(FACT_LINKS_BACKFILLED_KEY)) return 0;
      if (!meraAiAllowed() || (await isOnDeviceMode())) return 0;
      const facts = [...(await getFacts())].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      let queued = 0;
      if (facts.length >= 2) {
        for (const [i, fact] of facts.entries()) {
          queued += await queueFactLinks([fact.id], i === facts.length - 1 ? {} : { supports: false });
        }
      }
      await setSetting(FACT_LINKS_BACKFILLED_KEY, '1');
      logger.info('[fact-link] backfill queued', { facts: facts.length, queued });
      return queued;
    } catch (err) {
      logger.warn('[fact-link] backfill failed', { error: String(err) });
      return 0;
    }
  })();
  backfill = run;
  void run.finally(() => {
    if (backfill === run) backfill = null;
  });
  return run;
}
