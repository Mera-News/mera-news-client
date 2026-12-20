/**
 * Places carry no weight. Every writer stores this constant in the required
 * `locations.weight` column, and every score that a place weight used to scale
 * uses it, so a row at the old default scores as it did.
 */
export const PLACE_WEIGHT = 0.5;

/** The role every new place row stores. The column stays required; nothing reads it. */
export const PLACE_ROLE = 'place' as const;
