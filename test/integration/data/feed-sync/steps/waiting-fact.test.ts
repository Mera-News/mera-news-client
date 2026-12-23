// A fact whose start day is ahead: its topics exist and fetch nothing, no prompt sees it, no empty section
// shows it, and the first sync on its start day fetches. Stories already here stay.
import { setFactStartsAt } from '@/lib/database/services/fact-expiry';
import { getFacts } from '@/lib/database/services/fact-service';
import { getUnscoredSuggestionsWithFacts } from '@/lib/database/services/article-suggestion-reads';
import { getByFact } from '@/lib/database/services/topic-service';
import { loadAllFactStatements } from '@/lib/mera-protocol/stage-scoring';
import { stepFetchTopicIds } from '@/lib/scheduler/feed-sync/feed-sync-steps';
import { buildFactRows } from '@/lib/stores/fact-rows-selector';
import { loadSectionSnapshots } from '@/lib/stores/section-snapshots';
import { server } from '@/test/helpers';
import { cleanupFeedSync, fetchAndDiff, hydrate, makeCtx, recordOps, resetFeedSyncMemory, rowsById, seedInterest, serveHydrate, servePersona } from './support';

beforeEach(resetFeedSyncMemory);
afterEach(() => {
  jest.restoreAllMocks();
  cleanupFeedSync();
});

const idNamed = async (statement: string) => (await getFacts()).find((f) => f.statement === statement)!.id;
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

  expect((await rowsById()).has('r1')).toBe(true);
});
