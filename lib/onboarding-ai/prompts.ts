// The onboarding model prompts: one system slot per task and base, and the message each call sends.
// Cloud replies are JSON read from the text; on device the schema guides the built-in model.
import { CLOUD_BASE_SLOTS } from '../harnesses/slots.generated';
import { DEVICE_SLOTS } from '../harnesses/slots';
import { render } from '../harnesses/template';
import type { JsonSchema } from '../mera-protocol-toolkit/core/structured-json';
import { IDENTITY_LINE } from '../mera-harness/core/identity';
import { asUntrusted } from '../news-harness/prompts/untrusted-text';

export type OnboardingTask = 'follow-hints' | 'follow-complete' | 'fact-hints' | 'places' | 'clean-fact';
export type PromptBase = 'cloud' | 'device';

/** Word caps on a follow suggestion, the same figures the follow card uses. */
export const MAX_LABEL_WORDS = 6;
export const MAX_SEARCH_WORDS = 8;
export const MAX_HINTS = 5;
/** Topics the follow hints task returns: the "big today" chips. */
export const MAX_TODAY_TOPICS = 10;
export const MAX_FOLLOW_OPTIONS = 20;
export const MAX_PLACES = 5;
export const MAX_FACT_VERSIONS = 3;
/** Headlines given to the follow hints call, per list (the country's, then the world's). */
export const MAX_HINT_HEADLINES = 12;

export const FACT_KINDS = ['residence', 'origin', 'profession', 'family', 'interest', 'generic'] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export interface OnboardingPrompt {
  system: string;
  prompt: string;
  schema: JsonSchema;
}

export type OnboardingPromptInput =
  | { task: 'follow-hints'; country: string; headlines: readonly string[]; world?: readonly string[] }
  | { task: 'follow-complete'; country: string; typed: string; picked: readonly string[]; today: string }
  | { task: 'fact-hints'; country: string; place?: string | null }
  | { task: 'places'; country: string; typed: string }
  | { task: 'clean-fact'; country: string; typed: string; place?: string | null };

const str = (description: string): JsonSchema => ({ type: 'string', description });
const list = (items: JsonSchema, maxItems: number, description: string): JsonSchema => ({ type: 'array', items, maxItems, description });
const wrap = (key: string, value: JsonSchema): JsonSchema => ({ type: 'object', properties: { [key]: value }, required: [key] });

const TODAY_TOPICS = wrap('hints', list({
  type: 'object',
  properties: {
    text: str('One hint'),
    headline: { type: 'integer', description: 'The number of the headline it comes from, 0 for none' },
  },
  required: ['text', 'headline'],
}, MAX_TODAY_TOPICS, `Up to ${MAX_TODAY_TOPICS} hints`));
const HINTS = wrap('hints', list(str('One hint'), MAX_HINTS, `Up to ${MAX_HINTS} hints`));

/** The reply shape per task. The device model is held to it; the cloud reply is checked against it in code. */
export const ONBOARDING_SCHEMAS: Record<OnboardingTask, JsonSchema> = {
  'follow-hints': TODAY_TOPICS,
  'follow-complete': wrap('options', list({
    type: 'object',
    properties: {
      label: str(`The story name shown to the user, ${MAX_LABEL_WORDS} words or fewer`),
      search: str(`An English news search of ${MAX_SEARCH_WORDS} words or fewer`),
    },
    required: ['label', 'search'],
  }, MAX_FOLLOW_OPTIONS, 'Most likely first')),
  'fact-hints': HINTS,
  places: wrap('places', list({
    type: 'object',
    properties: {
      name: str('The place in its usual local spelling'),
      kind: str('What kind of place it is and where'),
      city: str('The city or town it belongs to'),
    },
    required: ['name', 'kind', 'city'],
  }, MAX_PLACES, 'Most likely first')),
  'clean-fact': wrap('versions', list({
    type: 'object',
    properties: {
      display: str('The fact as the user would say it'),
      statement: str('The same fact in English'),
      kind: { type: 'string', enum: [...FACT_KINDS] },
      same: { type: 'boolean', description: 'It says all the user typed and nothing else' },
    },
    required: ['display', 'statement', 'kind', 'same'],
  }, MAX_FACT_VERSIONS, 'One unless the text reads more than one way')),
};

function system(task: OnboardingTask, base: PromptBase, languageName: string): string {
  const vars = { languageName, MAX_LABEL_WORDS, MAX_SEARCH_WORDS, IDENTITY_LINE };
  const id = `onboarding/${task}` as const;
  return render(base === 'cloud' ? CLOUD_BASE_SLOTS[id] : DEVICE_SLOTS[id], vars);
}

const line = (label: string, value: string, max = 120) => `${label}: ${asUntrusted(value, max)}`;

function message(input: OnboardingPromptInput, languageName: string): string {
  const lines = [line('Country', input.country, 80)];
  switch (input.task) {
    case 'follow-hints': {
      const country = input.headlines.slice(0, MAX_HINT_HEADLINES);
      // Numbered through both lists, so a story's number says which headline and which list it came from.
      const numbered = (list: readonly string[], from: number) => list.map((h, i) => `${from + i + 1}. ${asUntrusted(h, 160)}`);
      lines.push('Headlines:', ...numbered(country, 0));
      if (input.world?.length) lines.push('World headlines:', ...numbered(input.world.slice(0, MAX_HINT_HEADLINES), country.length));
      // The system rule alone put the places last, side by side, and copied its example; a line near the end holds them.
      lines.push(line('Place hints, wherever the headlines are from, for', input.country, 80) + `: hint 3 a neighbourhood of one of its big cities, hint 6 a city, hint 9 a region or state, each followed by the word for news written in ${languageName}.`);
      // English headlines pulled their hints into English for a Hindi reader; the last line holds the language.
      lines.push(`Write every hint in ${languageName}, even for a story best known by an English name.`);
      break;
    }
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
export function buildOnboardingPrompt(input: OnboardingPromptInput, base: PromptBase, languageName: string): OnboardingPrompt {
  return { system: system(input.task, base, languageName), prompt: message(input, languageName), schema: ONBOARDING_SCHEMAS[input.task] };
}
