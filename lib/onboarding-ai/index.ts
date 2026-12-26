// The onboarding model tasks. React-free. Each takes the reader's language and a stop signal and
// returns null when skipped or unreachable, so a screen falls back to what it has.
import { comparableStatement } from '../mera-harness/core/prose';
import type { Place } from '../mera-harness';
import { searchNews } from '../news-search/search-news-service';
import { lookupPlace } from '../place-service';
import { allLatin, cleanModelText, isNonLatin, namesKept, records, text } from './clean';
import { FACT_KINDS, MAX_FACT_VERSIONS, MAX_FOLLOW_HEADLINES, MAX_FOLLOW_OPTIONS, MAX_FOLLOW_SEARCHES, MAX_HINTS, MAX_PLACES, MAX_TODAY_TOPICS, type FactKind } from './prompts';
import { runTask, type OnboardingCallOptions } from './run';

export { cleanModelText } from './clean';
export type { OnboardingCallOptions } from './run';
export { suggestFollowIdeas, warmWorldStories, type FollowIdea, type FollowIdeas } from './follow-ideas';

/** `name` is English, for prompts; `code` is ISO alpha-2, for place lookups. */
export interface OnboardingCountry {
  code: string;
  name: string;
  /** Picked for its news; the reader has not said they live there. */
  newsOnly?: boolean;
}

export interface FollowSuggestion {
  label: string;
  search: string;
  own?: true;
}

export interface PlaceSuggestion {
  name: string;
  kind: string;
  city: Place;
}

export interface FactVersion {
  display: string;
  statement: string;
  skillId: string;
  /** Which fact of the typed text this reads, when the text holds several: absent for the first, 1 for
   *  the second. Readings of one part are alternatives; different parts are separate facts. */
  part?: number;
  /** On the first version only: one question for a missing detail that changes which news matters,
   *  with 2 or 3 likely answers. Cloud only. */
  ask?: { question: string; options: string[] };
  /** This version says all the reader typed and nothing else, so their own words need no row beside it.
   *  Set only when it is the one reading of a text holding one thing, with its names unchanged but for a
   *  typing slip. */
  same?: true;
}

const norm = comparableStatement;

function hints(value: unknown, max: number): string[] {
  const list = (value as { hints?: unknown } | null)?.hints;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of Array.isArray(list) ? list : []) {
    const t = text(h);
    if (t && !seen.has(norm(t))) {
      seen.add(norm(t));
      out.push(t);
    }
  }
  return out.slice(0, max);
}

/** `headline` counts from 1 through the country's headlines, then the world's; 0 is no headline (a place). */
export interface HotStory {
  label: string;
  headline: number;
}

function hotStories(value: unknown): HotStory[] {
  const seen = new Set<string>();
  const out: HotStory[] = [];
  for (const r of records(value, 'hints')) {
    const label = text(r.text);
    if (!label || seen.has(norm(label))) continue;
    seen.add(norm(label));
    const n = Number(r.headline);
    out.push({ label, headline: Number.isInteger(n) && n > 0 ? n : 0 });
  }
  return out.slice(0, MAX_TODAY_TOPICS);
}

type HotInput = { country: OnboardingCountry; headlines: readonly string[]; world?: readonly string[] };

/** The hottest stories to follow, from today's headlines: the country's, then the world's. */
export async function suggestHotStories(input: HotInput, opts: OnboardingCallOptions): Promise<HotStory[] | null> {
  const ask = () => runTask({ task: 'follow-hints', country: input.country.name, headlines: input.headlines, world: input.world }, opts);
  const value = await ask();
  if (value === null) return null;
  let out = hotStories(value);
  // The same levers as completeFollow: one more ask when nothing came back in the reader's script,
  // then only the hints in that script (an English hint under a Hindi page reads as a mistake).
  if (!isNonLatin(opts.language)) return out;
  if (out.length > 0 && out.every((s) => allLatin(s.label))) {
    const again = await ask();
    if (again !== null) out = hotStories(again);
  }
  const inScript = out.filter((s) => !allLatin(s.label));
  return inScript.length > 0 ? inScript : out;
}

/** `suggestHotStories` as its labels alone. */
export async function suggestFollowHints(input: HotInput, opts: OnboardingCallOptions): Promise<string[] | null> {
  const stories = await suggestHotStories(input, opts);
  return stories && stories.map((s) => s.label);
}

/** A dated search stops matching when the year turns; the prompt's rule alone did not hold it. */
const undated = (v: unknown) => text(text(v).replace(/\b(19|20)\d{2}\b/g, ''));

