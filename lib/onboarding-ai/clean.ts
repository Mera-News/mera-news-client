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
