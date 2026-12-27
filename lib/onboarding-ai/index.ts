// The onboarding model tasks. React-free. Each takes the reader's language and a stop signal and
// returns null when skipped or unreachable, so a screen falls back to what it has.
import { comparableStatement } from '../mera-harness/core/prose';
import type { Place } from '../mera-harness';
import { isOnDeviceMode } from '../llm/on-device-gate';
import { lookupPlace } from '../place-service';
import { allLatin, cleanModelText, isNonLatin, namesKept, records, text, undated } from './clean';
import { aboutMeant, aboutTyped, headlineShows, goesOn, narrowPool, sameFollow, sharedWords, type PoolHeadline } from './follow-match';
import { followPool } from './follow-pool';
import { FACT_KINDS, MAX_FACT_VERSIONS, MAX_FOLLOW_HEADLINES, MAX_FOLLOW_OPTIONS, MAX_HINTS, MAX_PLACES, MAX_TODAY_TOPICS, type FactKind } from './prompts';
import { runTask, type OnboardingCallOptions } from './run';

export { cleanModelText } from './clean';
export type { OnboardingCallOptions } from './run';
export { namesFromPool, type PoolHeadline } from './follow-match';
export { followPool } from './follow-pool';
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
  /** A long-running story Mera knows itself, with no headline on the phone behind it: under the others. */
  known?: true;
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

