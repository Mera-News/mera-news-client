"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.RESTORE_ENDED_FACTS = exports.FACT_ENDS_AT = exports.FACTS_ENDED = exports.ENDED_UNDO_MS = void 0;
exports.expireEndedFacts = expireEndedFacts;
exports.factEndsAt = factEndsAt;
Object.defineProperty(exports, "isEndDate", {
  enumerable: true,
  get: function () {
    return _factRules.isEndDate;
  }
});
exports.restoreEndedFacts = restoreEndedFacts;
exports.setFactEndsAt = setFactEndsAt;
var _platform = require("../../platform");
var _logger = _interopRequireDefault(require("../../logger"));
var _factService = require("./fact-service");
var _factRules = require("../../news-harness/persona-management/fact-rules");
var _scoring = require("../../news-harness/article-pipeline/scoring");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// A fact that holds only for a while carries the day it ends (`metadata.ends_at`, YYYY-MM-DD). The day
// after, the fact and its topics go, and one inbox row says so with Undo for 7 days. Saved and followed
// articles are never pruned for it; Feed rows its topics alone brought go, as on any delete. No date means the fact is kept.

const FACT_ENDS_AT = exports.FACT_ENDS_AT = 'ends_at';
const FACTS_ENDED = exports.FACTS_ENDED = 'facts_ended';
const RESTORE_ENDED_FACTS = exports.RESTORE_ENDED_FACTS = 'restore-ended-facts';
const ENDED_UNDO_MS = exports.ENDED_UNDO_MS = 7 * 24 * 60 * 60 * 1000;
/** The fact's end day, or null when it is kept. */
function factEndsAt(fact) {
  const raw = fact.metadata?.[FACT_ENDS_AT];
  const value = Array.isArray(raw) ? raw[0] : null;
  return (0, _factRules.isEndDate)(value) ? value : null;
}

/** Sets or clears (null) the end day. */
async function setFactEndsAt(factId, endsAt) {
  if (endsAt !== null && !(0, _factRules.isEndDate)(endsAt)) throw new Error('ends_at must be YYYY-MM-DD');
  await (0, _factService.patchMetadata)(factId, {
    [FACT_ENDS_AT]: endsAt === null ? null : [endsAt]
  });
}
/**
 * Removes every fact whose end day has passed and leaves ONE inbox row naming them, with Undo for 7 days.
 * Skipped on a paired phone: the pod runs the same sweep. Returns how many facts went.
 */
async function expireEndedFacts(now = Date.now()) {
  if ((0, _platform.platform)('lib/database/services/fact-expiry').podCommand) return 0;
  const today = (0, _scoring.localDay)(now);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const {
    isFactOnScreen
  } = require("./topic-planning-service");
  // A fact on screen waits for the next sweep, like every other automatic removal.
  const ended = (await (0, _factService.getFacts)()).filter(f => {
    const end = factEndsAt(f);
    return end !== null && end < today && !isFactOnScreen(f.id);
  });
  if (ended.length === 0) return 0;
  const gone = [];
  for (const f of ended) {
    try {
      await (0, _factService.deleteFact)(f.id);
      const skill = f.metadata?.topic_skill;
      gone.push({
        statement: f.statement,
        attribute: f.questionnaireAttribute ?? null,
        skillId: Array.isArray(skill) && typeof skill[0] === 'string' ? skill[0] : null
      });
    } catch (err) {
      _logger.default.warn('[fact-expiry] delete failed', {
        factId: f.id,
        error: String(err)
      });
    }
  }
  if (gone.length === 0) return 0;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const {
    notify
  } = require("./notification-service");
  await notify({
    type: FACTS_ENDED,
    title: 'notifications.factsEndedTitle',
    body: 'notifications.factsEndedBody',
    context: {
      statements: gone.map(g => g.statement).join('; '),
      count: gone.length,
      facts: gone,
      undoUntil: now + ENDED_UNDO_MS
    },
    actions: [{
      id: RESTORE_ENDED_FACTS,
      labelKey: 'notifications.factsEndedUndo'
    }],
    source: 'fact-expiry'
  });
  _logger.default.info('[fact-expiry] ended facts removed', {
    count: gone.length
  });
  return gone.length;
}

/** Undo: the facts come back with no end day, and their topics are made again. False after 7 days. */
async function restoreEndedFacts(context, now = Date.now()) {
  if (typeof context.undoUntil !== 'number' || now > context.undoUntil) return false;
  const facts = (Array.isArray(context.facts) ? context.facts : []).filter(f => !!f && typeof f.statement === 'string' && f.statement.trim() !== '');
  if (facts.length === 0) return false;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const {
    commitFactChoices
  } = require("../../chat-tools/fact-commit");
  await commitFactChoices(facts.map(f => ({
    statement: f.statement,
    ...(f.attribute ? {
      questionnaire: {
        attribute: f.attribute
      }
    } : {}),
    ...(f.skillId ? {
      skillId: f.skillId
    } : {})
  })));
  return true;
}