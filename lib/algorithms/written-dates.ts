// The calendar dates written in a sentence. Pure, so the chat loop and the fact rules read them alike.

const END_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar day written YYYY-MM-DD (2026-02-30 is not one). */
export function isEndDate(value: unknown): value is string {
  const m = typeof value === 'string' ? END_DATE.exec(value) : null;
  return !!m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) === value;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b\\.?';
const DAY = '(\\d{1,2})(?:st|nd|rd|th)?\\b';
const JOIN = '\\s*(?:to|until|till|through|and|[-\\u2013\\u2014])\\s*(?:the\\s+)?';
const YEAR = '(?:,?\\s+(\\d{4})\\b)?';
/** "2027-01-19", "19 to 30 January 2027", "January 19-30, 2027", "in January 2027". */
const DATE_WORDS = new RegExp(
  `\\b(\\d{4})-(\\d{2})-(\\d{2})\\b|\\b${DAY}(?:${JOIN}${DAY})?\\s+(?:of\\s+)?${MONTH}${YEAR}`
    + `|\\b${MONTH}\\s+${DAY}(?:${JOIN}${DAY}(?!\\s+${MONTH}))?${YEAR}|(?<=\\b(?:in|during|from|for|to|until|early|mid|late|next|this)\\s+|,\\s*)${MONTH}${YEAR}`,
  'g',
);
/** What stands before the day something ends, or the way back. */
export const ENDS_BEFORE = /(?:\b(?:until|till|through|by|before|ends?|ending|to|and)\s+(?:(?:on|in|the|early|mid|late)\s+)*|[-\u2013\u2014]\s*)$|\b(?:back|return\w*)\b[^,;()]*$/i;

export interface WrittenDate {
  index: number;
  text: string;
  /** Null when the words give no year. */
  year: number | null;
  /** MM-DD, the first and the last day the words cover. */
  from: string;
  to: string;
  /** False for a whole month: nobody said the day it ends. */
  hasDay: boolean;
}

/** shortcut: English dates only (statements are written in English), so another wording asks no start. */
export function writtenDates(statement: string): WrittenDate[] {
  return [...statement.matchAll(DATE_WORDS)].map((m) => {
    const month = m[1] ? Number(m[2]) : MONTHS.indexOf((m[6] ?? m[8] ?? m[13]).slice(0, 3).toLowerCase()) + 1;
    const day = m[1] ? m[3] : m[4] ?? m[9];
    const last = m[1] ? m[3] : m[5] ?? m[10] ?? day;
    const year = m[1] ?? m[7] ?? m[12] ?? m[14];
    const md = (d: string): string => `${String(month).padStart(2, '0')}-${d.padStart(2, '0')}`;
    return { index: m.index, text: m[0], year: year ? Number(year) : null, from: md(day ?? '1'), to: md(last ?? '1'), hasDay: day !== undefined };
  });
}

/** The statement with the reader's own dates when the model kept only the end day they give: the first day is
 *  read from the words. */
export function withReaderDates(statement: string, endsAt: unknown, message: string): string {
  if (!isEndDate(endsAt) || writtenDates(statement).length > 0) return statement;
  const dates = writtenDates(message);
  const at = dates.findIndex((d) => d.hasDay && d.to === endsAt.slice(5));
  if (at < 0) return statement;
  const d = dates[at];
  const isEnd = ENDS_BEFORE.test(message.slice(0, d.index));
  const first = dates[at - 1];
  const joined = first && /^\s*(?:to|until|till|through|[-\u2013\u2014])\s*(?:the\s+)?$/i.test(message.slice(first.index + first.text.length, d.index));
  const words = joined ? `${first.text} to ${d.text}` : isEnd ? `until ${d.text}` : d.to !== d.from ? d.text : `on ${d.text}`;
  return `${statement.replace(/[.\s]+$/, '')}, ${words}`;
}
