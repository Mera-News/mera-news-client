"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.handleTopicGenJob = handleTopicGenJob;
var _factService = require("../../database/services/fact-service");
var _inferenceJobService = require("../../database/services/inference-job-service");
var _topicGenerationService = require("../../mera-protocol/topic-generation-service");
var _firstRun = require("../../services/first-run");
var _floatingChatStore = require("../../stores/floating-chat-store");
var _forYouStore = require("../../stores/for-you-store");
var _topicService = require("../../database/services/topic-service");
var _topicRegenerationService = require("../../database/services/topic-regeneration-service");
var _topicDeclineService = require("../../database/services/topic-decline-service");
var _topicGenerationStatusService = require("../../database/services/topic-generation-status-service");
var _locationService = require("../../database/services/location-service");
var _factPlaces = require("../../news-harness/persona-management/fact-places");
var _factRules = require("../../news-harness/persona-management/fact-rules");
var _tripTopics = require("../../news-harness/persona-management/trip-topics");
var _meraHarness = require("../../mera-harness");
var _topicCall = require("../../mera-harness/core/topic-call");
var _chatSession = require("../../chat-session/chat-session");
var _factRemoval = require("../../chat-session/fact-removal");
var _cloudComplete = require("../../llm/cloudComplete");
var _onDeviceGate = require("../../llm/on-device-gate");
var _jobDefer = require("../job-defer");
var _gatewayFetch = require("../../llm/gateway-fetch");
var _logger = _interopRequireDefault(require("../../logger"));
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// Handler for topic_gen jobs: ISOLATED topics for one fact, through
// the skill core on cloud and the local engine on device. Combination topics
// come only from the deferred pass (topic-combo-handler.ts), cloud only.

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
async function readExclusionsNow(factId) {
  const rows = await (0, _topicService.getByFact)(factId).catch(err => {
    _logger.default.warn('[topic-gen] own-topic read failed', {
      factId,
      error: String(err)
    });
    return null;
  });
  const own = (rows ?? []
  // NOT combo rows: they name OTHER facts' subjects, and an
  // isolated call shown them drifts onto those subjects.
  ).filter(r => r.status === 'active' && r.provenance !== 'combo');
  const ownTopics = own.map(r => r.text).filter(Boolean);
  const keptTopics = own.filter(r => r.provenance !== 'llm' && r.provenance !== 'migration').map(r => r.text).filter(Boolean);
  const declined = await (0, _topicDeclineService.getAllDeclinedNormalizedTexts)().catch(err => {
    _logger.default.warn('[topic-gen] declined-topic read failed', {
      factId,
      error: String(err)
    });
    return null;
  });
  const history = rows && declined ? {
    live: rows.filter(r => r.status === 'active' && !r.pendingDeleteAt).length,
    past: rows.filter(r => r.status !== 'active' && r.provenance !== 'combo').map(r => r.text).filter(Boolean),
    all: rows.map(r => r.text)
  } : null;
  return {
    ownTopics,
    keptTopics,
    hasAnyTopics: rows === null || rows.length > 0,
    declined: declined ?? new Set(),
    history
  };
}

/** What a run may still mint: never a declined text and never one the fact
 *  already owns, both compared in topic-service's normalised form (the core's
 *  own veto only folds case and spaces). */
