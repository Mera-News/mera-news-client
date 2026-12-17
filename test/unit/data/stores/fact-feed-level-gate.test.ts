// A fact's feed level raises the render gate of the rows linked to it (`factLevelFloor`).
// Pure selectors, no platform.
import { buildFactRows, gateForRow, relevancePassesGate, type FactRowsSnapshots } from '@/lib/stores/fact-rows-selector';
import { buildFeedList } from '@/lib/stores/feed-list-selector';
import { isReadBelowGate } from '@/lib/feed-ordering/pending-visibility';
import { ArticleSuggestionStatus } from '@/lib/database/article-suggestion-status';
import { DEFAULT_HARNESS_CONFIG } from '@/lib/news-harness/core/config';
import type { ForYouSuggestion } from '@/lib/stores/for-you-store';

const NOW = 1_000_000_000_000;
const H = 3_600_000;

let seq = 0;
function sugg(o: Partial<ForYouSuggestion> = {}): ForYouSuggestion {
  seq += 1;
  const id = o._id ?? `s${seq}`;
  return {
    _id: id,
    articleId: `art-${id}`,
    clusters: [],
    relevance: 0.6,
    reason: 'because',
    status: ArticleSuggestionStatus.Complete,
    country_code: null,
    language_code: 'en',
    publication_name: 'Pub',
    title_en: null,
    title_original: null,
    description_en: null,
    article_url: null,
    image_url: null,
    userTopicIds: [],
    createdAt: new Date(NOW - H).toISOString(),
    firstPubDate: new Date(NOW - H).toISOString(),
    rawScore: 0.5,
    eventType: null,
    headlineScope: null,
    matchedTopics: [],
    factIds: [],
    scoredAt: null,
    scoredWithV3: null,
    ...o,
  };
}

const ids = (l: { suggestion: ForYouSuggestion }[]) => l.map((i) => i.suggestion._id);
const feed = (pool: ForYouSuggestion[]) => ids(buildFeedList(pool, new Set(), NOW));
const discarded = (pool: ForYouSuggestion[]) => ids(buildFeedList(pool, new Set(), NOW, null, { onlyDiscarded: true }));

describe('gateForRow with a fact level floor', () => {
  it('takes the stricter of the scorer gate and the floor', () => {
    expect(gateForRow({ scoredWithV3: true, factLevelFloor: 0 })).toBe(0.55);
    expect(gateForRow({ scoredWithV3: true, factLevelFloor: 0.8 })).toBe(0.8);
    expect(gateForRow({ scoredWithV3: false, factLevelFloor: 0.6 })).toBe(0.6);
    expect(gateForRow({ scoredWithV3: false })).toBe(0.4);
  });

  it('a bare object with no floor reads as the scorer gate alone', () => {
    expect(relevancePassesGate({ scoredWithV3: null, relevance: 0.45 })).toBe(true);
  });
});

describe('buildFeedList with a floor', () => {
  it('moves a Medium row to Discarded under a High floor, and shows it at floor 0', () => {
    const hidden = sugg({ _id: 'm', relevance: 0.6, factLevelFloor: 0.8 });
    expect(feed([hidden])).toEqual([]);
    expect(discarded([hidden])).toEqual(['m']);
    const shown = sugg({ _id: 'm', relevance: 0.6, factLevelFloor: 0 });
    expect(feed([shown])).toEqual(['m']);
    expect(discarded([shown])).toEqual([]);
  });

  it('keeps an Emergency row (persisted above 0.8) under a High floor', () => {
    expect(feed([sugg({ _id: 'e', relevance: 1.1, factLevelFloor: 0.8 })])).toEqual(['e']);
  });

  it('judges a v3 row at 0.57 by gate 0.55 at floor 0 and by the 0.6 floor at Medium', () => {
    const v3 = (floor: number) => sugg({ _id: 'v', relevance: 0.57, scoredWithV3: true, factLevelFloor: floor });
    expect(feed([v3(0)])).toEqual(['v']);
    expect(feed([v3(0.6)])).toEqual([]);
    expect(discarded([v3(0.6)])).toEqual(['v']);
  });

  it('lists a reason_pending row hidden by the floor under Discarded', () => {
    const pending = sugg({
      _id: 'p',
      status: ArticleSuggestionStatus.ReasonPending,
      reason: '',
      relevance: 0.6,
      factLevelFloor: 0.8,
    });
    expect(isReadBelowGate(pending)).toBe(true);
    expect(feed([pending])).toEqual([]);
    expect(discarded([pending])).toEqual(['p']);
    // At floor 0 it stays a pending row, not a discarded one.
    expect(isReadBelowGate({ ...pending, factLevelFloor: 0 })).toBe(false);
  });
});

describe('buildFactRows with a floor', () => {
  const snap: FactRowsSnapshots = {
    topics: new Map([['t1', { factId: 'f1', weight: 0.8, highPriority: false, status: 'active' }]]),
    facts: new Map([['f1', { weight: 1, createdAtMs: 100, statement: 'Fact f1' }]]),
    locations: new Map(),
    factStatements: new Map([['f1', 'Fact f1']]),
  };
  const topic = { matchedTopics: [{ topicId: 't1', text: 'x' }] };
  const run = (pool: ForYouSuggestion[]) =>
    buildFactRows(pool, snap, new Set(), NOW, DEFAULT_HARNESS_CONFIG, null, null, undefined, { withDiscarded: true });

  it('drops the card from the section, lists it as discarded, and leaves headline rows alone', () => {
    const hidden = sugg({ _id: 'h', ...topic, relevance: 0.6, factLevelFloor: 0.8 });
    const headline = sugg({ _id: 'g', relevance: 0.6, headlineScope: 'GLOBAL' });
    const result = run([hidden, headline]);
    const row = result.rows.find((r) => r.factId === 'f1');
    expect(row?.groups.map((g) => g.data._id)).toEqual([]);
    expect(row?.discarded?.map((d) => d.data._id)).toEqual(['h']);
    expect(result.rows.flatMap((r) => r.groups.map((g) => g.data._id))).not.toContain('h');
  });

  it('shows the card at floor 0', () => {
    const row = run([sugg({ _id: 'h', ...topic, relevance: 0.6, factLevelFloor: 0 })]).rows.find((r) => r.factId === 'f1');
    expect(row?.groups.map((g) => g.data._id)).toEqual(['h']);
  });

  it('lists a reason_pending row the floor hides under discarded, as the Feed does', () => {
    const pending = sugg({
      _id: 'p',
      ...topic,
      status: ArticleSuggestionStatus.ReasonPending,
      reason: '',
      relevance: 0.6,
      factLevelFloor: 0.8,
    });
    const result = buildFactRows([pending], snap, new Set(), NOW, DEFAULT_HARNESS_CONFIG, null, null, undefined, {
      withDiscarded: true,
      includeReasonPending: true,
    });
    const row = result.rows.find((r) => r.factId === 'f1');
    expect(row?.groups.map((g) => g.data._id)).toEqual([]);
    expect(row?.discarded?.map((d) => d.data._id)).toEqual(['p']);
  });
});
