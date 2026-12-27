// The towns and regions the reader added to Explore: one JSON settings row, the same store as the browse
// countries. A region is an entry without a town. Adding one creates no Location and no scoring signal.
//
// Either is only ever sent in the request for its own list. Never log it or put it in a report.

import countries from 'i18n-iso-countries';
import en from 'i18n-iso-countries/langs/en.json';
import { getSetting, setSetting } from '@/lib/database/services/setting-service';

countries.registerLocale(en);

const BROWSE_PLACES_KEY = 'explore_browse_places';

export interface ExplorePlace {
  countryCode: string;
  region: string | null;
  /** The name shown to the reader. Empty for a region. */
  city: string;
  /** The place list's spelling, which is what is sent. */
  normalized: string;
}

const PLAIN: Record<string, string> = { ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ı: 'i', ß: 's' };

/** Accents off, lower case, every other sign a space, single spaces. The news server folds the same way. */
const foldPlaceName = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/[øØłŁđĐıß]/g, (c) => PLAIN[c])
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\u0900-\u0963\u0966-\u109f]+/gu, ' ')
    .trim();

/** Names a place tab on this phone. Never sent. */
export function explorePlaceId(p: ExplorePlace): string {
  return `place:${p.countryCode}|${foldPlaceName(p.region ?? '')}|${foldPlaceName(p.normalized)}`;
}

export const isRegion = (p: ExplorePlace): boolean => !p.city;

/** The region a town lies in, as a place of its own; null where the place list names none. */
export const regionOf = (p: ExplorePlace): ExplorePlace | null =>
  p.region ? { countryCode: p.countryCode, region: p.region, city: '', normalized: '' } : null;

/** A town whose name is its country's (Luxembourg, Singapore): the word nearly always means the country. */
export function isCountryItself(p: ExplorePlace): boolean {
  const names = countries.getName(p.countryCode, 'en', { select: 'all' }) ?? [];
  return names.some((name) => foldPlaceName(name) === foldPlaceName(p.normalized));
}

/** Valid entries only, the first of each id, order kept. */
function cleaned(entries: readonly unknown[]): ExplorePlace[] {
  const byId = new Map<string, ExplorePlace>();
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  for (const entry of entries) {
    const raw = (entry ?? {}) as Partial<Record<keyof ExplorePlace, unknown>>;
    const place = {
      countryCode: text(raw.countryCode).toUpperCase(),
      region: text(raw.region) || null,
      city: text(raw.city),
      normalized: text(raw.normalized),
    };
    if (!place.countryCode || !place.city !== !place.normalized || !(place.city || place.region)) continue;
    const id = explorePlaceId(place);
    if (!byId.has(id)) byId.set(id, place);
  }
  return [...byId.values()];
}

/** A missing or broken row reads as no places. */
export async function getBrowsePlaces(): Promise<ExplorePlace[]> {
  const raw = await getSetting(BROWSE_PLACES_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? cleaned(parsed) : [];
  } catch {
    return [];
  }
}

async function save(places: ExplorePlace[]): Promise<ExplorePlace[]> {
  await setSetting(BROWSE_PLACES_KEY, JSON.stringify(places));
  return places;
}

export async function addBrowsePlace(place: ExplorePlace): Promise<ExplorePlace[]> {
  return save(cleaned([...(await getBrowsePlaces()), place]));
}

export async function removeBrowsePlace(id: string): Promise<ExplorePlace[]> {
  return save((await getBrowsePlaces()).filter((p) => explorePlaceId(p) !== id));
}
