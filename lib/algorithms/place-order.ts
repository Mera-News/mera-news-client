/**
 * Places carry no weight. Every writer stores this constant in the required
 * `locations.weight` column, and every score that a place weight used to scale
 * uses it, so a row at the old default scores as it did.
 */
export const PLACE_WEIGHT = 0.5;

/**
 * The reader's places in their one order: the home row first, then the rest in
 * the order given, which callers keep as the order the places were added.
 * Stable, so two home rows keep their own order.
 */
export function homeFirst<T extends { readonly role: string }>(places: readonly T[]): T[] {
  return [...places.filter((p) => p.role === 'home'), ...places.filter((p) => p.role !== 'home')];
}
