// Location Service — WatermelonDB adapter for persona-v3 `locations`.
//
// Thin RN-coupled surface. Locations never leave the device (privacy-lean
// retrieval) — the scoring engine reads them for geo matching.

import { Q } from '@nozbe/watermelondb';
import database from '../index';
import type LocationModel from '../models/Location';
import type { LocationProvenance, LocationRole } from '../models/Location';
import { command } from '../../sync/command';
import { placeKey } from '../../news-harness/persona-management/geo-derivation';
import { getSetting, setSetting } from './setting-service';
import { PLACE_ROLE, PLACE_WEIGHT, isOwnCountryRow } from '@/lib/algorithms/place-order';
import { ownCountry } from '../../news-harness/persona-management/fact-places';

const locationsCollection = database.get<LocationModel>('locations');

export interface UpsertLocationInput {
  countryCode: string;
  validUntil?: number | null;
  pinnedForWeather?: boolean;
  provenance?: LocationProvenance;
  sourceFactId?: string | null;
  /** Stored on a reader's add or a new row; the neutral place role without it. */
  role?: LocationRole;
}

/**
 * Creates a country row, or refreshes the row that already holds the country
 * (a city-less row first, else an older city row). New rows store no city or
 * region and the neutral role. A derived upsert never links a reader's own row
 * to a fact: Clear profile deletes linked rows. A reader's add turns the row it
 * lands on into their own country row (provenance user, no city or region). Returns the created-or-updated record.
 */
export async function upsertLocation(input: UpsertLocationInput): Promise<LocationModel> {
  const candidates = await locationsCollection
    .query(Q.where('country_code', input.countryCode), Q.sortBy('created_at', Q.asc))
    .fetch();
  const byUser = input.provenance === 'user';
  const existing =
    (byUser ? candidates.find(isOwnCountryRow) : undefined) ?? candidates.find((l) => !l.city) ?? candidates[0];

  return database.write(async () => {
    const now = new Date();
    if (existing) {
      const keepUserRow = existing.provenance === 'user' && !byUser;
      await existing.update((l) => {
        if (input.validUntil !== undefined) l.validUntil = input.validUntil ?? null;
        if (input.sourceFactId !== undefined && !keepUserRow) l.sourceFactId = input.sourceFactId ?? null;
        if (byUser) {
          // The reader gave this country: the row becomes their own country row.
          l.provenance = 'user';
          l.role = input.role ?? PLACE_ROLE;
          l.city = null;
          l.region = null;
        }
        l.updatedAt = now;
      });
      return existing;
    }
    return locationsCollection.create((l) => {
      l.city = null;
      l.region = null;
      l.countryCode = input.countryCode;
      l.role = input.role ?? PLACE_ROLE;
      l.weight = PLACE_WEIGHT; // a required column nothing reads
      l.validUntil = input.validUntil ?? null;
      l.pinnedForWeather = input.pinnedForWeather ?? false;
      l.provenance = input.provenance ?? 'user';
      l.sourceFactId = input.sourceFactId ?? null;
      l.createdAt = now;
      l.updatedAt = now;
    });
  });
}

const REMOVED_PLACES_KEY = 'removed_places';

/** Places the reader removed (`placeKey`s). The sweep never derives them again. */
export async function getRemovedPlaceKeys(): Promise<Set<string>> {
  try {
    const parsed: unknown = JSON.parse((await getSetting(REMOVED_PLACES_KEY)) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Remember (`removed`) a place by city and country, or forget every key of its country. */
export async function setPlaceRemoved(countryCode: string, city: string | null, removed: boolean): Promise<void> {
  const keys = await getRemovedPlaceKeys();
  const key = placeKey(countryCode, city);
  if (removed) {
    if (keys.has(key)) return;
    keys.add(key);
  } else {
    // Older builds also stored city keys ("GB|london"); each one blocks the country.
    const country = placeKey(countryCode, null);
    const gone = [...keys].filter((k) => k.startsWith(country));
    if (gone.length === 0) return;
    for (const k of gone) keys.delete(k);
  }
  await setSetting(REMOVED_PLACES_KEY, JSON.stringify([...keys]));
}

/** All locations in the order they were added. */
export async function getAll(): Promise<LocationModel[]> {
  return locationsCollection.query(Q.sortBy('created_at', Q.asc)).fetch();
}

/** Reactive query of all locations, in the `getAll` order. */
export function observeAll() {
  return locationsCollection
    .query(Q.sortBy('created_at', Q.asc))
    .observeWithColumns(['city', 'region', 'country_code', 'valid_until', 'source_fact_id', 'provenance']);
}

/** The reader's own country (alpha-2) from their facts and places, or null (`ownCountry`). */
export async function readOwnCountry(): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getFacts } = require('./fact-service') as typeof import('./fact-service');
  const [facts, rows] = await Promise.all([getFacts(), getAll()]);
  return ownCountry(facts, rows);
}

/** Places carry no role. Kept registered because older builds still send it;
 *  it changes nothing. */
async function setRoleLocal(_locationId: string, _role: LocationRole): Promise<void> {}

export const setRole = command('setRole', setRoleLocal);

export async function deleteLocation(locationId: string): Promise<void> {
  const record = await locationsCollection.find(locationId);
  await database.write(async () => {
    await record.destroyPermanently();
  });
}
