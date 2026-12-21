// One-time regeneration of fact-made topics after the topic-generation algorithm changes.
//
// Bump TOPIC_GENERATION_VERSION in the release that changes how topics are made. Every device then
// regenerates its fact-made topics (provenance llm, combo, migration) once, after the update applies.
// The reader's own topics (user, tracked, feedback) and declines are never touched.
//
// The feed never goes empty: a fact's old topics are retired only after that fact's new topics have
// landed, in the same write that stamps the fact. A failure or an empty answer keeps the old topics
// and the next launch retries only the facts still missing. Combo topics are rebuilt once, by the
// combo pass, after every fact is done.

import { meraAiAllowed } from '../../subscription/ai-access-gate';
import { Q } from '@nozbe/watermelondb';
import database from '../index';
import logger from '../../logger';
import { platform } from '../../platform';
import { ACTION_NAMES } from '../../news-harness/persona-management/action-names';
import { FACT_MADE_PROVENANCES } from '../../news-harness/persona-management/fact-hygiene';
import { inferenceQueue } from '../../inference/InferenceQueue';
import { useMeraProtocolStore } from '../../stores/mera-protocol-store';
import { ProcessingMode } from '../../generated/graphql-types';
import { enqueueJob, hasPendingJob } from './inference-job-service';
import { prepareAppend } from './persona-change-log-service';
import { holdOrphanPrune, markComboPending, runPendingComboPass } from './combo-pass-service';
import { FACT_TOPIC_HOME, getFacts, isResidenceFact, readHomeLine } from './fact-service';
import { getSetting, setSetting } from './setting-service';
import { normalizeTopicText } from './topic-service';
import type FactModel from '../models/Fact';
import type TopicModel from '../models/Topic';
import type TrackedStoryModel from '../models/TrackedStory';

/** Bump when topic generation changes. A device with no row reads as 1. */
export const TOPIC_GENERATION_VERSION = 5;
export const TOPIC_GENERATION_VERSION_KEY = 'topic_generation_version';
/** Fact metadata key: the version that last regenerated this fact's topics. */
export const FACT_TOPIC_GEN_VERSION = 'topic_gen_version';
/** Fact metadata key: failed regenerate runs so far. */
export const FACT_TOPIC_GEN_ATTEMPTS = 'topic_gen_attempts';
/** After this many failed runs a fact keeps its old topics and is stamped, so the rest can finish. */
export const REGEN_MAX_ATTEMPTS = 3;
/** The feed window: rows scored against a retired text age out within it. */
const FEED_WINDOW_MS = 48 * 60 * 60 * 1000;

const topicsCollection = database.get<TopicModel>('topics');
const factsCollection = database.get<FactModel>('facts');
const storiesCollection = database.get<TrackedStoryModel>('tracked_stories');

