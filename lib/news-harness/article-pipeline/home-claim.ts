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

import {
  blocByName,
  countriesNamedIn,
  countryFromName,
  countryOnlyHome,
  withoutPromptSuffixes,
  type CountriesInBloc,
} from '../persona-management/fact-places';
import { EURO, SCHENGEN } from '../persona-management/trip-topics';

const PLACE_WORD = String.raw`(?:own\s+|home\s+|local\s+)*(?:city|town|village|hometown|municipality|neighbou?rhood|district|borough|suburb|area)`;
const LIVE = String.raw`(?:where|in\s+which)\s+you\s+(?:currently\s+)?(?:live|reside)`;
/** Both kinds of claim, with the mark before each. */
const CLAIM = new RegExp(String.raw`(\s*[,(–—]|\s-)?\s*\b(?:(${LIVE})(?:\s+and\s+work)?|your\s+(${PLACE_WORD}))\b`, 'gi');
/** What may follow a clause that comes out whole. */
const CLOSED = /^(?:\s*([,;:.!?)–—])|\s-(?=\s)|\s*$)/;
/** Words "your city" can follow as an object, so "the city" fits in its place. */
const TAKES_OBJECT =
  /(?:^|[.!?]\s+|\b(?:in|across|around|near|within|throughout|for|to|of|from|at|by|on|into|through|over|about|with|(?:affect|reach|disrupt|impact|threaten|hit)(?:s|es|ed|ing|ting)?)\s+)$/i;

/** "not in your city", "no impact on your home city": true for this reader, so left alone. */
const DENIED =
  /\b(?:(?:not|nor|never|outside|beyond|than)(?:\s+\w+){0,4}|(?:no|without)\s+(?:\w+\s+){0,2}(?:impact|effect|risk|threat|tie|link|connection|bearing|stake|consequence|danger)s?(?:\s+\w+){0,2})$/i;
