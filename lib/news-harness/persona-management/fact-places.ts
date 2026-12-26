// news-harness — fact places (PURE, RN-free).
//
// A fact carries WHERE its news should come from in `metadata.places`:
//   GLOBAL                 anywhere
//   <Bloc value>           EU, Asia, North America, ... (lib/mera-harness Bloc)
//   CC                     a country, ISO alpha-2
//   CC|Region, CC|R|City   older values only: new writes store countries
//                          (`collapseToCountries`), and each fact's older
//                          values are collapsed once by the geo sweep
// plus `metadata.places_by` ('sweep' | 'user' | 'chat') and
// `metadata.places_source` (placesSourceHash of what the sweep decided from).
// These are NOT `locations` rows: those feed Places, World pages and headline
// scopes.
//
// No LLM ever sees or writes a code: prompts get `describeFactPlaces` /
// `factLineWithPlaces`, and model output comes back as names through
// `placeFromNames`. Bloc membership is injected (`CountriesInBloc`, built from
// place-service's map) because harness code never imports place-service.

import countries from 'i18n-iso-countries';
import enCountryNames from 'i18n-iso-countries/langs/en.json';
import type { Bloc } from '../../mera-harness/core/types';
import { getCountryName } from '../../algorithms/country-utils';
import { LIVES_IN } from '../../algorithms/lives-in';
import { isOwnCountryRow } from '../../algorithms/place-order';
import { resolveCountryCode } from './persona-migration';
import { CANONICAL_LOCATION_KEY } from '../../mera-harness/core/combined-fact';

countries.registerLocale(enCountryNames);

// ── Shapes ────────────────────────────────────────────────────────────────

export const PLACE_GLOBAL = 'GLOBAL';
export type PlaceLevel = 'global' | 'bloc' | 'country' | 'region' | 'city';
export type PlacesBy = 'sweep' | 'user' | 'chat';

export interface ParsedPlace {
  level: PlaceLevel;
  bloc?: Bloc;
  /** ISO alpha-2, upper-cased. */
  country?: string;
  region?: string;
  city?: string;
}

/** A reader's place (a `locations` row), as the harness sees it: a country. */
export interface ReaderPlace {
  countryCode: string;
}

export type CountriesInBloc = (bloc: Bloc) => readonly string[];

/** Anything with a statement and the fact's metadata (the Fact DTO fits). */
export interface FactPlacesInput {
  statement: string;
  metadata?: Record<string, unknown> | null;
}

export interface FactPlaceOption {
  place: string;
  level: PlaceLevel;
  /** English name only ("Bhopal", "India"); GLOBAL reads "Anywhere". */
  label: string;
}

// ── Bloc vocabulary ───────────────────────────────────────────────────────

// 'UK' is a Bloc value, but as a place it is the country GB (one spelling).
const PLACE_BLOCS: ReadonlySet<string> = new Set<Bloc>([
  'EU', 'EEA', 'EFTA', 'Europe', 'Asia', 'Africa',
  'North America', 'South America', 'Oceania', 'Antarctica',
]);

const BLOC_PROSE: Record<Bloc, string> = {
  EU: 'the European Union',
  EEA: 'the European Economic Area',
  EFTA: 'the European Free Trade Association',
  UK: 'the United Kingdom',
  Europe: 'Europe',
  Asia: 'Asia',
  Africa: 'Africa',
  'North America': 'North America',
  'South America': 'South America',
  Oceania: 'Oceania',
  Antarctica: 'Antarctica',
};

const BLOC_LABEL: Record<Bloc, string> = {
  ...BLOC_PROSE,
  EU: 'European Union',
  EEA: 'European Economic Area',
  EFTA: 'European Free Trade Association',
  UK: 'United Kingdom',
};

/** Longest forms first, so "European Union" is consumed before "European".
 *  Acronyms are case-sensitive ("eu" is not the EU). */
const BLOC_PATTERNS: readonly [RegExp, Bloc][] = [
  [/\bEuropean Economic Area\b/gi, 'EEA'],
  [/\bEuropean Free Trade Association\b/gi, 'EFTA'],
  [/\bEuropean Union\b/gi, 'EU'],
  [/\bEEA\b/g, 'EEA'],
  [/\bEFTA\b/g, 'EFTA'],
  [/\bEU\b/g, 'EU'],
  [/\bEurope(?:an)?\b/gi, 'Europe'],
  [/\bNorth American?\b/gi, 'North America'],
  [/\bSouth American?\b/gi, 'South America'],
  [/\bAsian?\b/gi, 'Asia'],
  [/\bAfrican?\b/gi, 'Africa'],
  [/\bOceania\b/gi, 'Oceania'],
  [/\bAntarctic(?:a)?\b/gi, 'Antarctica'],
];