/** How long a suggestion waits for the news search. */
const NEWS_WAIT_MS = 2500;

/** Headlines Mera has on each search, the best of every search first; null when none of them answered. */
async function headlinesOn(searches: readonly string[]): Promise<string[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), NEWS_WAIT_MS);
  });
  // A failure here is no failed feed sync.
  const found = await Promise.all(searches.map((s) => Promise.race([searchNews(s, undefined, { noSyncStatus: true }), late])));
  clearTimeout(timer);
  const lists = found.flatMap((r) => (r?.ok ? [r.hits.map((h) => text(h.title_en)).filter(Boolean)] : []));
  if (lists.length === 0) return null;
  const longest = Math.max(...lists.map((l) => l.length));
  const ranked = Array.from({ length: longest }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat();
  return [...new Set(ranked)].slice(0, MAX_FOLLOW_HEADLINES);
}

// The typed text is not taken: a model row equal to it replaces the reader's own row.
function followRows(value: unknown, picked: readonly string[], headlines: number): FollowSuggestion[] {
  const taken = new Set(picked.map(norm));
  const rows: FollowSuggestion[] = [];
  for (const r of records(value, 'options')) {
    const label = text(r.label);
    const search = undated(r.search);
    // A story no headline shows is from the model's memory: a follow of it would find nothing.
    const n = Number(r.headline);
    if (!Number.isInteger(n) || n < 1 || n > headlines) continue;
    if (!label || !search || taken.has(norm(label)) || taken.has(norm(search))) continue;
    taken.add(norm(label)).add(norm(search));
    rows.push({ label, search });
    if (rows.length === MAX_FOLLOW_OPTIONS) break;
  }
  return rows;
}

/**
 * Story options for what the reader has typed: the typed text first, unless Mera has a row for the same
 * words. Mera names what the words mean, searches its own news for that, and offers only stories those
 * headlines show, so a pick has news behind it. Null when the model or the news search did not answer.
 */
export async function completeFollow(
  input: { typed: string; country: OnboardingCountry; picked: readonly string[] },
  opts: OnboardingCallOptions,
): Promise<FollowSuggestion[] | null> {
  const typed = input.typed.trim();
  if (!typed) return null;
  const own: FollowSuggestion = { label: typed, search: typed, own: true };
  const meaning = await runTask({ task: 'follow-search', country: input.country.name, typed }, opts);
  if (meaning === null) return null;
  const said = (meaning as { searches?: unknown }).searches;
  // What the reader is typing never goes to the server as it is, only what it was taken to mean.
  const meant = [...new Map((Array.isArray(said) ? said : []).map(undated).map((s) => [norm(s), s])).values()]
    .filter((s) => s && norm(s) !== norm(typed))
    .slice(0, MAX_FOLLOW_SEARCHES);
  if (meant.length === 0) return [own];
  const headlines = await headlinesOn(meant);
  if (headlines === null) return null;
  if (headlines.length === 0) return [own];
  const ask = () => runTask({ task: 'follow-complete', country: input.country.name, typed, meant, headlines, picked: input.picked }, opts);
  const value = await ask();
  if (value === null) return null;
  let rows = followRows(value, input.picked, headlines.length);
  // The model fails the language a whole answer at a time (a story known by an English name came back
  // all English on 1 to 3 of 15 Hindi calls even with the rule last), so one more ask is the lever.
  const nonLatin = isNonLatin(opts.language);
  if (nonLatin && rows.length > 0 && rows.every((r) => allLatin(r.label))) {
    const again = await ask();
    if (again !== null) rows = followRows(again, input.picked, headlines.length);
  }
  // A mixed answer (seen on device, through the router) keeps only its rows in the reader's script.
  const inScript = nonLatin ? rows.filter((r) => !allLatin(r.label)) : rows;
  const mera = inScript.length > 0 ? inScript : rows;
  // Mera's row for the same words wins; otherwise the reader's own words lead.
  if (mera.some((r) => norm(r.label) === norm(typed))) return mera;
  return [own, ...mera];
}

/** Endings for "I ...", in the reader's language. */
export async function suggestFactHints(
  input: { country: OnboardingCountry; place?: string | null },
  opts: OnboardingCallOptions,
): Promise<string[] | null> {
  const value = await runTask({ task: 'fact-hints', country: input.country.name, place: input.place }, opts);
  return value === null ? null : hints(value, MAX_HINTS);
}

