import { countriesNamedIn } from './fact-places';

// Every resident of one Schengen country may visit the others without a visa. An EU country outside it
// (Ireland, Cyprus) still asks some residents for one. shortcut: other free-travel areas count as needing
// a visa, so the topic stays; add one here when readers there see it.
export const SCHENGEN = new Set('AT BE BG CH CZ DE DK EE ES FI FR GR HR HU IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' '));
export const EURO = new Set('AD AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MC ME MT NL PT SI SK SM VA XK'.split(' '));

const ENTRY = /\bvisas?\b|\bimmigration rules?\b|\bentry (?:\w+ )?(?:rules?|requirements?|permits?|polic(?:y|ies)|restrictions?|conditions?)\b/i;
const MONEY = /\bcurrenc(?:y|ies)\b|\b(?:foreign|money) exchange\b|\bexchange rates?\b/i;

/**
 * A trip's topics without the visa and currency ones its reader has no use for: those about a country
 * that shares a visa-free area, or a currency, with home. An unknown home or destination keeps them all.
 */
export function tripTopicsFor(topics: string[], home: string | null, tripCountries: readonly string[]): string[] {
  if (!home) return topics;
  return topics.filter((topic) => {
    const area = ENTRY.test(topic) ? SCHENGEN : MONEY.test(topic) ? EURO : null;
    if (!area) return true;
    const named = countriesNamedIn(topic).filter((c) => c !== home);
    const about = named.length > 0 ? named : tripCountries;
    return about.length === 0 || !about.every((c) => c === home || (area.has(home) && area.has(c)));
  });
}
