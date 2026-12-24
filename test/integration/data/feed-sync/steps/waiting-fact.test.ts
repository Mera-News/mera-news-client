// A fact whose start day is ahead: its topics exist and fetch nothing, no prompt sees it, no empty section
// shows it, and the first sync on its start day fetches. Stories already here stay.
import database from '@/lib/database';
import { setFactStartsAt } from '@/lib/database/services/fact-expiry';
import * as factService from '@/lib/database/services/fact-service';
import { getFacts } from '@/lib/database/services/fact-service';
import {
  countUnscoredSuggestions,
  getOldestUnscoredCreatedAt,
  getScoredSuggestionsWithoutReasons,
  getUnscoredSuggestionsWithFacts,
  loadSuggestions,
} from '@/lib/database/services/article-suggestion-reads';
import { saveScoringResult } from '@/lib/database/services/article-suggestion-scoring-writes';
import { gateUnscoredForScoring } from '@/lib/feed-grouping/score-propagation';
import { getByFact } from '@/lib/database/services/topic-service';
import { loadAllFactStatements } from '@/lib/mera-protocol/stage-scoring';
import { stepFetchTopicIds } from '@/lib/scheduler/feed-sync/feed-sync-steps';
import { buildFactRows } from '@/lib/stores/fact-rows-selector';
import { loadSectionSnapshots } from '@/lib/stores/section-snapshots';
import { flushSuggestionsRefresh } from '@/lib/services/SuggestionSyncService';
import { useForYouStore } from '@/lib/stores/for-you-store';
import { server } from '@/test/helpers';
import { cleanupFeedSync, fetchAndDiff, hydrate, makeCtx, recordOps, resetFeedSyncMemory, seedInterest, seedTracked, serveHydrate, servePersona } from './support';

beforeEach(resetFeedSyncMemory);
afterEach(async () => {
  jest.restoreAllMocks();
  await flushSuggestionsRefresh();
  cleanupFeedSync();
});

const idNamed = async (statement: string) => (await getFacts()).find((f) => f.statement === statement)!.id;
/** The stored row's status: the feed's own read leaves a waiting fact's unread rows out. */
const statusOf = async (id: string) => (await database.get('article_suggestions').find(id) as unknown as { status: string }).status;
const shown = async () => {
  const snapshots = await loadSectionSnapshots();
  return buildFactRows([], snapshots).rows.map((r) => r.factStatement);
};

it('fetches nothing for a waiting fact, and fetches it on its start day', async () => {
  await seedInterest('Trip to Rio', ['rio weather', 'formula 1']);
  await seedInterest('Follows racing', ['formula 1']);
  const rio = await idNamed('Trip to Rio');
  await setFactStartsAt(rio, '2999-01-12');
  server.use(servePersona({ topics: { 'formula 1': ['n1'], 'rio weather': ['r1'] } }), ...serveHydrate().handlers);
  const sent = recordOps();
  const t = makeCtx();

  await hydrate((await fetchAndDiff(t)).diff, t);

  const texts = async (i: number) => JSON.stringify((await sent.named('GetArticleIdsForPersona'))[i].variables);
  expect(await texts(0)).toContain('formula 1');
  expect(await texts(0)).not.toContain('rio weather');
  expect(await getByFact(rio)).toHaveLength(2);
  // The same words belong to another fact too: the story links to that one only.
  expect((await getUnscoredSuggestionsWithFacts()).flatMap((c) => c.relatedFacts.map((f) => f.statement))).toEqual(['Follows racing']);
  expect((await loadAllFactStatements(false))).toEqual(['Follows racing']);
  expect(await shown()).toEqual(['Follows racing']);

  jest.spyOn(Date, 'now').mockReturnValue(new Date('2999-01-12T08:00:00').getTime());
  await stepFetchTopicIds('', makeCtx().ctx);
  expect(await texts(1)).toContain('rio weather');
  expect((await loadAllFactStatements(false)).sort()).toEqual(['Follows racing', 'Trip to Rio']);
});

