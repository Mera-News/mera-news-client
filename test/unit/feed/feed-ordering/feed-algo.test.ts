// feed-algo: the parser of the reader's stored Feed row. It never throws, a
// missing or invalid field falls back to its default, and a field an older
// build wrote is ignored.

import { FEED_ALGO_DEFAULTS, parseFeedAlgo } from '@/lib/feed-ordering/feed-algo';

describe('parseFeedAlgo', () => {
  it('no row or garbage gives the defaults', () => {
    for (const raw of [null, undefined, '', 'not json', '42', '[true]', 'null', '"x"']) {
      expect(parseFeedAlgo(raw)).toEqual(FEED_ALGO_DEFAULTS);
    }
  });

  it('new stories insert by themselves by default', () => {
    expect(FEED_ALGO_DEFAULTS.autoInsert).toBe(true);
  });

  it('keeps a stored choice and ignores a wrong type', () => {
    expect(parseFeedAlgo(JSON.stringify({ autoInsert: false }))).toEqual({ autoInsert: false });
    expect(parseFeedAlgo(JSON.stringify({ autoInsert: 'no' }))).toEqual(FEED_ALGO_DEFAULTS);
  });

  it("an older build's row reads as the defaults, its old fields dropped", () => {
    const old = JSON.stringify({ skippedIsRead: false, keepDays: 3, mediumStaysAbove: false, seenBelowFold: true, highSinks: true });
    expect(parseFeedAlgo(old)).toEqual(FEED_ALGO_DEFAULTS);
  });
});
