// scoring-engine: privacy-lean retrieval profile builder for feed sync.
//
// PURE / RN-FREE: this module must never import react-native, WatermelonDB,
// expo, or any lib/database/* module. It takes plain snapshot inputs (already
// read from the on-device DB by the RN-coupled caller, feed-sync-steps.ts)
// and returns a plain, server-bound profile.
//
// Privacy-lean intent: only what's strictly needed to retrieve candidate
// articles ever leaves the device.
//   - Negative-weight topics, suppressed/retired topics, and suppressions
//     are NEVER included here: they stay on-device and are only used for
//     on-device (Mera Protocol) scoring, never sent to the server.
//   - Places are never sent. Feed sync asks for topic matches only, no top
//     headlines.
//   - Only topic texts + a per-topic retrieval limit leave the device. No raw
//     weights, fact weights, or ids beyond the topic's own are included.

import { normalizeTopicText } from '../persona-management/persona-migration';

export interface RetrievalTopicInput {
  topicId: string;
  text: string;
  weight: number; // topic.weight
  highPriority: boolean;
  factWeight?: number | null; // owning fact.weight; null/undefined ⇒ 1.0
  factId?: string | null; // owning fact; a factless topic shares with no other
  createdAtMs?: number; // topic age, for the fair order
}

export interface BuildRetrievalProfileInput {
  topics: RetrievalTopicInput[];
}

interface RetrievalProfileTopic {
  topicId: string;
  text: string;
  limit: number;
  effectiveWeight: number;
}

/** What the order ranks by. Stays on the device: never part of the output. */
interface RankedTopic extends RetrievalProfileTopic {
  factKey: string;
  createdAtMs: number;
}

export interface RetrievalProfile {
  topics: RetrievalProfileTopic[];
}

/** Past this many distinct texts the list goes in `fairShareOrder`. Every text is
 *  still sent; feed sync batches them. */
const FAIR_ORDER_ABOVE = 200;

// Per-topic retrieval limit: limit = clamp(round(BASE + SPAN * wForLimit), MIN, MAX).
// At the shipped default seed weight (wEff = 0.75, MIGRATION_TOPIC_SEED_WEIGHT /
// llmTopicWeight in persona-migration.ts / config.ts) this yields exactly 40:
// round(10 + 40 * 0.75) = round(40) = 40. A high-priority topic (wForLimit =
// 0.75 * 1.4 = 1.05) clamps at TOPIC_LIMIT_MAX. TOPIC_LIMIT_MAX must stay ≤ the
// server's per-topic limitPerTopic (articles-for-topics.service.ts:356 —
// `query.topics[i].limit ?? limitPerTopic`, sent as 40 by feed-sync-steps.ts) —
// raising this above what the server allows per topic is silently truncated
// server-side, so the two must be changed together.
export const TOPIC_LIMIT_BASE = 10;
export const TOPIC_LIMIT_SPAN = 40;
export const TOPIC_LIMIT_MIN = 8;
export const TOPIC_LIMIT_MAX = 40;
/** A followed story asks for every article the server keeps for it (the server's
 *  per-topic maximum): the reader follows it to see all of it, and only new ids
 *  are fetched. */
export const FOLLOWED_STORY_LIMIT = 200;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/**
 * The order of a long list: heaviest first, then round by round across the facts
 * tied at that weight, so a fact's Nth topic waits for every tied fact's (N-1)th.
 * Oldest first within a fact and within a round; a merged text is as old as its
 * oldest member. Facts weigh in by weight only, so a heavier fact still fills
 * its slots first.
 */
