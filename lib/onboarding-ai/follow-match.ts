// Matching what a reader types against the headlines on the phone. Pure: nothing here asks anyone.
import { undated } from './clean';

export interface PoolHeadline {
  /** As shown to the reader, in their language where the news has it. */
  title: string;
  en: string;
}

/** Case and Latin accents off, one character for one, so a position in the folded text holds in the text. */
const fold = (s: string): string =>
  s.normalize('NFC').replace(/[\s\S]/gu, (c) => {
    const plain = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return plain.length === c.length ? plain : c;
  });
const LETTER = /[\p{L}\p{M}\p{N}]/u;
/** Scripts written without spaces: a word there starts anywhere. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
/** "U.S." is the word "US". */
const joined = (s: string): string => s.replace(/(?<!\p{L})(?:\p{L}\.)+\p{L}(?!\p{L})\.?/gu, (m) => m.replace(/\./g, ''));
const wordsOf = (s: string): string[] => fold(joined(s)).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** Words that say nothing about which story is meant. */
const PLAIN_WORDS = new Set('the and for with from into over after about more new news how why who what this that says crisis row plan plans'.split(' '));

/** Where `part` starts a word of `whole` (both folded), or -1. */
function wordStart(whole: string, part: string): number {
  for (let i = whole.indexOf(part); i >= 0; i = whole.indexOf(part, i + 1)) {
    if (i === 0 || UNSPACED.test(part) || !LETTER.test(whole[i - 1])) return i;
  }
  return -1;
}

const typedWords = (typed: string): string[] =>
  wordsOf(typed).filter((w) => (w.length > 2 || UNSPACED.test(w) || /\d/.test(w)) && !PLAIN_WORDS.has(w));
const started = (words: string[], h: PoolHeadline): string[] => {
  const [a, b] = [fold(h.title), fold(h.en)];
  return words.filter((w) => wordStart(a, w) >= 0 || wordStart(b, w) >= 0);
};

/** The headlines holding the start of a typed word, in either language; most words first, then the pool's order. */
export function narrowPool(typed: string, pool: readonly PoolHeadline[], max: number): PoolHeadline[] {
  const words = typedWords(typed);
  const scored = pool.map((h) => ({ h, score: started(words, h).length })).filter((s) => s.score > 0);
  return scored.sort((x, y) => y.score - x.score).slice(0, max).map((s) => s.h);
}

const MAX_NAMES = 2;
const NAME_WORDS = 4;
const isCapital = (w: string | undefined): boolean => /^[\p{Lu}\p{N}]/u.test(w ?? '');
const ends = (w: string): boolean => /[^\p{L}\p{M}\p{N}]$/u.test(w);

