"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.confirmOnboardingFact = confirmOnboardingFact;
exports.factChoiceFor = factChoiceFor;
exports.followOnboardingStory = followOnboardingStory;
exports.followedStoryId = followedStoryId;
exports.pickOnboardingFollow = pickOnboardingFollow;
exports.saveCountryFact = saveCountryFact;
exports.saveOnboardingCountry = saveOnboardingCountry;
exports.saveOnboardingFact = saveOnboardingFact;
exports.takeBackOnboardingFact = takeBackOnboardingFact;
exports.unfollowOnboardingStory = unfollowOnboardingStory;
var _rxjs = require("rxjs");
var _factCommit = require("../chat-tools/fact-commit");
var _locationPersonaActions = require("../database/services/location-persona-actions");
var _factService = require("../database/services/fact-service");
var _locationService = require("../database/services/location-service");
var _logger = _interopRequireDefault(require("../logger"));
var _combinedFact = require("../mera-harness/core/combined-fact");
var _factSubject = require("../mera-harness/core/fact-subject");
var _factNormalise = require("../mera-harness/core/fact-normalise");
var _topicService = require("../database/services/topic-service");
var _trackedStoryService = require("../database/services/tracked-story-service");
var _followStory = require("../news-harness/follow-story");
var _appLanguageStore = require("../stores/app-language-store");
var _trackActions = require("../tracking/track-actions");
var _background = require("./background");
var _placeOrder = require("../algorithms/place-order");
var _progress = require("./progress");
var _slots = require("./slots");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// Every onboarding answer is written through the app's existing writers, the moment it is given:
//   country -> a `locations` home row with no city, and the keyed home fact "Lives in <country>" (the one the
//              home chip writes), so a home typed later is offered as its replacement. A home already
//              on file gets no country fact; the fact pages do not count it (progress.ts).
//   follow  -> a tracked topic plus a `tracked_stories` row (`trackStoryWithProposal`)
//   fact    -> `commitFactChoices`, which also starts topic generation
// Sources and notification hours are written by their own screens (publication preferences,
// `pending-notification-hours.ts`); this module only reads the sources back.

// Deep import as useHomeCountryChip does: the barrel does not export the loop's home rules.

/**
 * The country the reader wants news from, alpha-2: a location row only, never a home. A change removes
 * the earlier news row. An older build's home row is never removed or rewritten: for the same country
 * it stands for the answer, so no news row is added beside it.
 */
async function saveOnboardingCountry(alpha2) {
  const code = alpha2.trim().toUpperCase();
  const rows = (await (0, _locationService.getAll)()).filter(_progress.isCountryRow);
  const here = rows.filter(row => row.countryCode.toUpperCase() === code);
  for (const row of rows.filter(_placeOrder.isNewsRow)) {
    if (here.includes(row)) continue;
    await (0, _locationPersonaActions.deleteUserLocation)(row);
    // A corrected answer is not a removed place: facts may still bring that country back.
    await (0, _locationService.setPlaceRemoved)(row.countryCode, null, false);
  }
  // `addUserLocation` merges by country, so beside a home row it would turn the home into news.
  if (here.length === 0) await (0, _locationPersonaActions.addUserLocation)({
    countryCode: code,
    role: _placeOrder.NEWS_ROLE
  });
  // A place alone drives a sync: the country's headlines start downloading and being read now.
  (0, _background.kickOnboardingFeedSync)();
}

/** A relative named before the residence verb: "My son lives in Amsterdam" is not the reader's home. */
const RESIDENCE_VERB = /\b(?:live|lives|living|reside|resides|moved|based)\b/i;
function namesSomeoneElse(typed) {
  const verb = RESIDENCE_VERB.exec(typed);
  return (0, _factSubject.isRelationalStatement)(verb ? typed.slice(0, verb.index) : typed);
}

/**
 * How a reading lands on the fact page's card, by the chat loop's own rules: a home statement carries the
 * home key and replaces the reader's current home (the country step's fact, or one typed earlier).
 * The model may drop the relative from someone else's home ("Lives in Amsterdam" for "My son lives in
 * Amsterdam"), so the typed words and the reading's kind can each veto a home.
 */
function factChoiceFor(statement, facts, reading) {
  const entry = (0, _factNormalise.withExactKey)({
    statement,
    questionnaire_attribute: ''
  });
  // Only a reading Mera filed as a home or an origin can be one: a trip came back as "Lives in Lisbon on holiday".
  const notAHome = !!reading.skillId && reading.skillId !== 'topics/residence' && reading.skillId !== 'topics/origin';
  if (!(0, _factNormalise.isHomeEntry)(entry) || notAHome || namesSomeoneElse(reading.typed)) {
    return {
      attribute: null,
      replacesFactId: null
    };
  }
  const home = (0, _factNormalise.currentHomeFact)(facts.map(f => ({
    id: f.id,
    statement: f.statement,
    attribute: f.attribute ?? undefined
  })), statement);
  return {
    attribute: _combinedFact.CANONICAL_LOCATION_KEY,
    replacesFactId: home?.id ?? null
  };
}

