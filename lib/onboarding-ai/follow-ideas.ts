// The first rows of "I want to follow": about eight open stories, big and small in turn. Two asks run side
// by side. One names the stories the whole world follows, from what the model knows, so a search on Mera's
// news keeps only those still in the news; the other picks from today's headlines, which are Mera's own.
import { ArticleService } from '../article-service';
import { searchNews } from '../news-search/search-news-service';
import { followSearchText } from '../tracking/follow-search-text';
import { allLatin, isNonLatin, records, text, undated } from './clean';
import { headlineShows, type PoolHeadline } from './follow-match';
import { MAX_HINT_HEADLINES, MAX_TODAY_HEADLINES, STORY_KINDS } from './prompts';
import { runTask, type OnboardingCallOptions } from './run';

/** `label` is on screen, in the reader's language; `search` is what a follow of it looks for, in English. */
export interface FollowIdea {
  label: string;
  search: string;
}

export interface FollowIdeas {
  rows: FollowIdea[];
  /** Today's rows and the world's checked ones are both in; a half answer is for now, not one to keep. */
  complete: boolean;
}

interface WorldStories {
  wars: FollowIdea[];
  affairs: FollowIdea[];
  disputes: FollowIdea[];
}
type TodayStories = { national: FollowIdea[]; small: FollowIdea[] };

/**
 * A story in the news brings 8 or more; one that is over, or never was, 0 to 4. The search reaches back a
 * week, but articles are kept for 48 hours unless a followed story holds them, so count on two days.
 */
const MIN_ARTICLES = 5;
/** How long today's rows wait for the world's stories to be named and checked. */
export const WORLD_WAIT_MS = 1200;
const MAX_ROWS = 8;
/** Headlines fetched per checked story of the world; there are at most eight such stories. */
const TITLES_PER_STORY = 20;
const DROPPED_KINDS = new Set(['crime', 'accident', 'weather']);
const OPEN_KINDS = new Set<string>(STORY_KINDS.filter((k) => !DROPPED_KINDS.has(k)));
/** A trial for violence is often called a court case, whatever the prompt says. */
const VIOLENT = /\b(murders?|manslaughter|killings?|rapes?|stabbings?|robbery|robberies|assaults?)\b/i;

/** One readable, followable name, or null: never a bare word or "<place> news", never outside the reader's script. */
function idea(r: Record<string, unknown>, language: string): FollowIdea | null {
  const search = undated(r.search);
  const label = (language !== 'en' && text(r.text)) || search;
  if (!allLatin(search) || search.split(' ').length < 2 || followSearchText(search) !== search) return null;
  if (isNonLatin(language) && allLatin(label)) return null;
  return { label: label.charAt(0).toUpperCase() + label.slice(1), search };
}

const ideas = (list: Record<string, unknown>[], language: string): FollowIdea[] => list.flatMap((r) => idea(r, language) ?? []);

// ── The world's stories ───────────────────────────────────────────────────────

type World = { live: Promise<WorldStories | null>; titles: string[] };
/** Per day and language for the process: every country shares it. A failure is asked again. */
const worlds = new Map<string, World>();

/** Mera's news holds a story when a strict search, the one a follow makes, finds enough of it. */
async function stillNews(all: WorldStories, language: string): Promise<WorldStories | null> {
  const topics = Object.values(all).flat().map((s) => ({ text: s.search, limit: 20, strictMatch: true }));
  // Ids only, so it takes nothing from the reader's daily reading.
  const { topicResults } = await ArticleService.getArticleIdsForPersona({ topics, limitPerTopic: 20 }, language, { noSyncStatus: true });
  const found = new Map(topicResults.map((r) => [r.topicText, r.articleIds.length]));
  // Nothing at all means the search is down or empty, not that every war ended.
  if (![...found.values()].some((n) => n > 0)) return null;
  const keep = (list: FollowIdea[]) => list.filter((s) => (found.get(s.search) ?? 0) >= MIN_ARTICLES);
  return { wars: keep(all.wars), affairs: keep(all.affairs), disputes: keep(all.disputes) };
}

/** Names and checks the world's stories ahead of the rows that need them; safe to call again. */
export function warmWorldStories(language: string): World {
  const today = new Date().toISOString().slice(0, 10);
  const key = `${today}|${language}`;
  const known = worlds.get(key);
  if (known) return known;
  const named = runTask({ task: 'follow-world', today }, { language }).then((value) =>
    value === null
      ? null
      : {
          wars: ideas(records(value, 'wars'), language),
          affairs: ideas(records(value, 'affairs'), language),
          disputes: ideas(records(value, 'disputes'), language),
        });
  const live = named.then((all) => all && stillNews(all, language)).catch(() => null);
  const world: World = { live, titles: [] };
  worlds.set(key, world);
  void live.then(async (ok) => {
    if (!ok) return void worlds.delete(key);
    // The search takes nothing from the daily reading, and gets only these names: the same for every reader.
    const found = await Promise.all(Object.values(ok).flat().map((s) => searchNews(s.search, TITLES_PER_STORY, { bestEffort: true })));
    world.titles = found.flatMap((r) => (r.ok ? r.hits.map((h) => h.title_en) : [])).filter(Boolean);
  });
  return world;
}

