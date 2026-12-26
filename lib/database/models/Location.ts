import { Model } from '@nozbe/watermelondb';
import { field, text, date } from '@nozbe/watermelondb/decorators';

/**
 * A reader's place. Long-lived, user-owned. Never sent in retrieval
 * (privacy-lean). A place exists only to name a country: new rows store no city
 * or region and the neutral role `place`; older rows keep theirs, unread.
 * Ordered as added (`location-service` `getAll`). `weight` is a required
 * column nothing reads: writers store `PLACE_WEIGHT`, older rows keep theirs.
 * `pinned_for_weather` is reserved for a future WeatherKit widget and unused
 * by scoring.
 */
export type LocationRole =
  | 'home'
  | 'work'
  | 'travel'
  | 'family'
  | 'partner_family'
  | 'interest'
  | 'place'
  | 'news';
export type LocationProvenance = 'llm' | 'user' | 'feedback' | 'migration';

export default class Location extends Model {
  static table = 'locations';

  @text('city') city!: string | null;
  @text('region') region!: string | null;
  @field('country_code') countryCode!: string;
  @field('role') role!: LocationRole;
  @field('weight') weight!: number;
  @field('valid_until') validUntil!: number | null;
  @field('pinned_for_weather') pinnedForWeather!: boolean;
  @field('provenance') provenance!: LocationProvenance;
  @field('source_fact_id') sourceFactId!: string | null;
  @date('created_at') createdAt!: Date;
  @date('updated_at') updatedAt!: Date;
}
