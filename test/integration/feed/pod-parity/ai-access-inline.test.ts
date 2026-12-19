// Without Mera AI access nothing is scored: not through the gateway's jobs, not inline on the
// sync-only profile after an outage, and not on a host's own transport. Rows stay unscored and are
// picked up once access begins. A pod-style host with no gate member scores everything.
import { loadSuggestions } from '@/lib/database/services/article-suggestion-reads';
import { ArticleSuggestionStatus } from '@/lib/database/article-suggestion-status';
import { PROFILES } from '@/lib/llm/profiles';
import { reportProfileFailure } from '@/lib/llm/router';
import * as scoringPipeline from '@/lib/services/scoring-pipeline';
import { advanceUntilDone, attestationRequests, gatewayCalls, http, HttpResponse, server, setAppState, testHost } from '@/test/helpers';
import { hostTransport } from '@/test/integration/chat/transport/host-transport-kit';
import { serveRedPill } from '@/test/integration/chat/transport/transport-kit';
import { art, cleanupFeedSync, resetFeedSyncMemory, resetScoringWorld, seedInterest, seedTracked, serveHydrate, servePersona } from '@/test/integration/data/feed-sync/steps/support';
import { settleMachine, startMachine } from '@/test/integration/data/feed-sync/machine/support';
import { cleanupWorld, drive, gateway, ids, passTime, resetPipelineWorld, rows, seedAndEnqueue } from '@/test/integration/persona/scoring-pipeline-kit';

jest.setTimeout(60_000);

describe('a host transport', () => {
  beforeEach(async () => {
    resetFeedSyncMemory();
    await resetScoringWorld();
  });
  afterEach(async () => {
    delete testHost.meraAiAllowed;
    await settleMachine();
    cleanupFeedSync();
  });

  const serveThree = async () => {
    await seedInterest('I follow Formula 1', ['formula 1']);
    // A followed topic with the interest's text: it is what an unlocked-off reader still fetches, and
    // its rows link to the fact by text, so they would be scored if access were on.
    await seedTracked('formula 1');
    const served = serveHydrate({ article: (id) => art(id, { title: `Story ${id}`, title_en: `Story ${id}`, description_en: `About ${id}.` }) });
    server.use(servePersona({ topics: { 'formula 1': ['h1', 'h2', 'h3'] } }), ...served.handlers);
  };

  it('scores nothing and makes no model call while access is off', async () => {
    const transport = hostTransport();
    testHost.llmTransport = transport;
    testHost.meraAiAllowed = () => false;
    await serveThree();

    await advanceUntilDone(startMachine());

    const rowsNow = await loadSuggestions();
    expect(rowsNow).toHaveLength(3);
    expect(rowsNow.every((r) => r.status === 'unscored')).toBe(true);
    expect(transport.calls).toEqual([]);
    expect(gatewayCalls()).toEqual([]);
  });

  it('a host with no gate member scores everything', async () => {
    const transport = hostTransport();
    testHost.llmTransport = transport;
    await serveThree();

    await advanceUntilDone(startMachine());

    expect((await loadSuggestions()).filter((r) => r.status !== 'unscored').length).toBe(3);
    expect(attestationRequests()).toBe(0);
  });
});

describe('the gateway', () => {
  beforeEach(async () => {
    await resetPipelineWorld();
  });
  afterEach(async () => {
    delete testHost.meraAiAllowed;
    await cleanupWorld();
  });

  it('runs no job and no inline pass on the sync-only profile while access is off', async () => {
    gateway();
    const Q36 = 'Qwen/Qwen3.6-35B-A3B-FP8';
    server.use(
      http.get('*/api/attestation/report', ({ request }) => {
        const model = new URL(request.url).searchParams.get('model') ?? '';
        return [Q36, 'Qwen/Qwen3.8-27B'].includes(model) ? new HttpResponse('down', { status: 503 }) : undefined;
      }),
    );
    for (const id of ['near/qwen3.6-35b-a3b', 'near/qwen3.8-27b'] as const) {
      reportProfileFailure(PROFILES[id], 'scoring', 'attestation');
    }
    const redpill = serveRedPill(() => JSON.stringify([0.9]));
    setAppState('active');
    testHost.meraAiAllowed = () => false;

    await seedAndEnqueue(ids(6), { flush: true });
    await drive(scoringPipeline.enqueueCandidates(ids(6), true));
    await passTime(30_000);

    expect(redpill).toHaveLength(0);
    expect(gatewayCalls()).toEqual([]);
    expect(Object.values(await rows()).every((r) => r.status === ArticleSuggestionStatus.Unscored)).toBe(true);
  });

  it('posts a refused batch once, not on every tick, when the host still answers allowed', async () => {
    gateway();
    let posts = 0;
    server.use(
      http.post('*/v1/inference/jobs', () => {
        posts += 1;
        return HttpResponse.json({ code: 'plan-required' }, { status: 402 });
      }),
    );
    setAppState('active');

    await seedAndEnqueue(ids(6), { flush: true });
    await drive(scoringPipeline.enqueueCandidates(ids(6), true));
    await passTime(30_000);
    expect(posts).toBe(1);
  });
});
