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
