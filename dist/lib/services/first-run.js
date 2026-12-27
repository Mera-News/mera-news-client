"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.finishProcessingRun = finishProcessingRun;
exports.firstRunOpen = firstRunOpen;
exports.reopenFirstRun = reopenFirstRun;
var _factService = require("../database/services/fact-service");
var _inferenceJobService = require("../database/services/inference-job-service");
var _scoringPipelineStore = require("../database/services/scoring-pipeline-store");
var _logger = _interopRequireDefault(require("../logger"));
var _forYouStore = require("../stores/for-you-store");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// The first Feed run: until one has finished, the app shows its progress card on an empty Feed.
// A run that ends while more work for that Feed is on its way must not count as the finish.

/** True while no run has finished and the Feed holds no pick. */
function firstRunOpen() {
  const {
    lastProcessingRunFinishedAt,
    relevantArticleCount
  } = _forYouStore.useForYouStore.getState();
  return lastProcessingRunFinishedAt === null && relevantArticleCount === 0;
}

/** Work that ends the run itself, later: a live scoring run, or topics whose feed sync is still to come. */
async function moreIsComing(runStartedAt) {
  if (await (0, _scoringPipelineStore.getPipeline)()) return true;
  const [facts, live] = await Promise.all([(0, _factService.getFacts)(), (0, _inferenceJobService.getActiveTopicGenFactIds)()]);
  const now = Date.now();
  return facts.some(f => {
    const stampedAt = Date.parse(f.topicsUpdatedAt ?? '');
    if (stampedAt > now) return false; // the phone's clock was moved back
    // Capped: a busy gateway is retried without limit, and the phone's own model may never be ready.
    if (f.topicsStatus === 'pending') return live.has(f.id) && now - stampedAt < _factService.PENDING_TOPICS_STALE_MS;
    // Topics that landed after this run read its topic list: they start a sync of their own.
    return f.topicsStatus === 'done' && stampedAt > runStartedAt && !!f.metadata?.topics?.length;
  });
}

/**
 * A run ended: stamp it finished, unless it is a first run with more on its way.
 * `runStartedAt` is when the ending sync began, for the topics it could not have known.
 */
async function finishProcessingRun(runStartedAt = Infinity) {
  if (firstRunOpen()) {
    try {
      if (await moreIsComing(runStartedAt)) return;
    } catch (err) {
      // Stamp anyway: a card that ends early beats one that never ends.
      _logger.default.captureException(err, {
        tags: {
          service: 'first-run',
          method: 'finishProcessingRun'
        }
      });
    }
  }
  _forYouStore.useForYouStore.getState().markProcessingRunFinished();
}

/** A fact's topics are being written for a Feed with no pick: an earlier empty run no longer counts. */
function reopenFirstRun() {
  const {
    lastProcessingRunFinishedAt,
    relevantArticleCount,
    clearProcessingRunFinished
  } = _forYouStore.useForYouStore.getState();
  if (lastProcessingRunFinishedAt !== null && relevantArticleCount === 0) clearProcessingRunFinished();
}