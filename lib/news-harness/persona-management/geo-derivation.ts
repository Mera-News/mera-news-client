// news-harness — ongoing fact → country derivation (PURE, RN-free).
//
// The persona-v3 silent migration (persona-migration.ts) is a RUN-ONCE job, so
// after it completes no fact ever produces a `locations` row again. This module
// is the pure core of the recurring sweep that fixes that
// (lib/database/services/geo-derivation-service.ts is the WatermelonDB adapter).
//
// Two tiers:
//   • TIER 1 — deterministic rules, offline, no allowed-enum gate behind them.
//     Because a tier-1 hit ships straight to the Explore pills with nothing to
//     catch a false positive, POSITION decides which resolver is allowed:
//
//       position                          | resolvers allowed
//       ----------------------------------|----------------------------------
//       terminal segment of a comma chain | curated map ∪ FULL ISO name set
//       right after a place preposition   | curated ∪ DEMONYMS ∪ full ISO,
//                                         |   minus AMBIGUOUS_NAMES
//       anywhere else (free position)     | curated ∪ DEMONYMS,
//                                         |   minus AMBIGUOUS_NAMES
//
//     Scanning the full ISO name set in a free position is what turns
//     "My friend Jordan moved to Austin" into JO and "Grew up in Georgia" into
//     GE — Chad / Mali / Niger / Guinea / Turkey / Jersey all collide with
//     ordinary words and given names too. AMBIGUOUS_NAMES additionally blocks
//     those specific names in the ANCHORED position, because a place
//     preposition alone does not disambiguate them ("Grew up in Georgia" is
//     anchored and still means the US state far more often than the country).
//     Every blocked case simply falls through to tier 2, which IS gated.
//
//   • TIER 2 — batched LLM calls over the facts whose PLACE is due
//     (`selectFactsForPlaces`) plus whatever tier 1 could not resolve. Names in,
//     names out: each answer is a fact place (anywhere, a bloc or a country),
//     and, when the fact names the place itself, a `locations` candidate whose
//     country must be in the server's allowed-country enum, so the model cannot
//     invent a country we have no feeds for.
//
// A place exists only to name a country: candidates, rows and fact places are
// countries (or blocs, or anywhere), never a region or a city, and carry no role.
//
// Reconciliation is ADDITIVE ONLY: it never emits a delete and never emits any
// op against a row the user owns (`provenance` 'user' or 'feedback').
//
// RN-free by contract: no react-native, no @nozbe/watermelondb, no expo imports.

import countries from 'i18n-iso-countries';
import enCountryNames from 'i18n-iso-countries/langs/en.json';
import { parseLocationFromStatement, resolveCountryCode } from './persona-migration';
import {
  DEMONYMS,
  describePlace,
  factPlacesBy,
  normalizePlaces,
  parsePlace,
  placeFromNames,
  placesSourceHash,
  toCountryLevel,
  type FactPlacesInput,
} from './fact-places';

countries.registerLocale(enCountryNames);

// ── Public shapes ─────────────────────────────────────────────────────────

export interface GeoFactSnapshot {
  id: string;
  statement: string;
}

export interface GeoCandidate {
  /** ISO 3166-1 alpha-2, upper-cased. */
  countryCode: string;
  sourceFactId: string;
}

export interface ExistingGeoRow {
  id: string;
  countryCode: string;
  provenance: 'llm' | 'user' | 'feedback' | 'migration';
}

export type GeoOp = { kind: 'add'; candidate: GeoCandidate };

// ── Tier-1 vocabulary ─────────────────────────────────────────────────────

// DEMONYMS lives in fact-places.ts (shared with countriesNamedIn).

/**
 * Country names that are ALSO a common English noun, a US state, or a common
 * given/surname. Blocked outside a comma chain — in an anchored or free
 * position they are far more likely to be the other thing. The cost is recall
 * ("Lives in Turkey" falls through), and the fallthrough target is tier 2,
 * which is gated by the server's allowed-country enum. That trade is
 * deliberate: tier 1 has no gate behind it.
 */
// `india`, `china`, `israel`, `england` are deliberately NOT here: they are
// occasionally names too, but the recall they carry far outweighs the collision.
const AMBIGUOUS_NAMES: ReadonlySet<string> = new Set([
  'georgia', // US state (the Georgia gate)
  'jordan', // given name / surname
  'chad', // given name
  'turkey', // the bird
  'chile', // chili
  'mali', 'niger', 'guinea', // given names; "guinea pig"
  'jersey', // US NJ / the garment
  'reunion', // the event
  'us', // the pronoun ("one of us", "sent to us")
]);

/**
 * Words that, immediately after a demonym, mean the fact is about a language
 * or a cuisine rather than a place ("Loves Thai food"). Cheap noise filter for
 * the single highest-volume false-positive class in the demonym scan.
 */
