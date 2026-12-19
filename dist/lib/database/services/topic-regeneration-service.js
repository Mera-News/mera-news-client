"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.TOPIC_GENERATION_VERSION_KEY = exports.TOPIC_GENERATION_VERSION = exports.REGEN_MAX_ATTEMPTS = exports.FACT_TOPIC_GEN_VERSION = exports.FACT_TOPIC_GEN_ATTEMPTS = void 0;
exports.ensureTopicsRegenerated = ensureTopicsRegenerated;
exports.maybeFinishTopicRegeneration = maybeFinishTopicRegeneration;
exports.noteRegenerateFailure = noteRegenerateFailure;
exports.readTopicGenerationVersion = readTopicGenerationVersion;
exports.retireReplacedFactTopics = retireReplacedFactTopics;
var _aiAccessGate = require("../../subscription/ai-access-gate");
var _watermelondb = require("@nozbe/watermelondb");
var _index = _interopRequireDefault(require("../index"));
var _logger = _interopRequireDefault(require("../../logger"));
var _platform = require("../../platform");
var _actionNames = require("../../news-harness/persona-management/action-names");
var _factHygiene = require("../../news-harness/persona-management/fact-hygiene");
var _InferenceQueue = require("../../inference/InferenceQueue");
var _meraProtocolStore = require("../../stores/mera-protocol-store");
var _graphqlTypes = require("../../generated/graphql-types");
var _inferenceJobService = require("./inference-job-service");
var _personaChangeLogService = require("./persona-change-log-service");
var _comboPassService = require("./combo-pass-service");
var _factService = require("./fact-service");
var _settingService = require("./setting-service");
var _topicService = require("./topic-service");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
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

/** Bump when topic generation changes. A device with no row reads as 1. */
const TOPIC_GENERATION_VERSION = exports.TOPIC_GENERATION_VERSION = 2;
const TOPIC_GENERATION_VERSION_KEY = exports.TOPIC_GENERATION_VERSION_KEY = 'topic_generation_version';
/** Fact metadata key: the version that last regenerated this fact's topics. */
const FACT_TOPIC_GEN_VERSION = exports.FACT_TOPIC_GEN_VERSION = 'topic_gen_version';
/** Fact metadata key: failed regenerate runs so far. */
const FACT_TOPIC_GEN_ATTEMPTS = exports.FACT_TOPIC_GEN_ATTEMPTS = 'topic_gen_attempts';
/** After this many failed runs a fact keeps its old topics and is stamped, so the rest can finish. */
const REGEN_MAX_ATTEMPTS = exports.REGEN_MAX_ATTEMPTS = 3;
/** The feed window: rows scored against a retired text age out within it. */
const FEED_WINDOW_MS = 48 * 60 * 60 * 1000;
const topicsCollection = _index.default.get('topics');
const factsCollection = _index.default.get('facts');
const storiesCollection = _index.default.get('tracked_stories');
async function readTopicGenerationVersion() {
  const n = Number.parseInt((await (0, _settingService.getSetting)(TOPIC_GENERATION_VERSION_KEY)) ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** Ids of facts that own at least one active fact-made topic. */
async function factIdsWithFactMadeTopics() {
  const rows = await topicsCollection.query(_watermelondb.Q.where('status', 'active'), _watermelondb.Q.where('provenance', _watermelondb.Q.oneOf([..._factHygiene.FACT_MADE_PROVENANCES])), _watermelondb.Q.where('pending_delete_at', null)).fetch();
  return new Set(rows.map(r => r.factId).filter(id => !!id));
}

/** Facts whose fact-made topics still wait for this version's regeneration. */
async function factsStillOwed() {
  const withTopics = await factIdsWithFactMadeTopics();
  const facts = (await (0, _factService.getFacts)()).filter(f => withTopics.has(f.id));
  return facts.filter(f => Number(f.metadata?.[FACT_TOPIC_GEN_VERSION]) !== TOPIC_GENERATION_VERSION);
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
let sweep = null;

/**
 * Queue one regenerate-mode topic_gen job for every fact owing it. Runs from startClient after
 * hydration; skipped on a paired phone (the pod regenerates). A fresh install, which has no
 * fact-made topics, is only stamped. Returns the number of jobs queued. Never throws.
 */
function ensureTopicsRegenerated() {
  if (sweep) return sweep;
  const run = (async () => {
    try {
      if ((0, _platform.platform)('lib/database/services/topic-regeneration-service').podCommand) return 0;
      // Left unstamped: the version finishes after Mera AI access begins.
      if (!(0, _aiAccessGate.meraAiAllowed)()) return 0;
      if ((await readTopicGenerationVersion()) >= TOPIC_GENERATION_VERSION) return 0;
      const owed = await factsStillOwed();
      if (owed.length === 0) {
        // Nothing to rebuild (a fresh install): stamp, no model call and no combo pass.
        await (0, _settingService.setSetting)(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
        return 0;
      }
      // Only cloud generation changed: on-device prompts are the same, so rebuilding would only churn.
      // The version stays unstamped, so a later switch to cloud regenerates.
      if (_meraProtocolStore.useMeraProtocolStore.getState().processingMode !== _graphqlTypes.ProcessingMode.Cloud) return 0;
      const useCloud = true;
      let queued = 0;
      for (const fact of owed) {
        if (await (0, _inferenceJobService.hasPendingJob)('topic_gen', 'factId', fact.id)) continue;
        await (0, _inferenceJobService.enqueueJob)('topic_gen', {
          factId: fact.id,
          factStatement: fact.statement,
          useCloud,
          mode: 'regenerate',
          background: true
        });
        queued++;
      }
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