/** The typed words (folded) completed from one headline, with the rest of a capitalised name. */
function nameIn(headline: string, typed: string): { words: string[]; inside: boolean } | null {
  const whole = headline.normalize('NFC').replace(/\s+/g, ' ').trim();
  const at = wordStart(fold(whole), typed);
  if (at < 0) return null;
  const words = whole.slice(at).split(' ');
  // Where most words after the first have a capital, a capital says nothing about where the name ends.
  const long = whole.split(' ').slice(1).filter((w) => /^\p{L}{4,}/u.test(w));
  const titled = long.filter(isCapital).length > long.length / 2;
  let count = typed.split(' ').length;
  while (!titled && count < NAME_WORDS && isCapital(words[count - 1]) && !ends(words[count - 1]) && isCapital(words[count])) count++;
  const name = words.slice(0, count);
  name[count - 1] = name[count - 1].replace(/['’]s$|[^\p{L}\p{M}\p{N}]+$/gu, '');
  return { words: name, inside: !titled && /[^:.!?|–—-]\s$/u.test(whole.slice(0, at)) };
}

/**
 * Names the headlines themselves finish the typed words with, the most used first: shown at once, before Mera
 * answers. `search` is undated and, where the English title has the name too, in English, as Mera's own rows are.
 * shortcut: "Oekraïne" keeps its own spelling, as a whole English title would follow one story ("Pope prays
 * for Gaza, Sudan and Ukraine"); upgrade if follows of such names find too little.
 */
export function namesFromPool(typed: string, pool: readonly PoolHeadline[]): { label: string; search: string }[] {
  const part = fold(typed.trim().replace(/\s+/g, ' '));
  if (part.length < 3 || PLAIN_WORDS.has(part) || UNSPACED.test(part)) return [];
  const seen = new Map<string, { name: string; search: string; first: string; times: number }>();
  // A short start ("form") begins too many plain words, so its word must be a name: a capital inside a
  // sentence somewhere, and never without one.
  const names = new Set<string>();
  const plain = new Set<string>();
  let whole = false;
  for (const h of pool) {
    const english = nameIn(h.en, part);
    const found = nameIn(h.title, part) ?? english;
    if (!found) continue;
    const { words, inside } = found;
    const [name, first] = [words.join(' '), fold(words[0])];
    if (!isCapital(words[0])) plain.add(first);
    else if (inside) names.add(first);
    if (fold(name) === part) whole = true;
    const known = seen.get(fold(name));
    const search = undated(english ? english.words.join(' ') : name) || name;
    if (!known) seen.set(fold(name), { name, search, first, times: 1 });
    else {
      known.times++;
      if (english) known.search = search;
    }
  }
  const out: { label: string; search: string }[] = [];
  // "Ukraine" and "Ukrainian" are one name to follow.
  const root = (s: string) => fold(s).slice(0, Math.max(5, part.length + 1));
  for (const { name, search, first } of [...seen.values()].sort((a, b) => b.times - a.times)) {
    if (part.length < 5 && (plain.has(first) || !names.has(first))) continue;
    // Typed in full already: "Trumps" and "Swifts" finish nothing, "Boxing Day" does.
    if (fold(name) === part || (whole && !fold(name).startsWith(`${part} `))) continue;
    if (out.length < MAX_NAMES && !out.some((o) => root(o.label) === root(name))) out.push({ label: name, search });
  }
  return out;
}

// ── A headline that shows a story ─────────────────────────────────────────────

/** Words of a search that could only be there because of the story; short ones count in capitals or with a digit (EU, GPT-6). */
function telling(search: string, country: string): string[] {
  const home = new Set(wordsOf(country));
  const all = joined(search).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 2 || /^[\p{Lu}\p{N}]{2}$/u.test(w)).map(fold).filter((w) => !PLAIN_WORDS.has(w));
  const own = all.filter((w) => !home.has(w));
  return own.length > 0 ? own : all;
}
const stem = (w: string): string => w.replace(w.length > 4 ? /(?<=.{3})(ies|es|s|ing|ed|e)$/u : w.length === 4 ? /[se]$/u : /$^/u, '');

const shown = (words: string[], headline: string): boolean[] => {
  const there = new Set(wordsOf(headline).map(stem));
  return words.map((w) => there.has(stem(w)));
};

/**
 * Whether a headline carries the story, so the story is no memory of the model's: it holds the whole name, or
 * two telling words of it and one of them beyond what was typed. One shared word is another story, and so is
 * the rest of a name the reader began ("taylor" on a headline with Taylor Swift).
 * shortcut: a Title Case headline hides where the name ends, so "Taylor Swift Tickets" passes there; upgrade if such rows show up.
 */
export function headlineShows(search: string, headline: string, country: string, typed = ''): boolean {
  const words = [...new Set(telling(search, country))];
  const there = shown(words, headline);
  const held = words.filter((_, i) => there[i]);
  if (held.length === words.length) return words.length > 0;
  const begun = typedWords(typed);
  const names = wordsOf(headline).map((w) => nameIn(headline, w)?.words.flatMap(wordsOf) ?? []);
  const said = [...wordsOf(typed), ...names.filter((name) => name.some((w) => begun.some((t) => w.startsWith(t)))).flat()];
  return held.length > 1 && held.some((w) => !said.some((t) => w.startsWith(t) || stem(w) === stem(t)));
}

/**
 * Whether a row is about the typed words: its headline holds the start of every one, or some of the thing Mera
 * took them to mean, which the headline or the row's search holds in full ("Epstein files" for "Jeffrey
 * Epstein"). A search alone proves nothing: Mera adds "Gaza" to a headline on Kyiv. A short start ("form")
 * begins too many words to count, unless Mera said nothing of what is meant.
 */
export function aboutTyped(typed: string, meant: readonly string[], h: PoolHeadline, search: string): boolean {
  const words = typedWords(typed);
  const found = started(words, h).length;
  if (meant.length === 0) return found > 0;
  if (found > 0 && found === words.length && words.every((w) => w.length > 4 || UNSPACED.test(w))) return true;
  const shared = sharedWords(meant);
  if (!shown(shared.length > 0 ? shared : meant.flatMap((m) => telling(m, '')), h.en).some(Boolean)) return false;
  return meant.map(wordsOf).some((all) => all.length > 0 && [h.en, search].some((t) => shown(all, t).every(Boolean)));
}

/** The words more than half of the names share, which is what they are all about: "Epstein" of the stories on the Epstein files. */
export function sharedWords(names: readonly string[]): string[] {
  return [...new Set(names.flatMap((n) => telling(n, '')))].filter((w) => names.filter((n) => shown([w], n)[0]).length > names.length / 2);
}

/**
 * Whether a story Mera knows itself is about the typed words. One telling word of what was meant is enough
 * ("asylum" of "asylum seekers"), as Mera was asked for nothing else.
 */
export function aboutMeant(typed: string, meant: readonly string[], label: string, search: string, country: string): boolean {
  const words = typedWords(typed);
  const found = started(words, { title: label, en: search }).length;
  if (found > 0 && (meant.length === 0 || (found === words.length && words.every((w) => w.length > 4 || UNSPACED.test(w))))) return true;
  return shown(meant.flatMap((m) => telling(m, country)), search).some(Boolean);
}

/** What a search page or a shop answers, not a story that goes on. */
const NO_STORY = /\b(tickets?|tour dates|schedules?|fixtures?|line-?up|highlights|live ?stream)\b/i;

/** A name Mera gives from memory: more than the typed words again, and no ticket or match page. */
export function goesOn(typed: string, label: string, search: string, country: string): boolean {
  const said = new Set(wordsOf(typed).map(stem));
  return !NO_STORY.test(`${label} ${search}`) && telling(search, country).some((w) => !said.has(stem(w)));
}

/** Two names for one story: half or more (`share`) of the shorter one's words are in the other, what was typed set aside. */
export function sameFollow(a: string, b: string, meant: readonly string[], share = 0.5): boolean {
  const about = new Set(meant.flatMap(wordsOf).map(stem));
  const [x, y] = [a, b].map((s) => [...new Set(telling(s, '').map(stem))].filter((w) => !about.has(w)));
  if (x.length === 0 || y.length === 0) return x.length === y.length;
  return x.filter((w) => y.includes(w)).length >= Math.min(x.length, y.length) * share;
}
