"use strict";

var _articleSuggestionLifecycle = require("../../database/services/article-suggestion-lifecycle");
var _topicSignalService = require("../../database/services/topic-signal-service");
var _storyImpressionService = require("../../database/services/story-impression-service");
var _notificationService = require("../../database/services/notification-service");
var _factCheckRecordService = require("../../database/services/fact-check-record-service");
var _savedArticleSuggestionService = require("../../database/services/saved-article-suggestion-service");
var _SuggestionSyncService = require("../../services/SuggestionSyncService");
var _trackActions = require("../../tracking/track-actions");
var _AppScheduler = require("../AppScheduler");
var _backgroundIdle = require("../background-idle");
var _schedulerPersistence = require("../scheduler-persistence");
var _factExpiry = require("../../database/services/fact-expiry");
const SUGGESTION_TTL_MS = 48 * 60 * 60 * 1000;
const IMPRESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NOTIFICATION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
// Fact checks with an EMPTY checkedBy (nobody has published on the claim
// yet) are pruned 7 days after request — matching the server's re-check
// window, past which nobody is verifying that "nobody published" is still
// true. See `deleteExpiredFactChecks` in fact-check-record-service.ts for the
// full reasoning and why this is not a plain age sweep.
const FACT_CHECK_UNATTRIBUTED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// And an outer cap that applies to EVERY fact check, attributed or not, set to
// the server's own retention so the device never holds a verdict the server has
// already forgotten. Attributed rows were previously kept forever, which quietly
// assumed a published rating never changes — fact-checkers do revise and retract,
// and a stale verdict still carries the organisation's name.
const FACT_CHECK_MAX_TTL_MS = 90 * 24 * 60 * 60 * 1000;
_AppScheduler.AppScheduler.register({
  name: 'data-cleanup',
  displayName: 'Data Cleanup',
  frequency: 24 * 60 * 60 * 1000,
  triggers: [],
  // db-ready + idle: a low-priority sweep that defers to the feed sync /
  // inference queue and re-checks on the next tick when the app is busy.
  conditions: [{
    type: 'db-ready'
  }, {
    type: 'custom',
    check: _backgroundIdle.backgroundWorkIsIdle
  }],
  timeout: 30_000,
  maxAttempts: 2,
  exclusive: true,
  handler: async (_input, ctx) => {
    await (0, _schedulerPersistence.pruneOldJobs)();

    // A fact past its end day goes with its topics; one inbox row offers Undo.
    const endedCount = await (0, _factExpiry.expireEndedFacts)();
    if (endedCount > 0) ctx.log(`removed ${endedCount} facts past their end day`);

    // Before the sweep deletes them: rows that reached the Feed mark their topics as live.
    await (0, _topicSignalService.stampTopicSignalsFromFeed)();
    const deletedCount = await (0, _articleSuggestionLifecycle.deleteOldSuggestions)(Date.now() - SUGGESTION_TTL_MS);
    if (deletedCount > 0) {
      ctx.log(`pruned ${deletedCount} suggestions (unread High and Emergency rows are kept up to 7 days)`);
      await (0, _SuggestionSyncService.refreshSuggestionsInStoreUnsafe)();
    }
    const impressionCount = await (0, _storyImpressionService.deleteOlderThan)(Date.now() - IMPRESSION_TTL_MS);
    if (impressionCount > 0) {
      ctx.log(`pruned ${impressionCount} story impressions older than 30d`);
    }
    const notificationCount = await (0, _notificationService.deleteOlderThan)(Date.now() - NOTIFICATION_TTL_MS);
    if (notificationCount > 0) {
      ctx.log(`pruned ${notificationCount} notifications older than 90d`);
    }
    // shortcut: the retired email-to-phone offer's inbox row (its copy and action are gone);
    // delete this line once every such row is past the 90-day TTL above (from 2027-01-31).
    await (0, _notificationService.deleteByTypes)(['move_to_phone']);
    const factCheckCount = await (0, _factCheckRecordService.deleteExpiredFactChecks)(Date.now() - FACT_CHECK_UNATTRIBUTED_TTL_MS, Date.now() - FACT_CHECK_MAX_TTL_MS);
    if (factCheckCount > 0) {
      ctx.log(`pruned ${factCheckCount} fact checks (unattributed >7d, any >90d)`);
    }

    // Followed stories drop the articles past their keep window, before the sweep below.
    const keepCount = await (0, _trackActions.pruneAllStoriesByKeep)();
    if (keepCount > 0) {
      ctx.log(`dropped ${keepCount} followed-story articles past their keep window`);
    }

    // After the fact-check sweep: drop retention snapshots in
    // saved_article_suggestions that NO reason still holds — neither a
    // fact_checks row nor an active followed story's member snapshots. This is
    // the ONLY sweep those rows get; it also catches rows orphaned by a backup
    // restore, since the saved table is backed up and fact_checks and tracked
    // stories are not necessarily in step with it.
    const retentionCount = await (0, _savedArticleSuggestionService.deleteOrphanedRetention)();
    if (retentionCount > 0) {
      ctx.log(`released ${retentionCount} unreferenced retained article snapshots`);
    }
  }
});