const BLOC_BY_NAME: ReadonlyMap<string, Bloc> = new Map<string, Bloc>([
  ...(Object.entries(BLOC_LABEL) as [Bloc, string][]).map(([b, n]) => [n.toLowerCase(), b] as [string, Bloc]),
  ...([...PLACE_BLOCS] as Bloc[]).map((b) => [b.toLowerCase(), b] as [string, Bloc]),
]);

/** The bloc a name is, whole ("Europe", "European Union"). */
export const blocByName = (name: string): Bloc | null => BLOC_BY_NAME.get(name.trim().toLowerCase()) ?? null;

// ── Country vocabulary ────────────────────────────────────────────────────

/**
 * Nationality/adjectival forms → alpha-2. The curated country-name map only
 * matches nouns, so "Follows Brazilian football" resolves nothing without this.
 * Hand-curated, therefore allowed in a free position (geo-derivation tier 1).
 */
export const DEMONYMS: Record<string, string> = {
  'dutch': 'NL', 'german': 'DE', 'french': 'FR', 'spanish': 'ES',
  'portuguese': 'PT', 'italian': 'IT', 'belgian': 'BE', 'austrian': 'AT',
  'swiss': 'CH', 'british': 'GB', 'english': 'GB', 'scottish': 'GB',
  'welsh': 'GB', 'irish': 'IE', 'polish': 'PL', 'ukrainian': 'UA',
  'russian': 'RU', 'czech': 'CZ', 'slovak': 'SK', 'hungarian': 'HU',
  'romanian': 'RO', 'bulgarian': 'BG', 'greek': 'GR', 'turkish': 'TR',
  'swedish': 'SE', 'norwegian': 'NO', 'danish': 'DK', 'finnish': 'FI',
  'icelandic': 'IS', 'estonian': 'EE', 'latvian': 'LV', 'lithuanian': 'LT',
  'croatian': 'HR', 'serbian': 'RS', 'slovenian': 'SI',
  'american': 'US', 'canadian': 'CA', 'mexican': 'MX', 'brazilian': 'BR',
  'argentine': 'AR', 'argentinian': 'AR', 'chilean': 'CL', 'colombian': 'CO',
  'peruvian': 'PE', 'uruguayan': 'UY',
  'indian': 'IN', 'chinese': 'CN', 'japanese': 'JP', 'korean': 'KR',
  'south korean': 'KR', 'indonesian': 'ID', 'thai': 'TH', 'vietnamese': 'VN',
  'filipino': 'PH', 'philippine': 'PH', 'malaysian': 'MY', 'singaporean': 'SG',
  'taiwanese': 'TW', 'pakistani': 'PK', 'bangladeshi': 'BD',
  'sri lankan': 'LK', 'nepali': 'NP', 'nepalese': 'NP',
  'israeli': 'IL', 'saudi': 'SA', 'emirati': 'AE', 'qatari': 'QA',
  'kuwaiti': 'KW', 'jordanian': 'JO', 'lebanese': 'LB', 'iranian': 'IR',
  'iraqi': 'IQ', 'egyptian': 'EG', 'nigerian': 'NG', 'south african': 'ZA',
  'kenyan': 'KE', 'ethiopian': 'ET', 'ghanaian': 'GH', 'moroccan': 'MA',
  'tunisian': 'TN', 'algerian': 'DZ', 'tanzanian': 'TZ', 'ugandan': 'UG',
  'australian': 'AU', 'new zealander': 'NZ',
};

/** A country name, alias or demonym → alpha-2, or null. Never accepts a code. */
export function countryFromName(name: string): string | null {
  const n = (name ?? '').trim();
  if (!n) return null;
  const lower = n.toLowerCase();
  const code = resolveCountryCode(n) ?? DEMONYMS[lower] ?? countries.getAlpha2Code(n, 'en') ?? null;
  return code ? code.toUpperCase() : null;
}

export function countryName(alpha2: string): string {
  const a3 = countries.alpha2ToAlpha3(alpha2);
  return a3 ? getCountryName(a3) : alpha2;
}