export async function readTopicGenerationVersion(): Promise<number> {
  const n = Number.parseInt((await getSetting(TOPIC_GENERATION_VERSION_KEY)) ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** Ids of facts that own at least one active fact-made topic. */
async function factIdsWithFactMadeTopics(): Promise<Set<string>> {
  const rows = await topicsCollection
    .query(
      Q.where('status', 'active'),
      Q.where('provenance', Q.oneOf([...FACT_MADE_PROVENANCES])),
      Q.where('pending_delete_at', null),
    )
    .fetch();
  return new Set(rows.map((r) => r.factId).filter((id): id is string => !!id));
}

/** Facts whose fact-made topics still wait for this version's regeneration. */
async function factsStillOwed() {
  const withTopics = await factIdsWithFactMadeTopics();
  const facts = (await getFacts()).filter((f) => withTopics.has(f.id));
  return facts.filter((f) => Number((f.metadata as Record<string, unknown> | undefined)?.[FACT_TOPIC_GEN_VERSION]) !== TOPIC_GENERATION_VERSION);
}

/**
 * After a fact regenerated: retire its old llm and migration topics that the new answer did not
 * keep, and stamp the fact, in ONE write. Never retires a topic a tracked story points at, a
 * suppressed or staged row, or a negative-weight row. Combo rows are the combo pass's.
 */
export async function retireReplacedFactTopics(factId: string, keepKeys: ReadonlySet<string>): Promise<number> {
  const owned = await topicsCollection.query(Q.where('fact_id', factId)).fetch();
  const candidates = owned.filter(
    (t) =>
      (t.provenance === 'llm' || t.provenance === 'migration') &&
      t.status === 'active' &&
      !t.pendingDeleteAt &&
      t.weight >= 0 &&
      !keepKeys.has(t.normalizedText || normalizeTopicText(t.text)),
  );
  const pointedAt = candidates.length
    ? new Set(
        (await storiesCollection.query(Q.where('topic_id', Q.oneOf(candidates.map((t) => t.id)))).fetch()).map(
          (s) => s.topicId,
        ),
      )
    : new Set<string | null>();
  const retire = candidates.filter((t) => !pointedAt.has(t.id));
  const retiredIds = new Set(retire.map((t) => t.id));
  const stillCarried = new Set(
    owned.filter((t) => !retiredIds.has(t.id) && t.status === 'active').map((t) => t.normalizedText || normalizeTopicText(t.text)),
  );
  const retiredKeys = new Set(
    retire.map((t) => t.normalizedText || normalizeTopicText(t.text)).filter((k) => !stillCarried.has(k)),
  );

  return database.write(async () => {
    let fact: FactModel;
    try {
      fact = await factsCollection.find(factId);
    } catch {
      return 0;
    }
    const now = new Date();
    const metadata = { ...((fact.metadata ?? {}) as Record<string, unknown>) };
    delete metadata[FACT_TOPIC_GEN_ATTEMPTS];
    if (Array.isArray(metadata.topics)) {
      metadata.topics = (metadata.topics as string[]).filter((t) => !retiredKeys.has(normalizeTopicText(t)));
    }
    metadata[FACT_TOPIC_GEN_VERSION] = TOPIC_GENERATION_VERSION;
    await database.batch([
      ...retire.map((t) =>
        t.prepareUpdate((r) => {
          r.status = 'retired';
          r.updatedAt = now;
        }),
      ),
      ...retire.map((t) =>
        prepareAppend({
          actionType: ACTION_NAMES.RETIRE_TOPIC,
          action: { targetId: t.id },
          source: 'llm',
          summary: 'Retired topic',
        }),
      ),
      fact.prepareUpdate((f) => {
        f.metadata = metadata as unknown as Record<string, string[]>;
        f.updatedAt = now;
      }),
    ]);
    return retire.length;
  });
}

/**
 * A regenerate run that produced nothing usable. Counts the failure in the fact's metadata; at
 * REGEN_MAX_ATTEMPTS the fact is stamped with its old topics kept, so the version can still complete
 * and a fact the model never answers is not asked on every launch.
 */
export async function noteRegenerateFailure(factId: string): Promise<void> {
  const stamped = await database.write(async () => {
    let fact: FactModel;
    try {
      fact = await factsCollection.find(factId);
    } catch {
      return false;
    }
    const metadata = { ...((fact.metadata ?? {}) as Record<string, unknown>) };
    const attempts = (Number(metadata[FACT_TOPIC_GEN_ATTEMPTS]) || 0) + 1;
    metadata[FACT_TOPIC_GEN_ATTEMPTS] = attempts;
    const giveUp = attempts >= REGEN_MAX_ATTEMPTS;
    if (giveUp) metadata[FACT_TOPIC_GEN_VERSION] = TOPIC_GENERATION_VERSION;
    await fact.update((f) => {
      f.metadata = metadata as unknown as Record<string, string[]>;
    });
    return giveUp;
  });
  if (stamped) await maybeFinishTopicRegeneration();
}

/** Once no fact is owed: rebuild combo topics once, then stamp the setting. Never throws. */
export async function maybeFinishTopicRegeneration(): Promise<boolean> {
  try {
    if ((await readTopicGenerationVersion()) >= TOPIC_GENERATION_VERSION) return true;
    if ((await factsStillOwed()).length > 0) return false;
    // Retired texts leave fact.metadata.topics, so a prune would delete every row scored against them
    // before the new topics' rows arrive. Hold it until those rows age out of the feed window.
    await holdOrphanPrune(FEED_WINDOW_MS);
    await markComboPending();
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    // The pending flag survives a failure here: the recover task runs the pass later.
    await runPendingComboPass().catch((err: unknown) =>
      logger.warn('[topic-regen] combo pass failed', { error: String(err) }),
    );
    return true;
  } catch (err) {
    logger.warn('[topic-regen] finish failed', { error: String(err) });
    return false;
  }
}

let sweep: Promise<number> | null = null;

/**
 * Queue one regenerate-mode topic_gen job for every fact owing it. Runs from startClient after
 * hydration; skipped on a paired phone (the pod regenerates). A fresh install, which has no
 * fact-made topics, is only stamped. Returns the number of jobs queued. Never throws.
 */
export function ensureTopicsRegenerated(): Promise<number> {
  if (sweep) return sweep;
  const run = (async () => {
    try {
      if (platform('lib/database/services/topic-regeneration-service').podCommand) return 0;
      // Left unstamped: the version finishes after Mera AI access begins.
      if (!meraAiAllowed()) return 0;
      if ((await readTopicGenerationVersion()) >= TOPIC_GENERATION_VERSION) return 0;
      const owed = await factsStillOwed();
      if (owed.length === 0) {
        // Nothing to rebuild (a fresh install): stamp, no model call and no combo pass.
        await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
        return 0;
      }
      // Only cloud generation changed: on-device prompts are the same, so rebuilding would only churn.
      // The version stays unstamped, so a later switch to cloud regenerates.
      if (useMeraProtocolStore.getState().processingMode !== ProcessingMode.Cloud) return 0;
      const useCloud = true;
      let queued = 0;
      for (const fact of owed) {
        if (await hasPendingJob('topic_gen', 'factId', fact.id)) continue;
        await enqueueJob('topic_gen', {
          factId: fact.id,
          factStatement: fact.statement,
          useCloud,
          mode: 'regenerate',
          background: true,
        });
        queued++;
      }
      if (queued > 0) inferenceQueue.notify();
      logger.info('[topic-regen] queued', { facts: owed.length, queued });
      return queued;
    } catch (err) {
      logger.warn('[topic-regen] sweep failed', { error: String(err) });
      return 0;
    }
  })();
  sweep = run;
  void run.finally(() => {
    if (sweep === run) sweep = null;
  });
  return run;
}

/**
 * After a residence fact is added, reworded or deleted: every other fact whose topics were made with
 * another Home line regenerates once, through the same regenerate run as a version bump. Facts never
 * stamped (made before the stamp existed, or on device) are left to the version sweep. Skipped on a
 * paired phone, without Mera AI access and in on-device mode. Returns the number of jobs queued; never
 * throws. Stored articles are never pruned: the 48h prune hold covers the retired texts' rows.
 */
let homeRun: Promise<number> | null = null;
let homeAgain = false;

/** One run at a time: residence writes fire this unawaited and the queue does not dedupe, so a
 *  call during a run asks for one more run after it instead of racing it past `hasPendingJob`. */
export function regenerateForHomeChange(): Promise<number> {
  if (homeRun) {
    homeAgain = true;
    return homeRun;
  }
  const run = (async () => {
    let queued = 0;
    do {
      homeAgain = false;
      queued += await homeChangeOnce();
    } while (homeAgain);
    return queued;
  })();
  homeRun = run;
  void run.finally(() => {
    if (homeRun === run) homeRun = null;
  });
  return run;
}

/**
 * The version sweep, then a home change a write could not act on (Mera AI off, on-device, paired):
 * from startClient and when Mera AI access begins. A fact whose stamp differs from today's Home line
 * regenerates once; facts the sweep just queued are skipped by their pending job. Never throws.
 */
export async function catchUpTopicRegeneration(): Promise<void> {
  await ensureTopicsRegenerated();
  await regenerateForHomeChange();
}

async function homeChangeOnce(): Promise<number> {
  try {
    if (platform('lib/database/services/topic-regeneration-service').podCommand) return 0;
    if (!meraAiAllowed()) return 0;
    if (useMeraProtocolStore.getState().processingMode !== ProcessingMode.Cloud) return 0;
    const facts = await getFacts();
    const withTopics = await factIdsWithFactMadeTopics();
    let queued = 0;
    for (const fact of facts) {
      if (!withTopics.has(fact.id) || isResidenceFact(fact)) continue;
      const stamp = (fact.metadata as Record<string, unknown> | undefined)?.[FACT_TOPIC_HOME];
      if (!Array.isArray(stamp)) continue;
      if ((stamp[0] ?? '') === ((await readHomeLine(fact.id, facts)) ?? '')) continue;
      if (await hasPendingJob('topic_gen', 'factId', fact.id)) continue;
      if (queued === 0) await holdOrphanPrune(FEED_WINDOW_MS);
      await enqueueJob('topic_gen', {
        factId: fact.id,
        factStatement: fact.statement,
        useCloud: true,
        mode: 'regenerate',
        background: true,
      });
      queued++;
    }
    if (queued > 0) {
      // One combo pass once the facts are done: the recover task runs a pending pass.
      await markComboPending();
      inferenceQueue.notify();
    }
    logger.info('[topic-regen] home change', { queued });
    return queued;
  } catch (err) {
    logger.warn('[topic-regen] home change failed', { error: String(err) });
    return 0;
  }
}
