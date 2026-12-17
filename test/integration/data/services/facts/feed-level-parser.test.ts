// The feed level parser and its floors: pure.
import { FEED_LEVEL_FLOOR, factFeedLevel } from '@/lib/database/services/fact-service';

describe('factFeedLevel', () => {
  it.each([
    [undefined, 'low'],
    [null, 'low'],
    [{}, 'low'],
    [{ feed_level: 'medium' }, 'medium'],
    [{ feed_level: 'high' }, 'high'],
    [{ feed_level: 'low' }, 'low'],
    [{ feed_level: 'HIGH' }, 'low'],
    [{ feed_level: 3 }, 'low'],
    [{ feed_level: ['high'] }, 'low'],
  ])('reads %j as %s', (meta, level) => {
    expect(factFeedLevel(meta as never)).toBe(level);
  });

  it('floors are 0, 0.6 and 0.8', () => {
    expect(FEED_LEVEL_FLOOR).toEqual({ low: 0, medium: 0.6, high: 0.8 });
  });
});
