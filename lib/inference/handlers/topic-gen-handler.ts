// Handler for topic_gen jobs: ISOLATED topics for one fact, through
// the skill core on cloud and the local engine on device. Combination topics
// come only from the deferred pass (topic-combo-handler.ts), cloud only.

import { getFacts, isFactTopicsAuto, isNewsStopped, readHomeLine, stampTopicHome, topicSkillFor } from '../../database/services/fact-service';
import { enqueueJob } from '../../database/services/inference-job-service';
import { generateTopicsForFact } from '../../mera-protocol/topic-generation-service';
import { reopenFirstRun } from '../../services/first-run';
import { useFloatingChatStore } from '../../stores/floating-chat-store';
import { useForYouStore } from '../../stores/for-you-store';
import { getByFact, normalizeTopicText } from '../../database/services/topic-service';
import {
  afterFactRegenerated,
  hasWaitingTopicRun,
  markToppedUp,
  maybeFinishTopicRegeneration,
  noteRegenerateFailure,
  retireReplacedFactTopics,
} from '../../database/services/topic-regeneration-service';
import { getAllDeclinedNormalizedTexts } from '../../database/services/topic-decline-service';
import {
  completeTopicGeneration,
  failTopicGeneration,
  markTopicGenerationSettled,
  noteUnreadableLadder,
  settleEmptyTopicGeneration,
} from '../../database/services/topic-generation-status-service';
import { readOwnCountry } from '../../database/services/location-service';
import { describeFactPlaces, factPlaces, parsePlace } from '../../news-harness/persona-management/fact-places';
import { isTravelAttribute } from '../../news-harness/persona-management/fact-rules';
import { tripTopicsFor } from '../../news-harness/persona-management/trip-topics';
import { generateTopicsForFact as generateViaSkill } from '@/lib/mera-harness';
import { topicCountRange, topicTarget } from '@/lib/mera-harness/core/topic-call';
import { flushRemovedFacts } from '../../chat-session/chat-session';
import { resolveEmptyChatFact } from '../../chat-session/fact-removal';
import { cloudComplete } from '../../llm/cloudComplete';
import { isOnDeviceMode } from '../../llm/on-device-gate';
import { isDeferrableError, isOnDeviceDeferrable } from '../job-defer';
import { EmptyReplyError } from '../../llm/gateway-fetch';
import logger from '../../logger';
import type { Fact } from '../../mera-protocol-toolkit/types';

export interface TopicGenPayload {
  factId: string;
  factStatement: string;
  useCloud?: boolean;
  /** 'append' merges results into existing topics; default replaces them. 'regenerate' is the
   *  one-time rebuild of a fact's fact-made topics (topic-regeneration-service): the old ones
   *  are retired only after the new ones landed, and a failure changes nothing. */
  mode?: 'replace' | 'append' | 'regenerate';
  totalCount?: number;
  /**
   * LEGACY. Still read so a job enqueued by an older bundle drains correctly,
   * but NEW enqueues must not set it: a snapshot taken at enqueue time is
   * durable and wrong. Two facts accepted in one turn enqueue two jobs in the
   * same tick, so job 2's snapshot predates job 1's writes and job 2 happily
   * regenerates what job 1 just minted. Worse, a job enqueued before an app
   * kill would replay a stale exclusion list days later.
   *
   * The handler reads the live lists itself at RUN time instead.
   */
  excludeTopics?: string[];
  /**
   * The topic guideline chosen UPSTREAM by the chat turn, e.g.
   * `topics/residence`. Absent or unknown falls back to the group generic and
   * never fails: `inference_jobs` is durable, so a job outlives the build that
   * named its skill.
   */
  skillId?: string;
  /** A scheduled retry of an empty fact: nobody is waiting, so it shows nothing
   *  and an error here changes nothing. With 'append', a top-up of a fact short of topics. */
  background?: boolean;
}

export type TopicGenOutcome = 'added' | 'nothing-new' | 'empty' | 'error';

export interface TopicGenResult {
  topics: string[];
  outcome: TopicGenOutcome;
}

