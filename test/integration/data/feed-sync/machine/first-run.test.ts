// When a reader's first Feed run counts as finished: the Feed shows its progress card until then.
// Real machine, steps, scoring pipeline, topic jobs, in-memory DB and for-you store; the servers and
// the clock are fakes. The queue is not running, so a test decides when a fact's topics land.
jest.mock('@/lib/logger', () => ({
  __esModule: true,
  default: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    captureException: jest.fn(),
    captureMessage: jest.fn(),
    addBreadcrumb: jest.fn(),
  },
}));
import database from '@/lib/database';
import { startTopicGeneration } from '@/lib/chat-tools/tool-handlers';
import type InferenceJob from '@/lib/database/models/InferenceJob';
import { loadFeedMetadata } from '@/lib/database/services/article-suggestion-lifecycle';
import { addFact } from '@/lib/database/services/fact-service';
import {
  completeTopicGeneration,
  failTopicGeneration,
  settleEmptyTopicGeneration,
} from '@/lib/database/services/topic-generation-status-service';
import { ProcessingMode } from '@/lib/generated/graphql-types';
import * as scoringPipeline from '@/lib/services/scoring-pipeline';
import { useForYouStore } from '@/lib/stores/for-you-store';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { useNetworkStore } from '@/lib/stores/network-store';
import { resetReadHold, setReadHold } from '@/lib/subscription/read-hold';
import { advanceUntilDone, defaultResponder, graphql, http, HttpResponse, mockGateway, server, testHost } from '@/test/helpers';
import type { GatewayResponder } from '@/test/helpers/gateway';
import {
  cleanupFeedSync,
  ids,
  makeCtx,
  recordOps,
  resetFeedSyncMemory,
  resetScoringWorld,
  scoredIds,
  seedInterest,
  seedLocation,
  serveHydrate,
  servePersona,
  tick,
  PERSONA_OP,
} from '../steps/support';
import { backgroundHooks, feedSyncMachine, fetchStep, gate, settleMachine, startMachine, waitFor } from './support';

jest.setTimeout(60_000);

const store = () => useForYouStore.getState();
const finished = () => store().lastProcessingRunFinishedAt !== null;
const sync = () => advanceUntilDone(startMachine(makeCtx()));

/** Every article gets this score; the Feed shows 0.4 and up. */
const allScore = (score: number): GatewayResponder => (call) => {
  const answer = defaultResponder(call);
  return call.callId?.startsWith('score:') ? String(answer).replace(/0\.9/g, String(score)) : answer;
};

const jobs = () => database.get<InferenceJob>('inference_jobs').query().fetch();

/** A fact saved from the Add a fact sheet: stamped pending, its topic job queued. */
async function saveFact(statement: string) {
  const fact = await addFact(statement, undefined, undefined, { topicsStatus: 'pending' });
  await startTopicGeneration([{ id: fact.id, statement }]);
  return fact;
}

async function jobDone(factId: string) {
  for (const job of await jobs()) if (job.payload.factId === factId) await job.markDone({});
}

async function topicsLand(factId: string, topics: string[]) {
  jest.setSystemTime(Date.now() + 1);
  await completeTopicGeneration(factId, topics);
  await jobDone(factId);
  jest.setSystemTime(Date.now() + 1);
}

/** The server's articles per topic text. */
function serve(topics: Record<string, string[]>, hydrate = {}) {
  const served = serveHydrate(hydrate);
  server.use(servePersona({ topics }), ...served.handlers);
  return served;
}

async function settleScoring() {
  for (let i = 0; i < 30 && (await scoringPipeline.getPipelineStatus()) === 'running'; i++) await tick();
  await tick();
}

/** The app killed and opened again: memory is gone, the database stays. */
async function reopen() {
  jest.setSystemTime(Date.now() + 1_000);
  scoringPipeline._resetForTests();
  useForYouStore.setState(useForYouStore.getInitialState(), true);
  await store().hydrateMetadataFromDb();
}