function freshTopics(topics, ownTopics, declined) {
  const owned = new Set(ownTopics.map(_topicService.normalizeTopicText));
  const seen = new Set();
  return topics.filter(t => {
    const key = (0, _topicService.normalizeTopicText)(t);
    if (!key || owned.has(key) || declined.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
class UnreadableAnswerError extends Error {}

/** The model answered, in a form no parser reads. Unlike a transport failure a
 *  retry costs model calls, so these are the errors that are counted. */
function isUnreadableAnswer(err) {
  return err instanceof UnreadableAnswerError || err instanceof _gatewayFetch.EmptyReplyError || err?.code === 'ERR_STRUCTURED_OUTPUT';
}

/**
 * CLOUD: one terminal call through the skill core, isolated. The guideline is
 * the one the chat turn chose, else the one the fact's attribute implies, else
 * `topics/generic`.
 */
async function runSkillGuided(payload, fact, ownTopics, declined, home) {
  const out = await (0, _meraHarness.generateTopicsForFact)({
    // Places and home are read now, never from the job payload.
    fact: {
      statement: fact.statement,
      questionnaireAttribute: fact.questionnaireAttribute ?? null,
      ...((0, _factPlaces.describeFactPlaces)(fact) ? {
        places: (0, _factPlaces.describeFactPlaces)(fact)
      } : {}),
      ...(home ? {
        home
      } : {})
    },
    skillId: (0, _factService.topicSkillFor)(fact, payload.skillId),
    existingTopics: ownTopics,
    declinedTopics: [...declined],
    append: payload.mode === 'append',
    ...(payload.totalCount ? {
      ceiling: payload.totalCount
    } : {}),
    deps: {
      callModel: async req => {
        const started = Date.now();
        const content = await (0, _cloudComplete.cloudComplete)({
          systemPrompt: req.systemPrompt,
          prompt: req.messages[0]?.content ?? '',
          // The core emits a tier label; the router picks the model for the lane.
          route: 'topics',
          temperature: req.temperature,
          maxTokens: req.maxTokens
        }, {
          lane: 'background'
        });
        // A blank reply is the provider failing, not the model finding nothing.
        if (typeof content !== 'string' || !content.trim()) throw new _gatewayFetch.EmptyReplyError();
        return {
          content,
          toolCalls: [],
          finishReason: 'stop',
          truncated: false,
          usage: null,
          modelSent: req.model,
          latencyMs: Date.now() - started,
          error: null
        };
      }
    }
  });
  if (out.dropped.veto > 0 || out.dropped.filter > 0) {
    // Split by cause, so "generated zero" is answerable rather than looking
    // identical to a bad prompt.
    _logger.default.warn('[topic-gen] candidates dropped', {
      factId: payload.factId,
      veto: out.dropped.veto,
      filter: out.dropped.filter,
      kept: out.topics.length
    });
  }
  if (out.malformed) throw new UnreadableAnswerError('Topic generation returned an unreadable answer');
  return {
    topics: out.topics,
    dropped: out.dropped
  };
}

/** What a run reports. Never the statement or a topic text: both are persona content. */
function topicGenFailureContext(payload, fact) {
  return {
    skillId: (0, _factService.topicSkillFor)(fact, payload.skillId),
    attribute: fact.questionnaireAttribute ?? null
  };
}

/**
 * Topics landed, so the first feed can follow them now instead of at the next poll.
 * A sync already running built its topic list before these topics existed, so a busy
 * scheduler gets one more run as soon as that one ends (else the fact's news waited up
 * to the 5 minute poll). Lazy, as in combo-pass-service: this sits under the queue every
 * enqueue path imports.
 */
function followWithFeedSync() {
  try {
    const {
      AppScheduler
    } = require("../../scheduler/AppScheduler");
    const {
      useSchedulerStore
    } = require("../../scheduler/scheduler-store");
    const fire = () => AppScheduler.trigger('feed-sync', undefined, {
      bypassDebounce: true
    });
    const warn = err => _logger.default.warn('[topic-gen] feed-sync trigger failed', {
      error: String(err)
    });
    void fire().then(outcome => {
      if (outcome !== 'busy') return;
      const unsubscribe = useSchedulerStore.subscribe(s => {
        if (s.isRunning('feed-sync')) return;
        unsubscribe();
        // Busy again means a run started after these topics landed, so it covers them.
        void fire().catch(warn);
      });
    }, warn);
  } catch (err) {
    _logger.default.captureException(err, {
      tags: {
        service: 'topic-gen',
        method: 'feed-sync'
      }
    });
  }
}
async function currentStatement(factId) {
  return (await (0, _factService.getFacts)()).find(f => f.id === factId)?.statement ?? null;
}
async function handleTopicGenJob(payload) {
  try {
    const result = await runTopicGen(payload);
    // No topics, so no sync follows them: a first run that waited for this fact needs one to end.
    if (result.outcome !== 'added' && _forYouStore.useForYouStore.getState().lastProcessingRunFinishedAt === null) followWithFeedSync();
    return result;
  } finally {
    // The last job of a batch fires it, so several empty facts make one reply.
    await (0, _chatSession.flushRemovedFacts)(payload.factId).catch(err => {
      _logger.default.warn('[topic-gen] removal note did not fire', {
        error: String(err)
      });
    });
  }
}

/**
 * A regenerate run's answer. Mint what is new, then retire the fact's old fact-made topics the answer
 * did not keep and stamp the fact, in one write. An answer with nothing usable changes nothing, so the
 * next launch retries this fact. Returning an old topic again keeps it.
 */
async function finishRegenerate(factId, generated, ownTopics, declined, skillId, home, /** The fact was reworded, so its old topics are about other words: any new one replaces them. */
reworded) {
  const wanted = freshTopics(generated, [], declined);
  // A thin answer must not thin the feed: below the kind's floor the old topics stay.
  if (wanted.length < (reworded ? 1 : Math.ceil((0, _topicCall.topicCountRange)(skillId).min / 2))) {
    await (0, _topicRegenerationService.noteRegenerateFailure)(factId);
    if (reworded) {
      await (0, _topicGenerationStatusService.markTopicGenerationSettled)([factId]);
      // Settled anew: a host waiting for this fact's news needs a sync that starts after this.
      followWithFeedSync();
    }
    return {
      topics: [],
      outcome: 'nothing-new'
    };
  }
  if (home !== undefined) await (0, _factService.stampTopicHome)(factId, home);
  const fresh = freshTopics(wanted, ownTopics, declined);
  if (fresh.length > 0) await (0, _topicGenerationStatusService.completeTopicGeneration)(factId, fresh);else if (reworded) await (0, _topicGenerationStatusService.markTopicGenerationSettled)([factId]);
  const retired = await (0, _topicRegenerationService.retireReplacedFactTopics)(factId, new Set(wanted.map(_topicService.normalizeTopicText)));
  _logger.default.info('[topic-gen] regenerated', {
    factId,
    minted: fresh.length,
    retired
  });
  _floatingChatStore.useFloatingChatStore.getState().notifyFactMutation();
  if (reworded && fresh.length > 0) (0, _firstRun.reopenFirstRun)();
  if (fresh.length > 0 || reworded) followWithFeedSync();
  await (0, _topicRegenerationService.afterFactRegenerated)();
  return {
    topics: fresh,
    outcome: fresh.length > 0 ? 'added' : 'nothing-new'
  };
}
async function runTopicGen(payload) {
  const allFacts = await (0, _factService.getFacts)();
  const fact = allFacts.find(f => f.id === payload.factId);
  // Deleted before its job ran: nothing to generate for and nothing to settle.
  if (!fact) return {
    topics: [],
    outcome: 'nothing-new'
  };
  // The reader took this fact's topics over after the job was queued: an automatic run writes nothing.
  if ((payload.mode === 'regenerate' || payload.background === true) && !(0, _factService.isFactTopicsAuto)(fact)) {
    if (payload.mode === 'regenerate') await (0, _topicRegenerationService.maybeFinishTopicRegeneration)();
    return {
      topics: [],
      outcome: 'nothing-new'
    };
  }
  const {
    ownTopics,
    keptTopics,
    hasAnyTopics,
    declined,
    history
  } = await readExclusionsNow(payload.factId);
  const append = payload.mode === 'append';
  const regenerate = payload.mode === 'regenerate';
  const background = payload.background === true;
  const topUp = append && background;
  const lacking = topUp && history ? (0, _topicCall.topicTarget)((0, _factService.topicSkillFor)(fact, payload.skillId)) - history.live : 0;
  // Things may have changed since a top-up was queued, and its prompt is for the cloud only.
  if (topUp && (lacking <= 0 || (0, _factService.isNewsStopped)(fact) || (await (0, _onDeviceGate.isOnDeviceMode)()))) return {
    topics: [],
    outcome: 'nothing-new'
  };
  // A regenerate run is not vetoed by its own old fact-made topics: it writes a fresh set.
  const vetoTopics = regenerate ? keptTopics : topUp ? [...ownTopics, ...history.past] : ownTopics;
  let generated;
  let dropped = {
    veto: 0,
    filter: 0
  };
  /** The Home line a cloud run used; undefined on device, which sends none and stamps none. */
  let home;
  try {
    // A job queued in cloud mode runs the on-device branch if the mode has since changed.
    if (payload.useCloud && !(await (0, _onDeviceGate.isOnDeviceMode)())) {
      home = await (0, _factService.readHomeLine)(fact.id, allFacts);
      const run = await runSkillGuided(topUp ? {
        ...payload,
        totalCount: lacking
      } : payload, fact, vetoTopics, declined, home);
      generated = run.topics;
      dropped = run.dropped;
    } else {
      // ON-DEVICE: the local engine's own prompt, isolated the same way. No
      // location line and no other facts: a location drawn from ANOTHER fact
      // anchored a non-place fact to it, which is a combination, and on-device
      // mode has no combination pass (owner decision).
      generated = await (0, _topicGenerationService.generateTopicsForFact)({
        factStatement: fact.statement,
        userLocation: null,
        otherFacts: [],
        useCloud: false,
        totalCount: payload.totalCount,
        excludeTopics: [...vetoTopics, ...declined]
      });
    }
    // In code, because the model writes visa topics for a Dutch trip to Lisbon however the prompt puts it.
    if ((0, _factRules.isTravelAttribute)(fact.questionnaireAttribute)) {
      // A place with no country ("anywhere in the world") counts as one that may ask for a visa.
      generated = (0, _tripTopics.tripTopicsFor)(generated, await (0, _locationService.readOwnCountry)(), (0, _factPlaces.factPlaces)(fact).map(p => (0, _factPlaces.parsePlace)(p)?.country ?? ''));
    }
  } catch (err) {
    // Offline, no credential yet, or the gateway said busy: the queue retries
    // later without spending an attempt, and the fact stays pending.
    if ((0, _jobDefer.isOnDeviceDeferrable)(err) || (0, _jobDefer.isDeferrableError)(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    // The kind and status only: a gateway error carries the provider's body, which can echo the request.
    _logger.default.warn('[topic-gen] run failed', {
      factId: payload.factId,
      error: err instanceof Error ? err.name : typeof err,
      status: err?.statusCode
    });
    // Generate more and a scheduled retry change nothing: the fact's topics and
    // its status are not this run's to touch, and an error is never an empty.
    if (!append && !background) {
      // captureException, not captureMessage: its classifier keeps a dead
      // session, offline or a missing credential out of Sentry.
      _logger.default.captureException(err, {
        level: 'warning',
        fingerprint: ['topic-gen-failed', 'threw'],
        tags: {
          service: 'topic-gen'
        },
        extra: topicGenFailureContext(payload, fact)
      });
      await (0, _topicGenerationStatusService.failTopicGeneration)(payload.factId, message);
    }
    if (regenerate) await (0, _topicRegenerationService.noteRegenerateFailure)(payload.factId);
    // A blank reply is the provider failing: a top-up stays unasked.
    if (background && !regenerate && isUnreadableAnswer(err) && !(topUp && err instanceof _gatewayFetch.EmptyReplyError)) {
      await (topUp ? _topicRegenerationService.markToppedUp : _topicGenerationStatusService.noteUnreadableLadder)(payload.factId);
    }
    return {
      topics: [],
      outcome: 'error'
    };
  }
  const statement = await currentStatement(payload.factId);
  if (statement !== fact.statement) {
    // The answer is about words the fact no longer says. A first run owes the
    // new wording its own run; the job that asked for it was deduped behind this one.
    if (statement !== null && !append && !background && !(await (0, _topicRegenerationService.hasWaitingTopicRun)(payload.factId))) {
      await (0, _inferenceJobService.enqueueJob)('topic_gen', {
        ...payload,
        factStatement: statement
      });
    }
    return {
      topics: [],
      outcome: 'nothing-new'
    };
  }
  if (regenerate) return finishRegenerate(payload.factId, generated, ownTopics, declined, (0, _factService.topicSkillFor)(fact, payload.skillId), home, !background);
  // The home this answer was made with, so a later home change knows to regenerate it. Never on
  // Suggest more: it adds to topics made with the old home, and a new stamp would hide that.
  if (home !== undefined && generated.length > 0 && !append) await (0, _factService.stampTopicHome)(payload.factId, home);
  const topics = freshTopics(generated, topUp ? history.all : ownTopics, declined);
  // Counts only: a debug line is a breadcrumb in development builds and on anyone's console.
  _logger.default.debug('[topic-gen] generated', {
    factId: payload.factId,
    returned: generated.length,
    kept: topics.length
  });
  if (topics.length > 0) {
    await (0, _topicGenerationStatusService.completeTopicGeneration)(payload.factId, topics);
    if (topUp) await (0, _topicRegenerationService.markToppedUp)(payload.factId);
    _floatingChatStore.useFloatingChatStore.getState().notifyFactMutation();
    // The wait for a new fact's topics may have been given up; their articles are coming now.
    if (!background) (0, _firstRun.reopenFirstRun)();
    followWithFeedSync();
    return {
      topics,
      outcome: 'added'
    };
  }
  if (topUp) {
    await (0, _topicRegenerationService.markToppedUp)(payload.factId);
    return {
      topics: [],
      outcome: 'nothing-new'
    };
  }
  if (append) {
    await (0, _topicGenerationStatusService.settleEmptyTopicGeneration)(payload.factId, fact.statement, {
      onlyIfClockRunning: true
    });
    return {
      topics: [],
      outcome: 'nothing-new'
    };
  }
  if (hasAnyTopics) {
    await (0, _topicGenerationStatusService.markTopicGenerationSettled)([payload.factId]);
    return {
      topics: [],
      outcome: 'nothing-new'
    };
  }
  // No capture: an empty answer is a normal state now. The split still reads
  // from a breadcrumb: "the model said nothing" against "a filter ate everything".
  _logger.default.warn('[topic-gen] settled empty', {
    ...topicGenFailureContext(payload, fact),
    coreReturned: generated.length,
    veto: dropped.veto,
    filter: dropped.filter
  });
  await (0, _topicGenerationStatusService.settleEmptyTopicGeneration)(payload.factId, fact.statement, {
    background
  });
  if (!background) await (0, _factRemoval.resolveEmptyChatFact)(payload.factId, fact.statement);
  _floatingChatStore.useFloatingChatStore.getState().notifyFactMutation();
  return {
    topics: [],
    outcome: 'empty'
  };
}