const DEMONYM_STOP_CONTEXT: ReadonlySet<string> = new Set([
  'food', 'foods', 'cuisine', 'cooking', 'recipe', 'recipes', 'dish', 'dishes',
  'restaurant', 'restaurants', 'takeaway', 'takeout',
  'language', 'languages', 'lesson', 'lessons', 'class', 'classes',
  'speaker', 'speakers', 'speaking', 'grammar', 'accent',
  'wine', 'wines', 'beer', 'coffee', 'tea', 'cheese', 'chocolate',
]);

/** Place prepositions — same set as the migration's anchor regex (:209). */
const ANCHOR_RE = /\b(?:in|at|to|near|from|of)\b\s+/gi;

/** A clause boundary ends the place phrase an anchor introduces. */
const CLAUSE_BREAK_RE = /[,;:.!?]/;

/** Longest curated / demonym key is 4 words ("united states of america"). */
const MAX_NGRAM_WORDS = 4;

// ── Resolvers ─────────────────────────────────────────────────────────────

function normalizeTerm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/'s\b/g, '')
    .replace(/[^a-zÀ-ɏ\s-]/gi, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function isoAlpha2(term: string): string | null {
  if (!term) return null;
  const code = countries.getAlpha2Code(term, 'en');
  return code ? code.toUpperCase() : null;
}

/** Terminal segment of a comma chain — the one unambiguous place position. */
function resolveChainSegment(segment: string): string | null {
  return resolveCountryCode(segment) ?? isoAlpha2(normalizeTerm(segment));
}

/** Immediately after a place preposition. Full ISO, minus the ambiguous names. */
function resolveAnchoredTerm(term: string): string | null {
  if (!term || AMBIGUOUS_NAMES.has(term)) return null;
  return resolveCountryCode(term) ?? DEMONYMS[term] ?? isoAlpha2(term);
}

/** Free position. Curated + demonyms only, minus the ambiguous names. */
function resolveFreeTerm(term: string): string | null {
  if (!term || AMBIGUOUS_NAMES.has(term)) return null;
  return resolveCountryCode(term) ?? DEMONYMS[term] ?? null;
}

function toWords(s: string): string[] {
  const t = normalizeTerm(s);
  return t ? t.split(' ').filter(Boolean) : [];
}

/**
 * Anchored scan. For every place preposition we take the clause that follows
 * and test its 1..4-word LEADING prefixes, so "Moved to Kazakhstan last year"
 * still resolves KZ. A leading article is skipped ("in the Netherlands").
 * `lastIndex` advances past the preposition only, so a later anchor inside the
 * same clause is still tried ("Works at a startup in Germany").
 */
function scanAnchored(statement: string): string | null {
  ANCHOR_RE.lastIndex = 0;
  while (ANCHOR_RE.exec(statement) !== null) {
    const clause = statement.slice(ANCHOR_RE.lastIndex).split(CLAUSE_BREAK_RE)[0];
    const words = toWords(clause);
    if (words.length === 0) continue;
    const starts = words[0] === 'the' ? [0, 1] : [0];
    for (const start of starts) {
      for (let n = Math.min(MAX_NGRAM_WORDS, words.length - start); n >= 1; n--) {
        const code = resolveAnchoredTerm(words.slice(start, start + n).join(' '));
        if (code) return code;
      }
    }
  }
  return null;
}

/** Free-position scan over every 1..4-word n-gram of the statement. */
function scanFree(statement: string): string | null {
  const words = toWords(statement);
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(MAX_NGRAM_WORDS, words.length - i); n >= 1; n--) {
      const term = words.slice(i, i + n).join(' ');
      const code = resolveFreeTerm(term);
      if (!code) continue;
      // Demonym hits are dropped when the next word makes it a language/cuisine.
      const isDemonymOnly = DEMONYMS[term] !== undefined && resolveCountryCode(term) === null;
      if (isDemonymOnly && DEMONYM_STOP_CONTEXT.has(words[i + n] ?? '')) continue;
      return code;
    }
  }
  return null;
}

// ── Tier 1 ────────────────────────────────────────────────────────────────

/**
 * Deterministic pass. At most ONE candidate per fact (same as the migration),
 * chosen by the first position tier that resolves: comma chain → anchored →
 * free. Facts that resolve nothing are returned for tier 2.
 */
