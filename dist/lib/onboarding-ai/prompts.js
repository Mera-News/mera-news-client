"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.STORY_KINDS = exports.ONBOARDING_SCHEMAS = exports.MAX_TODAY_TOPICS = exports.MAX_TODAY_HEADLINES = exports.MAX_PLACES = exports.MAX_LABEL_WORDS = exports.MAX_HINT_HEADLINES = exports.MAX_HINTS = exports.MAX_FOLLOW_OPTIONS = exports.MAX_FOLLOW_HEADLINES = exports.MAX_FACT_VERSIONS = exports.FACT_KINDS = void 0;
exports.buildOnboardingPrompt = buildOnboardingPrompt;
var _slots = require("../harnesses/slots.generated");
var _slots2 = require("../harnesses/slots");
var _template = require("../harnesses/template");
var _identity = require("../mera-harness/core/identity");
var _untrustedText = require("../news-harness/prompts/untrusted-text");
// The onboarding model prompts: one system slot per task and base, and the message each call sends.
// Cloud replies are JSON read from the text; on device the schema guides the built-in model.

/** The word cap on a follow suggestion's name, the same figure the follow card uses. */
const MAX_LABEL_WORDS = exports.MAX_LABEL_WORDS = 6;
const MAX_HINTS = exports.MAX_HINTS = 5;
/** Topics the follow hints task returns: the "big today" chips. */
const MAX_TODAY_TOPICS = exports.MAX_TODAY_TOPICS = 10;
const MAX_FOLLOW_OPTIONS = exports.MAX_FOLLOW_OPTIONS = 8;
/** Headlines the follow-complete call reads, and how much of each. The phone's model has 4,096 tokens for everything. */
const MAX_FOLLOW_HEADLINES = exports.MAX_FOLLOW_HEADLINES = {
  cloud: 600,
  device: 25
};
const FOLLOW_HEADLINE_CHARS = {
  cloud: 120,
  device: 100
};
const MAX_PLACES = exports.MAX_PLACES = 5;
const MAX_FACT_VERSIONS = exports.MAX_FACT_VERSIONS = 3;
/** Headlines given to the follow hints call, per list (the country's, then the world's). */
const MAX_HINT_HEADLINES = exports.MAX_HINT_HEADLINES = 12;

/** Headlines given to the follow-today call: the country's, then the world's. */
const MAX_TODAY_HEADLINES = exports.MAX_TODAY_HEADLINES = 20;

/** What a story in today's headlines is about; the last three are never offered as a follow. */
const STORY_KINDS = exports.STORY_KINDS = ['politics', 'money', 'plan', 'court', 'product', 'sport', 'nature', 'culture', 'other', 'crime', 'accident', 'weather'];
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
const TODAY_TOPICS = wrap('hints', list({
  type: 'object',
  properties: {
    text: str('One hint'),
    headline: {
      type: 'integer',
      description: 'The number of the headline it comes from, 0 for none'
    }
  },
  required: ['text', 'headline']
}, MAX_TODAY_TOPICS, `Up to ${MAX_TODAY_TOPICS} hints`));
const HINTS = wrap('hints', list(str('One hint'), MAX_HINTS, `Up to ${MAX_HINTS} hints`));
const NAME = {
  search: str('The story in English, 2 to 5 words'),
  text: str("The same name in the user's language")
};
const stories = (maxItems, description) => list({
  type: 'object',
  properties: NAME,
  required: ['search', 'text']
}, maxItems, description);
const picks = (maxItems, description) => list({
  type: 'object',
  properties: {
    headline: {
      type: 'integer',
      description: 'The number of the headline it comes from'
    },
    kind: {
      type: 'string',
      enum: [...STORY_KINDS]
    },
    news: {
      type: 'string',
      enum: ['days', 'weeks', 'months'],
      description: 'How long it will bring news'
    },
    ...NAME,
    person: {
      type: 'string',
      enum: ['none', 'public', 'private'],
      description: 'Whom the name holds: none, public for someone the whole country knows, private for anyone else'
    }
  },
  required: ['headline', 'kind', 'news', 'search', 'text', 'person']
}, maxItems, description);

