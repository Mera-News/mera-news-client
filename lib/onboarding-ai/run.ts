// One onboarding model call: skip when it cannot be reached, run it in the mode the reader chose,
// and return the parsed reply or null. Nothing here throws, and nothing is reported to Sentry
// (an exhausted cloud lane is already reported by the router). Logs carry no text.
import logger from '../logger';
import { cloudComplete } from '../llm/cloudComplete';
import { completeLocalStructured } from '../llm/completeLocal';
import { isOnDeviceMode } from '../llm/on-device-gate';
import { useChatReadiness } from '../llm/prewarm';
import { fitsSchema, readStructured, type JsonSchema } from '../mera-protocol-toolkit/core/structured-json';
import { useNetworkStore } from '../stores/network-store';
import { promptLanguageName } from '../supported-languages';
import { buildOnboardingPrompt, ONBOARDING_SCHEMAS, type OnboardingPromptInput } from './prompts';

export interface OnboardingCallOptions {
  /** The reader's app language code. */
  language: string;
  signal?: AbortSignal;
}

export const OVERALL_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 6_000;
const HINT_TOKENS = 160;
/** Ten hints, each with its headline number. */
const TODAY_TOKENS = 400;
const REPLY_TOKENS = 1000;
/** Tasks that stay open to readers without Mera AI access. */
const FOLLOW_TASKS: ReadonlySet<OnboardingPromptInput['task']> = new Set(['follow-hints', 'follow-world', 'follow-today', 'follow-complete']);


/** The cloud reply is read loosely on the kind, which the caller maps to generic. */
function cloudSchema(task: OnboardingPromptInput['task']): JsonSchema {
  const schema = ONBOARDING_SCHEMAS[task];
  if (task === 'follow-hints') {
    // A hint that lost its headline number is still a hint; on device the schema asks for it.
    const hints = JSON.parse(JSON.stringify(schema)) as { properties: { hints: { items: { required: string[] } } } };
    hints.properties.hints.items.required = ['text'];
    return hints as unknown as JsonSchema;
  }
  if (task === 'follow-world' || task === 'follow-today') {
    // An English reader's reply has no text, and a story that lost its number or kind fails in the caller, alone.
    const loose = JSON.parse(JSON.stringify(schema)) as { properties: Record<string, { items: { required: string[]; properties: Record<string, unknown> } }>; required: string[] };
    loose.required = [];
    for (const { items } of Object.values(loose.properties)) {
      items.required = ['search'];
      for (const key of ['headline', 'kind', 'news', 'person']) delete items.properties[key];
    }
    return loose as unknown as JsonSchema;
  }
  if (task === 'follow-complete') {
    // A story with a field missing fails in the caller, alone, and so does one Mera knows itself (`known`).
    const loose = JSON.parse(JSON.stringify(schema)) as { properties: { options: { items: { required: string[]; properties: Record<string, unknown> } } } };
    loose.properties.options.items.required = [];
    delete loose.properties.options.items.properties.headline;
    // What the words were taken to mean; the phone's prompt asks for it no more than its schema does.
    (loose.properties as Record<string, unknown>).meant = { type: 'array', items: { type: 'string' } };
    return loose as unknown as JsonSchema;
  }
  if (task !== 'clean-fact') return schema;
  const loose = JSON.parse(JSON.stringify(schema)) as { properties: { versions: { items: { properties: { kind: { enum?: string[] } } } } } };
  delete loose.properties.versions.items.properties.kind.enum;
  // The cloud prompt alone may ask for one missing detail (the device prompt has no room for it).
  (loose.properties as Record<string, unknown>).ask = {
    type: 'object',
    properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' }, maxItems: 3 } },
    required: ['question', 'options'],
  };
  return loose as unknown as JsonSchema;
}

/** Settles with `work`, or with undefined once `signal` aborts; a result after the abort is dropped. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve(undefined);
    const onAbort = () => resolve(undefined);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(signal.aborted ? undefined : v); },
      (e) => { signal.removeEventListener('abort', onAbort); if (signal.aborted) resolve(undefined); else reject(e); },
    );
  });
}

export async function runTask(input: OnboardingPromptInput, opts: OnboardingCallOptions): Promise<unknown | null> {
  const started = Date.now();
  const done = (outcome: string, length = 0): null => {
    logger.info('[onboarding-ai] call', { task: input.task, ms: Date.now() - started, outcome, length });
    return null;
  };
  if (opts.signal?.aborted) return done('aborted');
  const device = await isOnDeviceMode();
  // The phone's model needs no network; the cloud skips offline and after a failed readiness ping.
  if (!device && !useNetworkStore.getState().isConnected) return done('offline');
  if (!device && useChatReadiness.getState().status === 'error') return done('not-ready');

  const controller = new AbortController();
  const stop = () => controller.abort();
  opts.signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, OVERALL_TIMEOUT_MS);
  try {
    const { system, prompt, schema } = buildOnboardingPrompt(input, device ? 'device' : 'cloud', promptLanguageName(opts.language));
    const maxTokens = input.task === 'follow-hints' ? TODAY_TOKENS : input.task === 'fact-hints' ? HINT_TOKENS : REPLY_TOKENS;
    // The same names every time, so the news check's searches are ones the server already knows.
    const temperature = input.task === 'follow-world' ? 0 : 0.3;
    let value: unknown;
    if (device) {
      const reply = await until(
        completeLocalStructured<unknown>({ systemPrompt: system, prompt, schema, maxTokens, temperature }),
        controller.signal,
      );
      value = reply !== undefined && fitsSchema(reply, schema) ? reply : undefined;
    } else {
      const text = await cloudComplete(
        { systemPrompt: system, prompt, route: 'chat-single', maxTokens, temperature },
        {
          lane: 'interactive',
          requestTimeoutMs: REQUEST_TIMEOUT_MS,
          signal: controller.signal,
          ...(FOLLOW_TASKS.has(input.task) ? { meraLane: 'follow' as const } : {}),
        },
      );
      value = controller.signal.aborted ? undefined : readStructured(text, cloudSchema(input.task));
    }
    if (value === undefined) {
      done(controller.signal.aborted ? 'aborted' : 'unreadable');
      return null;
    }
    logger.info('[onboarding-ai] call', { task: input.task, ms: Date.now() - started, outcome: 'ok', length: JSON.stringify(value).length });
    return value;
  } catch {
    return done(controller.signal.aborted ? 'aborted' : 'failed');
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', stop);
  }
}