function fairShareOrder(topics: RankedTopic[]): RankedTopic[] {
  const byAge = (a: RankedTopic, b: RankedTopic): number => {
    if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
    if (a.text !== b.text) return a.text < b.text ? -1 : 1;
    return a.topicId < b.topicId ? -1 : a.topicId > b.topicId ? 1 : 0;
  };
  const taken = new Map<string, number>();
  const round = new Map<RankedTopic, number>();
  for (const t of [...topics].sort(byAge)) {
    const key = `${t.effectiveWeight}\x00${t.factKey}`;
    const n = taken.get(key) ?? 0;
    taken.set(key, n + 1);
    round.set(t, n);
  }
  return [...topics].sort(
    (a, b) =>
      b.effectiveWeight - a.effectiveWeight ||
      (round.get(a) ?? 0) - (round.get(b) ?? 0) ||
      byAge(a, b),
  );
}

/**
 * Build the privacy-lean retrieval profile sent to the server for feed sync.
 *
 * Topics: only active topics with effectiveWeight (w_eff) > 0 are kept —
 * negatives, zero-weight, suppressed/retired topics never appear here.
 *
 * Duplicate texts collapse. One text can live on several facts ("EU AI Act
 * enforcement" on five), and the server answers per TEXT, so each extra entry
 * would only cost a request slot. Merge rule, by normalised text (lowercase, trimmed, whitespace
 * collapsed), deterministic: the representative is the member first in the
 * sort (highest effectiveWeight, then text, then topicId), so its topicId,
 * text and effectiveWeight (the max) are what is sent, which is also the id
 * feed-sync's first-writer-wins `textToTopicId` already attributed results
 * to; `limit` is the max across members. `strictMatch` is not a profile
 * field: feed-sync derives it per normalised text over ALL active topics
 * (loose wins), so a merged text carries the flag its members would have.
 *
 * There is no count cap: every text with a positive weight is returned. A long
 * list goes in `fairShareOrder`, because order decides who waits in a short sync
 * and what the daily quota clips (feed-sync's `serverArticleIds` follows it), so
 * one big fact cannot put a small one last.
 */
export function buildRetrievalProfile(input: BuildRetrievalProfileInput): RetrievalProfile {
  const kept: RankedTopic[] = [];
  for (const t of input.topics) {
    const factWeight = t.factWeight ?? 1;
    const wEff = clamp(t.weight * factWeight, -1, 1);
    if (wEff <= 0) continue; // negatives / zero excluded — never sent
    const wForLimit = wEff * (t.highPriority ? 1.4 : 1);
    const limit = clamp(
      Math.round(TOPIC_LIMIT_BASE + TOPIC_LIMIT_SPAN * wForLimit),
      TOPIC_LIMIT_MIN,
      TOPIC_LIMIT_MAX,
    );
    kept.push({
      topicId: t.topicId,
      text: t.text,
      limit,
      effectiveWeight: wEff,
      factKey: t.factId ?? t.topicId,
      createdAtMs: t.createdAtMs ?? 0,
    });
  }

  kept.sort((a, b) => {
    if (b.effectiveWeight !== a.effectiveWeight) return b.effectiveWeight - a.effectiveWeight;
    if (a.text !== b.text) return a.text < b.text ? -1 : 1;
    return a.topicId < b.topicId ? -1 : a.topicId > b.topicId ? 1 : 0;
  });

  // Collapse duplicate texts (see the merge rule above).
  const byText = new Map<string, RankedTopic>();
  const distinct: RankedTopic[] = [];
  for (const t of kept) {
    const key = normalizeTopicText(t.text);
    const representative = byText.get(key);
    if (representative) {
      if (t.limit > representative.limit) representative.limit = t.limit;
      if (t.createdAtMs < representative.createdAtMs) representative.createdAtMs = t.createdAtMs;
      continue;
    }
    const entry = { ...t };
    byText.set(key, entry);
    distinct.push(entry);
  }

  const topics = (distinct.length > FAIR_ORDER_ABOVE ? fairShareOrder(distinct) : distinct).map(
    ({ topicId, text, limit, effectiveWeight }) => ({ topicId, text, limit, effectiveWeight }),
  );

  return { topics };
}
