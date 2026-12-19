// A follow's search text without words that only say "news": "Bhopal news" and "Bhopal" are one
// search, and the filler pulled the embedding toward generic news. The label keeps the words.

// shortcut: English plus the one-word "news" of a few common languages; grow the list when another
// language's filler shows up in follows.
const FILLER = new Set([
  'news',
  'latest',
  'update',
  'updates',
  'breaking',
  'headlines',
  'nieuws',
  'nachrichten',
  'noticias',
  'notícias',
  'notizie',
  'nouvelles',
  'actualités',
  'wiadomości',
  'haberleri',
  'समाचार',
]);

const isFiller = (word: string): boolean => FILLER.has(word.toLowerCase().replace(/^[\p{P}]+|[\p{P}]+$/gu, ''));

/** The search text with standalone filler words dropped; the text itself when nothing else is left. */
export function followSearchText(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !isFiller(w));
  return (kept.length > 0 ? kept : words).join(' ');
}