/** Headlines of the world's long-running stories, as many as are in: nobody waits for them. */
export function worldHeadlines(language: string): PoolHeadline[] {
  const today = new Date().toISOString().slice(0, 10);
  return (worlds.get(`${today}|${language}`)?.titles ?? []).map((en) => ({ title: en, en }));
}

// ── The mix ───────────────────────────────────────────────────────────────────

// Words two different stories share without being the same story.
const COMMON = new Set(
  ('war conflict civil trial case cases court lawsuit appeal probe investigation inquiry files file release scandal dispute border trade tariffs ' +
    'talks deal crisis plan plans draft bill reform rules regulation ban bans election elections vote strike strikes protest protests price prices ' +
    'funding budget national government minister ministers party public city new team project merger export import control controls').split(' '),
);

function mix(world: WorldStories, today: TodayStories, country: string): FollowIdea[] {
  const home = new Set(country.toLowerCase().split(/[^\p{L}]+/u));
  const telling = (s: FollowIdea) =>
    s.search.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && !COMMON.has(w) && !home.has(w));
  const same = (a: FollowIdea, b: FollowIdea) => {
    const words = telling(b);
    return a.search.toLowerCase() === b.search.toLowerCase() || telling(a).some((w) => words.includes(w));
  };
  const { wars, affairs, disputes } = world;
  const big = [wars[0], affairs[0], wars[1]].filter(Boolean);
  const fresh = (list: FollowIdea[]) => list.filter((s) => !big.some((b) => same(b, s)));
  const spare = [...affairs.slice(1, 2), ...disputes, ...wars.slice(2)];
  const small = fresh(today.small);
  const national = fresh(today.national);
  const out: FollowIdea[] = [];
  const take = (...pools: FollowIdea[][]) => {
    for (const pool of pools)
      for (let s = pool.shift(); s; s = pool.shift())
        if (!out.some((o) => same(o, s!))) return void out.push(s);
  };
  // The first row is known at once, the second surprises, then big and small take turns.
  take(big, spare, national);
  take(small, national, spare);
  take(big, spare, national);
  take(small, national, spare);
  take(big, national, spare);
  take(small, national, spare);
  take(national, small, spare);
  take(national, small, spare);
  return out.slice(0, MAX_ROWS);
}

/** Stories a headline sent carries, with news still to come. */
function todayStories(value: unknown, headlines: readonly string[], country: string, language: string): TodayStories {
  const seen = new Set<number>();
  const word = (v: unknown) => text(v).toLowerCase();
  const open = (key: string) =>
    ideas(records(value, key).filter((r) => {
      const n = Number(r.headline);
      if (!Number.isInteger(n) || n < 1 || n > headlines.length || seen.has(n)) return false;
      if (!headlineShows(undated(r.search), headlines[n - 1], country)) return false;
      seen.add(n);
      const kind = word(r.kind);
      if (!OPEN_KINDS.has(kind) || word(r.person) === 'private' || VIOLENT.test(text(r.search))) return false;
      // The model calls a ban on a product a one-day story more often than not, and it goes on for months.
      return word(r.news) !== 'days' || kind === 'product';
    }), language);
  return { national: open('national'), small: open('small') };
}

/** Stories to follow for a reader in `country`: today's headlines there and in the world, and what the world follows. */
export async function suggestFollowIdeas(
  input: { country: { name: string }; headlines: readonly string[]; world?: readonly string[] },
  opts: OnboardingCallOptions,
): Promise<FollowIdeas | null> {
  const world = warmWorldStories(opts.language);
  const today = new Date().toISOString().slice(0, 10);
  const sent = [...input.headlines.slice(0, MAX_TODAY_HEADLINES), ...(input.world ?? []).slice(0, MAX_HINT_HEADLINES)];
  const ask = async (): Promise<TodayStories | null> => {
    const value = await runTask({ task: 'follow-today', country: input.country.name, headlines: input.headlines, world: input.world, today }, opts);
    const found = value === null ? null : todayStories(value, sent, input.country.name, opts.language);
    return found && found.national.length + found.small.length > 0 ? found : null;
  };
  // Nothing stands in for a missing answer, so a failed or an empty one is asked once more.
  const stories = (await ask()) ?? (await ask());
  const wait = new Promise<undefined>((resolve) => {
    setTimeout(resolve, WORLD_WAIT_MS);
  });
  const checked = await Promise.race([world.live, wait]);
  if (!stories && !checked) return null;
  // A half that is late, failed or empty adds nothing: what was only named has no news behind it.
  const rows = mix(checked ?? { wars: [], affairs: [], disputes: [] }, stories ?? { national: [], small: [] }, input.country.name);
  return { rows, complete: !!checked && !!stories };
}

/** Tests: forget the named stories. */
export function resetWorldStories(): void {
  worlds.clear();
}
