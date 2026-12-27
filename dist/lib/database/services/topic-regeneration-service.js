"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.TOPIC_GENERATION_VERSION_KEY = exports.TOPIC_GENERATION_VERSION = exports.REGEN_MAX_ATTEMPTS = exports.FACT_TOPIC_GEN_VERSION = exports.FACT_TOPIC_GEN_ATTEMPTS = void 0;
exports.afterFactRegenerated = afterFactRegenerated;
exports.catchUpTopicRegeneration = catchUpTopicRegeneration;
exports.ensureTopicsRegenerated = ensureTopicsRegenerated;
exports.hasWaitingTopicRun = hasWaitingTopicRun;
exports.isTopUpAllowed = isTopUpAllowed;
exports.markToppedUp = markToppedUp;
exports.maybeFinishTopicRegeneration = maybeFinishTopicRegeneration;
exports.noteRegenerateFailure = noteRegenerateFailure;
exports.readTopicGenerationVersion = readTopicGenerationVersion;
exports.regenerateFactTopics = regenerateFactTopics;
exports.regenerateForHomeChange = regenerateForHomeChange;
exports.retireReplacedFactTopics = retireReplacedFactTopics;
exports.rewordFactWithTopics = rewordFactWithTopics;
var _aiAccessGate = require("../../subscription/ai-access-gate");
var _watermelondb = require("@nozbe/watermelondb");
var _index = _interopRequireDefault(require("../index"));
var _logger = _interopRequireDefault(require("../../logger"));
var _platform = require("../../platform");
var _actionNames = require("../../news-harness/persona-management/action-names");
var _InferenceQueue = require("../../inference/InferenceQueue");
var _meraProtocolStore = require("../../stores/mera-protocol-store");
var _graphqlTypes = require("../../generated/graphql-types");
var _inferenceJobService = require("./inference-job-service");
var _personaChangeLogService = require("./persona-change-log-service");
var _comboPassService = require("./combo-pass-service");
var _factService = require("./fact-service");
var _topicGenerationStatusService = require("./topic-generation-status-service");
var _settingService = require("./setting-service");
var _topicService = require("./topic-service");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// One-time regeneration of fact-made topics after the topic-generation algorithm changes.
//
// Bump TOPIC_GENERATION_VERSION in the release that changes how topics are made. Every device then
// regenerates its fact-made topics (provenance llm, combo, migration) once, after the update applies,
// on every fact where Mera manages topics (metadata topics_auto not false), a fact that holds no
// fact-made topic included. The reader's own topics (user, tracked, feedback) and declines are never
// touched, and a fact whose news is stopped is left alone.
//
// The feed never goes empty: a fact's old topics are retired only after that fact's new topics have
// landed, in the same write that stamps the fact. A failure or an empty answer keeps the old topics
// and the next launch retries only the facts still missing. Combo topics are rebuilt once, by the
// combo pass, after every fact is done.
//
// Turning "Mera manages topics" back on runs the same regeneration for one fact, then a combo pass.
// When it cannot be queued yet the fact is marked owed and a later launch's sweep queues it.