/**
 * The exclusion lists, read at RUN time: THIS FACT's own topics and EVERY
 * declined topic. Other facts' topics are not the isolated call's
 * business; the combination pass dedupes across facts.
 *
 * NOT from the payload. A snapshot taken at enqueue is durable and wrong: a job
 * enqueued before an app kill would replay a stale list days later.
 *
 * Best-effort: a failure degrades to generating without exclusions rather than
 * failing the job, because a fact with no topics is worse than a fact with a
 * near-duplicate.
 */
async function readExclusionsNow(factId: string): Promise<{
  ownTopics: string[];
  /** The own topics a regenerate run keeps: everything the fact owns that is not fact-made. */
  keptTopics: string[];
  /** Any row at all, of any status: "empty" means none. A failed read says yes,
   *  so a bad read can never put a fact on the road to removal. */
  hasAnyTopics: boolean;
  declined: Set<string>;
  /** For a top-up: how many topics are live now, the texts of those that no longer are, and every
   *  text the fact ever had. Null when a read failed: adding blind could bring a removed topic back. */
  history: { live: number; past: string[]; all: string[] } | null;
}> {
  const rows = await getByFact(factId).catch((err: unknown) => {
    logger.warn('[topic-gen] own-topic read failed', { factId, error: String(err) });
    return null;
  });
  const own = (rows ?? [])
    // NOT combo rows: they name OTHER facts' subjects, and an
    // isolated call shown them drifts onto those subjects.
    .filter((r) => r.status === 'active' && r.provenance !== 'combo');
  const ownTopics = own.map((r) => r.text).filter(Boolean);
  const keptTopics = own
    .filter((r) => r.provenance !== 'llm' && r.provenance !== 'migration')
    .map((r) => r.text)
    .filter(Boolean);
  const declined = await getAllDeclinedNormalizedTexts().catch((err: unknown) => {
    logger.warn('[topic-gen] declined-topic read failed', { factId, error: String(err) });
    return null;
  });
  const history = rows && declined
    ? {
        live: rows.filter((r) => r.status === 'active' && !r.pendingDeleteAt).length,
        past: rows.filter((r) => r.status !== 'active' && r.provenance !== 'combo').map((r) => r.text).filter(Boolean),
        all: rows.map((r) => r.text),
      }
    : null;
  return { ownTopics, keptTopics, hasAnyTopics: rows === null || rows.length > 0, declined: declined ?? new Set(), history };
}

/** What a run may still mint: never a declined text and never one the fact
 *  already owns, both compared in topic-service's normalised form (the core's
 *  own veto only folds case and spaces). */