// ── Parse / normalize ─────────────────────────────────────────────────────

const MAX_PART_CHARS = 80;

function cleanPart(s: string | undefined | null): string {
  const t = (s ?? '').trim().replace(/\s+/g, ' ');
  return t.length <= MAX_PART_CHARS ? t : '';
}

/** One stored value → its parts, or null when malformed. */
export function parsePlace(raw: string): ParsedPlace | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value === PLACE_GLOBAL) return { level: 'global' };
  if (value === 'UK') return { level: 'country', country: 'GB' };
  if (PLACE_BLOCS.has(value)) return { level: 'bloc', bloc: value as Bloc };
  const parts = value.split('|');
  const cc = parts[0];
  if (!/^[A-Z]{2}$/.test(cc) || !countries.isValid(cc)) return null;
  if (parts.length === 1) return { level: 'country', country: cc };
  const region = cleanPart(parts[1]);
  if (parts.length === 2) return region ? { level: 'region', country: cc, region } : null;
  const city = cleanPart(parts[2]);
  if (parts.length === 3 && city) {
    return region ? { level: 'city', country: cc, region, city } : { level: 'city', country: cc, city };
  }
  return null;
}

function formatPlace(p: ParsedPlace): string {
  switch (p.level) {
    case 'global': return PLACE_GLOBAL;
    case 'bloc': return p.bloc as string;
    case 'country': return p.country as string;
    case 'region': return `${p.country}|${p.region}`;
    case 'city': return `${p.country}|${p.region ?? ''}|${p.city}`;
  }
}

/** Drop malformed values, canonicalize, dedupe. A specific place outranks
 *  GLOBAL, so GLOBAL survives only alone (the UI passes ['GLOBAL'] for Anywhere). */
export function normalizePlaces(places: readonly unknown[] | null | undefined): string[] {
  const out: string[] = [];
  for (const raw of places ?? []) {
    const parsed = typeof raw === 'string' ? parsePlace(raw) : null;
    if (!parsed) continue;
    const value = formatPlace(parsed);
    if (!out.includes(value)) out.push(value);
  }
  return out.length > 1 ? out.filter((p) => p !== PLACE_GLOBAL) : out;
}

/** A region or city as its country; any other value unchanged. */
export function toCountryLevel(place: string): string {
  const p = parsePlace(place);
  return p && (p.level === 'region' || p.level === 'city') ? (p.country as string) : place;
}

/** Normalized places with every region and city replaced by its country, deduped. */
export function collapseToCountries(places: readonly unknown[] | null | undefined): string[] {
  return normalizePlaces(normalizePlaces(places).map(toCountryLevel));
}

/** True when any stored value is finer than a country (an older region or city). */
export function hasSubCountryPlace(places: readonly unknown[] | null | undefined): boolean {
  return normalizePlaces(places).some((p) => toCountryLevel(p) !== p);
}

export function factPlaces(fact: FactPlacesInput): string[] {
  const raw = fact.metadata?.places;
  return Array.isArray(raw) ? normalizePlaces(raw) : [];
}

export function factPlacesBy(fact: FactPlacesInput): PlacesBy | null {
  const by = fact.metadata?.places_by;
  return by === 'sweep' || by === 'user' || by === 'chat' ? by : null;
}

// ── Names ─────────────────────────────────────────────────────────────────

/** Prose name for prompts: "Bhopal, Madhya Pradesh, India", "the European Union". */
export function describePlace(place: string): string | null {
  const p = parsePlace(place);
  if (!p) return null;
  switch (p.level) {
    case 'global': return 'anywhere in the world';
    case 'bloc': return BLOC_PROSE[p.bloc as Bloc];
    case 'country': return countryName(p.country as string);
    case 'region': return `${p.region}, ${countryName(p.country as string)}`;
    case 'city': return [p.city, p.region, countryName(p.country as string)].filter(Boolean).join(', ');
  }
}

/** Short English label for a chip or an option: the place's own name only. */
export function placeLabel(place: string): string | null {
  const p = parsePlace(place);
  if (!p) return null;
  switch (p.level) {
    case 'global': return 'Anywhere';
    case 'bloc': return BLOC_LABEL[p.bloc as Bloc];
    case 'country': return countryName(p.country as string);
    case 'region': return p.region as string;
    case 'city': return p.city as string;
  }
}