describe('the end of the first Feed run', () => {
  beforeEach(async () => {
    resetFeedSyncMemory();
    await resetScoringWorld();
    useNetworkStore.setState({ isConnected: true });
    server.use(...mockGateway(defaultResponder));
    serve({});
  });
  afterEach(async () => {
    delete testHost.meraAiAllowed;
    resetReadHold();
    await settleMachine();
    cleanupFeedSync();
    store().setLaneOutage('scoring', null);
  });

  it('places only: ends at the first sync, with nothing asked of the server', async () => {
    await seedLocation('NL');
    const sent = recordOps();

    await sync();

    expect(await sent.count('GetArticleIdsForPersona')).toBe(0);
    expect(finished()).toBe(true);
  });

  it('places, then a fact: the run is open again until the topics\' articles are read', async () => {
    await seedLocation('NL');
    await sync();
    expect(finished()).toBe(true);

    const fact = await saveFact('Follows formula 1');
    expect(finished()).toBe(false);
    await sync(); // a poll while the topics are still being written
    expect(finished()).toBe(false);

    await topicsLand(fact.id, ['formula 1']);
    serve({ 'formula 1': ids(6) });
    server.use(...mockGateway(defaultResponder, { pendingPolls: 2 }));
    await sync();
    expect(finished()).toBe(false); // on the phone, not read yet
    await settleScoring();

    expect(scoredIds().sort()).toEqual(ids(6));
    expect(finished()).toBe(true);
  });

  it('topics only: open while they are written, ended by the read', async () => {
    const fact = await saveFact('Follows formula 1');
    await sync();
    expect(finished()).toBe(false);

    await topicsLand(fact.id, ['formula 1']);
    serve({ 'formula 1': ids(4) });
    await sync();
    await settleScoring();

    expect(finished()).toBe(true);
  });

  it('a background sync does not end it either while topics are being written', async () => {
    await saveFact('Follows formula 1');

    await advanceUntilDone(startMachine(makeCtx(), { background: backgroundHooks().hooks }));

    expect(finished()).toBe(false);
  });

  it('topics that land while a sync is running keep it open for the sync that follows', async () => {
    await seedLocation('NL');
    const fact = await saveFact('Follows formula 1');
    const held = gate();
    const fetch = fetchStep().hold(held.held, { after: true });
    const running = startMachine(makeCtx());
    await fetch.reached(1);
    await topicsLand(fact.id, ['formula 1']);
    held.release();
    await advanceUntilDone(running);
    expect(finished()).toBe(false);

    await sync(); // the follow-up: the server has nothing
    expect(finished()).toBe(true);
  });

  it('zero candidates: ends at the sync that asked', async () => {
    const fact = await saveFact('Follows formula 1');
    await topicsLand(fact.id, ['formula 1']);

    await sync();

    expect(finished()).toBe(true);
  });

  it('everything under the bar: ends when the read ends', async () => {
    const fact = await saveFact('Follows formula 1');
    await topicsLand(fact.id, ['formula 1']);
    serve({ 'formula 1': ids(6) });
    server.use(...mockGateway(allScore(0.1)));

    await sync();
    await settleScoring();

    expect(store().relevantArticleCount).toBe(0);
    expect(finished()).toBe(true);
  });

  it.each([
    ['are read in turn', false],
    ['never come', true],
  ])('a read that ends under the bar while articles are still arriving waits for them, and they %s', async (_name, none) => {
    const fact = await saveFact('Follows formula 1');
    await topicsLand(fact.id, ['formula 1']);
    const all = ids(60);
    const held = gate();
    // the last chunk's answer waits
    const isLast = (r: { ids: string[] }) => r.ids.includes(all[59]);
    const served = serve({ 'formula 1': all }, {
      gate: (r: { ids: string[] }) => (isLast(r) ? held.held : undefined),
      respond: (r: { ids: string[] }) => (none && isLast(r) ? { articles: [] } : undefined),
    });
    server.use(...mockGateway(allScore(0.1)));
    const running = startMachine(makeCtx());
    await waitFor(async () => served.stats.inFlight === 1 && (await scoringPipeline.getPipelineStatus()) === 'running', 'the first articles to be sent');
    await settleScoring();
    expect(scoredIds().length).toBeGreaterThan(0);
    expect(await scoringPipeline.getPipelineStatus()).toBe('idle');
    expect(feedSyncMachine.state).toBe('hydrating');
    expect(finished()).toBe(false);

    held.release();
    await advanceUntilDone(running);
    await settleScoring();
    expect(finished()).toBe(true);
  });

  it.each([0.1, 0.35])('one fact\'s articles all at %s, another fact still being written: stays open', async (score) => {
    const first = await saveFact('Follows formula 1');
    const second = await saveFact('Follows chess');
    await topicsLand(first.id, ['formula 1']);
    serve({ 'formula 1': ids(6) });
    server.use(...mockGateway(allScore(score)));
    await sync();
    await settleScoring();
    expect(finished()).toBe(false);

    await topicsLand(second.id, ['chess']);
    await sync();
    expect(finished()).toBe(true);
  });

  const endings: [string, (factId: string) => Promise<unknown>][] = [
    ['failed', (id) => failTopicGeneration(id, 'the model refused')],
    ['came back empty', (id) => settleEmptyTopicGeneration(id, 'Follows formula 1')],
  ];
  it.each(endings)('topic writing %s: the next sync ends it', async (_name, end) => {
    const fact = await saveFact('Follows formula 1');
    await end(fact.id);
    await jobDone(fact.id);

    await sync();

    expect(finished()).toBe(true);
  });

  it('a fact marked pending with no job left does not hold it open', async () => {
    const fact = await saveFact('Follows formula 1');
    for (const job of await jobs()) if (job.payload.factId === fact.id) await database.write(() => job.destroyPermanently());

    await sync();

    expect(finished()).toBe(true);
  });

  it.each([ProcessingMode.Cloud, ProcessingMode.OnDevice])('a topic job that waits more than ten minutes no longer holds it open (%s)', async (processingMode) => {
    useMeraProtocolStore.setState({ processingMode });
    await saveFact('Follows formula 1');
    jest.setSystemTime(Date.now() + 9 * 60_000);
    await sync();
    expect(finished()).toBe(false);

    jest.setSystemTime(Date.now() + 2 * 60_000);
    await sync();
    expect(finished()).toBe(true);
  });

  const written: [string, (id: string) => Promise<unknown>][] = [
    ['queued', async () => undefined],
    ['written', (id) => topicsLand(id, ['formula 1'])],
  ];
  it.each(written)('topics %s before the phone\'s clock moved back do not hold it open', async (_name, before) => {
    const fact = await saveFact('Follows formula 1');
    await before(fact.id);
    jest.setSystemTime(Date.now() - 24 * 3_600_000);

    await sync();

    expect(finished()).toBe(true);
  });

  it('killed with topics being written, opened again: still open, then ended by the read', async () => {
    await seedLocation('NL');
    await sync();
    const fact = await saveFact('Follows formula 1');
    await waitFor(async () => (await loadFeedMetadata())?.lastProcessingRunFinishedAt == null, 'the open run to be stored');

    await reopen();
    expect(finished()).toBe(false);
    await sync();
    expect(finished()).toBe(false);

    await topicsLand(fact.id, ['formula 1']);
    serve({ 'formula 1': ids(6) });
    await sync();
    await settleScoring();
    expect(finished()).toBe(true);
  });

  it('killed while reading, opened again: the sync that finds nothing new leaves the end to the read', async () => {
    const fact = await saveFact('Follows formula 1');
    await topicsLand(fact.id, ['formula 1']);
    serve({ 'formula 1': ids(6) });
    server.use(http.get('*/api/attestation/report', () => new HttpResponse('down', { status: 503 })));
    await sync(); // the articles are stored, and nothing could be sent to be read
    expect(await scoringPipeline.getPipelineStatus()).toBe('idle');
    expect(finished()).toBe(false);

    await reopen();
    store().setLaneOutage('scoring', null);
    jest.setSystemTime(Date.now() + 5 * 60_000);
    server.use(...mockGateway(defaultResponder, { pendingPolls: 2 }));
    await sync();
    expect(await scoringPipeline.getPipelineStatus()).toBe('running');
    expect(finished()).toBe(false);

    await settleScoring();
    expect(finished()).toBe(true);
  });

  const pauses: [string, () => Promise<void> | void][] = [
    ['the reading limit', () => setReadHold({ resetAt: Date.now() + 3_600_000 })],
    ['a scoring outage', () => server.use(http.get('*/api/attestation/report', () => new HttpResponse('down', { status: 503 })))],
  ];
  it.each(pauses)('%s: the next quiet sync ends it, as the Feed names the reason itself', async (_name, pause) => {
    const fact = await saveFact('Follows formula 1');
    await topicsLand(fact.id, ['formula 1']);
    serve({ 'formula 1': ids(6) });
    await pause();

    await sync();
    expect(finished()).toBe(false);
    await sync();

    expect(scoredIds()).toEqual([]);
    expect(finished()).toBe(true);
  });

  it('offline or a failed sync: not ended, and the next good sync ends it', async () => {
    const fact = await saveFact('Follows formula 1');
    await topicsLand(fact.id, ['formula 1']);
    server.use(graphql.query(PERSONA_OP, () => HttpResponse.error()));
    await expect(sync()).rejects.toThrow();
    expect(finished()).toBe(false);

    serve({});
    await sync();
    expect(finished()).toBe(true);
  });

  it('Free: a fact neither reopens nor ends a run', async () => {
    testHost.meraAiAllowed = () => false;
    await seedLocation('NL');
    await saveFact('Follows formula 1');
    await sync();
    expect(finished()).toBe(false); // For You is locked, so no card reads it

    store().markProcessingRunFinished();
    await saveFact('Follows chess');
    expect(finished()).toBe(true);
  });

  it('a Feed that already holds picks is never reopened by another fact', async () => {
    await seedInterest('Follows formula 1', ['formula 1']);
    serve({ 'formula 1': ids(6) });
    await sync();
    await settleScoring();
    expect(store().relevantArticleCount).toBeGreaterThan(0);

    await saveFact('Follows chess');

    expect(finished()).toBe(true);
  });

  describe('on this phone', () => {
    beforeEach(() => useMeraProtocolStore.setState({ processingMode: ProcessingMode.OnDevice }));

    it('places only ends it; a fact opens it until its topics are in', async () => {
      await seedLocation('NL');
      await sync();
      expect(finished()).toBe(true);

      const fact = await saveFact('Follows formula 1');
      await sync();
      expect(finished()).toBe(false);

      await topicsLand(fact.id, ['formula 1']);
      await sync();
      expect(finished()).toBe(true);
    });
  });
});