export function deriveCountriesFromFacts(facts: GeoFactSnapshot[]): {
  resolved: GeoCandidate[];
  unresolved: GeoFactSnapshot[];
} {
  const resolved: GeoCandidate[] = [];
  const unresolved: GeoFactSnapshot[] = [];

  for (const fact of facts) {
    const statement = (fact.statement ?? '').trim();
    if (!statement) continue;

    // 1. Comma chain (reuses the migration's chain walk with the wider resolver
    //    injected; the terminal-segment position is unambiguous), then the
    //    anchored, then the free scan. Only the country is kept.
    const code =
      parseLocationFromStatement(statement, resolveChainSegment)?.countryCode ??
      scanAnchored(statement) ??
      scanFree(statement);
    if (code) {
      resolved.push({ countryCode: code.toUpperCase(), sourceFactId: fact.id });
      continue;
    }

    unresolved.push({ id: fact.id, statement });
  }

  return { resolved, unresolved };
}

// ── Tier 2 — one LLM call that places every due fact (names only) ─────────
//
// The call decides, per fact, WHERE its news should come from (fact places),
// and whether the fact itself names that place (then it is also a `locations`
// candidate). Names in, names out: the model never sees or writes a code;
// `placeFromNames` decodes.

/** One fact sent to the model. `rejected` are places the reader called wrong. */
export interface FactPlacesBatchFact {
  id: string;
  statement: string;
  rejected: string[];
}

export interface DecodedFactPlace {
  factId: string;
  /** [] when the model answered with a place the reader rejected or with nothing usable. */
  places: string[];
  location: GeoCandidate | null;
}

/** Facts whose place must be (re)decided: never a user's choice; a changed
 *  statement or own country (places_source), or a wrong-place mark. */
export function selectFactsForPlaces(
  facts: readonly (FactPlacesInput & { id: string })[],
  ownCountry: string | null,
): string[] {
  return facts
    .filter((f) => factPlacesBy(f) !== 'user')
    .filter(
      (f) =>
        f.metadata?.places_wrong !== undefined ||
        f.metadata?.places_source !== placesSourceHash(f.statement, ownCountry),
    )
    .map((f) => f.id);
}

/** The place call's gear, shared by the sweep and the tuning eval so they
 *  cannot drift. Output is bounded BY CONSTRUCTION: one named answer is ~50
 *  tokens, so perCall * 50 stays under maxTokens; a truncated reply loses the
 *  whole call and its facts stay due. */
export const FACT_PLACES_CALL = { perCall: 10, maxTokens: 700, temperature: 0.2 } as const;

const MAX_CONTEXT_FACTS = 40;
const MAX_CONTEXT_CHARS = 160;

const FACT_PLACES_SYSTEM_PROMPT = [
  'You decide where the news for each of a reader\'s interests should come from.',
  'You get the countries in the reader\'s places (the one they live in first), everything they told Mera, and a numbered list of facts.',
  'For each fact pick ONE place and its level:',
  '  • "anywhere": the subject is the same news wherever you read it: a science, a technology, a field or',
  '    profession followed for its own sake, a hobby, a cuisine, world markets. "Follows climate science": anywhere.',
  '  • "bloc": a group of countries: European Union, Europe, Asia, Africa, North America, South America or Oceania.',
  '    A part of a continent ("West Africa", "Southeast Asia") is a bloc too. "Works in EU trade law": European Union.',
  '  • "country": the subject is decided by one country or happens inside it: its laws, taxes, prices, wages, pensions,',
  '    benefits, schools, health care, visas, national industries and jobs whose pay and rules the country sets, a national',
  '    league, and anything local to a town or state in it. "Pensioner" for a reader living in India: India.',
  'How to choose:',
  '  1. A place the fact names itself wins: "Daughter studies in London" is the United Kingdom even when the reader lives elsewhere.',
  '  2. Otherwise first ask whether the subject is the same news everywhere. If so, answer anywhere, wherever the reader lives.',
  '  3. If it is local to the reader, use the country the reader lives in. When unsure between a bloc and a country, pick the wider one.',
  '  4. A nationality or cuisine used as an adjective ("Greek cooking", "Japanese films") does not name a place. Working',
  '     for a foreign or remote employer does not move the subject.',
  '  5. A team, league or competition is news where it plays: a club\'s or a league\'s country; a contest between',
  '     countries of one bloc is that bloc.',
  'Never pick a place the reader said was wrong for that fact.',
  'Write every place as its English name, never as a code. Never answer a city, a state or a region: answer its country.',
  '"named" is true only when the fact itself names the place, otherwise false.',
  'Answer every fact once and reuse the given ids exactly.',
  '',
  'Respond with STRICT JSON only, no prose:',
  '{"facts":[{"id":"<id>","level":"country","bloc":null,"country":"India","named":false}]}',
].join('\n');