it('a start day set later keeps the stories already on the phone', async () => {
  await seedInterest('Trip to Rio', ['rio weather']);
  server.use(servePersona({ topics: { 'rio weather': ['r1'] } }), ...serveHydrate().handlers);
  const t = makeCtx();
  await hydrate((await fetchAndDiff(t)).diff, t);
  await setFactStartsAt(await idNamed('Trip to Rio'), '2999-01-12');

  await hydrate((await fetchAndDiff(t)).diff, t);

  expect(await statusOf('r1')).toBe('unscored');
});

const toScore = async () => (await gateUnscoredForScoring(new Set())).enqueueIds.sort();
const inFeedStore = async () => {
  await useForYouStore.getState().hydrateSuggestionsFromDb();
  const { suggestions, unscoredCount } = useForYouStore.getState();
  return { ids: suggestions.map((s) => s._id).sort(), unscoredCount };
};

it('leaves the unread stories of a waiting fact unread, and reads them once it starts', async () => {
  await seedInterest('Trip to Rio', ['rio weather']);
  await seedInterest('Follows racing', ['formula 1']);
  const rio = await idNamed('Trip to Rio');
  // r1 is Rio's alone, both belongs to a live fact too, and judged was read before the start was set.
  const topics = { 'rio weather': ['r1', 'both', 'judged'], 'formula 1': ['both'] };
  server.use(servePersona({ topics }), ...serveHydrate().handlers);
  const t = makeCtx();
  await hydrate((await fetchAndDiff(t)).diff, t);
  await saveScoringResult('judged', { relevance: 0.7, reason: 'This story is about the trip', reasonSkipped: false });
  expect(await statusOf('judged')).toBe('complete');
  await setFactStartsAt(rio, '2999-01-12');

  server.use(servePersona({ topics: { ...topics, 'formula 1': ['both', 'n1'] } }));
  const synced = await hydrate((await fetchAndDiff(t)).diff, t);

  expect(await statusOf('r1')).toBe('unscored');
  expect(synced.result.eligibleIds).toEqual(['n1']);
  expect(await toScore()).toEqual(['both', 'n1']);
  expect((await getUnscoredSuggestionsWithFacts()).map((c) => c.id).sort()).toEqual(['both', 'n1']);
  expect(await countUnscoredSuggestions()).toBe(2);
  // Out of every list and count while the fact waits; the story already read stays.
  expect(await inFeedStore()).toEqual({ ids: ['both', 'judged', 'n1'], unscoredCount: 2 });

  // Picking "now" puts them back in the lists at once, and the next sync reads them.
  await setFactStartsAt(rio, null);
  await flushSuggestionsRefresh();
  expect(useForYouStore.getState().unscoredCount).toBe(3);
  await hydrate((await fetchAndDiff(t)).diff, t);
  expect(await statusOf('r1')).toBe('unscored');
  expect(await toScore()).toEqual(['both', 'n1', 'r1']);
  expect(await inFeedStore()).toEqual({ ids: ['both', 'judged', 'n1', 'r1'], unscoredCount: 3 });
});

it('a waiting fact alone holds up no run and no note, until its start day', async () => {
  await seedInterest('Trip to Rio', ['rio weather']);
  server.use(servePersona({ topics: { 'rio weather': ['r1', 'owed'] } }), ...serveHydrate().handlers);
  const t = makeCtx();
  await hydrate((await fetchAndDiff(t)).diff, t);
  await saveScoringResult('owed', { relevance: 0.7, reason: '', reasonSkipped: false });
  await setFactStartsAt(await idNamed('Trip to Rio'), '2999-01-12');

  expect(await toScore()).toEqual([]);
  expect(await countUnscoredSuggestions()).toBe(0);
  expect(await getOldestUnscoredCreatedAt()).toBeNull();
  expect(await getScoredSuggestionsWithoutReasons(1)).toEqual([]);
  // No note is on its way, so the row leaves the lists instead of saying one is being written.
  expect(await inFeedStore()).toEqual({ ids: [], unscoredCount: 0 });

  jest.spyOn(Date, 'now').mockReturnValue(new Date('2999-01-12T08:00:00').getTime());
  expect((await loadSuggestions()).map((s) => s._id).sort()).toEqual(['owed', 'r1']);
  expect(await toScore()).toEqual(['r1']);
  expect((await getScoredSuggestionsWithoutReasons(1)).map((c) => c.id)).toEqual(['owed']);
});