/** Places the place search does not know, each tied to a city the place service resolves; others are dropped. */
export async function suggestPlaces(
  input: { typed: string; country: OnboardingCountry },
  opts: OnboardingCallOptions,
): Promise<PlaceSuggestion[] | null> {
  const typed = input.typed.trim();
  if (!typed) return null;
  const value = await runTask({ task: 'places', country: input.country.name, typed }, opts);
  if (value === null) return null;
  const rows = records(value, 'places')
    .map((r) => ({ name: text(r.name), kind: text(r.kind), city: text(r.city) }))
    .filter((r) => r.name && r.city)
    .slice(0, MAX_PLACES);
  const resolved = new Map<string, Promise<Place | null>>();
  for (const { city } of rows) {
    if (resolved.has(norm(city))) continue;
    resolved.set(
      norm(city),
      lookupPlace(city, input.country.code).then(
        (res) => (res.status === 'resolved' ? res.places.find((p) => norm(p.locality) === norm(city)) ?? res.places[0] ?? null : null),
        () => null,
      ),
    );
  }
  const out: PlaceSuggestion[] = [];
  for (const r of rows) {
    const city = await resolved.get(norm(r.city));
    if (city) out.push({ name: r.name, kind: r.kind, city });
  }
  return out;
}

const HOME_KIND_WORDS = new Set(['home', 'location', 'residency']);

/** What the reader typed after "I", as up to three readings per fact (a text can hold several facts):
 *  shown text, English statement, topic skill. The first fact's readings come first. */
function readAsk(raw: unknown): FactVersion['ask'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const question = text((raw as { question?: unknown }).question);
  const list = (raw as { options?: unknown }).options;
  const options = [...new Set((Array.isArray(list) ? list : []).map(text).filter(Boolean))].slice(0, 3);
  return question && options.length >= 1 ? { question, options } : null;
}

export async function cleanFact(
  input: { typed: string; country: OnboardingCountry; place?: string | null },
  opts: OnboardingCallOptions,
): Promise<FactVersion[] | null> {
  const typed = input.typed.trim();
  if (!typed) return null;
  const value = await runTask({ task: 'clean-fact', country: input.country.name, newsOnly: input.country.newsOnly, typed, place: input.place }, opts);
  if (value === null) return null;
  const seen = new Set<string>();
  const parts = new Map<number, FactVersion[]>();
  for (const r of records(value, 'versions')) {
    // A profile line starts with a capital whatever the model wrote; prompt wording alone did not hold it.
    const raw = text(r.statement);
    const statement = raw.charAt(0).toUpperCase() + raw.slice(1);
    const key = norm(statement);
    if (!statement || seen.has(key)) continue;
    // `fact` counts from 1; anything else is the first fact.
    const n = Number(r.fact);
    const part = Number.isInteger(n) && n >= 1 && n <= MAX_FACT_VERSIONS ? n - 1 : 0;
    const versions = parts.get(part) ?? [];
    if (versions.length === MAX_FACT_VERSIONS) continue;
    seen.add(key);
    // The cloud reply is read loose on the kind; a home written another way must not lose the home key.
    const said = String(r.kind ?? '').trim().toLowerCase();
    const named = HOME_KIND_WORDS.has(said) ? 'residence' : said;
    const kind = (FACT_KINDS as readonly string[]).includes(named) ? (named as FactKind) : 'generic';
    const same = String(r.same) === 'true';
    versions.push({ display: text(r.display) || statement, statement, skillId: `topics/${kind}`, ...(part > 0 ? { part } : {}), ...(same ? { same } : {}) });
    parts.set(part, versions);
  }
  // Renumbered in order, so a reply that skipped a number still leads with its first fact.
  const out: FactVersion[] = [...parts.keys()].sort((a, b) => a - b).flatMap((k, i) =>
    parts.get(k)!.map((v) => {
      const { part: _part, ...rest } = v;
      return i > 0 ? { ...rest, part: i } : rest;
    }),
  );
  // The model calls a reading the same even when it dropped something, so its word alone is not enough:
  // it also lists what the text holds, and anything short of one thing keeps the reader's words.
  const things = (value as { things?: unknown } | null)?.things;
  const whole = out.length === 1 && Array.isArray(things) && things.length === 1 && namesKept(typed, out[0].statement);
  if (!whole) for (const v of out) delete v.same;
  const ask = readAsk((value as { ask?: unknown } | null)?.ask);
  if (ask && out.length > 0) out[0] = { ...out[0], ask };
  return out;
}
