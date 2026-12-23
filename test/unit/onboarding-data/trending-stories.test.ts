import { storiesNotTrending, trendingStories } from '@/lib/onboarding-data/hot-topics';

const story = (label: string, headline: number) => ({ label, headline });

it('keeps only stories with a headline, most publications first, the country and the world in turn', () => {
  const rows = trendingStories(
    [story('c-small', 1), story('Utrecht news', 0), story('c-big', 2), story('w-small', 3), story('w-big', 4), story('c-mid', 5)],
    [2, 9],
    [3, 40],
  );
  // 5 is past the four headlines sent: no story behind it.
  expect(rows).toEqual(['c-big', 'w-big', 'c-small', 'w-small']);
});

it.each([
  ['one place given a number', [story('Gas prices', 1), story('Rail strike', 2), story('Utrecht news', 3), story('Elections', 4), story('Zuid news', 0)]],
  ['every place given a number', [story('Gas prices', 1), story('Rail strike', 2), story('Amsterdam Zuid news', 3), story('Elections', 4), story('Water levy', 0), story('Utrecht news', 3), story('A', 0), story('B', 0), story('North Holland news', 4)]],
  ['a language written without spaces', [story('Gas prices', 1), story('Rail strike', 2), story('ユトレヒトニュース', 3), story('Elections', 4), story('北ホラントニュース', 0)]],
])('never shows a place: %s', (_name, rows) => {
  const out = trendingStories(rows, [4, 3, 2, 1], []);
  expect(out).toEqual(['Gas prices', 'Rail strike', 'Elections']);
});

it('keeps stories that share a word when no place does', () => {
  const rows = [story('Gaza talks', 1), story('Trade talks', 2), story('Utrecht news', 0), story('Amsterdam news', 0)];
  expect(trendingStories(rows, [2, 1], [])).toEqual(['Gaza talks', 'Trade talks']);
});

it('shows one row per headline, the first: a bare place numbered after its story is dropped', () => {
  const rows = [story('Waffenstillstandsgespräche', 1), story('Zinsentscheidung', 2), story('Kairo', 1)];
  expect(trendingStories(rows, [], [5, 2])).toEqual(['Waffenstillstandsgespräche', 'Zinsentscheidung']);
});

it('leaves out a year story that Trending now already shows, in either language or wording', () => {
  const year = [
    { name: 'Russia–Ukraine war', searchText: 'Russia Ukraine war' },
    { name: 'Oorlog in Gaza', searchText: 'Gaza war' },
    { name: 'Woningcrisis', searchText: 'Dutch housing shortage' },
    { name: 'Iran war', searchText: 'Iran war' },
  ];
  expect(storiesNotTrending(year, ['Ukraine war news', 'gaza war', 'Trump tariffs', 'War'])).toEqual([year[2], year[3]]);
  expect(storiesNotTrending(year, ['Woningcrisis'])).not.toContain(year[2]);
});
