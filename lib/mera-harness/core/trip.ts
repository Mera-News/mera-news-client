// mera-harness/core — a trip, its dates, and the departure from home. PURE.
//
// A trip is saved with its time words, so the feed can stop treating the place
// as the reader's once it has ended. When a home is on file the trip is saved
// as its departure instead ("Travelling from London to Amsterdam, next week"):
// ONE fact naming both ends, so the topics cover getting there and the place.

import type { AgentPersonaFact } from './core';
import { ENDS_BEFORE, writtenDates } from '../../algorithms/written-dates';
import { isHomeFact } from './fact-normalise';

export const TRAVEL_KEY = 'planned_travel: upcoming trips';

export type TravelMode = 'flight' | 'train' | 'car';

const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\b';
const SPAN = '(?:week(?:end)?|month|year|spring|summer|autumn|fall|winter|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b';
// shortcut: English time words only (statements are written in English); a trip in other words is asked when.
const TRIP_WHEN = new RegExp(
  `\\b(?:(?:next|this|coming)\\s+${SPAN}|tomorrow|tonight`
    + `|(?:in|on|from|during|over|until)\\s+(?:early\\s+|mid\\s+|late\\s+)?(?:${MONTH}|${SPAN}|christmas|easter|\\d)`
    + `|\\d{1,2}(?:st|nd|rd|th)?(?:\\s*(?:to|-)\\s*\\d{1,2}(?:st|nd|rd|th)?)?\\s+${MONTH}|${MONTH})(?:[^,;().!?]|[.!?](?!\s))*`,
  'i',
);
/** "back on 10 January": when the trip ends, never when it starts. */
const RETURN_PHRASE = /\b(?:back|returning|coming\s+back|flying\s+back|home\s+again)\b[^,;()]*/gi;
/** Where the how starts inside a time phrase: "next week by train". */
const MODE_TAIL = /\s*\b(?:by|on\s+(?:a|the))\s+(?:train|rail|plane|air|car|bus|coach|ferry|boat)\b.*$|\s*\b(?:fly(?:ing)?|driv(?:e|ing)|taking\s+the\s+train)\b.*$/i;
const PAST = /\b(?:back\s+from\s+(?!there\b)\w+|took|flew|visited|travell?ed|went|was|were|been|ago|returned|got\s+back|last\s+(?:week(?:end)?|month|year|spring|summer|autumn|fall|winter))\b/i;
/** The stay is happening now: "I'm on holiday in Lisbon", "currently in Rome". */
const NOW = /\b(?:(?:i['’]m|i\s+am|we['’]re|we\s+are)\s+(?:currently\s+)?(?:on\s+(?:holidays?|vacation)|in|at|here)|currently|right\s+now|at\s+the\s+moment)\b/i;
// shortcut: English words only; an answer in another language reads as ignored and the plain departure is offered.
const MODE_WORDS: [TravelMode, RegExp][] = [
  ['flight', /\b(?:fly|flying|flights?|plane|by\s+air|airport)\b/i],
  ['train', /\b(?:trains?|rail|eurostar)\b/i],
  ['car', /\b(?:drive|driving|cars?|road\s+trip)\b/i],
];
const UNSURE = /\b(?:not\s+sure|no\s+idea|don['’]?t\s+know|dunno|not\s+decided|undecided|haven['’]?t\s+decided|not\s+yet|unsure|maybe)\b/i;
/** Words an answer may carry beside its time or mode and still be only an answer. */
const FILLER = /\b(?:i['’]m|i\s+am|im|i|we['’]re|we\s+are|we|it['’]s|it\s+is|probably|likely|about|around|going|travel\w*|leaving|by|the|a|on|and|just|well|so|ok|okay|yes|yeah|please|thanks|thank\s+you|there|taking|take)\b/gi;
const DEPARTURE = /^(?:travel\w*|flying|driving|taking\s+the\s+train)\s+from\b/i;

/** Capitalised words that are times, never places: "from Friday to Sunday", "over Christmas to New Year". */
const TIME_NAME = new RegExp(`^(?:${MONTH}|${SPAN}|(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\\b|christmas|xmas|easter|new\\s+year|boxing\\s+day|thanksgiving|ramadan|eid|diwali|hanukkah)`, 'i');

/** A time phrase stops where a place starts: "in March to Lisbon" gives "in March". */
function cutAtPlace(phrase: string): string {
  for (const m of phrase.matchAll(/\s+(?:to|in)\s+(?=(\S))/gi)) {
    const rest = phrase.slice(m.index + m[0].length);
    if (/^\p{Lu}/u.test(m[1]) && !TIME_NAME.test(rest)) return phrase.slice(0, m.index);
  }
  return phrase;
}

/** The trip's own time words ("next week", "3 to 5 May"), without how they travel. */
export function whenOf(text: string): string | null {
  const hit = TRIP_WHEN.exec((text ?? '').replace(RETURN_PHRASE, ' '))?.[0];
  const when = hit && cutAtPlace(hit).replace(MODE_TAIL, '').replace(/[.!?\s]+$/, '').trim();
  return when ? when : null;
}

export function travelModeOf(text: string): TravelMode | null {
  return MODE_WORDS.find(([, re]) => re.test(text ?? ''))?.[0] ?? null;
}

/** The trip is over or under way, so there is no "when" to ask. */
export function isTripUnderWayOrPast(text: string): boolean {
  return PAST.test(text ?? '') || NOW.test(text ?? '');
}

/** The reader, and only words that leave the plan theirs: "I write about flying to Rome" is not one. */
const ME = "\\b(?:i|we)(?:['\u2019]?(?:m|re|ll|ve))?\\s+(?:(?:am|are|will|be|also|both|all|now|soon|finally|definitely|actually|planning|on|to|going)\\s+){0,4}?";
const TRIP_NOUN = '(?:trips?|flights?|holidays?|vacation|journey)';
/** The reader's own trip in words that can only mean one: "I'm flying to Rome", "Our trip to Oslo". */
const NAMES_TRAVEL = new RegExp(
  `${ME}(?:travel|travell?ing|fly|flying|taking\\s+the\\s+train)\\b`
    + `|${ME}(?:have\\s+)?(?:book\\w*|have|got|plan(?:ned|ning)?|taking|making|going\\s+on)\\s+(?:\\w+\\s+){0,2}${TRIP_NOUN}\\s+(?:to|in)\\b`
    + `|\\b(?:my|our)\\s+(?:\\w+\\s+)?${TRIP_NOUN}\\b`
    + '|^(?:(?:a|an|and|also)\\s+)*(?:(?:\\w+\\s+)?trip\\s+to|(?:travell?ing|flying)\\s+to)\\b',
  'i',
);
/** "I'm going to Rome": the same words start "I'm going to vote", so what follows must be a name, and a real place. */
const GOES_TO = new RegExp(
  `(?:${ME}|^(?:(?:and|also)\\s+)?)(?:(?:going|go|heading|head|off|driving|drive)\\s+(?:(?!to\\b)[\\w'\u2019]+\\s+){0,4}to|visit(?:ing)?(?:\\s+(?:my|our|some|the|an?)\\s+[\\w'\u2019]+(?:\\s+and\\s+\\w+)?\\s+in)?)\\s+(?=(\\S))`,
  'i',
);
/** A wish, a maybe, a condition, a habit or a dropped plan: not a plan. */
const NOT_A_PLAN = /\b(?:maybe|perhaps|might|could|if|would|some\s?day|one\s+day|hop(?:e|ing)|want|wish|dream\w*|thinking|considering|usually|often|always|sometimes|regularly|every|each|weekly|monthly|love[ds]?|enjoy\w*|miss\w*|not|never|used\s+to|last\s+(?:trip|flight|holiday|vacation)|(?:i|we)\s+may|cancel\w*|no\s+longer|call(?:ed|ing)?\s+(?:\w+\s+){0,5}?off|stop(?:ped|ping)?|quit|skip\w*|scrap\w*|postpon\w*|avoid\w*)\b|\b(?:i|we)['\u2019]d\b|n['\u2019]t\b|\bon\s+(?:mon|tues|wednes|thurs|fri|satur|sun)days\b/i;
const DROPPED = `(?:${TRIP_NOUN}|weekend|getaway|visit)`;
/** The reader drops a trip of theirs, in words that cannot mean the hotel or a stopover. */
const CALLED_OFF = new RegExp(
  `\\b(?:cancel(?:l?ed|l?ing)?|call(?:ed|ing)?\\s+off|skip(?:ped|ping)?|scrap(?:ped|ping)?|dropp(?:ed|ing)|gave\\s+up(?:\\s+on)?)\\s+(?:my|our|the|that)\\s+(?:[\\p{L}]+\\s+){0,2}?${DROPPED}\\b`
    + `|\\bcall(?:ed|ing)?\\s+(?:my|our|the|that)\\s+(?:[\\p{L}]+\\s+){0,2}?${DROPPED}\\b.*?\\boff\\b`
    + `|\\b(?:my|our|the)\\s+(?:[\\p{L}]+\\s+){0,2}?${DROPPED}\\b.*?\\b(?:is|was|got|been)\\s+(?:cancell?ed|called\\s+off|off)\\b`
    + "|\\b(?:i|we)\\b.{0,12}?(?:\\bno\\s+longer|\\bnot|n['\u2019]t)\\s+(?:be\\s+)?(?:going|go|travell?ing|travel|flying|fly|visiting|visit)\\b",
  'iu',
);
/** "I go to London for work" is a habit; "I go to London in May" is a plan. */
const SIMPLE_PRESENT = /\b(?:i|we)\s+(?:travel|fly|go|drive|head|visit)\b/i;
/** Booked for somebody else: "a flight for my parents", not "for my sister's wedding". */
const FOR_OTHERS = /\bbook\w*\b.*\bfor\s+(?:my|our|a)\s+\w+\b(?!['\u2019])/i;

/** The stored trips a message that calls one off is about: those it names, else the only one. */
export function tripsCalledOff(message: string, facts: readonly AgentPersonaFact[]): AgentPersonaFact[] {
  if (!callsOffTrip(message)) return [];
  const filed = facts.filter(isFiledTrip);
  const said = ` ${placeKey(message).replace(/[^\p{L}\p{N}]+/gu, ' ')} `.replace(/ (?:new york city|nyc) /g, ' new york ');
  const named = filed.filter((f) => said.includes(` ${placeKey(destinationOf(f.statement) ?? '\n')} `));
  return named.length === 0 && filed.length === 1 && new RegExp(`\\b${TRIP_NOUN}\\b`, 'i').test(message) && !/\bto\s+\p{Lu}/u.test(message) ? filed : named;
}

/** The reader dropped a trip and says no other: one on file is offered for removal, and none is stored or asked about. */
export function callsOffTrip(message: string): boolean {
  const hit = CALLED_OFF.exec(message ?? '');
  const rest = hit ? message.slice(hit.index + hit[0].length) : '';
  return hit !== null && !NAMES_TRAVEL.test(rest) && !GOES_TO.test(rest) && !/\btrip\s+to\b/i.test(rest);
}

/** Words that keep a trip from being the reader's own plan, still ahead. */
function notOwnPlan(sentence: string): boolean {
  return sentence.endsWith('?') || NOT_A_PLAN.test(sentence) || isTripUnderWayOrPast(sentence) || FOR_OTHERS.test(sentence)
    || (SIMPLE_PRESENT.test(sentence) && whenOf(sentence) === null);
}

/**
 * The words that state a trip of the reader's own, still ahead, or null. Such a trip is stored with no tap.
 * `namesTravel` false: only "going to <Name>", so the place must be looked up first.
 */
export function ownTripIn(message: string): { words: string; namesTravel: boolean } | null {
  if (callsOffTrip(message)) return null;
  for (const raw of (message ?? '').split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.trim();
    if (notOwnPlan(sentence)) continue;
    const travel = NAMES_TRAVEL.exec(sentence);
    if (travel) return { words: sentence.slice(travel.index), namesTravel: true };
    const goes = GOES_TO.exec(sentence);
    if (goes && /^\p{Lu}/u.test(goes[1])) return { words: sentence.slice(goes.index), namesTravel: false };
  }
  return null;
}

/** Words only English has: a time in another language is not "missing", so it is never stripped or asked for. */
export function readsAsEnglish(message: string): boolean {
  return /\b(?:i['\u2019]?(?:m|ll|ve)|the|my|our|we['\u2019](?:re|ll|ve)|and|with|going|go|travel|travell?ing|trip\s+to|flying|fly|visit|visiting|holiday|vacation|next|heading|booked|taking)\b/i.test(message ?? '');
}

/** "in March 27" may name the year or the day. Gives the month alone ("in March"), or null when it is clear. */
export function monthOfUnclearYear(message: string, now: number): string | null {
  const m = new RegExp(`\\bin\\s+(${MONTH})\\s+(\\d{2})(?!\\d|\\s*(?:st|nd|rd|th|to|until|till|through|and)\\b|\\s*[-\u2013]|,?\\s*\\d{4})`, 'i').exec(message ?? '');
  const ahead = m ? Number(m[2]) - (new Date(now).getFullYear() % 100) : -1;
  return m && ahead >= 0 && ahead <= 5 ? `in ${m[1]}` : null;
}

const NOT_A_PLACE = /\b(?:my|our|the|a|an|see|visit|meet|work|home|bed|school|it|there|you)\b/i;

/** The trip as `ownTripIn`'s words give it, for a turn that asked about it before offering it. */
export function tripFromWords(words: string): Record<string, unknown> | null {
  const place = destinationOf(words);
  if (!place || (!/^\p{Lu}/u.test(place) && (NOT_A_PLACE.test(place) || place.split(/\s+/).length > 3))) return null;
  const name = /\p{Lu}/u.test(place) ? place : place.replace(/(^|\s)(\p{Ll})/gu, (_, gap: string, c: string) => gap + c.toUpperCase());
  const when = whenOf(words);
  return { statement: `Trip to ${name}${when ? `, ${when}` : ''}`, questionnaire_attribute: TRAVEL_KEY };
}

/** A stored or model-written departure as the trip it stands for, for the loop's own questions. */
export function tripOfDeparture(entry: Record<string, unknown>): Record<string, unknown> | null {
  const statement = String(entry.statement);
  const to = destinationOf(statement);
  const when = whenOf(statement);
  return to ? { ...entry, statement: `Trip to ${to}${when ? `, ${when}` : ''}` } : null;
}

const COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const UNIT_DAYS: Record<string, number> = { day: 1, night: 1, weekend: 2, week: 7, fortnight: 14, month: 31 };
const DURATION = new RegExp(`\\b(\\d{1,2}|${Object.keys(COUNT).join('|')})\\s+(${Object.keys(UNIT_DAYS).join('|')})s?\\b`, 'i');
const END_FILLER = /\b(?:ll|will|be|back|return\w*|home|com(?:e|ing)|until|till|stay\w*|for|days?|end\w*|i|think|guess|roughly|approx\w*|total|there|or\s+so|only|maybe)\b/gi;
/** Month names as `writtenDates` reads them. */
const withMonthNames = (s: string): string => s.replace(new RegExp(`\\b${MONTH}`, 'gi'), (m) => m[0].toUpperCase() + m.slice(1).toLowerCase());
const isoDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const ordinal = (word: string): number => COUNT[word.toLowerCase()] ?? Number(word);
const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** shortcut: northern seasons; a trip "in summer" said in the south expires at the wrong end of the year. Upgrade with the home's hemisphere. */
const SEASON_ENDS: Record<string, [number, number]> = { spring: [5, 20], summer: [8, 22], autumn: [11, 20], fall: [11, 20], winter: [2, 19], christmas: [11, 31], easter: [3, 25] };

/** The latest day a start can mean, so a trip's fact never ends before the trip: "next week" is that Sunday. */
function latestStart(start: string, now: number): Date | null {
  const today = new Date(now);
  const first = writtenDates(withMonthNames(start))[0];
  if (first) {
    const year = first.year ?? today.getFullYear();
    const [m, d] = first.from.split('-').map(Number);
    const last = (y: number): Date => (first.hasDay ? new Date(y, m - 1, d) : new Date(y, m, 0));
    return first.year === null && isoDay(last(year)) < isoDay(today) ? last(year + 1) : last(year);
  }
  if (/\btonight\b/i.test(start)) return today;
  if (/\btomorrow\b/i.test(start)) return addDays(today, 1);
  const away = new RegExp(`\\bin\\s+${DURATION.source.slice(2)}`, 'i').exec(start);
  if (away) return addDays(today, ordinal(away[1]) * UNIT_DAYS[away[2].toLowerCase()]);
  const span = new RegExp(`\\b(?:(next|this|coming)\\s+)?(${SPAN.replace('\\b', '')}|christmas|easter)\\b`, 'i').exec(start);
  if (!span) return null;
  const later = /^(?:next|coming)$/i.test(span[1] ?? '');
  const word = span[2].toLowerCase();
  if (word === 'week' || word === 'weekend') return addDays(today, ((7 - today.getDay()) % 7) + (later ? 7 : 0));
  if (word === 'month') return new Date(today.getFullYear(), today.getMonth() + (later ? 2 : 1), 0);
  if (word === 'year') return new Date(today.getFullYear() + (later ? 1 : 0), 11, 31);
  if (WEEKDAYS.includes(word)) return addDays(today, ((WEEKDAYS.indexOf(word) - today.getDay() + 6) % 7) + 1 + (later ? 7 : 0));
  const [m, d] = SEASON_ENDS[word];
  const end = new Date(today.getFullYear() + (isoDay(new Date(today.getFullYear(), m, d)) < isoDay(today) ? 1 : 0), m, d);
  // "Next summer" said in summer is the one after.
  return later && addDays(today, 93) > end ? new Date(end.getFullYear() + 1, m, d) : end;
}

/** The last day of a trip told by its length ("next week for two weeks"), or null when the words give none. */
export function endOfLength(when: string | null, now: number): string | null {
  const m = new RegExp(`^(.*?)\\s*\\bfor\\s+${DURATION.source.slice(2)}`, 'i').exec(when ?? '');
  const start = m && m[1] ? latestStart(m[1], now) : null;
  return m && start ? isoDay(addDays(start, ordinal(m[2]) * UNIT_DAYS[m[3].toLowerCase()])) : null;
}

/** An end day the model gave, moved to the last day a rough start can mean: "next week" never ends on its Thursday. */
export function notBeforeStart(endsAt: unknown, when: string | null, now: number): unknown {
  const start = when !== null && writtenDates(withMonthNames(when)).length === 0 ? latestStart(when, now) : null;
  return start && typeof endsAt === 'string' && endsAt < isoDay(start) ? isoDay(start) : endsAt;
}

/** About the news or the profile, not about the trip: "no news for two weeks", "mute sport next week". */
const OTHER_ASK = /\b(?:no\s+(?!idea)\w+|mute|stop|hide|less|more|fewer|show|news|feed|stories|story|articles?|notif\w*|follow|track|remind|remove|delete)\b/i;

/**
 * The next message read as when a stored trip ends: "Two weeks", "until 10 April", "I'll be back on the 10th of
 * April", or a bare day when `asked` was about the end or the trip's first day is known. `when` is the trip's
 * time with the end added; with only a rough start known, `endsAt` is the last day it could end. Null: something
 * else, or the trip has no start or already has an end.
 */
export function readTripEnd(message: string, statement: string, asked: string | null, now: number): { when: string; endsAt: string | null } | null {
  const start = whenOf(statement);
  if (!start || /\b(?:to|until|till|through|for|and)\b|\d\s*[-\u2013]\s*\d/i.test(start) || message.includes('?') || OTHER_ASK.test(message)) return null;
  const said = withMonthNames(message);
  const length = DURATION.exec(said);
  const days = writtenDates(said).filter((d) => d.hasDay);
  let when: string;
  let endsAt: string | null;
  let used: string;
  if (length && days.length === 0) {
    used = length[0];
    when = `${start} for ${used.toLowerCase()}`;
    endsAt = endOfLength(when, now);
  } else if (days.length === 1 && days[0].from === days[0].to) {
    const [day] = days;
    const first = writtenDates(withMonthNames(start))[0];
    const isEnd = ENDS_BEFORE.test(said.slice(0, day.index)) || /\b(?:end|back|return|until|how\s+long)\b/i.test(asked ?? '') || first?.hasDay === true;
    if (!isEnd) return null;
    used = day.text;
    when = `${start} until ${used}`;
    const from = first?.hasDay ? isoDay(latestStart(start, now) ?? new Date(now)) : `${isoDay(latestStart(start, now) ?? new Date(now)).slice(0, 7)}-01`;
    const at = (year: number): string => `${year}-${day.to}`;
    const year = day.year ?? Number(from.slice(0, 4));
    endsAt = day.year === null && at(year) < (first ? from : isoDay(new Date(now))) ? at(year + 1) : at(year);
  } else return null;
  const rest = said.replace(used, ' ').replace(FILLER, ' ').replace(END_FILLER, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return rest.length === 0 ? { when, endsAt } : null;
}

/** An end day is the reader's only when words say one: the model fills the field in for a bare "in March". */
export function saysItsEnd(text: string): boolean {
  const days = writtenDates(withMonthNames(text)).filter((d) => d.hasDay);
  return new Set(days.map((d) => d.from)).size > 1 || days.some((d) => d.from !== d.to || ENDS_BEFORE.test(text.slice(0, d.index)))
    || DURATION.test(text) || /\b(?:until|till|back|return\w*|weekend|(?:next|this|coming)\s+week)\b/i.test(text);
}

/** One spelling per place. shortcut: New York is the only city whose two names the place service and readers mix; add more here. */
const placeKey = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/^the\s+/, '').replace(/^(?:new\s+york\s+city|nyc)$/, 'new york');

export function samePlace(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && placeKey(a) === placeKey(b);
}

/** One name inside the other ("Porto", "Porto Santo"): maybe the same trip, so the reader decides on a card. */
function mayBeSamePlace(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const words = (s: string): string => ` ${placeKey(s)} `;
  return words(a).includes(words(b)) || words(b).includes(words(a));
}

/** The city the reader lives in is never a trip of theirs. */
export function isHomePlace(place: string, facts: readonly AgentPersonaFact[]): boolean {
  return facts.filter(isHomeFact).some((f) => samePlace(place, homeCityOf(f)) || (f.placeParts ?? []).some((p) => samePlace(place, p.city)));
}

/** True when `next` leaves out something the stored trip says beyond its place, time and mode: "for my sister's wedding". */
export function losesWords(stored: string, next: string): boolean {
  const extra = stored.replace(whenOf(stored) ?? '', ' ').replace(destinationOf(stored) ?? '', ' ')
    .replace(/^(?:travel\w*|flying|driving|taking\s+the\s+train)\s+from\s+.*?(?=\s+to\b)/i, ' ')
    .replace(/\b(?:trip|travel\w*|fly\w*|driv\w*|train|plane|car|flight|to|in|on|by|a|the)\b/gi, ' ')
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return extra.some((w) => !next.toLowerCase().includes(w.toLowerCase()));
}

/** A planned trip the model offered: the travel key, or a statement that starts as one. */
export function isTripEntry(entry: Record<string, unknown>): boolean {
  const statement = typeof entry.statement === 'string' ? entry.statement.trim() : '';
  if (!statement || DEPARTURE.test(statement)) return false;
  return entry.questionnaire_attribute === TRAVEL_KEY || /^(?:trip|travel\w*)\b/i.test(statement);
}

/** The statement is the reader's trip itself, not one of somebody else's ("Sister is travelling to Rome"). */
export function statesOwnTrip(statement: string): boolean {
  return /^(?:(?:\p{L}+\s+)?trip|travell?ing|flying|driving|taking|going|visiting)\b/iu.test((statement ?? '').trim());
}

export function isDepartureStatement(statement: string): boolean {
  return DEPARTURE.test((statement ?? '').trim());
}

/**
 * The place a trip goes to, in the statement's own words ("Trip to Gothenburg for
 * a book fair" gives "Gothenburg", "Trip to Lisbon with friends" gives "Lisbon").
 * The first "to/in" that names a capitalised place wins, so "Trip to visit family
 * in Delhi" gives "Delhi" and "Trip in March to Lisbon" gives "Lisbon"; with none
 * capitalised, the first one.
 */
export function destinationOf(statement: string): string | null {
  // The place stops at a time or route word, or at a number ("Madeira 24 Dec", "Lisbon 3-5 May").
  const re = /\b(?:to|in)\s+(.+?)(?=\s+(?:next|this|coming|in|on|for|from|during|over|until|tomorrow|tonight|by|with|to|at|early|late|mid|around|before|after|via|soon|later|between|starting|leaving)\b|\s+\d|[,;()]|\s*$)/gi;
  const hits = [...(statement ?? '').matchAll(re)].map((m) => {
    const words = m[1].trim().replace(/[.!?]+$/, '').split(/\s+/);
    // A month or holiday after the place is its time: "Lisbon May 2027", "Rome Christmas week".
    const cut = words.findIndex((_, i) => i > 0 && TIME_NAME.test(words.slice(i).join(' ')));
    return (cut > 0 ? words.slice(0, cut) : words).join(' ');
  });
  const place = hits.find((h) => /^\p{Lu}/u.test(h) && !TIME_NAME.test(h)) ?? hits[0];
  return place ? place : null;
}

/**
 * Where the reader leaves from: the city in the home fact's place data, else the
 * home as they wrote it ("Canary Wharf"). Never a rewrite of the statement.
 */
export function homeCityOf(home: AgentPersonaFact): string | null {
  const city = home.placeParts?.find((p) => p.city)?.city;
  if (city) return city;
  const words = home.statement.replace(/^(?:lives|living|based|resides?|moved|relocated)\s+(?:in|to)\s+/i, '').split(',')[0].trim();
  return words || null;
}

const VERB: Record<TravelMode | 'none', string> = {
  none: 'Travelling',
  flight: 'Flying',
  train: 'Taking the train',
  car: 'Driving',
};

/**
 * "Travelling from <home> to <destination>, <the trip's time words>", narrowed
 * by how they travel. Null with no home on file, or when the destination is the
 * home city itself.
 */
export function departureEntry(
  trip: Record<string, unknown>,
  facts: readonly AgentPersonaFact[],
  mode: TravelMode | null,
): Record<string, unknown> | null {
  const statement = typeof trip.statement === 'string' ? trip.statement : '';
  const home = facts.find(isHomeFact);
  const from = home ? homeCityOf(home) : null;
  if (!from) return null;
  const to = destinationOf(statement);
  const at = new RegExp(`(?<![\\p{L}\\p{N}])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
  if ((to && to.toLowerCase() === from.toLowerCase()) || at.test(statement)) return null;
  // Time words whenOf cannot read ("at Easter", "for two weeks") stay as the trip wrote them.
  const when = whenOf(statement) ?? tailAfter(statement, to);
  // A saved trip to the same place, else the trip's own replace (a rewording of a fact on file).
  const replaces = (to ? tripOnFile(to, facts) : null) ?? (typeof trip.replaces === 'string' ? trip.replaces : null);
  return {
    statement: `${VERB[mode ?? 'none']} from ${from}${to ? ` to ${to}` : ''}${when ? `, ${when}` : ''}`,
    questionnaire_attribute: TRAVEL_KEY,
    ...(typeof trip.topic_skill_id === 'string' ? { topic_skill_id: trip.topic_skill_id } : {}),
    // The departure stands in for the trip, so it ends when the trip does.
    ...(typeof trip.ends_at === 'string' ? { ends_at: trip.ends_at } : {}),
    // A trip to the same place already saved is UPDATED, never added beside it.
    ...(replaces ? { replaces } : {}),
  };
}

/**
 * The id of a saved trip or departure to `destination`, or null. Only a fact
 * filed as a trip (or keyless and worded as one) counts, and the destinations
 * must be the same place: "Porto" is not "Porto Santo", and a profession that names the
 * place is never replaced without the reader's choice.
 */
export function tripOnFile(destination: string, facts: readonly AgentPersonaFact[]): string | null {
  return facts.find((f) => isFiledTrip(f) && samePlace(destinationOf(f.statement), destination))?.id ?? null;
}

/** A saved trip whose place may be this one under a longer or shorter name. */
export function similarTripOnFile(destination: string, facts: readonly AgentPersonaFact[]): boolean {
  return facts.some((f) => isFiledTrip(f) && mayBeSamePlace(destinationOf(f.statement), destination));
}

function isFiledTrip(f: AgentPersonaFact): boolean {
  return f.attribute === TRAVEL_KEY || (!f.attribute && (isTripEntry({ statement: f.statement }) || isDepartureStatement(f.statement)));
}

/** What the trip says after its place: "Trip to Madrid at Easter" gives "at Easter". */
function tailAfter(statement: string, place: string | null): string | null {
  if (!place) return null;
  const at = statement.indexOf(place);
  const tail = at < 0 ? '' : statement.slice(at + place.length).replace(RETURN_PHRASE, ' ')
    .replace(/\s{2,}/g, ' ').replace(/^[\s,;]+|[.!?,;\s]+$/g, '');
  // Only time words: "with friends" or "for a book fair" is not when.
  const timely = /\d|\b(?:days?|weeks?|weekend|months?|years?|holidays?|break)\b/i.test(tail)
    || tail.split(/\s+/).some((w) => TIME_NAME.test(w));
  return tail && timely ? tail : null;
}

/** The trip with the reader's answer to "when" added, in their words. */
export function withWhen(trip: Record<string, unknown>, when: string | null): Record<string, unknown> {
  return when ? { ...trip, statement: `${String(trip.statement).replace(/[.\s]+$/, '')}, ${when}` } : trip;
}

/**
 * The next message read as the answer to the loop's trip question, or null when
 * it is about something else. An answer carries a time (or a mode) and at most
 * three other words; "not sure" answers too.
 */
export function readTripAnswer(
  stage: 'when' | 'how',
  message: string,
): { when: string | null; mode: TravelMode | null } | null {
  const when = whenOf(message);
  const mode = travelModeOf(message);
  if (OTHER_ASK.test(message)) return null;
  const unsure = UNSURE.test(message);
  if (stage === 'when' ? !when && !unsure : !mode && !unsure) return null;
  let rest = message;
  if (when) rest = rest.replace(when, ' ');
  for (const [, re] of MODE_WORDS) rest = rest.replace(new RegExp(re.source, 'gi'), ' ');
  rest = rest.replace(new RegExp(UNSURE.source, 'gi'), ' ').replace(FILLER, ' ');
  const words = rest.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // A how answer that names a place and a time ("Also Rome in May by train") is a
  // new trip, not this one's answer; "Flying KLM" or "Train, leaving Friday" answer.
  // "Also driving to Paris" or "Flying to Rome" names a new trip, whatever the stage.
  for (const m of message.matchAll(/\b(?:[Tt]o|[Ii]n)\s+(?=\p{Lu})/gu)) {
    if (!TIME_NAME.test(message.slice(m.index + m[0].length))) return null;
  }
  const first = message.trim().split(/[^\p{L}\p{N}]+/u)[0];
  const isName = (w: string): boolean => w !== first && w !== 'I' && /^\p{Lu}/u.test(w) && !TIME_NAME.test(w);
  // A how answer naming a place and a time is a new trip; so is a when answer
  // that names one before its time ("Also Rome in May"), but not one after it
  // ("Next week, flying KLM", "Next month, Dad's birthday").
  // After the time, a name is a second trip when a joining word leads to it or a
  // time of its own follows it ("In May, and Paris in June", "Next week, also Paris").
  // Not places: who they go with, a sentence's first word ("Not sure. Thanks"), the way back.
  // Each side of the time is cleaned on its own, so the time is found in the message as typed.
  const scrub = (t: string): string[] => t.replace(/\bwith\b[^,;.!?]*/gi, ' ').replace(RETURN_PHRASE, ' ')
    .replace(/(^|[.!?]\s+)(\p{Lu})/gu, (_, gap: string, c: string) => gap + c.toLowerCase())
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const whenAt = when ? message.indexOf(when) : -1;
  const before = when === null ? scrub(message) : whenAt > 0 ? scrub(message.slice(0, whenAt)) : [];
  const after = when === null || whenAt < 0 ? [] : scrub(message.slice(whenAt));
  const joined = after.some((w, i) => isName(w) && (after.slice(0, i).some((x) => /^(?:and|also|then|plus)$/i.test(x))
    || /^too$/i.test(after[i + 1] ?? '') || whenOf(after.slice(i + 1).join(' ')) !== null));
  if (stage === 'how' ? when !== null && words.some(isName) : before.some(isName) || joined) return null;
  return words.length <= 3 ? { when, mode } : null;
}
