import { followSearchText } from '@/lib/tracking/follow-search-text';

describe('followSearchText', () => {
  it.each([
    ['Bhopal news', 'Bhopal'],
    ['Bhopal water news', 'Bhopal water'],
    ['niew west amsterdam news', 'niew west amsterdam'],
    ['Latest Gaza updates', 'Gaza'],
    ['  News:  Bhopal   breaking  ', 'Bhopal'],
    ['Ukraine war update', 'Ukraine war'],
    ['newsroom layoffs', 'newsroom layoffs'],
    ['Bhopal', 'Bhopal'],
    ['Updates on the protest', 'the protest'],
    ['Latest news from Bhopal', 'Bhopal'],
    ['News about water in Bhopal', 'water in Bhopal'],
    ['Life on Mars news', 'Life on Mars'],
    ['Amsterdam-Zuid nieuws', 'Amsterdam-Zuid'],
    ['Niedersachsen Nachrichten', 'Niedersachsen'],
    ['मुंबई दादर न्यूज़', 'मुंबई दादर'],
    ['पुणे खबर', 'पुणे'],
    // The nukta letter as one code point (U+095B) or as two.
    ['दिल्ली न्यू\u095B', 'दिल्ली'],
    ['दिल्ली न्यूज\u093C', 'दिल्ली'],
    ['القاهرة أخبار', 'القاهرة'],
    ['東京 渋谷 ニュース', '東京 渋谷'],
  ])('%s searches as %s', (input, expected) => {
    expect(followSearchText(input)).toBe(expected);
  });

  it('keeps the text when only filler words remain', () => {
    expect(followSearchText('Latest news')).toBe('Latest news');
    expect(followSearchText('  news ')).toBe('news');
  });
});