/** The single batched request. Places travel as names; ids are fact ids. */
export function buildFactPlacesRequest(input: {
  batch: readonly FactPlacesBatchFact[];
  otherFacts: readonly string[];
  /** Alpha-2 codes, the reader's own country first. */
  readerCountries: readonly string[];
}): { systemPrompt: string; prompt: string } {
  const placeLines = [...new Set(input.readerCountries.map((c) => (c ?? '').trim().toUpperCase()))]
    .map((c) => describePlace(c))
    .filter((n): n is string => !!n)
    .map((n) => `- ${n}`);
  const contextLines = input.otherFacts
    .slice(0, MAX_CONTEXT_FACTS)
    .map((s) => `- ${s.trim().slice(0, MAX_CONTEXT_CHARS)}`);
  const factLines = input.batch.map((f) => {
    const rejected = f.rejected.map(describePlace).filter((n): n is string => !!n);
    const note = rejected.length > 0 ? ` (the reader said this place is wrong: ${rejected.join('; ')})` : '';
    return `[${f.id}] ${f.statement}${note}`;
  });
  return {
    systemPrompt: FACT_PLACES_SYSTEM_PROMPT,
    prompt: [
      'Reader\'s countries:',
      ...(placeLines.length > 0 ? placeLines : ['- none known']),
      '',
      'Everything the reader told Mera:',
      ...(contextLines.length > 0 ? contextLines : ['- nothing else']),
      '',
      'Facts to place:',
      ...factLines,
    ].join('\n'),
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * Decodes the model's JSON. A malformed reply → []. Rows with an id outside the
 * batch, a repeated id, or names that do not resolve are dropped. A rejected
 * place decodes to `places: []`. A region or city answer reads as its country.
 * A `locations` candidate needs `named` and a country inside `allowedAlpha2`.
 */
export function decodeFactPlaces(
  raw: string,
  batch: readonly FactPlacesBatchFact[],
  allowedAlpha2: ReadonlySet<string>,
): DecodedFactPlace[] {
  const match = (raw ?? '').trim().match(/\{[\s\S]*\}/);
  if (!match) return [];
  let root: Record<string, unknown> | null;
  try {
    root = asRecord(JSON.parse(match[0]));
  } catch {
    return [];
  }
  const rows = root && Array.isArray(root.facts) ? root.facts : null;
  if (!rows) return [];

  const byId = new Map(batch.map((f) => [f.id, f]));
  const out: DecodedFactPlace[] = [];
  for (const row of rows) {
    const rec = asRecord(row);
    const id = typeof rec?.id === 'string' ? rec.id : null;
    const fact = id ? byId.get(id) : undefined;
    if (!rec || !id || !fact || out.some((o) => o.factId === id)) continue;
    const named = placeFromNames(rec);
    if (!named) continue;
    const place = toCountryLevel(named);
    const rejected = normalizePlaces(fact.rejected).map(toCountryLevel).includes(place);

    let location: GeoCandidate | null = null;
    const country = parsePlace(place)?.country;
    if (!rejected && country && rec.named === true && allowedAlpha2.has(country)) {
      location = { countryCode: country, sourceFactId: id };
    }
    out.push({ factId: id, places: rejected ? [] : [place], location });
  }
  return out;
}

// ── Reconcile ─────────────────────────────────────────────────────────────

const placeKey = (countryCode: string, city: string | null): string =>
  `${(countryCode ?? '').toUpperCase()}|${(city ?? '').trim().toLowerCase().replace(/\s+/g, ' ')}`;

/** One candidate per country: the first. */
function collapseByCountry(candidates: GeoCandidate[]): GeoCandidate[] {
  const best = new Map<string, GeoCandidate>();
  for (const c of candidates) {
    const cc = c.countryCode.toUpperCase();
    if (!best.has(cc)) best.set(cc, { ...c, countryCode: cc });
  }
  return Array.from(best.values());
}

export { placeKey };

/**
 * Additive, non-destructive plan.
 *  • A place with no existing row → `add`.
 *  • A place that already has a row → no op: the sweep never changes a row,
 *    hand-added or derived.
 *  • NEVER a delete.
 */
export function reconcileGeoPlan(
  existing: ExistingGeoRow[],
  candidates: GeoCandidate[],
  /** `placeKey`s the reader removed: never derived again. */
  removed: ReadonlySet<string> = new Set(),
): GeoOp[] {
  const ops: GeoOp[] = [];
  for (const candidate of collapseByCountry(candidates)) {
    // Older builds keyed a removal by city too ("GB|london"): any key of the country blocks it.
    if ([...removed].some((k) => k.startsWith(placeKey(candidate.countryCode, null)))) continue;
    // A candidate meets every row of its country, an older city row included.
    const held = existing.some((r) => (r.countryCode ?? '').toUpperCase() === candidate.countryCode);
    if (!held) ops.push({ kind: 'add', candidate });
  }
  return ops;
}
