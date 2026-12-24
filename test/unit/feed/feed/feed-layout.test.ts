// layoutFeed — the Continuous Feed as one list: every pick in priority ×
// freshness order (Low inline), seen then opened after the unseen, then the
// not-read tail. A closed pin renders the pinned picks only.

import {
  EMPTY_PIN,
  extendPin,
  layoutFeed,
  type FeedLayoutInput,
  type FeedPin,
} from '@/lib/feed-ordering/feed-entries';
import { ArticleSuggestionStatus } from '@/lib/database/article-suggestion-status';
import type { CardStateRecord } from '@/lib/stores/feed-order-store';
import type { FeedListItem } from '@/lib/stores/feed-list-selector';
import type { ForYouSuggestion } from '@/lib/stores/for-you-store';

const NOW = Date.parse('2026-11-16T12:00:00.000Z');
const H = 3_600_000;

function item(
  id: string,
  relevance: number,
  o: { ageH?: number; status?: string; reason?: string } = {},
): FeedListItem {
  return {
    id,
    suggestion: {
      _id: id,
      articleId: id,
      relevance,
      status: o.status ?? ArticleSuggestionStatus.Complete,
      reason: o.reason ?? 'Why it matters.',
      firstPubDate: new Date(NOW - (o.ageH ?? 1) * H).toISOString(),
      createdAt: new Date(NOW).toISOString(),
      clusters: [],
    } as unknown as ForYouSuggestion,
    memberCount: 1,
    memberIds: [id],
    breaking: false,
    score: 0,
  };
}
type Opts = Parameters<typeof item>[2];
const emergency = (id: string, o?: Opts) => item(id, 1.1, o);
const high = (id: string, o?: Opts) => item(id, 0.9, o);
const med = (id: string, o?: Opts) => item(id, 0.7, o);
const low = (id: string, o?: Opts) => item(id, 0.45, o);
const notRead = (id: string) => item(id, 0, { status: ArticleSuggestionStatus.Unscored, reason: '' });
const pending = (id: string, relevance: number, ageH = 1) =>
  item(id, relevance, { status: ArticleSuggestionStatus.ReasonPending, reason: '', ageH });

const ids = (xs: readonly FeedListItem[]) => xs.map((x) => x.id);
const noStates: Record<string, CardStateRecord> = {};
const dwelt = (at = 1): CardStateRecord => ({ state: 'skipped', at });

function layout(o: Partial<FeedLayoutInput> & { data: FeedListItem[] }) {
  return layoutFeed({
    cardStates: noStates,
    openedArticleIds: new Set(),
    nowMs: NOW,
    pin: EMPTY_PIN,
    tail: [],
    show: 'all',
    ...o,
  });
}

describe('layoutFeed: priority × freshness', () => {
  it('a fresh Medium sorts above a 14h High and a 30h High, and a fresh Low below them all', () => {
    const out = layout({ data: [high('h30', { ageH: 30 }), high('h14', { ageH: 14 }), low('l1'), med('m1')] });
    expect(ids(out.rows)).toEqual(['m1', 'h14', 'h30', 'l1']);
  });

  it('an Emergency leads at any age', () => {
    const out = layout({ data: [high('h1', { ageH: 0 }), emergency('e', { ageH: 40 })] });
    expect(ids(out.rows)[0]).toBe('e');
  });

  it('an unseen High kept for days sorts above an unseen Low and the seen ones', () => {
    const out = layout({
      data: [high('old', { ageH: 96 }), low('l1', { ageH: 20 }), high('seen', { ageH: 2 })],
      cardStates: { seen: dwelt() },
    });
    expect(ids(out.rows)).toEqual(['old', 'l1', 'seen']);
  });

  it('equal scores keep the incoming (store) order', () => {
    expect(ids(layout({ data: [med('a'), med('b'), med('c')] }).rows)).toEqual(['a', 'b', 'c']);
  });

  it('a row with no parseable date does not decay', () => {
    const undated = item('u', 0.7);
    (undated.suggestion as { firstPubDate: string; createdAt: string }).firstPubDate = '';
    (undated.suggestion as { firstPubDate: string; createdAt: string }).createdAt = 'not a date';
    expect(ids(layout({ data: [high('h', { ageH: 24 }), undated] }).rows)).toEqual(['u', 'h']);
  });

  it('a High waiting for its note sinks below noted Medium, above unseen Low and the seen', () => {
    const out = layout({
      data: [pending('p', 0.9, 0), low('l1'), med('m1', { ageH: 30 }), med('seen')],
      cardStates: { seen: dwelt() },
    });
    expect(ids(out.rows)).toEqual(['m1', 'p', 'l1', 'seen']);
  });
});

describe('layoutFeed: the article the card shows decides Low', () => {
  it('a card still showing its Low article stays below the Mediums when a High copy takes the lead', () => {
    const shown = (it: FeedListItem) => (it.id === 'story' ? low('story') : it).suggestion;
    const out = layout({ data: [high('story', { ageH: 0 }), med('m1'), med('m2')], shown });
    expect(ids(out.rows)).toEqual(['m1', 'm2', 'story']);
  });

  it('a card still showing its High article stays above the Lows when a Low copy takes the lead', () => {
    const shown = (it: FeedListItem) => (it.id === 'story' ? high('story') : it).suggestion;
    const out = layout({ data: [low('l1', { ageH: 0 }), low('story', { ageH: 20 })], shown });
    expect(ids(out.rows)).toEqual(['story', 'l1']);
  });
});