/**
 * The home fact for a country: added when no home is on file, replaced when it was the earlier country's.
 * With no `alpha2` it reads an older build's home row, and does nothing without one: a news country is
 * not a home.
 */
async function saveCountryFact(alpha2, previousCode = null) {
  const code = (alpha2 ?? (await (0, _locationService.getAll)()).find(_placeOrder.isOwnCountryRow)?.countryCode ?? '').trim().toUpperCase();
  if (!code) return;
  const statement = (0, _progress.countryFactStatement)(code);
  if (!statement) return;
  const home = (await (0, _factService.getFacts)()).find(f => f.questionnaireAttribute === _combinedFact.CANONICAL_LOCATION_KEY);
  if (home?.statement === statement) return;
  // A home the reader gave themselves stays; only the earlier country's own fact is replaced.
  if (home && (!previousCode || home.statement !== (0, _progress.countryFactStatement)(previousCode))) return;
  await (0, _factCommit.commitFactChoices)([{
    statement,
    questionnaire: {
      attribute: _combinedFact.CANONICAL_LOCATION_KEY
    },
    skillId: 'topics/residence',
    ...(home ? {
      replaces: home.id
    } : {})
  }]);
}

/** The active followed story for this search text, if any. Free-text follows have no article to dedupe on. */
async function findFollowed(searchText) {
  const key = (0, _topicService.normalizeTopicText)(searchText);
  const stories = await (0, _rxjs.firstValueFrom)((0, _trackedStoryService.observeActive)());
  return stories.find(s => s.topicText != null && (0, _topicService.normalizeTopicText)(s.topicText) === key) ?? null;
}

/** Follow a story from text. A second tap on the same text answers 'already'. */
async function followOnboardingStory(scope) {
  if (await findFollowed(scope.searchText)) return 'already';
  // trackStoryWithProposal starts the follow's feed sync itself. The label is written in the
  // app language (the follow prompt asks for it), so an English one needs no conversion.
  const labelLanguage = _appLanguageStore.useAppLanguageStore.getState().appLanguage;
  return (0, _trackActions.trackStoryWithProposal)((0, _followStory.makeFollowStorySubject)(), {
    ...scope,
    labelLanguage
  });
}

/** The id of the active followed story for this search text, if any (a page records which it holds). */
async function followedStoryId(searchText) {
  return (await findFollowed(searchText))?.id ?? null;
}

/** Undo a follow when its chip is removed: the story row goes and its topic is retired. */
async function unfollowOnboardingStory(searchText) {
  const story = await findFollowed(searchText);
  return story ? (0, _trackActions.deleteTrackedStoryById)(story.id) : true;
}

/**
 * Save one fact directly: the fact page's card commits a typed fact itself, so this puts back a home the
 * card replaced when the reader goes back. `commitFactChoices` starts the fact's topic generation.
 */
async function saveOnboardingFact(statement, opts = {}) {
  const choice = {
    statement
  };
  if (opts.skillId) choice.skillId = opts.skillId;
  if (opts.attribute) choice.questionnaire = {
    attribute: opts.attribute
  };
  const {
    savedFacts
  } = await (0, _factCommit.commitFactChoices)([choice]);
  const saved = savedFacts[0];
  if (!saved) throw new Error('fact not saved');
  return {
    factId: saved.id
  };
}
const norm = s => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * A follow page's pick: follow the story, record it as the page's slot, then remove the story the page held
 * before when the reader picked another (a re-pick keeps it). Throws when the follow was not saved.
 */
async function pickOnboardingFollow(slot, choice, previous) {
  const result = await followOnboardingStory({
    label: choice.label,
    searchText: choice.search
  });
  if (result === 'skipped') throw new Error('follow skipped');
  const id = await followedStoryId(choice.search);
  if (id) await (0, _slots.writeSlot)(slot, id);
  // An edited later visit: the old story goes now that its replacement exists.
  if (previous && norm(previous.search ?? previous.label) !== norm(choice.search)) {
    await unfollowOnboardingStory(previous.search ?? previous.label).catch(error => _logger.default.warn('[onboarding] replaced follow not removed', {
      error: String(error)
    }));
  }
}

/** Delete a fact a fact page saved, and put back the home it replaced. Never throws. */
async function takeBackOnboardingFact(id, home) {
  try {
    await (0, _factService.deleteFact)(id);
    if (home) await saveOnboardingFact(home.statement, {
      attribute: home.attribute,
      skillId: 'topics/residence'
    });
  } catch (error) {
    _logger.default.warn('[onboarding] fact not undone', {
      error: String(error)
    });
  }
}

/** A fact page's confirmed fact: record it as the page's slot, then remove the fact the page held before. */
async function confirmOnboardingFact(slot, factId, previousId) {
  await (0, _slots.writeSlot)(slot, factId);
  // An edited later visit: the old fact goes now that its replacement is confirmed.
  if (previousId && previousId !== factId) {
    await Promise.resolve((0, _factService.deleteFact)(previousId)).catch(error => _logger.default.warn('[onboarding] replaced fact not removed', {
      error: String(error)
    }));
  }
}