/** Names only, never codes. Null when the fact has no places. */
export function describeFactPlaces(fact: FactPlacesInput): string | null {
  const names = factPlaces(fact).map(describePlace).filter((n): n is string => !!n);
  return names.length > 0 ? names.join('; ') : null;
}

/** City and country names of each country-level or finer place, for code that must not parse prose. */
export function factPlaceParts(fact: FactPlacesInput): { city: string | null; country: string | null }[] {
  return factPlaces(fact)
    .map(parsePlace)
    .filter((p): p is ParsedPlace => !!p?.country)
    .map((p) => ({ city: p.city ?? null, country: countryName(p.country as string) }));
}

/** The fact as every cloud prompt shows it: "<statement> (news from: <names>)". */
export function factLineWithPlaces(fact: FactPlacesInput): string {
  const names = describeFactPlaces(fact);
  return names ? `${fact.statement} (news from: ${names})` : fact.statement;
}

/**
 * A place from the names a model (or chat tool) wrote, or null when any name
 * does not resolve. `level` is 'anywhere' | 'bloc' | 'country' | 'region' | 'city'.
 */
export function placeFromNames(names: {
  level?: unknown;
  bloc?: unknown;
  country?: unknown;
  region?: unknown;
  city?: unknown;
}): string | null {
  const str = (v: unknown) => (typeof v === 'string' ? cleanPart(v) : '');
  const level = str(names.level).toLowerCase();
  if (level === 'anywhere' || level === 'global') return PLACE_GLOBAL;
  if (level === 'bloc') {
    const name = str(names.bloc).toLowerCase();
    // A part of a continent ("East Africa") is read as its continent.
    const bloc = BLOC_BY_NAME.get(name) ?? blocNamedIn(str(names.bloc))[0];
    if (bloc) return bloc === 'UK' ? 'GB' : bloc;
    return null;
  }
  if (level !== 'country' && level !== 'region' && level !== 'city') return null;
  const cc = countryFromName(str(names.country));
  if (!cc) return null;
  if (level === 'country') return cc;
  const region = str(names.region).replace(/\|/g, ' ');
  // A "region" that names a bloc ("East Africa") is part of a continent, not a subdivision.
  const regionBloc = level === 'region' ? blocNamedIn(region)[0] : undefined;
  if (regionBloc) return regionBloc;
  if (level === 'region') return region ? `${cc}|${region}` : null;
  const city = str(names.city).replace(/\|/g, ' ');
  return city ? `${cc}|${region}|${city}` : null;
}

// ── Text matching (titles, descriptions) ──────────────────────────────────

/**
 * Alpha-2 codes a text names by country name, alias or demonym. Proper nouns
 * only (an English title capitalizes them), so "turkey recipes" names nothing;
 * "US" must be upper-case. shortcut: a Title Case "Turkey Recipes" still names
 * TR; acceptable while the only caller uses it to EXEMPT a story.
 */
export function countriesNamedIn(text: string): string[] {
  const words = (text ?? '').replace(/[‘’]/g, "'").replace(/'s\b/g, '').split(/[^A-Za-zÀ-ɏ]+/).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    if (!/^[A-ZÀ-Þ]/.test(words[i])) continue;
    for (let n = Math.min(4, words.length - i); n >= 1; n--) {
      const raw = words.slice(i, i + n).join(' ');
      if (raw.toLowerCase() === 'us' && raw !== 'US') continue;
      const code = countryFromName(raw);
      if (code) {
        out.add(code);
        i += n - 1;
        break;
      }
    }
  }
  return [...out];
}

// ── The reader's home, for topic generation ─────────────────────────────────

const MAX_HOME_CHARS = 200;

export interface HomeLineFact {
  id: string;
  statement: string;
  createdAt?: string;
  /** The fact says where the reader lives ("Lives in ..."). */
  isResidence: boolean;
  /** The fact's own stored places (`metadata.places`), when known. */
  places?: readonly string[];
}

/** The country a fact's own places name first, else null. */
function ownPlaceCountry(places: readonly string[] | undefined): string | null {
  for (const raw of places ?? []) {
    const country = parsePlace(raw)?.country;
    if (country) return country;
  }
  return null;
}

/**
 * Where the reader lives, from the residence facts' own STATEMENTS (never their places, which hold
 * countries only): "Nieuw-West, Amsterdam, Netherlands". A statement that names no country gets the
 * fact's own country place, else the onboarding country. Newest first; null for a residence fact
 * itself, or with none.
 */