describe('layoutFeed: dwell and open', () => {
  it('dwelt-on rows sort after the unseen, opened after those, each by band', () => {
    const out = layout({
      data: [high('opened'), low('dwLow'), high('dwHigh', { ageH: 20 }), low('fresh')],
      cardStates: { dwLow: dwelt(), dwHigh: dwelt(), opened: { state: 'viewed', at: 1 } },
      openedArticleIds: new Set(['opened']),
    });
    expect(ids(out.rows)).toEqual(['fresh', 'dwHigh', 'dwLow', 'opened']);
  });

  it('the sample morning feed after a refresh', () => {
    const data = [
      emergency('storm', { ageH: 26 }),
      med('railTalks', { ageH: 6 }),
      low('bikeLanes', { ageH: 3 }),
      high('rentVote', { ageH: 16 }),
      high('centralBank', { ageH: 30 }),
      med('layoffs', { ageH: 40 }),
      high('poll', { ageH: 96 }),
      high('taxDeadline', { ageH: 20 }),
      med('museum', { ageH: 10 }),
      high('appeal', { ageH: 0.7 }),
      med('strikeOff', { ageH: 1 }),
      low('heat', { ageH: 2 }),
    ];
    const out = layout({
      data,
      cardStates: {
        storm: dwelt(),
        railTalks: dwelt(),
        bikeLanes: dwelt(),
        taxDeadline: dwelt(),
        museum: { state: 'viewed', at: 1 },
      },
      openedArticleIds: new Set(['museum']),
    });
    expect(ids(out.rows)).toEqual([
      'appeal', 'strikeOff', 'rentVote', 'centralBank', 'layoffs', 'poll', 'heat',
      'storm', 'taxDeadline', 'railTalks', 'bikeLanes',
      'museum',
    ]);
  });
});

describe('layoutFeed: the tail and the Show filter', () => {
  const data = [high('h1'), low('l1')];
  const tail = [notRead('t1')];
  const discarded = [item('d1', 0.2)];

  it("'all' renders every pick, Low inline, then the not-read tail", () => {
    const out = layout({ data, tail });
    expect(ids(out.rows)).toEqual(['h1', 'l1', 't1']);
    expect(out.picks).toBe(2);
    expect(out.renderedAfterPicks).toBe(1);
  });

  it("'picks' has no tail", () => {
    const out = layout({ data, tail, show: 'picks' });
    expect(ids(out.rows)).toEqual(['h1', 'l1']);
    expect(out.renderedAfterPicks).toBe(0);
  });

  it("'unread' and 'discarded' render their own rows", () => {
    expect(ids(layout({ data, tail, show: 'unread', discarded }).rows)).toEqual(['t1']);
    expect(ids(layout({ data, tail, show: 'discarded', discarded }).rows)).toEqual(['d1']);
  });
});

describe('layoutFeed: insertion (nothing on screen moves)', () => {
  /** Run the screen's pin step: extend over the rendered picks. */
  const step = (pin: FeedPin, data: FeedListItem[], floor: number) => {
    const before = layout({ data, pin });
    return extendPin(pin, before.above, null, floor, before.renderedAfterPicks);
  };

  it('a fresh pick arriving sorts in below the pinned prefix, not held', () => {
    const data = Array.from({ length: 10 }, (_, i) => med(`m${i}`, { ageH: 10 + i }));
    const pin = step(EMPTY_PIN, data, 3);
    expect(pin.closed).toBe(false);
    const after = layout({ data: [high('hot', { ageH: 0 }), ...data], pin });
    expect(after.heldCount).toBe(0);
    expect(ids(after.rows).slice(0, pin.ids.length)).toEqual(pin.ids);
    expect(ids(after.rows)[pin.ids.length]).toBe('hot');
  });

  it('rows after the picks and every pick on screen: the pin closes and an arrival is held', () => {
    const data = [high('h1'), med('m1')];
    const pin = extendPin(EMPTY_PIN, layout({ data }).above, null, 9, 1);
    expect(pin.closed).toBe(true);
    const after = layout({ data: [high('hot', { ageH: 0 }), ...data], pin, tail: [notRead('t1')] });
    expect(ids(after.rows)).toEqual(['h1', 'm1', 't1']);
    expect(after.heldCount).toBe(1);
  });

  it('a pending note landing moves nothing above the reader', () => {
    const p = pending('p', 0.9);
    const data = [high('h1'), med('m1'), p, low('l1')];
    const pin = step(EMPTY_PIN, data, 0);
    const landed = { ...p, suggestion: { ...p.suggestion, status: ArticleSuggestionStatus.Complete, reason: 'Done.' } };
    const before = layout({ data, pin });
    const after = layout({ data: [high('h1'), med('m1'), landed, low('l1')], pin });
    expect(ids(after.rows)).toEqual(ids(before.rows));
  });
});

describe('layoutFeed: unreadable languages', () => {
  const lang = (id: string, language_code: string | null, title_en: string | null = null) => {
    const it = high(id);
    Object.assign(it.suggestion, { language_code, title_en });
    return it;
  };
  const hindi = { appLanguageBase: 'hi' } as unknown as FeedLayoutInput['ctx'];

  it('drops a foreign story with no English title, keeps the rest, and counts only the kept', () => {
    const out = layout({
      ctx: hindi,
      data: [lang('it', 'it'), lang('it-en', 'it', 'Title'), lang('hi', 'hi-IN'), lang('en', 'en'), lang('none', null)],
    });
    expect(ids(out.rows).sort()).toEqual(['en', 'hi', 'it-en', 'none']);
    expect(out.picks).toBe(4);
  });

  it('applies to the not-read tail too', () => {
    const t = notRead('t');
    Object.assign(t.suggestion, { language_code: 'it', title_en: null });
    expect(ids(layout({ ctx: hindi, data: [], tail: [t] }).rows)).toEqual([]);
  });
});
