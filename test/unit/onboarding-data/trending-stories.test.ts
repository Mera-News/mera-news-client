import { trendingStories } from '@/lib/onboarding-data/hot-topics';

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
