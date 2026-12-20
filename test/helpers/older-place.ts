// A `locations` row as older builds wrote it (a city, a region, a role). New writers store a country
// only, so a test of how older rows are read seeds them straight into the table.
import database from '@/lib/database';
import type LocationModel from '@/lib/database/models/Location';
import type { LocationProvenance, LocationRole } from '@/lib/database/models/Location';
import { PLACE_WEIGHT } from '@/lib/algorithms/place-order';

export async function seedOlderPlace(input: {
  countryCode: string;
  city?: string | null;
  region?: string | null;
  role?: LocationRole;
  provenance?: LocationProvenance;
  sourceFactId?: string | null;
  weight?: number;
}): Promise<LocationModel> {
  return database.write(() =>
    database.get<LocationModel>('locations').create((l) => {
      const now = new Date();
      l.city = input.city ?? null;
      l.region = input.region ?? null;
      l.countryCode = input.countryCode;
      l.role = input.role ?? 'home';
      l.weight = input.weight ?? PLACE_WEIGHT;
      l.validUntil = null;
      l.pinnedForWeather = false;
      l.provenance = input.provenance ?? 'user';
      l.sourceFactId = input.sourceFactId ?? null;
      l.createdAt = now;
      l.updatedAt = now;
    }),
  );
}
