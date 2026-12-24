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
const PAST = /\b(?:went|was|were|been|ago|returned|got\s+back|last\s+(?:week(?:end)?|month|year|spring|summer|autumn|fall|winter))\b/i;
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

/** A sentence that says the reader themselves travels: "I'm flying to Rome", "Our trip to Oslo", "Off to Oslo". */
const OWN_TRAVEL = new RegExp(
  "\\b(?:i|we)(?:['\u2019]?(?:m|re|ll|ve))?\\s+(?:\\w+\\s+){0,3}?(?:travel|travell?ing|go|going|fly|flying|drive|driving|head|heading|visit|visiting|booked|off|trip|flight|holiday|vacation|taking\\s+the\\s+train)\\b"
    + '|\\b(?:my|our)\\s+(?:\\w+\\s+)?(?:trip|flight|holiday|vacation|journey)\\b'
    + '|^(?:(?:a|an|and|also)\\s+)*(?:(?:\\w+\\s+)?trip\\s+to|(?:travell?ing|going|flying|driving|heading|off)\\s+to)\\b',
  'i',
);
/** A wish, a maybe, a condition or a habit: not a plan. */
const NOT_A_PLAN = /\b(?:maybe|perhaps|might|could|if|would|some\s?day|one\s+day|hop(?:e|ing)|want|wish|dream\w*|thinking|considering|usually|often|every|love[ds]?|enjoy\w*|miss\w*|not|never|cancel\w*|(?:i|we)\s+may)\b|\b(?:i|we)['\u2019]d\b|n['\u2019]t\b/i;

/**
 * The words that state a trip of the reader's own, still ahead, or null. Such a trip is stored with no tap.
 * shortcut: English words only, so a trip told in another language is offered as a card; upgrade with words per language.
 */
export function ownTripIn(message: string): string | null {
  for (const raw of (message ?? '').split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.trim();
    const at = OWN_TRAVEL.exec(sentence)?.index;
    if (at === undefined || sentence.endsWith('?') || NOT_A_PLAN.test(sentence) || isTripUnderWayOrPast(sentence)) continue;
    return sentence.slice(at);
  }
  return null;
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
const END_FILLER = /\b(?:ll|will|be|back|return\w*|home|com(?:e|ing)|until|till|stay\w*|for|days?|end\w*)\b/gi;
/** Month names as `writtenDates` reads them. */
const withMonthNames = (s: string): string => s.replace(new RegExp(`\\b${MONTH}`, 'gi'), (m) => m[0].toUpperCase() + m.slice(1).toLowerCase());
const isoDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * The next message read as when a stored trip ends: "Two weeks", "until 10 April", "I'll be back on the 10th of
 * April", or a bare day when `asked` was about the end or the trip's first day is known. `when` is the trip's
 * time with the end added; with only a month known, `endsAt` is the last day it could end. Null: something
 * else, or the trip has no start or already has an end.
 */
export function readTripEnd(message: string, statement: string, asked: string | null, now: number): { when: string; endsAt: string | null } | null {
  const start = whenOf(statement);
  if (!start || /\b(?:to|until|till|through|for|and)\b|\d\s*[-\u2013]\s*\d/i.test(start) || message.includes('?')) return null;
  const said = withMonthNames(message);
  const today = isoDay(new Date(now));
  const ahead = (md: string, year: number | null, from: string): string => {
    const day = `${year ?? from.slice(0, 4)}-${md}`;
    return year === null && day < from ? `${Number(from.slice(0, 4)) + 1}-${md}` : day;
  };
  const first = writtenDates(withMonthNames(start))[0];
  const firstDay = first ? ahead(first.from, first.year, first.hasDay ? today : `${today.slice(0, 7)}-01`) : null;
  const length = DURATION.exec(said);
  const days = writtenDates(said).filter((d) => d.hasDay);
  let words: string;
  let endsAt: string | null = null;
  let used: string;
  if (length && days.length === 0) {
    used = length[0];
    words = `for ${used.toLowerCase()}`;
    if (first && firstDay) {
      const [y, m, d] = firstDay.split('-').map(Number);
      const latest = first.hasDay ? new Date(y, m - 1, d) : new Date(y, m, 0);
      latest.setDate(latest.getDate() + (COUNT[length[1].toLowerCase()] ?? Number(length[1])) * UNIT_DAYS[length[2].toLowerCase()]);
      endsAt = isoDay(latest);
    }
  } else if (days.length === 1 && days[0].from === days[0].to) {
    const [day] = days;
    const isEnd = ENDS_BEFORE.test(said.slice(0, day.index)) || /\b(?:end|back|return|until|how\s+long)\b/i.test(asked ?? '') || first?.hasDay === true;
    if (!isEnd) return null;
    used = day.text;
    words = `until ${used}`;
    endsAt = ahead(day.to, day.year, firstDay ?? today);
  } else return null;
  const rest = said.replace(used, ' ').replace(FILLER, ' ').replace(END_FILLER, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return rest.length <= 2 && !rest.some((w) => /^\p{Lu}/u.test(w)) ? { when: `${start} ${words}`, endsAt } : null;
}

/** An end day is the reader's only when words say one: the model fills the field in for a bare "in March". */
export function saysItsEnd(text: string): boolean {
  const days = writtenDates(withMonthNames(text)).filter((d) => d.hasDay);
  return new Set(days.map((d) => d.from)).size > 1 || days.some((d) => d.from !== d.to || ENDS_BEFORE.test(text.slice(0, d.index)))
    || DURATION.test(text) || /\b(?:until|till|back|return\w*|weekend|(?:next|this|coming)\s+week)\b/i.test(text);
}

/** The same place, or one name inside the other ("New York", "New York City"). */
export function sameDestination(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const words = (s: string): string => ` ${s.toLocaleLowerCase()} `;
  return words(a).includes(words(b)) || words(b).includes(words(a));
}

/** A planned trip the model offered: the travel key, or a statement that starts as one. */
export function isTripEntry(entry: Record<string, unknown>): boolean {
  const statement = typeof entry.statement === 'string' ? entry.statement.trim() : '';
  if (!statement || DEPARTURE.test(statement)) return false;
  return entry.questionnaire_attribute === TRAVEL_KEY || /^(?:trip|travel\w*)\b/i.test(statement);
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
 * must be equal: "Porto" is not "Porto Santo", and a profession that names the
 * place is never replaced without the reader's choice.
 */
export function tripOnFile(destination: string, facts: readonly AgentPersonaFact[]): string | null {
  const want = destination.toLocaleLowerCase();
  const hit = facts.find((f) => {
    const filed = f.attribute === TRAVEL_KEY || (!f.attribute && (isTripEntry({ statement: f.statement }) || isDepartureStatement(f.statement)));
    return filed && destinationOf(f.statement)?.toLocaleLowerCase() === want;
  });
  return hit?.id ?? null;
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
