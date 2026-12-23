// A fact that holds only for a while carries the day it ends (`metadata.ends_at`, YYYY-MM-DD). The day
// after, the fact and its topics go, and one inbox row says so with Undo for 7 days. Saved and followed
// articles are never pruned for it; Feed rows its topics alone brought go, as on any delete. No date means the fact is kept.
// `metadata.starts_at` is the day its stories start. Until then the fact waits: its topics are made and shown,
// but fetch nothing, and no relevance or note prompt sees it. No date means it started when it was saved.

import { platform } from '../../platform';
import logger from '../../logger';
import type { Fact } from '../../mera-protocol-toolkit/types';
import { deleteFact, getFacts, patchMetadata } from './fact-service';
import { isEndDate } from '../../news-harness/persona-management/fact-rules';
import { localDay } from '../../news-harness/article-pipeline/scoring';

export const FACT_ENDS_AT = 'ends_at';
export const FACT_STARTS_AT = 'starts_at';
export const FACTS_ENDED = 'facts_ended';
export const RESTORE_ENDED_FACTS = 'restore-ended-facts';
export const ENDED_UNDO_MS = 7 * 24 * 60 * 60 * 1000;

export { isEndDate };

function dayIn(fact: Pick<Fact, 'metadata'>, key: string): string | null {
  const raw = (fact.metadata as Record<string, unknown> | null)?.[key];
  const value = Array.isArray(raw) ? raw[0] : null;
  return isEndDate(value) ? value : null;
}

/** The fact's end day, or null when it is kept. */
export const factEndsAt = (fact: Pick<Fact, 'metadata'>): string | null => dayIn(fact, FACT_ENDS_AT);

/** The day the fact's stories start, or null when they started with the fact. */
export const factStartsAt = (fact: Pick<Fact, 'metadata'>): string | null => dayIn(fact, FACT_STARTS_AT);

/** The local midnight the fact's stories start at, or undefined with no start day. */
export function factStartsAtMs(fact: Pick<Fact, 'metadata'>): number | undefined {
  const start = factStartsAt(fact);
  return start ? new Date(`${start}T00:00:00`).getTime() : undefined;
}

/** True until the reader's local day reaches the fact's start day. */
export function isFactWaiting(fact: Pick<Fact, 'metadata'>, now = Date.now()): boolean {
  const start = factStartsAt(fact);
  return start !== null && start > localDay(now);
}

/** The facts whose stories have not started yet. */
export async function waitingFactIds(now = Date.now()): Promise<Set<string>> {
  return new Set((await getFacts()).filter((f) => isFactWaiting(f, now)).map((f) => f.id));
}

/** Sets or clears (null) the end day. A start day after it moves to it. */
export async function setFactEndsAt(factId: string, endsAt: string | null): Promise<void> {
  if (endsAt !== null && !isEndDate(endsAt)) throw new Error('ends_at must be YYYY-MM-DD');
  const start = endsAt === null ? null : await dayOf(factId, factStartsAt);
  await patchMetadata(factId, {
    [FACT_ENDS_AT]: endsAt === null ? null : [endsAt],
    ...(endsAt && start && start > endsAt ? { [FACT_STARTS_AT]: [endsAt] } : {}),
  } as never);
}

/** Sets the day the fact's stories start, never after its end day; null starts them now. */
export async function setFactStartsAt(factId: string, startsAt: string | null): Promise<void> {
  if (startsAt !== null && !isEndDate(startsAt)) throw new Error('starts_at must be YYYY-MM-DD');
  const end = startsAt === null ? null : await dayOf(factId, factEndsAt);
  const day = startsAt && end && startsAt > end ? end : startsAt;
  await patchMetadata(factId, { [FACT_STARTS_AT]: day === null ? null : [day] } as never);
  // The stories Mera has not read leave the lists while the fact waits, and come back with it.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requestSuggestionsRefresh } = require('../../services/SuggestionSyncService') as typeof import('../../services/SuggestionSyncService');
  void requestSuggestionsRefresh();
}

async function dayOf(factId: string, read: (fact: Fact) => string | null): Promise<string | null> {
  const fact = (await getFacts()).find((f) => f.id === factId);
  return fact ? read(fact) : null;
}

export interface EndedFact {
  statement: string;
  attribute: string | null;
  skillId: string | null;
}

/**
 * Removes every fact whose end day has passed and leaves ONE inbox row naming them, with Undo for 7 days.
 * Skipped on a paired phone: the pod runs the same sweep. Returns how many facts went.
 */
export async function expireEndedFacts(now = Date.now()): Promise<number> {
  if (platform('lib/database/services/fact-expiry').podCommand) return 0;
  const today = localDay(now);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { isFactOnScreen } = require('./topic-planning-service') as typeof import('./topic-planning-service');
  // A fact on screen waits for the next sweep, like every other automatic removal.
  const ended = (await getFacts()).filter((f) => {
    const end = factEndsAt(f);
    return end !== null && end < today && !isFactOnScreen(f.id);
  });
  if (ended.length === 0) return 0;
  const gone: EndedFact[] = [];
  for (const f of ended) {
    try {
      await deleteFact(f.id);
      const skill = (f.metadata as Record<string, unknown> | null)?.topic_skill;
      gone.push({ statement: f.statement, attribute: f.questionnaireAttribute ?? null, skillId: Array.isArray(skill) && typeof skill[0] === 'string' ? skill[0] : null });
    } catch (err) {
      logger.warn('[fact-expiry] delete failed', { factId: f.id, error: String(err) });
    }
  }
  if (gone.length === 0) return 0;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { notify } = require('./notification-service') as typeof import('./notification-service');
  await notify({
    type: FACTS_ENDED,
    title: 'notifications.factsEndedTitle',
    body: 'notifications.factsEndedBody',
    context: { statements: gone.map((g) => g.statement).join('; '), count: gone.length, facts: gone, undoUntil: now + ENDED_UNDO_MS },
    actions: [{ id: RESTORE_ENDED_FACTS, labelKey: 'notifications.factsEndedUndo' }],
    source: 'fact-expiry',
  });
  logger.info('[fact-expiry] ended facts removed', { count: gone.length });
  return gone.length;
}

/** Undo: the facts come back with no end day, and their topics are made again. False after 7 days. */
export async function restoreEndedFacts(context: { facts?: unknown; undoUntil?: unknown }, now = Date.now()): Promise<boolean> {
  if (typeof context.undoUntil !== 'number' || now > context.undoUntil) return false;
  const facts = (Array.isArray(context.facts) ? context.facts : []).filter(
    (f): f is EndedFact => !!f && typeof (f as EndedFact).statement === 'string' && (f as EndedFact).statement.trim() !== '',
  );
  if (facts.length === 0) return false;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { commitFactChoices } = require('../../chat-tools/fact-commit') as typeof import('../../chat-tools/fact-commit');
  await commitFactChoices(
    facts.map((f) => ({
      statement: f.statement,
      ...(f.attribute ? { questionnaire: { attribute: f.attribute } } : {}),
      ...(f.skillId ? { skillId: f.skillId } : {}),
    })),
  );
  return true;
}
