// mera-harness/core — a trip, its dates, and the departure from home. PURE.
//
// A trip is saved with its time words, so the feed can stop treating the place
// as the reader's once it has ended. When a home is on file the trip is saved
// as its departure instead ("Travelling from London to Amsterdam, next week"):
// ONE fact naming both ends, so the topics cover getting there and the place.

import type { AgentPersonaFact } from './core';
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