/** "a safety alert for where you live": the clause is the object, so it needs a word in its place. */
const IS_OBJECT = /\b(?:for|to|from|of|about|near|is|affect(?:s|ing)?)$/i;
/** "you live in Ede", "a resident of Ede". */
const OTHER_CLAIM = /\b(?:[Yy]ou(?:'re|\s+are)?\s+(?:live|living|reside)|[Yy]our\s+home|[Aa]s\s+an?\s+(?:\w+\s+)?resident)\s+(?:in|of)\s+((?:the\s+)?\p{Lu}[\p{L}-]*(?:\s+\p{Lu}[\p{L}-]*)*)/gu;

/** Short names the country lookup does not know. */
const withFullCountryNames = (text: string) =>
  text.replace(/(?<!\b(?:Great|New)\s)\bBritain\b|\bU\.K\.?/g, 'UK').replace(/\bthe\s+States\b/g, 'the US');

/** Regions with no list of members here, so a claim about one is left as it is. */
const OTHER_REGION =
  /\b(?:scandinavia|nordics|nordic\s+(?:region|countries)|baltics|baltic\s+states|balkans|benelux|low\s+countries|british\s+isles|iberia|caucasus|middle\s+east|gulf|maghreb|sahel|caribbean|americas|(?:latin|central)\s+america)$/i;

/**
 * The note without any claim that a town is this reader's home, when no fact says so. Returns the
 * note itself when there is nothing to take out, so `!==` tells a caller the claim was false, and ''
 * when the sentence does not hold together without it, so the note is dropped.
 */
export function withoutUnknownHome(
  note: string,
  factStatements: readonly string[],
  articlePlaces: readonly string[],
  countriesInBloc: CountriesInBloc,
): string {
  const home = /\byour?\b/i.test(note) ? countryOnlyHome(factStatements) : null;
  if (!home) return note;
  const facts = factStatements.map(withoutPromptSuffixes).join('. ');

  const holdsHome = (members: Iterable<string>) => {
    const set = new Set(members);
    // A home given only as "Europe" could be any country, so nothing is called false.
    return home.countries.length === 0 || home.countries.some((c) => set.has(c));
  };
  /** Does the text end by naming the home country, or a wider region it is in? */
  const endsInHome = (text: string): boolean => {
    if (/\b(?:country|nation|continent|bloc)$/i.test(text) || OTHER_REGION.test(text)) return true;
    const words = withFullCountryNames(text).trim().split(/\s+/).slice(-4);
    for (let i = 0; i < words.length; i++) {
      const name = words.slice(i).join(' ').replace(/^the\s+/i, '');
      const bloc = blocByName(name);
      if (bloc) return holdsHome(countriesInBloc(bloc));
      if (/^(?:eurozone|euro\s+(?:zone|area))$/i.test(name)) return holdsHome(EURO);
      if (/^schengen(?:\s+(?:zone|area))?$/i.test(name)) return holdsHome(SCHENGEN);
      const code = countryFromName(name);
      if (code) return holdsHome([code]);
    }
    return false;
  };
  /** Does a fact name the place meant? Read off the note so far and the article's place tags. */
  const factNamesPlace = (soFar: string): boolean =>
    articlePlaces.some((p) => p.length > 2 && facts.toLowerCase().includes(p.toLowerCase())) ||
    (soFar.match(/\p{Lu}\p{L}{2,}/gu) ?? []).some(
      (n) =>
        n !== 'The' && n !== 'New' && countriesNamedIn(n).length === 0 && new RegExp(`(?<!\\p{L})${n}(?!\\p{L})`, 'iu').test(facts),
    );

  let broken = false;
  let out = '';
  let at = 0;
  for (const m of note.matchAll(CLAIM)) {
    const [match, mark = '', live, place] = m;
    if (m.index < at) continue;
    const before = note.slice(0, m.index);
    const after = note.slice(m.index + match.length);
    const open = mark.trim();
    // "your home city of Amsterdam", "your area of work".
    const ofName = place ? /^\s+of\s+(\p{Lu}[\p{L}-]+)?/u.exec(after) : null;
    if (ofName && !ofName[1] && /area$/i.test(place)) continue;
    if ((live && endsInHome(before)) || DENIED.test(open ? '' : before) || factNamesPlace(before + (ofName?.[1] ?? ''))) continue;

    let put: string | null = null;
    let rest = after;
    const closed = CLOSED.exec(after);
    const end = closed ? (closed[1] ?? closed[0].trim()) : null;
    if (live && !open && IS_OBJECT.test(before)) {
      const named = withFullCountryNames(before);
      const town = [...named.matchAll(/\b(?:in|at|near)\s+(?:the\s+)?(\p{Lu}\p{L}+)/gu)].some((t) => countriesNamedIn(t[1]).length === 0);
      const wholeCountry = /\b(?:national|nationwide|country)\b/i.test(before) || countriesNamedIn(named).some((c) => holdsHome([c]));
      if (!town && wholeCountry) continue;
      if (closed && !/\bis$/i.test(before)) put = ' the area';
    } else if (live || (open && closed)) {
      if (end !== null) [put, rest] = cutClause(before, open, end, after, closed![0]);
    } else if (!open && TAKES_OBJECT.test(note.slice(0, m.index) + match.slice(0, match.search(/your/i)))) {
      const word = /hometown$/i.test(place) ? 'town' : place.split(/\s+/).pop()!;
      put = match.replace(/your[\s\S]*$/i, (y) => `${y[0] === 'Y' ? 'The' : 'the'} ${word}`);
    }
    if (put === null) {
      broken = true;
      break;
    }
    out += note.slice(at, m.index) + put;
    at = note.length - rest.length;
  }
  if (broken) return '';
  out += note.slice(at);

  const stillClaims = [...out.matchAll(OTHER_CLAIM)].some(
    (m) => !endsInHome(m[1]) && !DENIED.test(out.slice(0, m.index).trimEnd()) && !factNamesPlace(m[1]),
  );
  return stillClaims ? '' : out;
}

/** Nothing before the clause for it to describe: "Where you live, police arrested a man." */
const NO_NOUN_BEFORE = /(?:^|[.!?:;"“]|\b(?:and|but|or|so|also|even|just|right|exactly|that))\s*$/i;
/** A sentence that opens with a subordinate clause or a phrase of time or place. */
const LEADS =
  /^\s*(?:if|when|while|as|since|although|though|before|until|unless|once|because|in|at|near|across|around|after|on|during|from|by|for|with|under|over|outside|amid|following|despite|today|tonight|tomorrow|yesterday|(?:this|last|next)\s+(?:week|weekend|month|year|morning|afternoon|evening|night))\b[^,]*$/i;
/** A verb next means the town is the subject ("On Monday police in Ede arrested a man"), so no comma. */
const VERB =
  /^\s+(?:is|are|was|were|has|have|had|will|would|can|could|may|might|must|should|did|does|saw|said|made|took|found|shot|\w{3,}ed|\w{3,}s\s+(?:an?|the|its|their|\w+ing))\b/i;

/** Takes a whole clause out between its marks. Null where the marks do not pair. */
function cutClause(before: string, open: string, end: string, after: string, closing: string): [string | null, string] {
  if (!open && NO_NOUN_BEFORE.test(before)) return [null, after];
  const rest = after.slice(closing.length);
  const gap = /^[\p{L}\p{N}]/u.test(rest) ? ' ' : '';
  if (open === '(') return end === ')' ? [gap, rest] : [null, after];
  if (end === ')') return ['', after];
  if (/[–—-]/.test(open)) {
    if (/[–—-]/.test(end)) return [gap, rest];
    return end === ',' ? [null, after] : ['', after];
  }
  if (end !== ',') return ['', after];
  // The comma stays when it is not the clause's own: "in the city where you live, posing", "in Ede, a
  // Dutch city, where you live, is", "A man, from Ede, where you live, is", "If you are in Ede, where you
  // live, stay", "in Ede, where you live, but".
  const keeps =
    !open ||
    /,\s+(?:an?|the)\s[^,]*$/i.test(before) ||
    /,\s+(?:in|at|near|from)\s+\p{Lu}[^\s,]*(?:\s+\p{Lu}[^\s,]*)*$/u.test(before) ||
    (LEADS.test(before.split(/[.!?]\s+/).pop()!) && !VERB.test(rest)) ||
    /^\s+(?:\w+ing|but|though|although|while|which|who|so|yet|an?|the|with|as|not)\b/i.test(rest);
  return keeps ? ['', after] : [gap, rest];
}