it('a start day set while a sync is downloading leaves what it brings unread, not scored 0', async () => {
  await seedInterest('Trip to Rio', ['rio weather']);
  server.use(servePersona({ topics: { 'rio weather': ['r1'] } }), ...serveHydrate({ gate: async () => setFactStartsAt(await idNamed('Trip to Rio'), '2999-01-12') }).handlers);
  const t = makeCtx();

  await hydrate((await fetchAndDiff(t)).diff, t);

  expect(await statusOf('r1')).toBe('unscored');
  expect(await toScore()).toEqual([]);
});

it('the same when a followed story asks for the same words', async () => {
  await seedInterest('Trip to Rio', [{ text: 'rio weather', weight: 0.5 }]);
  await seedTracked('rio weather');
  server.use(servePersona({ topics: { 'rio weather': ['r1'] } }), ...serveHydrate({ gate: async () => setFactStartsAt(await idNamed('Trip to Rio'), '2999-01-12') }).handlers);
  const t = makeCtx();

  await hydrate((await fetchAndDiff(t)).diff, t);

  expect(await statusOf('r1')).toBe('unscored');
});

it('a start day set while a read is under way does not take the fact off the story it read', async () => {
  await seedInterest('Trip to Rio', ['rio weather']);
  server.use(servePersona({ topics: { 'rio weather': ['r1', 'owed'] } }), ...serveHydrate().handlers);
  const t = makeCtx();
  await hydrate((await fetchAndDiff(t)).diff, t);
  await saveScoringResult('owed', { relevance: 0.7, reason: '', reasonSkipped: false });
  const rio = await idNamed('Trip to Rio');
  const real = factService.getFacts;
  const facts = async (read: () => Promise<{ id: string; relatedFacts: unknown[] }[]>) => {
    await setFactStartsAt(rio, null);
    // The reader picks a later day just after the read has looked at the facts.
    jest.spyOn(factService, 'getFacts').mockImplementationOnce(async () => {
      const before = await real();
      await setFactStartsAt(rio, '2999-01-12');
      return before;
    });
    return (await read()).map((c) => [c.id, c.relatedFacts.length]);
  };

  expect(await facts(() => getUnscoredSuggestionsWithFacts())).toEqual([['r1', 1]]);
  expect(await facts(() => getScoredSuggestionsWithoutReasons())).toEqual([['owed', 1]]);
});

it('a start day reached while a sync is downloading leaves what it brings ready to score', async () => {
  await seedInterest('Trip to Rio', ['rio weather']);
  server.use(
    servePersona({ topics: { 'rio weather': ['r1'] } }),
    ...serveHydrate({ gate: async () => void jest.spyOn(Date, 'now').mockReturnValue(new Date('2999-01-12T08:00:00').getTime()) }).handlers,
  );
  const t = makeCtx();
  const { diff } = await fetchAndDiff(t);
  // The words go out while another fact still asks for them; Rio's own day arrives during the download.
  await setFactStartsAt(await idNamed('Trip to Rio'), '2999-01-12');

  const synced = await hydrate(diff, t);

  expect(synced.result.eligibleIds).toEqual(['r1']);
  expect(await statusOf('r1')).toBe('unscored');
});
