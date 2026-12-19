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
  ])('%s searches as %s', (input, expected) => {
    expect(followSearchText(input)).toBe(expected);
  });

  it('keeps the text when only filler words remain', () => {
    expect(followSearchText('Latest news')).toBe('Latest news');
    expect(followSearchText('  news ')).toBe('news');
  });
});
