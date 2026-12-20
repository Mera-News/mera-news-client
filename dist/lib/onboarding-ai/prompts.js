"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.ONBOARDING_SCHEMAS = exports.MAX_TODAY_TOPICS = exports.MAX_SEARCH_WORDS = exports.MAX_PLACES = exports.MAX_LABEL_WORDS = exports.MAX_HINT_HEADLINES = exports.MAX_HINTS = exports.MAX_FOLLOW_OPTIONS = exports.MAX_FACT_VERSIONS = exports.FACT_KINDS = void 0;
exports.buildOnboardingPrompt = buildOnboardingPrompt;
var _slots = require("../harnesses/slots.generated");
var _slots2 = require("../harnesses/slots");
var _template = require("../harnesses/template");
var _identity = require("../mera-harness/core/identity");
var _untrustedText = require("../news-harness/prompts/untrusted-text");
// The onboarding model prompts: one system slot per task and base, and the message each call sends.
// Cloud replies are JSON read from the text; on device the schema guides the built-in model.

/** Word caps on a follow suggestion, the same figures the follow card uses. */
const MAX_LABEL_WORDS = exports.MAX_LABEL_WORDS = 6;
const MAX_SEARCH_WORDS = exports.MAX_SEARCH_WORDS = 8;
const MAX_HINTS = exports.MAX_HINTS = 5;
/** Topics the follow hints task returns: the "big today" chips. */
const MAX_TODAY_TOPICS = exports.MAX_TODAY_TOPICS = 10;
const MAX_FOLLOW_OPTIONS = exports.MAX_FOLLOW_OPTIONS = 20;
const MAX_PLACES = exports.MAX_PLACES = 5;
const MAX_FACT_VERSIONS = exports.MAX_FACT_VERSIONS = 3;
/** Headlines given to the follow hints call, per list (the country's, then the world's). */
const MAX_HINT_HEADLINES = exports.MAX_HINT_HEADLINES = 12;
const FACT_KINDS = exports.FACT_KINDS = ['residence', 'origin', 'profession', 'family', 'interest', 'generic'];
const str = description => ({
  type: 'string',
  description
});
const list = (items, maxItems, description) => ({
  type: 'array',
  items,
  maxItems,
  description
});
const wrap = (key, value) => ({
  type: 'object',
  properties: {
    [key]: value
  },
  required: [key]
});
const TODAY_TOPICS = wrap('hints', list(str('One hint'), MAX_TODAY_TOPICS, `Up to ${MAX_TODAY_TOPICS} hints`));
const HINTS = wrap('hints', list(str('One hint'), MAX_HINTS, `Up to ${MAX_HINTS} hints`));

/** The reply shape per task. The device model is held to it; the cloud reply is checked against it in code. */
const ONBOARDING_SCHEMAS = exports.ONBOARDING_SCHEMAS = {
  'follow-hints': TODAY_TOPICS,
  'follow-complete': wrap('options', list({
    type: 'object',
    properties: {
      label: str(`The story name shown to the user, ${MAX_LABEL_WORDS} words or fewer`),
      search: str(`An English news search of ${MAX_SEARCH_WORDS} words or fewer`)
    },
    required: ['label', 'search']
  }, MAX_FOLLOW_OPTIONS, 'Most likely first')),
  'fact-hints': HINTS,
  places: wrap('places', list({
    type: 'object',
    properties: {
      name: str('The place in its usual local spelling'),
      kind: str('What kind of place it is and where'),
      city: str('The city or town it belongs to')
    },
    required: ['name', 'kind', 'city']
  }, MAX_PLACES, 'Most likely first')),
  'clean-fact': wrap('versions', list({
    type: 'object',
    properties: {
      display: str('The fact as the user would say it'),
      statement: str('The same fact in English'),
      kind: {
        type: 'string',
        enum: [...FACT_KINDS]
      }
    },
    required: ['display', 'statement', 'kind']
  }, MAX_FACT_VERSIONS, 'One unless the text reads more than one way'))
};
function system(task, base, languageName) {
  const vars = {
    languageName,
    MAX_LABEL_WORDS,
    MAX_SEARCH_WORDS,
    IDENTITY_LINE: _identity.IDENTITY_LINE
  };
  const id = `onboarding/${task}`;
  return (0, _template.render)(base === 'cloud' ? _slots.CLOUD_BASE_SLOTS[id] : _slots2.DEVICE_SLOTS[id], vars);
}
const line = (label, value, max = 120) => `${label}: ${(0, _untrustedText.asUntrusted)(value, max)}`;
function message(input, languageName) {
  const lines = [line('Country', input.country, 80)];
  switch (input.task) {
    case 'follow-hints':
      lines.push('Headlines:', ...input.headlines.slice(0, MAX_HINT_HEADLINES).map(h => `- ${(0, _untrustedText.asUntrusted)(h, 160)}`));
      if (input.world?.length) lines.push('World headlines:', ...input.world.slice(0, MAX_HINT_HEADLINES).map(h => `- ${(0, _untrustedText.asUntrusted)(h, 160)}`));
      // The system rule alone put the places last, side by side, and copied its example; a line near the end holds them.
      lines.push(line('Place hints, wherever the headlines are from, for', input.country, 80) + `: hint 3 a neighbourhood of one of its big cities, hint 6 a city, hint 9 a region or state, each followed by the word for news written in ${languageName}.`);
      // English headlines pulled their hints into English for a Hindi reader; the last line holds the language.
      lines.push(`Write every hint in ${languageName}, even for a story best known by an English name.`);
      break;
    case 'follow-complete':
      lines.push(`Today: ${input.today}`);
      if (input.picked.length > 0) lines.push(line('Already picked', input.picked.join('; '), 400));
      // A global topic got no home-country story, and a Hindi reader abroad got India's (the system's
      // "country first" rule did not hold it); a line near the end does. The language line stays last.
      lines.push(line('At least one story is the version in', input.country, 80) + `, naming that country in its label and its search.`);
      lines.push(line('Typed so far', input.typed));
      // Same lever as places: a topic the model knows in English pulled every label into English.
      lines.push(`Write every label in ${languageName}, even for a story best known by an English name; every search stays in English.`);
      break;
    case 'fact-hints':
      if (input.place) lines.push(line('Lives in', input.place));
      break;
    case 'places':
      lines.push(line('Typed', input.typed));
      // The system rule alone left kind in English beside Latin-script names; the last line holds it.
      lines.push(`Write every kind in ${languageName}.`);
      break;
    case 'clean-fact':
      if (input.place) lines.push(line('Lives in', input.place));
      lines.push(line('Typed after "I"', input.typed, 200));
      break;
  }
  return lines.join('\n');
}

/** The system prompt, message and reply schema for one onboarding call. `languageName` is the reader's language in English. */
function buildOnboardingPrompt(input, base, languageName) {
  return {
    system: system(input.task, base, languageName),
    prompt: message(input, languageName),
    schema: ONBOARDING_SCHEMAS[input.task]
  };
}