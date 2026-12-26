// Matching what a reader types against the headlines on the phone. Pure: nothing here asks anyone.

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
const wordsOf = (s: string): string[] => fold(s).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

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

/** Names the headlines themselves finish the typed words with, the most used first: shown at once, before Mera answers. */
export function namesFromPool(typed: string, pool: readonly PoolHeadline[]): string[] {
  const part = fold(typed.trim().replace(/\s+/g, ' '));
  if (part.length < 3 || PLAIN_WORDS.has(part) || UNSPACED.test(part)) return [];
  const seen = new Map<string, { name: string; first: string; times: number }>();
  // A short start ("form") begins too many plain words, so its word must be a name: a capital inside a
  // sentence somewhere, and never without one.
  const names = new Set<string>();
  const plain = new Set<string>();
  let whole = false;
  for (const h of pool) {
    const found = nameIn(h.title, part) ?? nameIn(h.en, part);
    if (!found) continue;
    const { words, inside } = found;
    const [name, first] = [words.join(' '), fold(words[0])];
    if (!isCapital(words[0])) plain.add(first);
    else if (inside) names.add(first);
    if (fold(name) === part) whole = true;
    const known = seen.get(fold(name));
    if (known) known.times++;
    else seen.set(fold(name), { name, first, times: 1 });
  }
  const out: string[] = [];
  // "Ukraine" and "Ukrainian" are one name to follow.
  const root = (s: string) => fold(s).slice(0, Math.max(5, part.length + 1));
  for (const { name, first } of [...seen.values()].sort((a, b) => b.times - a.times)) {
    if (part.length < 5 && (plain.has(first) || !names.has(first))) continue;
    // Typed in full already: "Trumps" and "Swifts" finish nothing, "Boxing Day" does.
    if (fold(name) === part || (whole && !fold(name).startsWith(`${part} `))) continue;
    if (out.length < MAX_NAMES && !out.some((o) => root(o) === root(name))) out.push(name);
  }
  return out;
}

// ── A headline that shows a story ─────────────────────────────────────────────

/** Words of a search that could only be there because of the story; short ones count in capitals or with a digit (EU, GPT-6). */
function telling(search: string, country: string): string[] {
  const home = new Set(wordsOf(country));
  const all = search.split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 2 || /^[\p{Lu}\p{N}]{2}$/u.test(w)).map(fold).filter((w) => !PLAIN_WORDS.has(w));
  const own = all.filter((w) => !home.has(w));
  return own.length > 0 ? own : all;
}
const stem = (w: string): string => (w.length > 4 ? w.replace(/(ies|es|s|ing|ed|e)$/u, '') : w);

const shown = (words: string[], headline: string): boolean[] => {
  const there = new Set(wordsOf(headline).map(stem));
  return words.map((w) => there.has(stem(w)));
};

/** Whether a headline holds a telling word of the story, so the story is no memory of the model's. */
export function headlineShows(search: string, headline: string, country: string): boolean {
  return shown(telling(search, country), headline).some(Boolean);
}

/**
 * Whether a row is about the typed words: its headline holds the start of every one, or the headline or the
 * row's search holds all of one thing Mera took them to mean (a match report never says "cricket", the search
 * does). A short start ("form") begins too many words to count, unless Mera said nothing of what is meant.
 */
export function aboutTyped(typed: string, meant: readonly string[], h: PoolHeadline, search: string): boolean {
  const words = typedWords(typed);
  const found = started(words, h).length;
  if (meant.length === 0) return found > 0;
  if (found > 0 && found === words.length && words.every((w) => w.length > 4 || UNSPACED.test(w))) return true;
  return meant.map(wordsOf).some((all) => all.length > 0 && [h.en, search].some((t) => shown(all, t).every(Boolean)));
}

/** Two names for one story: half or more of the shorter one's words are in the other, what was typed set aside. */
export function sameFollow(a: string, b: string, meant: readonly string[]): boolean {
  const about = new Set(meant.flatMap(wordsOf).map(stem));
  const [x, y] = [a, b].map((s) => [...new Set(telling(s, '').map(stem))].filter((w) => !about.has(w)));
  if (x.length === 0 || y.length === 0) return x.length === y.length;
  return x.filter((w) => y.includes(w)).length >= Math.min(x.length, y.length) / 2;
}