function freshTopics(topics: string[], ownTopics: string[], declined: Set<string>): string[] {
  const owned = new Set(ownTopics.map(normalizeTopicText));
  const seen = new Set<string>();
  return topics.filter((t) => {
    const key = normalizeTopicText(t);
    if (!key || owned.has(key) || declined.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

class UnreadableAnswerError extends Error {}

/** The model answered, in a form no parser reads. Unlike a transport failure a
 *  retry costs model calls, so these are the errors that are counted. */
function isUnreadableAnswer(err: unknown): boolean {
  return err instanceof UnreadableAnswerError || err instanceof EmptyReplyError || (err as { code?: unknown } | null)?.code === 'ERR_STRUCTURED_OUTPUT';
}

/**
 * CLOUD: one terminal call through the skill core, isolated. The guideline is
 * the one the chat turn chose, else the one the fact's attribute implies, else
 * `topics/generic`.
 */
async function runSkillGuided(
  payload: TopicGenPayload,
  fact: Fact,
  ownTopics: string[],
  declined: Set<string>,
  home: string | null,
): Promise<{ topics: string[]; dropped: { veto: number; filter: number } }> {
  const out = await generateViaSkill({
    // Places and home are read now, never from the job payload.
    fact: {
      statement: fact.statement,
      questionnaireAttribute: fact.questionnaireAttribute ?? null,
      ...(describeFactPlaces(fact) ? { places: describeFactPlaces(fact)! } : {}),
      ...(home ? { home } : {}),
    },
    skillId: topicSkillFor(fact, payload.skillId),
    existingTopics: ownTopics,
    declinedTopics: [...declined],
    append: payload.mode === 'append',
    ...(payload.totalCount ? { ceiling: payload.totalCount } : {}),
    deps: {
      callModel: async (req) => {
        const started = Date.now();
        const content = await cloudComplete(
          {
            systemPrompt: req.systemPrompt,
            prompt: req.messages[0]?.content ?? '',
            // The core emits a tier label; the router picks the model for the lane.
            route: 'topics',
            temperature: req.temperature,
            maxTokens: req.maxTokens,
          },
          { lane: 'background' },
        );
        // A blank reply is the provider failing, not the model finding nothing.
        if (typeof content !== 'string' || !content.trim()) throw new EmptyReplyError();
        return {
          content,
          toolCalls: [],
          finishReason: 'stop',
          truncated: false,
          usage: null,
          modelSent: req.model,
          latencyMs: Date.now() - started,
          error: null,
        };
      },
    },
  });

  if (out.dropped.veto > 0 || out.dropped.filter > 0) {
    // Split by cause, so "generated zero" is answerable rather than looking
    // identical to a bad prompt.
    logger.warn('[topic-gen] candidates dropped', {
      factId: payload.factId,
      veto: out.dropped.veto,
      filter: out.dropped.filter,
      kept: out.topics.length,
    });
  }
  if (out.malformed) throw new UnreadableAnswerError('Topic generation returned an unreadable answer');
  return { topics: out.topics, dropped: out.dropped };
}

/** What a run reports. Never the statement or a topic text: both are persona content. */
function topicGenFailureContext(payload: TopicGenPayload, fact: Fact): Record<string, unknown> {
  return {
    skillId: topicSkillFor(fact, payload.skillId),
    attribute: fact.questionnaireAttribute ?? null,
  };
}

/**
 * Topics landed, so the first feed can follow them now instead of at the next poll.
 * A sync already running built its topic list before these topics existed, so a busy
 * scheduler gets one more run as soon as that one ends (else the fact's news waited up
 * to the 5 minute poll). Lazy, as in combo-pass-service: this sits under the queue every
 * enqueue path imports.
 */
function followWithFeedSync(): void {
  try {
    const { AppScheduler } =
      require('../../scheduler/AppScheduler') as typeof import('../../scheduler/AppScheduler');
    const { useSchedulerStore } =
      require('../../scheduler/scheduler-store') as typeof import('../../scheduler/scheduler-store');
    const fire = () => AppScheduler.trigger('feed-sync', undefined, { bypassDebounce: true });
    const warn = (err: unknown) => logger.warn('[topic-gen] feed-sync trigger failed', { error: String(err) });
    void fire().then((outcome) => {
      if (outcome !== 'busy') return;
      const unsubscribe = useSchedulerStore.subscribe((s) => {
        if (s.isRunning('feed-sync')) return;
        unsubscribe();
        // Busy again means a run started after these topics landed, so it covers them.
        void fire().catch(warn);
      });
    }, warn);
  } catch (err) {
    logger.captureException(err, { tags: { service: 'topic-gen', method: 'feed-sync' } });
  }
}

async function currentStatement(factId: string): Promise<string | null> {
  return (await getFacts()).find((f) => f.id === factId)?.statement ?? null;
}

export async function handleTopicGenJob(payload: TopicGenPayload): Promise<TopicGenResult> {
  try {
    const result = await runTopicGen(payload);
    // No topics, so no sync follows them: a first run that waited for this fact needs one to end.
    if (result.outcome !== 'added' && useForYouStore.getState().lastProcessingRunFinishedAt === null) followWithFeedSync();
    return result;
  } finally {
    // The last job of a batch fires it, so several empty facts make one reply.
    await flushRemovedFacts(payload.factId).catch((err: unknown) => {
      logger.warn('[topic-gen] removal note did not fire', { error: String(err) });
    });
  }
}

/**
 * A regenerate run's answer. Mint what is new, then retire the fact's old fact-made topics the answer
 * did not keep and stamp the fact, in one write. An answer with nothing usable changes nothing, so the
 * next launch retries this fact. Returning an old topic again keeps it.
 */
async function finishRegenerate(
  factId: string,
  generated: string[],
  ownTopics: string[],
  declined: Set<string>,
  skillId: string | undefined,
  home: string | null | undefined,
  /** The fact was reworded, so its old topics are about other words: any new one replaces them. */
  reworded: boolean,
): Promise<TopicGenResult> {
  const wanted = freshTopics(generated, [], declined);
  // A thin answer must not thin the feed: below the kind's floor the old topics stay.
  if (wanted.length < (reworded ? 1 : Math.ceil(topicCountRange(skillId).min / 2))) {
    await noteRegenerateFailure(factId);
    if (reworded) {
      await markTopicGenerationSettled([factId]);
      // Settled anew: a host waiting for this fact's news needs a sync that starts after this.
      followWithFeedSync();
    }
    return { topics: [], outcome: 'nothing-new' };
  }
  if (home !== undefined) await stampTopicHome(factId, home);
  const fresh = freshTopics(wanted, ownTopics, declined);
  if (fresh.length > 0) await completeTopicGeneration(factId, fresh);
  else if (reworded) await markTopicGenerationSettled([factId]);
  const retired = await retireReplacedFactTopics(factId, new Set(wanted.map(normalizeTopicText)));
  logger.info('[topic-gen] regenerated', { factId, minted: fresh.length, retired });
  useFloatingChatStore.getState().notifyFactMutation();
  if (reworded && fresh.length > 0) reopenFirstRun();
  if (fresh.length > 0 || reworded) followWithFeedSync();
  await afterFactRegenerated();
  return { topics: fresh, outcome: fresh.length > 0 ? 'added' : 'nothing-new' };
}

async function runTopicGen(payload: TopicGenPayload): Promise<TopicGenResult> {
  const allFacts = await getFacts();
  const fact = allFacts.find((f) => f.id === payload.factId);
  // Deleted before its job ran: nothing to generate for and nothing to settle.
  if (!fact) return { topics: [], outcome: 'nothing-new' };
  // The reader took this fact's topics over after the job was queued: an automatic run writes nothing.
  if ((payload.mode === 'regenerate' || payload.background === true) && !isFactTopicsAuto(fact)) {
    if (payload.mode === 'regenerate') await maybeFinishTopicRegeneration();
    return { topics: [], outcome: 'nothing-new' };
  }
  const { ownTopics, keptTopics, hasAnyTopics, declined, history } = await readExclusionsNow(payload.factId);
  const append = payload.mode === 'append';
  const regenerate = payload.mode === 'regenerate';
  const background = payload.background === true;
  const topUp = append && background;
  const lacking = topUp && history ? topicTarget(topicSkillFor(fact, payload.skillId)) - history.live : 0;
  // Things may have changed since a top-up was queued, and its prompt is for the cloud only.
  if (topUp && (lacking <= 0 || isNewsStopped(fact) || (await isOnDeviceMode()))) return { topics: [], outcome: 'nothing-new' };
  // A regenerate run is not vetoed by its own old fact-made topics: it writes a fresh set.
  const vetoTopics = regenerate ? keptTopics : topUp ? [...ownTopics, ...history!.past] : ownTopics;

  let generated: string[];
  let dropped = { veto: 0, filter: 0 };
  /** The Home line a cloud run used; undefined on device, which sends none and stamps none. */
  let home: string | null | undefined;
  try {
    // A job queued in cloud mode runs the on-device branch if the mode has since changed.
    if (payload.useCloud && !(await isOnDeviceMode())) {
      home = await readHomeLine(fact.id, allFacts);
      const run = await runSkillGuided(topUp ? { ...payload, totalCount: lacking } : payload, fact, vetoTopics, declined, home);
      generated = run.topics;
      dropped = run.dropped;
    } else {
      // ON-DEVICE: the local engine's own prompt, isolated the same way. No
      // location line and no other facts: a location drawn from ANOTHER fact
      // anchored a non-place fact to it, which is a combination, and on-device
      // mode has no combination pass (owner decision).
      generated = await generateTopicsForFact({
        factStatement: fact.statement,
        userLocation: null,
        otherFacts: [],
        useCloud: false,
        totalCount: payload.totalCount,
        excludeTopics: [...vetoTopics, ...declined],
      });
    }
    // In code, because the model writes visa topics for a Dutch trip to Lisbon however the prompt puts it.
    if (isTravelAttribute(fact.questionnaireAttribute)) {
      // A place with no country ("anywhere in the world") counts as one that may ask for a visa.
      generated = tripTopicsFor(generated, await readOwnCountry(), factPlaces(fact).map((p) => parsePlace(p)?.country ?? ''));
    }
  } catch (err: unknown) {
    // Offline, no credential yet, or the gateway said busy: the queue retries
    // later without spending an attempt, and the fact stays pending.
    if (isOnDeviceDeferrable(err) || isDeferrableError(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    // The kind and status only: a gateway error carries the provider's body, which can echo the request.
    logger.warn('[topic-gen] run failed', {
      factId: payload.factId,
      error: err instanceof Error ? err.name : typeof err,
      status: (err as { statusCode?: unknown } | null)?.statusCode,
    });
    // Generate more and a scheduled retry change nothing: the fact's topics and
    // its status are not this run's to touch, and an error is never an empty.
    if (!append && !background) {
      // captureException, not captureMessage: its classifier keeps a dead
      // session, offline or a missing credential out of Sentry.
      logger.captureException(err, {
        level: 'warning',
        fingerprint: ['topic-gen-failed', 'threw'],
        tags: { service: 'topic-gen' },
        extra: topicGenFailureContext(payload, fact),
      });
      await failTopicGeneration(payload.factId, message);
    }
    if (regenerate) await noteRegenerateFailure(payload.factId);
    // A blank reply is the provider failing: a top-up stays unasked.
    if (background && !regenerate && isUnreadableAnswer(err) && !(topUp && err instanceof EmptyReplyError)) {
      await (topUp ? markToppedUp : noteUnreadableLadder)(payload.factId);
    }
    return { topics: [], outcome: 'error' };
  }

  const statement = await currentStatement(payload.factId);
  if (statement !== fact.statement) {
    // The answer is about words the fact no longer says. A first run owes the
    // new wording its own run; the job that asked for it was deduped behind this one.
    if (statement !== null && !append && !background && !(await hasWaitingTopicRun(payload.factId))) {
      await enqueueJob('topic_gen', { ...payload, factStatement: statement });
    }
    return { topics: [], outcome: 'nothing-new' };
  }

  if (regenerate) return finishRegenerate(
      payload.factId,
      generated,
      ownTopics,
      declined,
      topicSkillFor(fact, payload.skillId),
      home,
      !background,
    );
  // The home this answer was made with, so a later home change knows to regenerate it. Never on
  // Suggest more: it adds to topics made with the old home, and a new stamp would hide that.
  if (home !== undefined && generated.length > 0 && !append) await stampTopicHome(payload.factId, home);

  const topics = freshTopics(generated, topUp ? history!.all : ownTopics, declined);
  // Counts only: a debug line is a breadcrumb in development builds and on anyone's console.
  logger.debug('[topic-gen] generated', { factId: payload.factId, returned: generated.length, kept: topics.length });
  if (topics.length > 0) {
    await completeTopicGeneration(payload.factId, topics);
    if (topUp) await markToppedUp(payload.factId);
    useFloatingChatStore.getState().notifyFactMutation();
    // The wait for a new fact's topics may have been given up; their articles are coming now.
    if (!background) reopenFirstRun();
    followWithFeedSync();
    return { topics, outcome: 'added' };
  }

  if (topUp) {
    await markToppedUp(payload.factId);
    return { topics: [], outcome: 'nothing-new' };
  }
  if (append) {
    await settleEmptyTopicGeneration(payload.factId, fact.statement, { onlyIfClockRunning: true });
    return { topics: [], outcome: 'nothing-new' };
  }
  if (hasAnyTopics) {
    await markTopicGenerationSettled([payload.factId]);
    return { topics: [], outcome: 'nothing-new' };
  }
  // No capture: an empty answer is a normal state now. The split still reads
  // from a breadcrumb: "the model said nothing" against "a filter ate everything".
  logger.warn('[topic-gen] settled empty', {
    ...topicGenFailureContext(payload, fact),
    coreReturned: generated.length,
    veto: dropped.veto,
    filter: dropped.filter,
  });
  await settleEmptyTopicGeneration(payload.factId, fact.statement, { background });
  if (!background) await resolveEmptyChatFact(payload.factId, fact.statement);
  useFloatingChatStore.getState().notifyFactMutation();
  return { topics: [], outcome: 'empty' };
}