/** Bump when topic generation changes. A device with no row reads as 1. */
const TOPIC_GENERATION_VERSION = exports.TOPIC_GENERATION_VERSION = 5;
const TOPIC_GENERATION_VERSION_KEY = exports.TOPIC_GENERATION_VERSION_KEY = 'topic_generation_version';
/** Fact metadata key: the version that last regenerated this fact's topics. */
const FACT_TOPIC_GEN_VERSION = exports.FACT_TOPIC_GEN_VERSION = 'topic_gen_version';
/** FACT_TOPIC_GEN_VERSION value for a fact owed a one-fact regeneration that could not be queued yet. */
const FACT_OWED = 0;
/** Fact metadata key: failed regenerate runs so far. */
const FACT_TOPIC_GEN_ATTEMPTS = exports.FACT_TOPIC_GEN_ATTEMPTS = 'topic_gen_attempts';
/** Fact metadata key: the version for which a fact short of topics was already asked for more. */
const FACT_TOPIC_TOPUP_VERSION = 'topic_topup_version';
/** After this many failed runs a fact keeps its old topics and is stamped, so the rest can finish. */
const REGEN_MAX_ATTEMPTS = exports.REGEN_MAX_ATTEMPTS = 3;
/** The feed window: rows scored against a retired text age out within it. */
const FEED_WINDOW_MS = 48 * 60 * 60 * 1000;
const topicsCollection = _index.default.get('topics');
const factsCollection = _index.default.get('facts');
const storiesCollection = _index.default.get('tracked_stories');
const jobsCollection = _index.default.get('inference_jobs');
async function readTopicGenerationVersion() {
  const n = Number.parseInt((await (0, _settingService.getSetting)(TOPIC_GENERATION_VERSION_KEY)) ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}
const factGenVersion = f => Number(f.metadata?.[FACT_TOPIC_GEN_VERSION]);

/** May this fact be asked for more topics? Once per version, and never when it is owed a rebuild. */
function isTopUpAllowed(fact) {
  return (0, _factService.isFactTopicsAuto)(fact) && !(0, _factService.isNewsStopped)(fact) && factGenVersion(fact) !== FACT_OWED && Number(fact.metadata?.[FACT_TOPIC_TOPUP_VERSION]) !== TOPIC_GENERATION_VERSION;
}
async function markToppedUp(factId) {
  await (0, _factService.patchMetadata)(factId, {
    [FACT_TOPIC_TOPUP_VERSION]: TOPIC_GENERATION_VERSION
  });
}

/** Facts still waiting for this version's regeneration (a fact marked owed included). */
async function factsStillOwed() {
  return (await (0, _factService.getFacts)()).filter(f => (0, _factService.isFactTopicsAuto)(f) && !(0, _factService.isNewsStopped)(f) && factGenVersion(f) !== TOPIC_GENERATION_VERSION);
}

/** Facts marked owed a one-fact regeneration, once the version itself is done. */
async function factsMarkedOwed() {
  return (await (0, _factService.getFacts)()).filter(f => (0, _factService.isFactTopicsAuto)(f) && !(0, _factService.isNewsStopped)(f) && factGenVersion(f) === FACT_OWED);
}

/** Marks the fact owed, so a regeneration that cannot be queued now is queued by a later sweep. */
async function markFactOwed(factId) {
  await _index.default.write(async () => {
    let fact;
    try {
      fact = await factsCollection.find(factId);
    } catch {
      return;
    }
    await fact.update(f => {
      f.metadata = {
        ...(f.metadata ?? {}),
        [FACT_TOPIC_GEN_VERSION]: FACT_OWED
      };
    });
  });
}

/**
 * After a fact regenerated: retire its old llm and migration topics that the new answer did not
 * keep, and stamp the fact, in ONE write. Never retires a topic a tracked story points at, a
 * suppressed or staged row, or a negative-weight row. Combo rows are the combo pass's.
 */
async function retireReplacedFactTopics(factId, keepKeys) {
  const owned = await topicsCollection.query(_watermelondb.Q.where('fact_id', factId)).fetch();
  const candidates = owned.filter(t => (t.provenance === 'llm' || t.provenance === 'migration') && t.status === 'active' && !t.pendingDeleteAt && t.weight >= 0 && !keepKeys.has(t.normalizedText || (0, _topicService.normalizeTopicText)(t.text)));
  const pointedAt = candidates.length ? new Set((await storiesCollection.query(_watermelondb.Q.where('topic_id', _watermelondb.Q.oneOf(candidates.map(t => t.id)))).fetch()).map(s => s.topicId)) : new Set();
  const retire = candidates.filter(t => !pointedAt.has(t.id));
  const retiredIds = new Set(retire.map(t => t.id));
  const stillCarried = new Set(owned.filter(t => !retiredIds.has(t.id) && t.status === 'active').map(t => t.normalizedText || (0, _topicService.normalizeTopicText)(t.text)));
  const retiredKeys = new Set(retire.map(t => t.normalizedText || (0, _topicService.normalizeTopicText)(t.text)).filter(k => !stillCarried.has(k)));
  return _index.default.write(async () => {
    let fact;
    try {
      fact = await factsCollection.find(factId);
    } catch {
      return 0;
    }
    const now = new Date();
    const metadata = {
      ...(fact.metadata ?? {})
    };
    delete metadata[FACT_TOPIC_GEN_ATTEMPTS];
    // A fresh set may be short too, so it may be asked once more.
    delete metadata[FACT_TOPIC_TOPUP_VERSION];
    if (Array.isArray(metadata.topics)) {
      metadata.topics = metadata.topics.filter(t => !retiredKeys.has((0, _topicService.normalizeTopicText)(t)));
    }
    metadata[FACT_TOPIC_GEN_VERSION] = TOPIC_GENERATION_VERSION;
    await _index.default.batch([...retire.map(t => t.prepareUpdate(r => {
      r.status = 'retired';
      r.updatedAt = now;
    })), ...retire.map(t => (0, _personaChangeLogService.prepareAppend)({
      actionType: _actionNames.ACTION_NAMES.RETIRE_TOPIC,
      action: {
        targetId: t.id
      },
      source: 'llm',
      summary: 'Retired topic'
    })), fact.prepareUpdate(f => {
      f.metadata = metadata;
      f.updatedAt = now;
    })]);
    return retire.length;
  });
}

/**
 * A regenerate run that produced nothing usable. Counts the failure in the fact's metadata; at
 * REGEN_MAX_ATTEMPTS the fact is stamped with its old topics kept, so the version can still complete
 * and a fact the model never answers is not asked on every launch.
 */
async function noteRegenerateFailure(factId) {
  const stamped = await _index.default.write(async () => {
    let fact;
    try {
      fact = await factsCollection.find(factId);
    } catch {
      return false;
    }
    const metadata = {
      ...(fact.metadata ?? {})
    };
    const attempts = (Number(metadata[FACT_TOPIC_GEN_ATTEMPTS]) || 0) + 1;
    metadata[FACT_TOPIC_GEN_ATTEMPTS] = attempts;
    const giveUp = attempts >= REGEN_MAX_ATTEMPTS;
    if (giveUp) metadata[FACT_TOPIC_GEN_VERSION] = TOPIC_GENERATION_VERSION;
    await fact.update(f => {
      f.metadata = metadata;
    });
    return giveUp;
  });
  if (stamped) await maybeFinishTopicRegeneration();
}

/** Once no fact is owed: rebuild combo topics once, then stamp the setting. Never throws. */
async function maybeFinishTopicRegeneration() {
  try {
    if ((await readTopicGenerationVersion()) >= TOPIC_GENERATION_VERSION) return true;
    if ((await factsStillOwed()).length > 0) return false;
    // Retired texts leave fact.metadata.topics, so a prune would delete every row scored against them
    // before the new topics' rows arrive. Hold it until those rows age out of the feed window.
    await (0, _comboPassService.holdOrphanPrune)(FEED_WINDOW_MS);
    await (0, _comboPassService.markComboPending)();
    await (0, _settingService.setSetting)(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    // The pending flag survives a failure here: the recover task runs the pass later.
    await (0, _comboPassService.runPendingComboPass)().catch(err => _logger.default.warn('[topic-regen] combo pass failed', {
      error: String(err)
    }));
    return true;
  } catch (err) {
    _logger.default.warn('[topic-regen] finish failed', {
      error: String(err)
    });
    return false;
  }
}

/**
 * After a regenerate run landed. During a version sweep: finish the version once every fact is done.
 * Otherwise it was a one-fact regeneration, and its combinations are rebuilt the same way. Never throws.
 */
async function afterFactRegenerated() {
  if ((await readTopicGenerationVersion()) < TOPIC_GENERATION_VERSION) {
    await maybeFinishTopicRegeneration();
    return;
  }
  try {
    await (0, _comboPassService.markComboPending)();
    await (0, _comboPassService.runPendingComboPass)();
  } catch (err) {
    _logger.default.warn('[topic-regen] combo pass failed', {
      error: String(err)
    });
  }
}

/** One regenerate-mode topic_gen job, unless one is already waiting for the fact. A first-run job does not count: it retires nothing. */
async function queueRegenerate(fact) {
  const active = await jobsCollection.query(_watermelondb.Q.where('job_type', 'topic_gen'), _watermelondb.Q.where('status', _watermelondb.Q.oneOf(['pending', 'running']))).fetch();
  if (active.some(j => {
    const p = j.payload;
    return p.factId === fact.id && p.mode === 'regenerate';
  })) return false;
  return !!(await (0, _inferenceJobService.enqueueJob)('topic_gen', {
    factId: fact.id,
    factStatement: fact.statement,
    useCloud: true,
    mode: 'regenerate',
    background: true
  }));
}

/**
 * The version regeneration for one fact: queued when Mera manages its topics again. Cloud only and
 * with Mera AI access, like the sweep; a stopped fact is left alone. The fact is marked owed first, so
 * when no job can be queued now (no access, on-device mode) a later sweep queues it. Returns whether a
 * job was queued.
 */
async function regenerateFactTopics(factId) {
  try {
    const fact = (await (0, _factService.getFacts)()).find(f => f.id === factId);
    if (!fact || !(0, _factService.isFactTopicsAuto)(fact) || (0, _factService.isNewsStopped)(fact)) return false;
    await markFactOwed(factId);
    if (!(0, _aiAccessGate.meraAiAllowed)()) return false;
    if (_meraProtocolStore.useMeraProtocolStore.getState().processingMode !== _graphqlTypes.ProcessingMode.Cloud) return false;
    const queued = await queueRegenerate(fact);
    if (queued) _InferenceQueue.inferenceQueue.notify();
    return queued;
  } catch (err) {
    _logger.default.warn('[topic-regen] one fact failed', {
      error: String(err)
    });
    return false;
  }
}

/** A run for this fact that has not started: it will read the fact's words as they are then. */
async function hasWaitingTopicRun(factId) {
  const waiting = await jobsCollection.query(_watermelondb.Q.where('job_type', 'topic_gen'), _watermelondb.Q.where('status', 'pending')).fetch();
  return waiting.some(j => {
    const p = j.payload;
    return p.factId === factId && p.mode !== 'append';
  });
}

/**
 * Rewords a fact in place and has its topics made again for the new words, the old ones retired once those
 * land. A run still waiting covers it; otherwise the fact is marked owed in the SAME write as its words, so
 * an app closed before the job is queued makes them at the next launch.
 */
async function rewordFactWithTopics(fact, statement, patch) {
  const reworded = fact.statement !== statement;
  const covered = !reworded || (await hasWaitingTopicRun(fact.id));
  await (0, _factService.rewordFact)(fact.id, statement, covered ? patch : {
    ...patch,
    [FACT_TOPIC_GEN_VERSION]: FACT_OWED
  });
  if (covered || !(0, _factService.isFactTopicsAuto)(fact) || (0, _factService.isNewsStopped)(fact) || !(0, _aiAccessGate.meraAiAllowed)()) return;
  if (_meraProtocolStore.useMeraProtocolStore.getState().processingMode !== _graphqlTypes.ProcessingMode.Cloud) return;
  try {
    // Not `background`: the reader is waiting for these topics, and the old ones are about other words.
    await (0, _inferenceJobService.enqueueJob)('topic_gen', {
      factId: fact.id,
      factStatement: statement,
      useCloud: true,
      mode: 'regenerate'
    });
    await (0, _topicGenerationStatusService.beginTopicGeneration)([fact.id]);
    _InferenceQueue.inferenceQueue.notify();
  } catch (err) {
    _logger.default.warn('[topic-regen] reworded fact not queued', {
      factId: fact.id,
      error: String(err)
    });
  }
}
let sweep = null;

/**
 * Queue one regenerate-mode topic_gen job for every fact owing it. Runs from startClient after
 * hydration; skipped on a paired phone (the pod regenerates). A fresh install, which has no
 * fact-made topics, is only stamped. Once the version is done it queues only facts marked owed. Returns the number of jobs queued. Never throws.
 */
function ensureTopicsRegenerated() {
  if (sweep) return sweep;
  const run = (async () => {
    try {
      if ((0, _platform.platform)('lib/database/services/topic-regeneration-service').podCommand) return 0;
      // Left unstamped: the version finishes after Mera AI access begins.
      if (!(0, _aiAccessGate.meraAiAllowed)()) return 0;
      const versionDone = (await readTopicGenerationVersion()) >= TOPIC_GENERATION_VERSION;
      const owed = versionDone ? await factsMarkedOwed() : await factsStillOwed();
      if (owed.length === 0) {
        if (versionDone) return 0;
        // Nothing to rebuild (no facts, or the reader manages every one): stamp, no model call, no combo pass.
        await (0, _settingService.setSetting)(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
        return 0;
      }
      // Only cloud generation changed: on-device prompts are the same, so rebuilding would only churn.
      // The version stays unstamped, so a later switch to cloud regenerates.
      if (_meraProtocolStore.useMeraProtocolStore.getState().processingMode !== _graphqlTypes.ProcessingMode.Cloud) return 0;
      let queued = 0;
      for (const fact of owed) if (await queueRegenerate(fact)) queued++;
      if (queued > 0) _InferenceQueue.inferenceQueue.notify();
      _logger.default.info('[topic-regen] queued', {
        facts: owed.length,
        queued
      });
      return queued;
    } catch (err) {
      _logger.default.warn('[topic-regen] sweep failed', {
        error: String(err)
      });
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
let homeRun = null;
let homeAgain = false;

/** One run at a time: residence writes fire this unawaited and the queue does not dedupe, so a
 *  call during a run asks for one more run after it instead of racing it past `hasPendingJob`. */
function regenerateForHomeChange() {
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
async function catchUpTopicRegeneration() {
  await ensureTopicsRegenerated();
  await regenerateForHomeChange();
}
async function homeChangeOnce() {
  try {
    if ((0, _platform.platform)('lib/database/services/topic-regeneration-service').podCommand) return 0;
    if (!(0, _aiAccessGate.meraAiAllowed)()) return 0;
    if (_meraProtocolStore.useMeraProtocolStore.getState().processingMode !== _graphqlTypes.ProcessingMode.Cloud) return 0;
    const facts = await (0, _factService.getFacts)();
    let queued = 0;
    for (const fact of facts) {
      if (!(0, _factService.isFactTopicsAuto)(fact) || (0, _factService.isNewsStopped)(fact) || (0, _factService.isResidenceFact)(fact)) continue;
      const stamp = fact.metadata?.[_factService.FACT_TOPIC_HOME];
      if (!Array.isArray(stamp)) continue;
      if ((stamp[0] ?? '') === ((await (0, _factService.readHomeLine)(fact.id, facts)) ?? '')) continue;
      if (await (0, _inferenceJobService.hasPendingJob)('topic_gen', 'factId', fact.id)) continue;
      if (queued === 0) await (0, _comboPassService.holdOrphanPrune)(FEED_WINDOW_MS);
      if (await queueRegenerate(fact)) queued++;
    }
    if (queued > 0) {
      // One combo pass once the facts are done: the recover task runs a pending pass.
      await (0, _comboPassService.markComboPending)();
      _InferenceQueue.inferenceQueue.notify();
    }
    _logger.default.info('[topic-regen] home change', {
      queued
    });
    return queued;
  } catch (err) {
    _logger.default.warn('[topic-regen] home change failed', {
      error: String(err)
    });
    return 0;
  }
}