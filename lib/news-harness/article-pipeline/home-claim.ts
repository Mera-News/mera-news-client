/**
 * A reader who gave a country and no city ("Lives in the Netherlands") leaves the scoring rubric's
 * "the user's current city" with no value, and the model fills it with the city in the article: any
 * town in the country becomes "Ede, where you live". No wording tried in the prompt stopped it
 * without costing scores, so the claim is taken out of the finished note here.
 *
 * Only for that reader. One who named a city gives the model something to compare against, and a
 * name test would then risk a true note: the article may say "New York" where the fact says Brooklyn.
 *
 * English only, like every note: notes are written in English and translated when shown.
 */

import { countriesNamedIn, countryFromName, homeIsCountryOnly } from '../persona-management/fact-places';

const PLACE_WORD = String.raw`(?:own\s+|home\s+|local\s+)*(city|town|village|hometown|municipality|neighbou?rhood|district|borough|suburb|area(?!\s+of))\b`;
const YOUR_PLACE = new RegExp(String.raw`\byour\s+${PLACE_WORD}(\s+of\s+\p{Lu}[\p{L}-]+)?`, 'giu');
/** A clause that comes out whole: "in Ede, where you live, ...", "in Ede, your city, ...". */
const HOME_CLAUSE = new RegExp(
  String.raw`(,?)\s+(?:where|in\s+which)\s+you\s+(?:currently\s+)?(?:live|reside)(?:\s+and\s+work)?\b(,?)|(,)\s+your\s+${PLACE_WORD}(,)`,
  'gi',
);

/** "not in your city", "does not reach your home city": true for this reader, so left alone. */
const DENIED_BEFORE = /\b(?:not|no|nor|never|without|outside|beyond|rather\s+than)\b[^,;.]*$/i;
/** "a safety alert for where you live" names no place and cannot lose its ending. */
const NEEDS_OBJECT = /\b(?:for|to|from|of|about|near|is|affect(?:s|ing)?|matters)$/i;

/** Does the text end by naming a country: "in the Netherlands", "in your home country"? */
function endsInCountry(before: string): boolean {
  if (/\b(?:country|nation)$/i.test(before)) return true;
  const words = before.split(/\s+/).slice(-4);
  return words.some((_, i) => !!countryFromName(words.slice(i).join(' ').replace(/^the\s+/i, '')));
}

/** Does any fact name the place this claim is about? Read off the note up to the claim, and the
 *  article's own place tags. */
function factNamesPlace(noteSoFar: string, articlePlaces: readonly string[], facts: string): boolean {
  if (articlePlaces.some((p) => p.length > 2 && facts.toLowerCase().includes(p.toLowerCase()))) return true;
  const names = noteSoFar.match(/\p{Lu}\p{L}{2,}/gu) ?? [];
  return names.some(
    (n) => n !== 'The' && n !== 'New' && countriesNamedIn(n).length === 0 && new RegExp(`(?<!\\p{L})${n}(?!\\p{L})`, 'u').test(facts),
  );
}

/**
 * The note without any claim that a town is this reader's home, when no fact says so. Returns the
 * note itself when there is nothing to take out, so `!==` tells a caller the claim was false.
 */
export function withoutUnknownHome(
  note: string,
  factStatements: readonly string[],
  articlePlaces: readonly string[] = [],
): string {
  if (!/\byour?\b/i.test(note) || !homeIsCountryOnly(factStatements)) return note;
  // "(news from: ...)" and "(added ...)" are the prompt's own suffixes.
  const facts = factStatements.join('. ').replace(/\([^)]*\)/g, '');
  const stands = (before: string) => DENIED_BEFORE.test(before) || factNamesPlace(before, articlePlaces, facts);
  const noted = note.replace(HOME_CLAUSE, (match, open1, close1, open2, _place, close2, offset: number) => {
    const before = note.slice(0, offset);
    if (endsInCountry(before) || NEEDS_OBJECT.test(before) || stands(before)) return match;
    const open = open1 || open2;
    const close = close1 || close2;
    const participle = /^\s+\w+ing\b/.test(note.slice(offset + match.length));
    return close && (!open || participle) ? ',' : '';
  });
  return noted.replace(YOUR_PLACE, (match, place: string, ofName: string | undefined, offset: number) => {
    if (stands(noted.slice(0, offset) + (ofName ?? ''))) return match;
    return `${match[0] === 'Y' ? 'The' : 'the'} ${place.toLowerCase() === 'hometown' ? 'town' : place}${ofName ?? ''}`;
  });
}