/** Headlines Mera reads and what each row must show for itself. */
interface Asked {
  typed: string;
  language: string;
  /** The typed text is a published headline, and the first of `sent`. */
  headline: boolean;
  country: string;
  picked: readonly string[];
  sent: readonly PoolHeadline[];
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What a story Mera knows itself may be; a bare subject or one event is none. */
const OPEN_KNOWN = /^(dispute|court|investigation|law|plan|shortage|strike|takeover|war|crisis)$/i;

/** An accusation a headline reports, which a story's own name would state as a fact. */
const ACCUSES = /\s*\b(alleged\s+)?(cover[\s-]?ups?|hoax)\b(\s+(allegations?|claims?|accusations?))?/gi;
const fair = (v: unknown): string => undated(text(v).replace(ACCUSES, ''));

/** What someone is said to have done. From memory it names no story with a person in it, and an allegation names none at all. */
const ALLEGED = /\b(allegations?|alleged|accus\w*|guilt\w*)\b/i;
const CRIME = /\b(abus\w*|assaults?|brib\w*|corrupt\w*|crim\w*|embezzl\w*|fraud\w*|harass\w*|launder\w*|misconduct|murder\w*|rap(e|es|ist)|traffick\w*)\b/i;
const nameable = ({ label, search, person }: { label: string; search: string; person: string }): boolean => {
  const name = `${search} ${label}`;
  return person !== 'private' && !ALLEGED.test(name) && (person === 'none' || !CRIME.test(name));
};

// The typed text is not taken: a model row equal to it replaces the reader's own row.
function followRows(value: unknown, { typed, language, headline, country, picked, sent }: Asked): FollowSuggestion[] {
  const taken = new Set(picked.map(norm));
  const said = (value as { meant?: unknown } | null)?.meant;
  const meant = (Array.isArray(said) ? said : []).map(undated).filter(Boolean);
  const rows: FollowSuggestion[] = [];
  const add = (label: string, search: string, about: readonly string[], known?: true) => {
    // Two searches can carry one name on screen; the words set aside are English, so only there.
    const twin = rows.find((o) => sameFollow(o.search, search, about) || (language === 'en' && known && sameFollow(o.label, label, about, 1)));
    // A row left in Latin script is dropped later, so it takes the label that is in the reader's.
    if (twin && isNonLatin(language) && allLatin(twin.label) && label && !allLatin(label)) twin.label = label;
    if (twin || rows.length === MAX_FOLLOW_OPTIONS || !label || !search || taken.has(norm(label)) || taken.has(norm(search))) return;
    taken.add(norm(label)).add(norm(search));
    rows.push({ label, search, ...(known && { known }) });
  };
  // A name in another language cannot be mended word by word, so that row goes.
  const told = (key: string) => records(value, key).filter((r) => language === 'en' || fair(r.search) === undated(r.search));
  for (const r of told('options')) {
    const search = fair(r.search);
    const h = sent[Number(r.headline) - 1];
    if (!h) continue;
    const holds = (name: string) => headlineShows(name, h.en, country, headline ? '' : typed);
    if (!holds(search)) continue;
    if (!headline && !aboutTyped(typed, meant, h, search)) continue;
    // An English label the headline does not hold ("Glastonbury Tickets") gives way to the search it does hold.
    const named = fair(r.label);
    add(language !== 'en' || holds(named) ? named : capital(search), search, headline ? [] : [typed, ...meant]);
  }
  // Under those, the long-running stories Mera knows itself: no headline to hold them to, so only their own words.
  if (headline) return rows;
  const known = told('known')
    .filter((r) => OPEN_KNOWN.test(text(r.kind)))
    .map((r) => ({ label: fair(r.label), search: fair(r.search), person: text(r.person).toLowerCase() }))
    .filter(nameable);
  const about = [typed, country, ...sharedWords(meant), ...sharedWords(known.map((k) => k.search))];
  // From memory, the typed words again are no story; the reader's own row holds them.
  taken.add(norm(typed));
  for (const { label, search } of known) {
    if (!goesOn(typed, label, search, country) || !aboutMeant(typed, meant, label, search, country)) continue;
    if (picked.some((p) => sameFollow(p, search, about))) continue;
    // One label for every row ("Climate change") tells an English reader nothing; the search says which story it is.
    add(language === 'en' && (!label || taken.has(norm(label))) ? capital(search) : label, search, about, true);
  }
  return rows;
}

/** The longest a reader waits for suggestions; after it their own words stand alone. */
export const FOLLOW_WAIT_MS = 6_000;

/**
 * Story options for what the reader has typed: the typed text first, unless Mera has a row for the same
 * words. Then stories the headlines on the phone show (`followPool`), so a pick has news behind it, then
 * long-running ones Mera knows itself (`known`, cloud only: the phone's prompt has no room). What is typed
 * goes to no news server. `headline` says the text is itself a published headline (a story followed from its
 * article); it gets no known ones. Null when the headlines or the model did not answer in time.
 */
export async function completeFollow(
  input: { typed: string; country: OnboardingCountry; picked: readonly string[]; headline?: true },
  opts: OnboardingCallOptions,
): Promise<FollowSuggestion[] | null> {
  const typed = input.typed.trim();
  if (!typed || opts.signal?.aborted) return null;
  const own: FollowSuggestion = { label: typed, search: typed, own: true };
  // A held key is no word in any language; the model reads one into it ("mmmmm": mammals).
  if (/(\p{L})\1{3}/iu.test(typed)) return [own];
  const late = new AbortController();
  const stop = () => late.abort();
  opts.signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, FOLLOW_WAIT_MS);
  try {
    const gone = new Promise<null>((resolve) => late.signal.addEventListener('abort', () => resolve(null), { once: true }));
    const pool = await Promise.race([followPool(input.country.code, opts.language, !input.headline), gone]);
    if (late.signal.aborted || (!pool && !input.headline)) return null;
    const device = await isOnDeviceMode();
    // The phone's model has no room for the pool, so the phone picks out what could fit.
    const found = device ? narrowPool(typed, pool ?? [], MAX_FOLLOW_HEADLINES.device) : (pool ?? []);
    const sent = input.headline ? [{ title: typed, en: typed }, ...found] : found;
    if (sent.length === 0) return [own];
    const asked: Asked = { typed, language: opts.language, headline: !!input.headline, country: input.country.name, picked: input.picked, sent };
    const ask = () =>
      runTask(
        { task: 'follow-complete', country: input.country.name, typed, headlines: sent.map((h) => h.en), picked: input.picked },
        { ...opts, signal: late.signal },
      );
    const value = await ask();
    if (value === null) return null;
    let rows = followRows(value, asked);
    // The model fails the language a whole answer at a time (a story known by an English name came back
    // all English on 1 to 3 of 15 Hindi calls even with the rule last), so one more ask is the lever.
    const nonLatin = isNonLatin(opts.language);
    if (nonLatin && rows.length > 0 && rows.every((r) => allLatin(r.label))) {
      const again = await ask();
      if (again !== null) rows = followRows(again, asked);
    }
    // A mixed answer (seen on device, through the router) keeps only its rows in the reader's script.
    const inScript = nonLatin ? rows.filter((r) => !allLatin(r.label)) : rows;
    const mera = inScript.length > 0 ? inScript : rows;
    // Mera's row for the same words wins; otherwise the reader's own words lead.
    if (mera.some((r) => norm(r.label) === norm(typed))) return mera;
    return [own, ...mera];
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', stop);
  }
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

/** What the reader typed for Mera to know, as up to three readings per fact (a text can hold several facts):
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
  // The question stands on the first fact's card. On one about someone else it asked where the reader lives,
  // or was about another fact of the text.
  if (ask && out.length > 0 && out[0].skillId !== 'topics/family') out[0] = { ...out[0], ask };
  return out;
}
