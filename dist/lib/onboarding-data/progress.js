"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.ONBOARDING_STEP_SETTING_KEY = void 0;
exports.clearOnboardingStep = clearOnboardingStep;
exports.countryFactStatement = countryFactStatement;
exports.countsOf = countsOf;
exports.isCountryRow = isCountryRow;
exports.isCountryStepFact = isCountryStepFact;
exports.observeOnboardingCounts = observeOnboardingCounts;
exports.preferredSourceGroups = preferredSourceGroups;
exports.readOnboardingStep = readOnboardingStep;
exports.useOnboardingCounts = useOnboardingCounts;
exports.writeOnboardingStep = writeOnboardingStep;
var _i18nIsoCountries = _interopRequireDefault(require("i18n-iso-countries"));
var _react = require("react");
var _rxjs = require("rxjs");
var _factService = require("../database/services/fact-service");
var _locationService = require("../database/services/location-service");
var _publicationPreferenceService = require("../database/services/publication-preference-service");
var _publisherSourceNames = require("../database/services/publisher-source-names");
var _settingService = require("../database/services/setting-service");
var _homeStatement = require("../home-statement");
var _placeOrder = require("../algorithms/place-order");
var _factPlaces = require("../news-harness/persona-management/fact-places");
var _combinedFact = require("../mera-harness/core/combined-fact");
var _trackedStoryService = require("../database/services/tracked-story-service");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// Where the reader is in onboarding, and what they have saved so far.
//
// The step is ONE settings row, `onboarding_step`, written on entering each step and cleared at finish.
// It is not on the backup allowlist (settings back up by allowlist, so an unlisted key never travels).
// The row holds a plain string: the flow owns the step union and validates the row on read, so a row
// an older or newer build wrote reads as absent and the flow starts at the first unmet step.
//
// The counts are read from the tables the answers live in, never kept on the side: a resume, or a
// reader who was mid-way through the old wizard, sees exactly what is saved.

const ONBOARDING_STEP_SETTING_KEY = exports.ONBOARDING_STEP_SETTING_KEY = 'onboarding_step';
/** The stored step, or null when there is none or `isStep` rejects it. */
async function readOnboardingStep(isStep) {
  const raw = await (0, _settingService.getSetting)(ONBOARDING_STEP_SETTING_KEY);
  return raw !== null && isStep(raw) ? raw : null;
}
async function writeOnboardingStep(id) {
  await (0, _settingService.setSetting)(ONBOARDING_STEP_SETTING_KEY, id);
}
async function clearOnboardingStep() {
  await (0, _settingService.deleteSetting)(ONBOARDING_STEP_SETTING_KEY);
}

/** The country step's row: the news country asked for, or an older build's home country. */
function isCountryRow(l) {
  return (0, _placeOrder.isNewsRow)(l) || (0, _placeOrder.isOwnCountryRow)(l);
}
/** Named publications marked preferred, one group per publication. */
function preferredSourceGroups(prefs) {
  return (0, _publisherSourceNames.groupPrefRowsByPublication)(prefs.filter(p => p.scopeKind == null && p.weight > 0));
}

/** "Lives in the Netherlands" for NL, or null for a code with no country. */
function countryFactStatement(alpha2) {
  const alpha3 = _i18nIsoCountries.default.alpha2ToAlpha3(alpha2.toUpperCase());
  return alpha3 ? (0, _homeStatement.homeStatement)(alpha3) : null;
}

/** The country step's home fact for this country, which the fact pages and their news leave out. */
function isCountryStepFact(fact, country) {
  return !!country && fact.questionnaireAttribute === _combinedFact.CANONICAL_LOCATION_KEY && fact.statement === countryFactStatement(country);
}
function countsOf(facts, stories, locations, prefs) {
  // The reader's own country: the newest residence fact's, else their own row.
  const home = (0, _factPlaces.ownCountry)(facts, locations);
  return {
    // The country asked for news wins: it is what setup and the follow ideas are about.
    country: locations.find(_placeOrder.isNewsRow)?.countryCode ?? home,
    follows: stories.length,
    facts: facts.filter(f => !isCountryStepFact(f, home)).length,
    sources: preferredSourceGroups(prefs).length
  };
}
function observeOnboardingCounts() {
  return (0, _rxjs.combineLatest)([(0, _factService.observeFacts)(), (0, _trackedStoryService.observeActive)(), (0, _locationService.observeAll)(), (0, _publicationPreferenceService.observeActive)()]).pipe((0, _rxjs.map)(([facts, stories, locations, prefs]) => countsOf(facts, stories, locations, prefs)));
}

/** Live counts; null until the first read lands, so a screen never acts on a false zero. */
function useOnboardingCounts() {
  const [counts, setCounts] = (0, _react.useState)(null);
  (0, _react.useEffect)(() => {
    const sub = observeOnboardingCounts().subscribe({
      next: setCounts,
      error: () => setCounts(null)
    });
    return () => sub.unsubscribe();
  }, []);
  return counts;
}