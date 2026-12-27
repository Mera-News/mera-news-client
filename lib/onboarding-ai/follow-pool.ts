// The headlines typed suggestions are held to: the country's, the world's and the reader's added towns',
// fetched in one go when a follow blank opens, and those of the world's long-running stories. The requests
// are the same whatever is typed, and what is typed is matched here, on the phone.
import { ArticleService, type HeadlineTitle } from '../article-service';
import { PLACE_TABS_ENABLED } from '../config/feature-gates';
import { getBrowsePlaces, isRegion } from '../explore/browse-places';
import { alpha2ToAlpha3 } from '../explore/scopes';
import { isOnDeviceMode } from '../llm/on-device-gate';
import { warmWorldStories, worldHeadlines } from './follow-ideas';
import type { PoolHeadline } from './follow-match';

/** The most the server keeps for one country or the world. */
const HEADLINES_PER_LIST = 200;
const TOWN_HEADLINES = 50;
const POOL_HOURS = 48;
/** The server rebuilds its lists every hour or so. */
const POOL_AGE_MS = 30 * 60 * 1000;

/** `lacks`: a list did not come. `again`: it was asked for a second time while the reader typed. */
const pools = new Map<string, { at: number; lacks: boolean; again: boolean; headlines: Promise<PoolHeadline[] | null> }>();

/** The title in the reader's language where the story has it, else the English one, never a third language. */
const poolHeadline = (language: string) => (a: HeadlineTitle): PoolHeadline => {
  const en = a.title_en_internal_only || (a.original_language_code === 'en' && a.title) || '';
  return { title: (a.original_language_code === language.split('-')[0] && a.title) || en, en };
};

async function towns(language: string): Promise<PoolHeadline[]> {
  if (!PLACE_TABS_ENABLED) return [];
  const pages = await Promise.all(
    (await getBrowsePlaces()).filter((place) => !isRegion(place)).map((place) => ArticleService.getArticlesForPlace(place, { first: TOWN_HEADLINES, bestEffort: true }).then((p) => p.articles, () => [])),
  );
  return pages.flat().map(poolHeadline(language));
}

/** The world's long-running stories come last, so the headlines before them keep their numbers, and the reader's own titles, when they arrive. */
const withWorld = async (headlines: Promise<PoolHeadline[] | null>, language: string): Promise<PoolHeadline[] | null> => {
  const pool = await headlines;
  const seen = new Set<string>();
  return pool && [...pool, ...worldHeadlines(language)].filter((h) => !seen.has(h.en) && seen.add(h.en));
};

/**
 * The pool in hand, or a new one: whatever arrived, null when nothing did. One that lacks a list is fetched
 * anew when a field opens, but only once while the reader is `typing`, never at every pause.
 */
export function followPool(countryCode: string, language: string, typing = false): Promise<PoolHeadline[] | null> {
  // Once a day for the process, whoever asks. The phone's own model would be busy naming them while the reader types.
  if (!typing) void isOnDeviceMode().then((device) => void (device || warmWorldStories(language)));
  const key = `${countryCode}|${language}`;
  const known = pools.get(key);
  const fresh = !!known && Date.now() - known.at < POOL_AGE_MS;
  if (fresh && (!known.lacks || (typing && known.again))) return withWorld(known.headlines, language);
  const list = (code: string | null) => ArticleService.getHeadlineTitles(code, { first: HEADLINES_PER_LIST, windowHours: POOL_HOURS, language }).catch(() => null);
  const headlines = Promise.all([list(alpha2ToAlpha3(countryCode) ?? countryCode), list(null), towns(language).catch(() => [])]).then(([here, world, near]) => {
    pool.lacks = !here || !world;
    const all = [...near, ...[...(here ?? []), ...(world ?? [])].map(poolHeadline(language))].filter((h) => h.en);
    return all.length > 0 ? all : null;
  });
  const pool = { at: Date.now(), lacks: false, again: typing && fresh, headlines };
  pools.set(key, pool);
  return withWorld(headlines, language);
}

/** Tests: forget the headlines. */
export function resetFollowPool(): void {
  pools.clear();
}