export function homeLineFor(factId: string, facts: readonly HomeLineFact[], homeCountry: string | null): string | null {
  if (facts.find((f) => f.id === factId)?.isResidence) return null;
  const lines = facts
    .filter((f) => f.isResidence)
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .map((f) => {
      const place = f.statement.trim().replace(LIVES_IN, '').trim().replace(/[.\s]+$/, '');
      if (countriesNamedIn(place).length > 0) return place;
      const country = ownPlaceCountry(f.places) ?? homeCountry;
      return country ? `${place}, ${countryName(country)}` : place;
    })
    .filter(Boolean);
  if (lines.length === 0) return null;
  return [...new Set(lines)].join('; ').slice(0, MAX_HOME_CHARS);
}

/** Countries that are one city or nearly so: naming the country names the home. */
const CITY_STATES: ReadonlySet<string> = new Set(['SG', 'HK', 'MO', 'MC', 'VA', 'GI', 'SM', 'LI', 'LU', 'MT', 'BH', 'DJ', 'KW', 'QA', 'PA', 'GT']);

/** Facts that open like this say where something other than the reader is. */
const NOT_A_HOME =
  /^(?:works?|working|stud(?:y|ies|ying)|learn(?:s|ing)?|follows?|following|supports?|interested|enjoys?|likes?|loves?|plays?|watches|reads?|worried|invests?|speaks?|surfs?|runs?|volunteers?|believes?|trip|flying|holiday|travel(?:s|l?ing)?|visit(?:s|ing)?|born|grew\s+up|originally|(?:my\s+|his\s+|her\s+)?(?:parents?|mother|father|mum|mom|dad|brothers?|sisters?|siblings?|grand\w+|aunts?|uncles?|cousins?|friends?))\b/i;
/** ... unless one of these is in it: "Works from home in Ede". Not read in a relative's fact. */
const HOME_WORD = /\b(?:home|house|apartment|flat|live[sd]?|living|based|resid\w+|rent\w*|mov(?:e|es|ed|ing)|relocat\w+|commut\w+|neighbou?rhood)\b/i;
const RELATIVE = /^(?:my\s+|his\s+|her\s+)?(?:parents?|mother|father|mum|mom|dad|brothers?|sisters?|siblings?|grand\w+|aunts?|uncles?|cousins?|friends?)\b/i;
/** Facts are stored in English, except one the reader saved or edited in their own words. So: "live" in
 *  the languages written in plain letters, then any other alphabet or lower-case accented word. */
const LIVE_ELSEWHERE =
  /\b(?:woon\w*|wohn\w*|lebe|lebt|habit(?:e|o|a|ons|ant)|viv(?:e|o|ons|em)|mor[ao]|abit[oa]|bor|asun|asuu|lakom|lakik|mieszka\w*|bydl\w*|locuies\w*|ziv\w+|gyven\w*|elan|elab|tinggal|nakatira)\b/i;
const NOT_ENGLISH_LETTERS = /[\u0370-\u1DFF\u3040-\uD7AF]|(?<!\p{L})\p{Ll}*(?![a-z])\p{Ll}/u;
const NAME = String.raw`\p{Lu}[\p{L}-]+(?:\s+\p{Lu}[\p{L}-]+)*`;
const NAMES = new RegExp(String.raw`(?<=[^\p{L}])${NAME}`, 'gu');
/** Not "at": that is an employer ("Nurse at Philips"), unless a home word is there too. */
const PLACE_AFTER_PREPOSITION = new RegExp(String.raw`(?<!\p{L})(?:[Ii]n|[Nn]ear|[Aa]round|[Oo]utside|[Ff]rom|to|te|bij|uit|aus|nach|en|em|di)\s+(?:the\s+)?(${NAME})`, 'gu');
/** "renting near utrecht" */
const LIVES_IN_LOWER_CASE = /\b(?:live[sd]?|living|based|resid\w+|rent\w*|moved|moving|relocat\w+)\s+(?:in|at|near|to|around|outside)\s+(?!(?:an?|my|the)\b)(\p{Ll}+)/giu;
const MONTH_OR_DAY = /^(?:January|February|March|April|May|June|July|August|September|October|November|December|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day)\b/;

/** Could this fact say where the reader lives in words `countryOnlyHome` does not read: "Based in
 *  Amsterdam", "Woont in Den Haag"? A name alone is no place: "Drives a Tesla". */
