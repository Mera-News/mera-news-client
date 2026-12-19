// Location Service — WatermelonDB adapter for persona-v3 `locations`.
//
// Thin RN-coupled surface. Locations never leave the device (privacy-lean
// retrieval) — the scoring engine reads them for geo matching.

import { Q } from '@nozbe/watermelondb';
import database from '../index';
import { normalizeKeyOrEmpty } from '@/lib/algorithms/normalize-key';
import type LocationModel from '../models/Location';
import type { LocationProvenance, LocationRole } from '../models/Location';
import { command } from '../../sync/command';
import { placeKey } from '../../news-harness/persona-management/geo-derivation';
import { getSetting, setSetting } from './setting-service';
import { homeFirst, PLACE_WEIGHT } from '@/lib/algorithms/place-order';
import { map } from 'rxjs/operators';

const locationsCollection = database.get<LocationModel>('locations');

export interface UpsertLocationInput {
  city?: string | null;
  region?: string | null;
  countryCode: string;
  role: LocationRole;
  validUntil?: number | null;
  pinnedForWeather?: boolean;
  provenance?: LocationProvenance;
  sourceFactId?: string | null;
}

/**
 * Creates a location, deduping on normalized (city, country_code, role). An
 * existing match is updated in place (region/valid_until/source fact
 * refreshed, its stored weight left alone) instead of duplicated. Returns the created-or-updated record.
 */
export async function upsertLocation(input: UpsertLocationInput): Promise<LocationModel> {
  const candidates = await locationsCollection
    .query(Q.where('country_code', input.countryCode))
    .fetch();
  const existing = candidates.find(
    (l) =>
      normalizeKeyOrEmpty(l.city) === normalizeKeyOrEmpty(input.city) &&
      l.role === input.role,
  );

  return database.write(async () => {
    const now = new Date();
    if (existing) {
      await existing.update((l) => {
        if (input.region !== undefined) l.region = input.region ?? null;
        if (input.validUntil !== undefined) l.validUntil = input.validUntil ?? null;
        if (input.sourceFactId !== undefined) l.sourceFactId = input.sourceFactId ?? null;
        l.updatedAt = now;
      });
      return existing;
    }
    return locationsCollection.create((l) => {
      l.city = input.city ?? null;
      l.region = input.region ?? null;
      l.countryCode = input.countryCode;
      l.role = input.role;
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

/** Remember (`removed`) or forget a place by city and country. */
export async function setPlaceRemoved(countryCode: string, city: string | null, removed: boolean): Promise<void> {
  const keys = await getRemovedPlaceKeys();
  const key = placeKey(countryCode, city);
  if (keys.has(key) === removed) return;
  if (removed) keys.add(key);
  else keys.delete(key);
  await setSetting(REMOVED_PLACES_KEY, JSON.stringify([...keys]));
}

/** All locations in the canonical order: home first, then the rest as added. */
export async function getAll(): Promise<LocationModel[]> {
  return homeFirst(await locationsCollection.query(Q.sortBy('created_at', Q.asc)).fetch());
}

/** Reactive query of all locations, in the `getAll` order. */
export function observeAll() {
  // observe() alone re-emits only when rows come or go, so a relabel would leave a reader of `role` stale.
  return locationsCollection
    .query(Q.sortBy('created_at', Q.asc))
    .observeWithColumns(['city', 'region', 'country_code', 'role', 'valid_until', 'pinned_for_weather'])
    .pipe(map(homeFirst));
}

/**
 * Pins exactly one location for the (future) weather widget — unpins any
 * currently-pinned rows in the same write.
 */
export async function setPinnedForWeather(locationId: string): Promise<void> {
  const target = await locationsCollection.find(locationId);
  const pinned = await locationsCollection
    .query(Q.where('pinned_for_weather', true))
    .fetch();
  await database.write(async () => {
    const now = new Date();
    const batch = pinned
      .filter((l) => l.id !== locationId)
      .map((l) =>
        l.prepareUpdate((r) => {
          r.pinnedForWeather = false;
          r.updatedAt = now;
        }),
      );
    batch.push(
      target.prepareUpdate((r) => {
        r.pinnedForWeather = true;
        r.updatedAt = now;
      }),
    );
    await database.batch(batch);
  });
}

/**
 * Relabels a place (Places ••• > Relabel). (city, country, role) stays unique:
 * when the new role already has a twin for the same place, this row goes and
 * the twin stays, taking over the weather pin if this row held it. Not a
 * change-log row (owner: unlogged relabel).
 */
async function setRoleLocal(locationId: string, role: LocationRole): Promise<void> {
  const record = await locationsCollection.find(locationId);
  if (record.role === role) return;
  const twin = (await locationsCollection.query(Q.where('country_code', record.countryCode)).fetch()).find(
    (l) =>
      l.id !== locationId &&
      l.role === role &&
      l.countryCode === record.countryCode &&
      normalizeKeyOrEmpty(l.city) === normalizeKeyOrEmpty(record.city),
  );
  await database.write(async () => {
    const now = new Date();
    if (!twin) {
      await record.update((l) => {
        l.role = role;
        l.provenance = 'user'; // the reader's word now: the sweep leaves it alone
        l.updatedAt = now;
      });
      return;
    }
    const ops = [record.prepareDestroyPermanently()];
    if (record.pinnedForWeather && !twin.pinnedForWeather) {
      ops.push(
        twin.prepareUpdate((l) => {
          l.pinnedForWeather = true;
          l.updatedAt = now;
        }),
      );
    }
    await database.batch(ops);
  });
}

export const setRole = command('setRole', setRoleLocal);

export async function deleteLocation(locationId: string): Promise<void> {
  const record = await locationsCollection.find(locationId);
  await database.write(async () => {
    await record.destroyPermanently();
  });
}
