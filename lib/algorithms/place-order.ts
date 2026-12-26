/**
 * Places carry no weight. Every writer stores this constant in the required
 * `locations.weight` column, and every score that a place weight used to scale
 * uses it, so a row at the old default scores as it did.
 */
export const PLACE_WEIGHT = 0.5;

/** The role every new place row stores. The column stays required; nothing reads it. */
export const PLACE_ROLE = 'place' as const;

/** A country the reader asked for news from. It says nothing about where they live. */
export const NEWS_ROLE = 'news' as const;

/**
 * A row that stands for the reader's own country: no city, typed by the reader,
 * and not a row an older build labelled family, work, travel or interest (the
 * old Places screen and the Sources "+" stored those as the reader's too).
 * The role is read here only to leave those older rows out.
 */
export function isOwnCountryRow(l: {
  readonly city?: string | null;
  readonly provenance?: string | null;
  readonly role?: string | null;
}): boolean {
  return !l.city && l.provenance === 'user' && (l.role == null || l.role === PLACE_ROLE || l.role === 'home');
}

/** The city-less row the reader typed to get a country's news. */
export function isNewsRow(l: {
  readonly city?: string | null;
  readonly provenance?: string | null;
  readonly role?: string | null;
}): boolean {
  return !l.city && l.provenance === 'user' && l.role === NEWS_ROLE;
}