function couldNameHome(statement: string): boolean {
  const homeWord = HOME_WORD.test(statement);
  if (NOT_A_HOME.test(statement) && (RELATIVE.test(statement) || !homeWord)) return false;
  if (LIVE_ELSEWHERE.test(statement) || NOT_ENGLISH_LETTERS.test(statement)) return true;
  const names = homeWord
    ? [...(statement.match(NAMES) ?? []), ...[...statement.matchAll(LIVES_IN_LOWER_CASE)].map((m) => m[1])]
    : [...statement.matchAll(PLACE_AFTER_PREPOSITION)].map((m) => m[1]);
  return names.some((n) => !MONTH_OR_DAY.test(n) && countriesNamedIn(n).length === 0);
}

/** The lines without the prompt's own suffixes. Other brackets can hold a place. */
export const withoutPromptSuffixes = (statement: string) => statement.replace(/\s*\((?:news from:|added )[^)]*\)/g, '');

/**
 * The countries (alpha-2) and blocs a reader calls home when their facts name no city, region or town
 * for it ("Lives in the Netherlands"). Null when a fact names a finer home, when one could name a home
 * this cannot read, and when no fact gives a home at all.
 */
export function countryOnlyHome(statements: readonly string[]): { countries: string[]; blocs: Bloc[] } | null {
  const home = { countries: [] as string[], blocs: [] as Bloc[] };
  const take = (parts: string[]): boolean =>
    parts.every((raw) => {
      if (raw.includes('(')) return false; // the country lookup would skip the brackets
      const name = raw.trim().replace(/^the\s+/i, '');
      const bloc = BLOC_BY_NAME.get(name.toLowerCase());
      if (bloc && bloc !== 'UK') return home.blocs.push(bloc) > 0;
      const code = countryFromName(name);
      return !!code && !CITY_STATES.has(code) && home.countries.push(code) > 0;
    });
  let found = false;
  for (const raw of statements) {
    const s = withoutPromptSuffixes(raw).trim().replace(/[.\s]+$/, '');
    const m = /^(?:i\s+)?lives?\s+in\s+(.+)$/i.exec(s);
    if (!m) {
      if (couldNameHome(s)) return null;
      continue;
    }
    if (!take([m[1]]) && !take(m[1].replace(/\s+and\s+(?:i\s+)?(?:work|am|have|study)\w*\b.*$/i, '').split(','))) return null;
    found = true;
  }
  return found ? home : null;
}

/** Blocs a text names ("European Union", "EU", "Asian"). Never 'UK': that is a country. */
export function blocNamedIn(text: string): Bloc[] {
  let rest = text ?? '';
  const out: Bloc[] = [];
  for (const [re, bloc] of BLOC_PATTERNS) {
    re.lastIndex = 0;
    if (!re.test(rest)) continue;
    if (!out.includes(bloc)) out.push(bloc);
    re.lastIndex = 0;
    rest = rest.replace(re, ' ');
  }
  return out;
}

// ── Sweep bookkeeping and matching ────────────────────────────────────────

/** Bump to make every fact re-decide once (a prompt or decoder change).
 *  p2: places are countries only. */
const PLACES_SWEEP_VERSION = 'p2';

/** What the sweep decided a fact's place from: the statement plus the reader's
 *  own country (`ownCountry`). */
export function placesSourceHash(statement: string, ownCountry: string | null): string {
  const own = (ownCountry ?? '').trim().toLowerCase();
  const joined = `${PLACES_SWEEP_VERSION}\n${(statement ?? '').trim()}\n${own}`;
  let hash = 5381;
  for (let i = 0; i < joined.length; i++) hash = ((hash << 5) + hash + joined.charCodeAt(i)) | 0;
  return `${PLACES_SWEEP_VERSION}:${(hash >>> 0).toString(36)}`;
}

/** Does a fact's place list cover a country? null when there are no places
 *  (the caller decides; the location rule treats unknown as exempt). */
export function placesCoverCountry(
  places: readonly string[],
  alpha2: string,
  countriesInBloc: CountriesInBloc,
): boolean | null {
  const parsed = normalizePlaces(places).map(parsePlace).filter((p): p is ParsedPlace => !!p);
  if (parsed.length === 0) return null;
  const cc = (alpha2 ?? '').trim().toUpperCase();
  return parsed.some(
    (p) =>
      p.level === 'global' ||
      p.country === cc ||
      (p.level === 'bloc' && countriesInBloc(p.bloc as Bloc).includes(cc)),
  );
}

