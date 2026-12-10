"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.commitFactCard = commitFactCard;
exports.contradicts = contradicts;
exports.factCardPlan = factCardPlan;
exports.readReplaceTarget = readReplaceTarget;
var _factCommit = require("../../chat-tools/fact-commit");
var _factService = require("../../database/services/fact-service");
var _topicService = require("../../database/services/topic-service");
var _meraHarness = require("../../mera-harness");
// The fact choice card's decisions without its UI: what a tapped row would save, whether it replaces a
// fact, and the commit itself. A card host (the chat panel, onboarding, a web page) draws the card and
// calls these. Nothing is written until `commitFactCard`.

/** What a tap decided, for a host outside a chat message (onboarding). */

/** The fact a replace would destroy, as the card names it. */

/** One row's landing (onboarding): see `optionRoles` on the card. */

/**
 * Would keeping both facts leave the persona contradicting itself? Two home
 * facts do (two current homes); two facts under the very same attribute do.
 * The key PREFIX alone is too coarse here: "background: country of origin"
 * and "background: origin and current residence" share it and can both be
 * true, which is exactly the Keep both case.
 */
function contradicts(a, b) {
  if ((0, _meraHarness.isLocationKey)(a) && (0, _meraHarness.isLocationKey)(b)) return true;
  const norm = x => (x ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return norm(a) === norm(b);
}

/**
 * What a replacement would destroy, or null when the fact is already gone (nothing would be destroyed
 * and `commitFactChoices` degrades the replace to a plain add). Throws when the read fails: a card must
 * then keep its accept blocked rather than fall back to a plain add.
 */
async function readReplaceTarget(factId) {
  const [facts, topics] = await Promise.all([(0, _factService.getFacts)(), (0, _topicService.getByFact)(factId)]);
  const target = facts.find(f => f.id === factId);
  if (!target) return null;
  return {
    statement: target.statement,
    topicCount: topics.filter(t => t.status === 'active').length,
    attribute: target.questionnaireAttribute ?? null
  };
}
/**
 * The card's state for the selected row. `replaces` is null while the target is being read, and stays
 * null when the read failed.
 */
function factCardPlan(input) {
  const {
    role,
    hostAttribute,
    topicSkillId,
    replacesFactId,
    replaces
  } = input;
  const plainPicked = role !== undefined && !role.landing;
  const questionnaireAttribute = plainPicked ? null : hostAttribute;
  const skillId = role ? role.skillId : topicSkillId;
  // A HOME FACT IS ONLY REPLACED BY A HOME FACT, on every engine. Once the target is read and the rule
  // refuses, the card is an ordinary add.
  const replaceRefused = replaces !== null && !(0, _meraHarness.mayReplaceKey)(questionnaireAttribute, replaces.attribute);
  const isReplace = replacesFactId !== null && !replaceRefused && !plainPicked;
  // No accept until the card can say what disappears.
  const acceptBlocked = isReplace && replaces === null;
  // Both keys KNOWN and different: only then can both facts be true at once. It picks the wording.
  const canKeepBoth = isReplace && replaces !== null && (0, _meraHarness.attributeKey)(replaces.attribute) !== '' && (0, _meraHarness.attributeKey)(questionnaireAttribute) !== '' && !contradicts(replaces.attribute, questionnaireAttribute);
  // Keep both is always offered on a replace card, once the card can name the fact it would keep.
  const keepBothOffered = isReplace && replaces !== null;
  return {
    questionnaireAttribute,
    skillId,
    isReplace,
    acceptBlocked,
    canKeepBoth,
    keepBothOffered
  };
}

/**
 * Save the tapped reading. A replace is ONE transaction in fact-commit, never delete-then-add; Keep both
 * is a plain add that leaves the old fact and its topics. `conflicts` leaves out the fact Keep both kept,
 * since Keep both already answered that conflict.
 */
async function commitFactCard(input) {
  const {
    statement,
    questionnaireAttribute,
    replacesFactId,
    isReplace,
    skillId,
    mode,
    replaces
  } = input;
  const {
    savedFacts,
    conflicts
  } = await (0, _factCommit.commitFactChoices)([{
    statement,
    // Passed through so `resolveUserLocationFact` keeps recognising a residence fact.
    questionnaire: questionnaireAttribute ? {
      attribute: questionnaireAttribute
    } : undefined,
    ...(replacesFactId && isReplace && mode === 'replace-or-add' ? {
      replaces: replacesFactId
    } : {}),
    // The route the chat turn already chose, so topic generation runs this fact's own guideline.
    ...(skillId ? {
      skillId
    } : {})
  }]);
  const shown = mode === 'keep-both' && replacesFactId ? conflicts.filter(c => c.existingFactId !== replacesFactId) : conflicts;
  const factId = savedFacts[0]?.id ?? null;
  const resolution = mode === 'keep-both' ? {
    outcome: 'kept-both',
    factId,
    statement
  } : replacesFactId && isReplace && replaces ? {
    outcome: 'replaced',
    factId,
    statement,
    replaced: {
      statement: replaces.statement,
      attribute: replaces.attribute
    }
  } : {
    outcome: 'added',
    factId,
    statement
  };
  return {
    savedFacts,
    conflicts: shown,
    resolution
  };
}