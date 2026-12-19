// A follow's search text without words that only say "news": "Bhopal news" and "Bhopal" are one
// search, and the filler pulled the embedding toward generic news. The label keeps the words.

// shortcut: English plus the one-word "news" of a few common languages; grow the list when another
// language's filler shows up in follows.
const FILLER = new Set(
  [
    'news',
    'latest',
    'update',
    'updates',
    'headlines',
    'nieuws',
    'nachrichten',
    'noticias',
    'notícias',
    'notizie',
    'actualités',
    'wiadomości',
    'haberleri',
    'समाचार',
    'न्यूज़',
    'न्यूज',
    'खबर',
    'ख़बर',
    'खबरें',
    'ख़बरें',
    'أخبار',
    'ニュース',
  ].map((w) => w.normalize('NFC')),
);

const isFiller = (word: string): boolean => FILLER.has(word.normalize('NFC').toLowerCase().replace(/^[\p{P}]+|[\p{P}]+$/gu, ''));

/** Words that only join a leading filler to its subject ("news from Bhopal", "updates on the protest"). */
const JOINERS = new Set([
  ...['on', 'about', 'from', 'in', 'of', 'for'],
  ...['uit', 'over', 'van', 'aus', 'über', 'von', 'zu'],
  ...['de', 'del', 'sobre', 'da', 'do', 'di', 'su', 'dal', 'sur', 'du', 'des'],
  ...['z', 'o', 'hakkında'],
]);

/** The search text with standalone filler words dropped; the text itself when nothing else is left. */
export function followSearchText(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  let start = 0;
  while (start < words.length && isFiller(words[start])) {
    start++;
    if (start < words.length && JOINERS.has(words[start].toLowerCase())) start++;
  }
  const kept = words.slice(start).filter((w) => !isFiller(w));
  return (kept.length > 0 ? kept : words).join(' ');
}