/** What a fact's topics depend on: its countries (at any depth), blocs or
 *  GLOBAL. Topics regenerate only when this changes. shortcut: a bloc is its
 *  own key, not its members; upgrade if a bloc-to-country move must not regenerate. */
export function placesCoverageKey(places: readonly string[]): string {
  const keys = normalizePlaces(places).map((p) => {
    const parsed = parsePlace(p);
    return parsed?.country ?? parsed?.bloc ?? PLACE_GLOBAL;
  });
  return [...new Set(keys)].sort().join(',');
}

/**
 * "Where should news for <fact> come from?" options: the reader's countries in
 * the order given, then GLOBAL last.
 */
export function suggestFactPlaceOptions(
  _fact: FactPlacesInput,
  locations: readonly ReaderPlace[],
): FactPlaceOption[] {
  const options: FactPlaceOption[] = [];
  for (const place of normalizePlaces(locations.map((l) => (l.countryCode ?? '').trim().toUpperCase()))) {
    if (parsePlace(place)?.level !== 'country') continue;
    options.push({ place, level: 'country', label: placeLabel(place) as string });
  }
  options.push({ place: PLACE_GLOBAL, level: 'global', label: 'Anywhere' });
  return options;
}

// ── The reader's own country ──────────────────────────────────────────────

export interface OwnCountryFact {
  readonly id: string;
  readonly statement: string;
  readonly questionnaireAttribute?: string | null;
  readonly metadata?: Record<string, unknown> | null;
  readonly createdAt?: Date | string | number | null;
}

export interface OwnCountryPlace {
  readonly countryCode: string;
  readonly city?: string | null;
  readonly provenance?: string | null;
  readonly role?: string | null;
  readonly sourceFactId?: string | null;
}

function isResidenceFact(f: OwnCountryFact): boolean {
  return f.questionnaireAttribute === CANONICAL_LOCATION_KEY || LIVES_IN.test(f.statement ?? '');
}

/** The country a statement names, by the geo sweep's text rules (no model).
 *  shortcut: country names only ("Lives in Berlin, Germany"); a bare city needs the cloud sweep. */
function countryInStatement(fact: OwnCountryFact): string | null {
  // Lazy: geo-derivation imports this module.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { deriveCountriesFromFacts } = require('./geo-derivation') as typeof import('./geo-derivation');
  return deriveCountriesFromFacts([{ id: fact.id, statement: fact.statement ?? '' }]).resolved[0]?.countryCode ?? null;
}

const timeOf = (f: OwnCountryFact): number => (f.createdAt == null ? 0 : new Date(f.createdAt).getTime() || 0);

/**
 * The reader's own country (alpha-2), or null. There is no marked home: the
 * newest residence fact decides (its first country place, else the place row it
 * made, else the country its statement names), else the onboarding country (a
 * city-less row the reader typed, `isOwnCountryRow`).
 */
export function ownCountry(facts: readonly OwnCountryFact[], places: readonly OwnCountryPlace[]): string | null {
  const residence = facts.filter(isResidenceFact).sort((a, b) => timeOf(b) - timeOf(a));
  for (const fact of residence) {
    const raw = fact.metadata?.places;
    for (const p of Array.isArray(raw) ? raw : []) {
      const country = typeof p === 'string' ? parsePlace(p)?.country : undefined;
      if (country) return country;
    }
    const row = places.find((l) => l.sourceFactId === fact.id && l.countryCode);
    if (row) return row.countryCode.toUpperCase();
    // On-device or with Mera AI off a fact gets no places, and a country another
    // row already holds gets no row of its own: read the statement itself.
    const parsed = countryInStatement(fact);
    if (parsed) return parsed;
  }
  const typed = places.find((l) => isOwnCountryRow(l) && l.countryCode);
  return typed ? typed.countryCode.toUpperCase() : null;
}

/**
 * The reader's places in their one order: rows of the reader's own country
 * first, then the rest in the order given, which callers keep as the order the
 * places were added. Stable.
 */
export function ownCountryFirst<T extends { readonly countryCode: string }>(places: readonly T[], own: string | null): T[] {
  if (!own) return [...places];
  const isOwn = (p: T) => (p.countryCode ?? '').toUpperCase() === own;
  return [...places.filter(isOwn), ...places.filter((p) => !isOwn(p))];
}