/** The reply shape per task. The device model is held to it; the cloud reply is checked against it in code. */
const ONBOARDING_SCHEMAS = exports.ONBOARDING_SCHEMAS = {
  'follow-hints': TODAY_TOPICS,
  'follow-world': {
    type: 'object',
    properties: {
      wars: stories(3, 'Wars'),
      affairs: stories(3, 'Affairs'),
      disputes: stories(2, 'Disputes')
    },
    required: ['wars', 'affairs', 'disputes']
  },
  'follow-today': {
    type: 'object',
    properties: {
      national: picks(3, 'Stories the whole country talks about'),
      small: picks(5, 'Smaller, surprising stories')
    },
    required: ['national', 'small']
  },
  'follow-complete': wrap('options', list({
    type: 'object',
    properties: {
      headline: {
        type: 'integer',
        description: 'The number of a headline about it'
      },
      label: str(`The story name shown to the user, ${MAX_LABEL_WORDS} words or fewer`),
      search: str('The same name in English, 2 to 5 words')
    },
    required: ['headline', 'label', 'search']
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
    english: languageName === 'English',
    MAX_LABEL_WORDS,
    IDENTITY_LINE: _identity.IDENTITY_LINE
  };
  const id = `onboarding/${task}`;
  return (0, _template.render)(base === 'cloud' ? _slots.CLOUD_BASE_SLOTS[id] : _slots2.DEVICE_SLOTS[id], vars);
}
const line = (label, value, max = 120) => `${label}: ${(0, _untrustedText.asUntrusted)(value, max)}`;
function message(input, base, languageName) {
  // The world's stories are the same for every country, so no country or headline goes in: near one, the
  // model named only what the headlines held.
  if (input.task === 'follow-world') return `Today: ${input.today}`;
  const news = input.task === 'clean-fact' && input.newsOnly;
  const lines = [line(news ? 'News asked for from (not said to live there)' : 'Country', input.country, 80)];
  // Numbered through both lists, so a story's number says which headline and which list it came from.
  const numbered = (list, from, max = 160) => list.map((h, i) => `${from + i + 1}. ${(0, _untrustedText.asUntrusted)(h, max)}`);
  switch (input.task) {
    case 'follow-hints':
      {
        const country = input.headlines.slice(0, MAX_HINT_HEADLINES);
        lines.push('Headlines:', ...numbered(country, 0));
        if (input.world?.length) lines.push('World headlines:', ...numbered(input.world.slice(0, MAX_HINT_HEADLINES), country.length));
        // The system rule alone put the places last, side by side, and copied its example; a line near the end holds them.
        lines.push(line('Place hints, wherever the headlines are from, for', input.country, 80) + `: hint 3 a neighbourhood of one of its big cities, hint 6 a city, hint 9 a region or state, each followed by the word for news written in ${languageName}.`);
        // English headlines pulled their hints into English for a Hindi reader; the last line holds the language.
        lines.push(`Write every hint in ${languageName}, even for a story best known by an English name.`);
        break;
      }
    case 'follow-today':
      {
        const country = input.headlines.slice(0, MAX_TODAY_HEADLINES);
        lines.push(`Today: ${input.today}`, line('Headlines from', input.country, 80) + ':', ...numbered(country, 0));
        if (input.world?.length) lines.push('World headlines:', ...numbered(input.world.slice(0, MAX_HINT_HEADLINES), country.length));
        if (languageName !== 'English') lines.push(`Write every text in ${languageName}, even for a story best known by an English name.`);
        break;
      }
    case 'follow-complete':
      // The headlines first: they are the same at every pause, so a server can reuse its reading of them.
      lines.push('Headlines:', ...numbered(input.headlines.slice(0, MAX_FOLLOW_HEADLINES[base]), 0, FOLLOW_HEADLINE_CHARS[base]));
      if (input.picked.length > 0) lines.push(line('Already picked', input.picked.join('; '), 400));
      lines.push(line('Typed so far', input.typed));
      // English headlines pulled a whole answer's labels into English; the last line holds them.
      lines.push(`The headlines are in English; write every label in ${languageName}${languageName === 'English' ? '' : ', translated'}, even for a story best known by an English name. Every search stays in English.`);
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
      lines.push(line('Typed', input.typed, 200));
      break;
  }
  return lines.join('\n');
}

/** The system prompt, message and reply schema for one onboarding call. `languageName` is the reader's language in English. */
function buildOnboardingPrompt(input, base, languageName) {
  return {
    system: system(input.task, base, languageName),
    prompt: message(input, base, languageName),
    schema: ONBOARDING_SCHEMAS[input.task]
  };
}