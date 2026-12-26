// The one place model text is cleaned before the app shows or stores it.

/** Opening and closing marks that wrap a whole reply, in the scripts the app ships in. */
const WRAPPERS: readonly (readonly [string, string])[] = [
  ['"', '"'], ["'", "'"], ['`', '`'], ['＂', '＂'], ['＇', '＇'],
  ['“', '”'], ['„', '“'], ['„', '”'], ['‘', '’'], ['‚', '‘'],
  ['«', '»'], ['»', '«'], ['‹', '›'],
  ['「', '」'], ['『', '』'], ['《', '》'], ['〈', '〉'],
];

function stripWrapping(text: string): string {
  let s = text;
  for (;;) {
    const t = s.trim();
    const pair = WRAPPERS.find(([open, close]) => t.length >= 2 && t.startsWith(open) && t.endsWith(close));
    if (!pair) return t;
    s = t.slice(pair[0].length, t.length - pair[1].length);
  }
}

/**
 * A spaced em or en dash becomes ", ", an inner one "-"; wrapping quotes of any script go, repeatedly;
 * whitespace collapses. Every string field a model returns passes through here.
 */
export function cleanModelText(text: string): string {
  const dashed = String(text ?? '')
    .replace(/\s+[—–]\s+/g, ', ')
    .replace(/[—–]/g, '-');
  return stripWrapping(dashed.replace(/\s+/g, ' '));
}

const bare = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * False when a name in the English statement may not be the one typed: each capitalised word past the
 * verb must start like a typed word of about its length and hold all its letters, so a town changed or
 * "corrected" into another is caught, and a short word like "in" vouches for nothing. Words typed in another script cannot be compared and pass.
 */
export function namesKept(typed: string, statement: string): boolean {
  if (/(?!\p{Script=Latin})\p{L}/u.test(typed)) return true;
  const words = bare(typed).split(/[^\p{L}]+/u);
  const names = statement.split(/[^\p{L}\p{M}]+/u).slice(1).filter((w) => /^\p{Lu}/u.test(w)).map(bare);
  return names.every((n) => words.some((w) => w[0] === n[0] && Math.abs(w.length - n.length) <= 2 && [...w].every((c) => n.includes(c))));
}

/** App languages written in a script other than Latin. */
const NON_LATIN = new Set(['ar', 'zh', 'hi', 'ja', 'ko', 'ru', 'th', 'uk']);
export const isNonLatin = (language: string): boolean => NON_LATIN.has(language.split('-')[0]);
export const allLatin = (s: string): boolean => [...s].every((ch) => !/\p{L}/u.test(ch) || /\p{Script=Latin}/u.test(ch));

/** The objects a reply holds under `key`, and one text field of them. */
export const records = (value: unknown, key: string): Record<string, unknown>[] => {
  const list = (value as Record<string, unknown> | null)?.[key];
  return Array.isArray(list) ? list.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object') : [];
};
export const text = (v: unknown): string => (typeof v === 'string' ? cleanModelText(v) : '');
/** A dated search stops matching when the year turns; the prompt's rule alone did not hold it. */
export const undated = (v: unknown): string => text(text(v).replace(/\b(19|20)\d{2}\b/g, ''));
