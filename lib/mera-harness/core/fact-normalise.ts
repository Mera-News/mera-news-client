// mera-harness/core: normalising the facts a model proposes (third person, exact keys,
// combined origin/home split, home chains, delete targets). PURE, RN-free.
// Split out of core.ts; the loop calls these from its save and delete legs.

import { comparableStatement } from './prose';
import { isLocationKey, isRelationalStatement, mayReplace } from './fact-subject';
import {
  CANONICAL_LOCATION_KEY,
  COMBINED_ORIGIN_KEY,
  EXPAT_KEY,
  ORIGIN_KEY,
  countryOf,
  expatStatement,
  toOriginStatement,
  isCombinedOriginFact,
  isExpatStatement,
  isOriginStatement,
  originCountry,
  sameCountry,
  threeFactsOf,
} from './combined-fact';
import type { AgentPersonaFact } from './core';
import type { Place } from './types';

/**
 * First-person statements rewritten as facts. Measured on staging: "I am an
 * expat from India", "I live in Nieuw-West, Amsterdam", "Moved to Berlin, ...
 * last month". A fact names the user in the third person and a home is
 * "Lives in ...", or none of the loop's rules recognise it.
 */
export function asThirdPersonFact(entry: Record<string, unknown>): Record<string, unknown> {
  let t = typeof entry.statement === 'string' ? entry.statement.trim() : '';
  if (!t) return entry;
  t = t.replace(/^(?:i\s+am|i['’]m|im)\s+(?:an?\s+)?/i, '');
  // "User is an expat ...", "The user lives in ...", "Is an expat from
  // India" (all measured on staging). Stripped only when what is left is a
  // home, an origin or an expat status, so no other fact's wording changes.
  const bare = t.replace(/^(?:(?:the\s+)?user\s+)?(?:is\s+(?:an?\s+)?)?/i, '');
  if (bare !== t && (
    isOriginStatement(bare) || isExpatStatement(bare) || /^expat\b/i.test(bare)
    || /^(?:(?:have\s+|recently\s+)?moved|live|lives|living|reside|resides)\s+(?:in|to)\s/i.test(bare)
  )) t = bare;
  const home = /^(?:i\s+)?(?:(?:have\s+|recently\s+)?moved|live|lives|living|reside|resides)\s+(?:in|to)\s+(.+)$/i.exec(t);
  if (home) {
    const where = home[1]
      .replace(/\s+(?:last\s+(?:week|month|year)|this\s+(?:month|year)|recently|a\s+few\s+(?:weeks|months|years)\s+ago)\.?$/i, '')
      .replace(/\.$/, '');
    t = `Lives in ${where}`;
    // "Nieuw-West, Amsterdam (North Holland, The Netherlands)": the chain is
    // written in the comma form (measured on staging).
    t = collapseRepeatedRungs(t.replace(/\s*\(([^()]+)\)\s*$/, ', $1'));
  } else {
    t = t.charAt(0).toUpperCase() + t.slice(1);
  }
  return t === entry.statement ? entry : { ...entry, statement: t };
}

/** "Lives in <what the user said>, <region>, <country>, <bloc>": the user's
 *  own first rung is kept when it is finer than the locality (a
 *  neighbourhood), then the looked-up chain. */
export function chainStatement(where: string, place: Place): string {
  const first = where.split(',')[0].trim();
  const own = (r: string | undefined) => !!r && first.toLowerCase() === r.toLowerCase();
  const rungs = [
    own(place.locality) || own(place.userTerm) ? null : first,
    // THE USER'S TERM FIRST when it matched only an alias: "Porto
    // Santo" resolves to Vila Baleira, and a chain without it names a place the
    // user never said, so no topic ever mentions Porto Santo.
    place.userTerm ? `${place.userTerm} (${place.locality})` : place.locality,
    place.admin1,
    place.countryName,
    place.bloc,
  ].filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
  return collapseRepeatedRungs(`Lives in ${rungs.join(', ')}`);
}

/** Append "Expat in <country>" for an origin entry when the user's current
 *  country is known and differs, unless one is already offered or on file. */
export function addExpatStatus(
  list: Record<string, unknown>[],
  facts: AgentPersonaFact[],
  known: readonly Place[],
): void {
  const origin = list.find((e) => e.questionnaire_attribute === ORIGIN_KEY);
  if (!origin) return;
  if (list.some((e) => e.questionnaire_attribute === EXPAT_KEY)) return;
  if (facts.some((f) => f.attribute === EXPAT_KEY || isExpatStatement(f.statement))) return;
  const homeEntry = list.find((e) => isHomeEntry(e));
  const homeFact = facts.find(
    (f) => isLocationKey(f.attribute) && !isRelationalStatement(f.statement),
  );
  const country = homeEntry
    ? countryOf(String(homeEntry.statement), known)
    : homeFact
      ? countryOf(homeFact.statement, known)
      : null;
  if (!country || sameCountry(country, originCountry(String(origin.statement)))) return;
  list.push({ statement: expatStatement(country), questionnaire_attribute: EXPAT_KEY });
}

/**
 * A combined origin-and-home entry from the model, expanded into its separate
 * facts; any other entry unchanged. A `replaces` on the combined entry goes
 * with the residence part, the only part that can replace a home.
 */
export function expandCombinedEntry(
  entry: Record<string, unknown>,
  known: readonly Place[],
): Record<string, unknown>[] {
  const statement = typeof entry.statement === 'string' ? entry.statement : '';
  const attribute = typeof entry.questionnaire_attribute === 'string' ? entry.questionnaire_attribute : '';
  const looksCombined =
    attribute.trim().toLowerCase() === COMBINED_ORIGIN_KEY
    || /\b(?:expat|migrant|immigrant|originally|from)\b[^,]*\b(?:living|based|settled|residing)\s+in\b/i.test(statement);
  const parts = looksCombined ? threeFactsOf(statement, known) : null;
  if (!parts) return [entry];
  const out: Record<string, unknown>[] = [
    { statement: parts.origin, questionnaire_attribute: ORIGIN_KEY },
  ];
  if (parts.expat) out.push({ statement: parts.expat, questionnaire_attribute: EXPAT_KEY });
  out.push({
    statement: parts.residence,
    questionnaire_attribute: CANONICAL_LOCATION_KEY,
    ...(typeof entry.replaces === 'string' ? { replaces: entry.replaces } : {}),
  });
  return out;
}

/**
 * The EXACT key for the three identity kinds. The model writes "origin",
 * "expat" or "location" (measured on staging); the topic generator's home
 * anchor matches the canonical home string byte for byte, and the loop's own
 * rules match these constants. Other kinds are left exactly as written.
 */
export function withExactKey(entry: Record<string, unknown>): Record<string, unknown> {
  const statement = typeof entry.statement === 'string' ? entry.statement : '';
  const attribute = typeof entry.questionnaire_attribute === 'string' ? entry.questionnaire_attribute : '';
  const key = attribute.split(':')[0].trim().toLowerCase();
  // The model invents snake-case keys ("origin_country", "country_of_origin",
  // "residence_city"): every word is read, and the statement check below
  // decides which fact it is.
  const words = key.split(/[_\s-]+/).filter(Boolean);
  const loose = key === '' || words.some((w) => ['origin', 'background', 'expat', 'nationality', 'heritage'].includes(w));
  const looseHome = key === '' || words.some((w) => ['residence', 'location', 'home', 'city', 'current', 'lives', 'living'].includes(w));
  if (isExpatStatement(statement) && loose) return { ...entry, questionnaire_attribute: EXPAT_KEY };
  if (isOriginStatement(statement) && loose) {
    // "Expat from India" is the ORIGIN, written "From India"; being an expat
    // is its own fact (see addExpatStatus).
    return { ...entry, statement: toOriginStatement(statement), questionnaire_attribute: ORIGIN_KEY };
  }
  if ((isLocationKey(attribute) || (looseHome && /^lives in\b/i.test(statement.trim())))
      && !isRelationalStatement(statement)) {
    return { ...entry, questionnaire_attribute: CANONICAL_LOCATION_KEY };
  }
  return entry;
}

/** An entry that states where the USER lives: the home key, or a residence-
 *  shaped statement with no key at all. */
export function isHomeEntry(entry: Record<string, unknown>): boolean {
  const attribute = typeof entry.questionnaire_attribute === 'string' ? entry.questionnaire_attribute : null;
  if (attribute) return isLocationKey(attribute);
  return /^lives in\b/i.test(String(entry.statement ?? '').trim());
}

/** "Lives in Porto, Porto, Portugal" gives "Lives in Porto, Portugal": a rung
 *  equal to the one before it (ignoring "Lives in" and case) is dropped. */
export function collapseRepeatedRungs(statement: string): string {
  const parts = statement.split(',').map((p) => p.trim()).filter(Boolean);
  const bare = (p: string) => p.replace(/^(?:lives|living|based|resides?)\s+in\s+/i, '').toLowerCase();
  const out: string[] = [];
  for (const p of parts) {
    if (out.length > 0 && bare(out[out.length - 1]) === bare(p)) continue;
    out.push(p);
  }
  return out.join(', ');
}

/**
 * The facts a deleteUserFacts call names, in the order named, deduplicated:
 * `all: true` is every fact; otherwise each entry is an exact id (brackets
 * stripped), else an attribute key that names exactly ONE fact, else a
 * statement equal in comparable form. An entry naming several facts by key
 * names none: the card must never remove more than was meant.
 */
export function resolveDeleteTargets(
  args: Record<string, unknown>,
  facts: AgentPersonaFact[],
): AgentPersonaFact[] {
  if (args.all === true) return [...facts];
  const named = Array.isArray(args.fact_ids) ? (args.fact_ids as unknown[]) : [];
  const out: AgentPersonaFact[] = [];
  for (const raw of named) {
    if (typeof raw !== 'string') continue;
    const key = raw.trim().replace(/^\[|\]$/g, '');
    const byId = facts.find((f) => f.id === key);
    const byAttr = facts.filter((f) => (f.attribute ?? '').trim().toLowerCase() === key.toLowerCase());
    const byText = facts.filter((f) => comparableStatement(f.statement) === comparableStatement(key));
    const hit = byId ?? (byAttr.length === 1 ? byAttr[0] : byText.length === 1 ? byText[0] : undefined);
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/** The user's own current home among the facts on file, or null. */
export function currentHomeFact(
  facts: AgentPersonaFact[],
  statement: string,
): AgentPersonaFact | null {
  const isResidenceStatement = (s: string) => /^(?:lives|living|based|resides?)\s+in\b/i.test(s.trim());
  return (
    facts.find(
      (f) =>
        !isCombinedOriginFact(f.attribute)
        && (isLocationKey(f.attribute) || isResidenceStatement(f.statement))
        && mayReplace(statement, f.statement)
        && comparableStatement(f.statement) !== comparableStatement(statement),
    ) ?? null
  );
}

/** Distinct place rungs in a statement ("Porto, Porto, Portugal" is two). */
export function placeRungs(statement: string): number {
  return new Set(
    statement.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean),
  ).size;
}

/** The statement says where the user lives ("Lives in ...", "Moved to ..."),
 *  as opposed to a commute, an office or a tenancy filed under a home key. */
export function statesHome(statement: string): boolean {
  return /^(?:lives|living|based|resides?|moved|relocated)\b/i.test((statement ?? '').trim());
}

/** A home written as a bare place ("Manhattan, New York") gets its verb back: the model copied a chip. */
export function withHomeVerb(statement: string, places: readonly Place[]): string {
  if (statesHome(statement) || isRelationalStatement(statement)) return statement;
  const names = places.flatMap((p) => [p.locality, p.neighbourhood, p.userTerm]).map((n) => n?.trim().toLowerCase());
  return statement.split(',').some((r) => names.includes(r.trim().toLowerCase())) ? `Lives in ${statement}` : statement;
}

/** A home fact on file: the home key, or a residence statement with no key. */
export function isHomeFact(fact: AgentPersonaFact): boolean {
  return !isCombinedOriginFact(fact.attribute)
    && (isLocationKey(fact.attribute) || (!fact.attribute && statesHome(fact.statement)))
    && !isRelationalStatement(fact.statement);
}

const BLOC_RUNG = /^(?:eu|european union|europe|asia|africa|americas?|north america|south america|oceania|middle east)$/i;

function homeRungs(statement: string): string[] {
  return statement
    .replace(/^(?:lives|living|based|resides?|moved|relocated)\s+(?:in|to)\s+/i, '')
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter((r) => r && !BLOC_RUNG.test(r));
}

/**
 * The same home written again: "Lives in Amsterdam, North Holland,
 * Netherlands, EU" beside "Lives in Amsterdam, North Holland, Netherlands",
 * rungs reordered, or a region spelled another way. Each side's first rung is
 * on the other side and the country agrees. A finer first rung ("Nieuw-West,
 * Amsterdam") is a new home, not the same one, and so is a different region
 * that shares no word ("Springfield, Illinois" against "Springfield, Massachusetts").
 */
export function sameHome(a: string, b: string): boolean {
  const ra = homeRungs(a);
  const rb = homeRungs(b);
  if (ra.length === 0 || rb.length === 0) return false;
  if (!rb.includes(ra[0]) || !ra.includes(rb[0])) return false;
  if (ra.length > 1 && rb.length > 1 && ra[ra.length - 1] !== rb[rb.length - 1]) return false;
  const middle = (r: string[]) => r.slice(1, -1).filter((x) => x !== ra[0] && x !== rb[0]);
  const ma = middle(ra);
  const mb = middle(rb);
  if (ma.length === 1 && mb.length === 1 && ma[0] !== mb[0]) {
    const words = (s: string) => new Set(s.split(/[\s-]+/).filter((w) => w.length > 2));
    const wb = words(mb[0]);
    if (![...words(ma[0])].some((w) => wb.has(w))) return false;
  }
  return true;
}

/**
 * The message speaks of getting to or working in a place and says nothing of
 * living there ("I commute to Haarlem by train", "My office is in Amsterdam").
 * shortcut: English words only; another language falls through to the statement the model wrote.
 */
export function speaksOfCommuteNotHome(message: string): boolean {
  const t = message ?? '';
  return /\b(?:commut\w*|office|workplace|work(?:s|ing)?\s+(?:in|at|from))\b/i.test(t)
    && !/\b(?:live[sd]?|living|mov(?:e|ed|ing)|relocat\w*|based|home)\b/i.test(t);
}

/**
 * The message speaks of a stay somewhere and says nothing of living there
 * ("I'm travelling to China next month", "Going to Madeira in March").
 * shortcut: English words only; another language falls through to the route the model chose.
 */
export function speaksOfStayNotMove(message: string): boolean {
  const t = message ?? '';
  return /\b(?:travel\w*|trip|holidays?|vacation|visit\w*|going\s+to|heading\s+to|flying\s+to|conference)\b/i.test(t)
    && !/\b(?:live[sd]?|living|mov(?:e|ed|ing)|relocat\w*|emigrat\w*|settl(?:e|ed|ing))\b/i.test(t);
}

const TRAVEL_KEY = 'planned_travel: upcoming trips';
const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\b';
const SPAN = '(?:week(?:end)?|month|year|spring|summer|autumn|fall|winter|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b';
// shortcut: English time words only (statements are written in English); a trip with none gets no departure fact.
const TRIP_WHEN = new RegExp(
  `\\b(?:(?:next|this|coming)\\s+${SPAN}|tomorrow|tonight`
    + `|(?:in|on|from|during|over|until)\\s+(?:early\\s+|mid\\s+|late\\s+)?(?:${MONTH}|${SPAN}|christmas|easter|\\d)`
    + `|\\d{1,2}(?:st|nd|rd|th)?(?:\\s*(?:to|-)\\s*\\d{1,2}(?:st|nd|rd|th)?)?\\s+${MONTH}|${MONTH})[^,;()]*`,
  'i',
);

/**
 * A trip abroad also leaves from home: "Travelling from <home country>, <the
 * trip's own time words>", so the news about leaving reaches them and stops
 * with the trip. Null for any other entry, a trip with no time words, no home
 * on file, or a destination in the home country.
 */
export function fromHomeEntry(
  entry: Record<string, unknown>,
  facts: readonly AgentPersonaFact[],
  known: readonly Place[],
): Record<string, unknown> | null {
  const trip = typeof entry.statement === 'string' ? entry.statement : '';
  if (entry.questionnaire_attribute !== TRAVEL_KEY && !/^(?:trip|travel\w*)\b/i.test(trip)) return null;
  if (/^travel\w*\s+from\b/i.test(trip)) return null;
  const when = TRIP_WHEN.exec(trip)?.[0].trim();
  const home = facts.find(isHomeFact);
  if (!when || !home) return null;
  const rungs = home.statement.replace(/^(?:lives|living|based|resides?)\s+in\s+/i, '').split(',').map((r) => r.trim()).filter(Boolean);
  const country = countryOf(home.statement, known) ?? (rungs.length >= 3 ? rungs[rungs.length - 1] : null);
  if (!country) return null;
  const lower = trip.toLowerCase();
  if (lower.includes(country.toLowerCase()) || lower.includes(rungs[0].toLowerCase())) return null;
  if (sameCountry(countryOf(trip, known), country)) return null;
  return { statement: `Travelling from ${country}, ${when}`, questionnaire_attribute: TRAVEL_KEY };
}
