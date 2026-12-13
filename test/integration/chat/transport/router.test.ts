// The router at the transport seam (lib/llm/router, lib/llm/routed-send): a model-class failure
// moves the call to the lane's next profile at once, with no backoff; a lane whose whole chain
// failed is ONE error event and an outage; 401, 429 and an offline device never switch. Real stack
// against the gateway mock; the mock serves NEAR only, so a RedPill leg is seen at its key fetch.
import { http, HttpResponse } from 'msw';
import { cloudChatStream, cloudComplete } from '@/lib/llm/cloudComplete';
import { INFERENCE_ENDPOINT } from '@/lib/config/endpoints';
import { MIN_INTERACTIVE_INTERVAL_MS, msUntilNextGrant } from '@/lib/llm/gateway-rate-limiter';
import { sendOnLane, type Build, type Leg } from '@/lib/llm/routed-send';
import { DEFAULT_TABLE, PROFILES, SCORING_MODELS, TRANSLATE_MODELS } from '@/lib/llm/profiles';
import { attestProfile } from '@/lib/llm/provider-e2ee';
import {
  applyRoutingTable,
  isProfileMarked,
  LANES,
  LaneExhaustedError,
  noteRoutingVersion,
  profilesToPreattest,
  refreshRouting,
  MARK_MS,
  reportProfileFailure,
  routeLane,
  routingSnapshot,
  routingVersion,
  type RoutingTable,
} from '@/lib/llm/router';
import { ProcessingMode } from '@/lib/generated/graphql-types';
import { useForYouStore } from '@/lib/stores/for-you-store';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { useNetworkStore } from '@/lib/stores/network-store';
import { gatewayCalls, mockGateway, server } from '@/test/helpers';
import { useStrictClock } from '@/test/integration/chat/_helpers';
import {
  advanceUntil,
  collect,
  drive,
  installChatHooks,
  loggerSpies,
  MESSAGES,
  textOf,
} from '@/test/integration/chat/streaming/support';

installChatHooks();

const REDPILL_MODEL = PROFILES['redpill/qwen3.8-27b'].model;
// The two NEAR models. The chat lanes rank RedPill between them, and the mock's RedPill key fetch
// fails, so a chat failover from the head reaches NEAR Qwen3.8 next.
const QWEN36 = PROFILES['near/qwen3.6-35b-a3b'].model;
const QWEN38 = PROFILES['near/qwen3.8-27b'].model;
const DOWN = { status: 503, body: { error: { code: 'model_unavailable', message: 'down' } } };
const chat = () => collect(cloudChatStream({ messages: MESSAGES, route: 'chat-tools' }));
const fail = (p: Promise<unknown>) => p.then(() => null, (e: Error & { statusCode?: number }) => e);
const exhaustedEvents = () =>
  loggerSpies().captureException.mock.calls.filter(([e]) => (e as Error).name === 'LaneExhaustedError');

/** The provider each attestation request named, in order (`near` when the header is absent). */
function watchAttestations(): { model: string; provider: string }[] {
  const seen: { model: string; provider: string }[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/api/attestation/report')) {
      seen.push({ model: url.searchParams.get('model') ?? '', provider: request.headers.get('x-mera-provider') ?? 'near' });
    }
  });
  return seen;
}

/** RedPill's key fetch answers 503 (the mock speaks NEAR only): a model-class failure. */
function redpillAttestationDown(): void {
  server.use(
    http.get('*/api/attestation/report', ({ request }) =>
      request.headers.get('x-mera-provider') === 'redpill' ? new HttpResponse('down', { status: 503 }) : undefined,
    ),
  );
}

afterEach(() => {
  useNetworkStore.setState({ isConnected: true });
  useForYouStore.getState().setLaneOutage('chat-tools', null);
});

describe('a model down mid-turn', () => {
  it('completes on the next profile at once: no backoff, no second try on the dead model', async () => {
    useStrictClock('2026-11-10T00:00:00Z');
    // Both keys already held, so the only wait between the legs is the limiter's spacing.
    await drive(Promise.all([attestProfile(PROFILES['near/qwen3.8-27b']), attestProfile(PROFILES['near/qwen3.6-35b-a3b'])]));
    const sentAt: number[] = [];
    server.use(...mockGateway((c) => {
      sentAt.push(Date.now());
      return c.model === QWEN36 ? DOWN : 'hello';
    }));

    const events = chat();
    await drive(events);

    expect(textOf(await events)).toBe('hello');
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([QWEN36, QWEN38]);
    expect(gatewayCalls('chat').map((c) => c.headers['x-mera-provider'])).toEqual(['near', 'near']);
    // One limiter slot per leg: the two RedPill key fetches, then the NEAR send.
    expect(sentAt[1] - sentAt[0]).toBeLessThanOrEqual(3 * MIN_INTERACTIVE_INTERVAL_MS + 100);
    // Absorbed: a breadcrumb, never an event.
    expect(loggerSpies().captureException).not.toHaveBeenCalled();
    expect(loggerSpies().addBreadcrumb).toHaveBeenCalledWith(
      'model profile failed, next profile', 'router',
      expect.objectContaining({ lane: 'chat-tools', profile: 'near/qwen3.6-35b-a3b', failure_class: 'model_unavailable' }),
      'warning',
    );
    // The next call starts on the healthy profile.
    expect(routeLane('chat-tools')[0].id).toBe('near/qwen3.8-27b');
  });

  it('leaves a model that sends no first token after the 30s chat deadline, not 130s', async () => {
    useStrictClock('2026-11-10T00:00:00Z');
    server.use(...mockGateway((c) => (c.model === QWEN36 ? { chunks: ['late'], headerDelayMs: 200_000 } : 'hello')));
    const events = chat();
    await advanceUntil(() => gatewayCalls('chat').length === 1);
    const openedAt = Date.now();
    await advanceUntil(() => gatewayCalls('chat').length === 2, 60_000);
    const waited = Date.now() - openedAt;
    expect(waited).toBeGreaterThanOrEqual(30_000);
    expect(waited).toBeLessThan(35_000);
    await drive(events);
    expect(textOf(await events)).toBe('hello');
  });

  it('moves a buffered call on from an empty 2xx', async () => {
    server.use(...mockGateway((c) => (c.model === QWEN36 ? { status: 200, body: '' } : 'ok')));
    const out = await cloudComplete({ systemPrompt: 's', prompt: 'p', route: 'background' });
    expect(out).toBe('ok');
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([QWEN36, QWEN38]);
  });

  it('reaches RedPill Qwen second, with its own provider on the key fetch', async () => {
    useStrictClock('2026-11-10T00:00:00Z');
    const attests = watchAttestations();
    server.use(...mockGateway(() => ({ status: 502, body: { error: 'upstream gone' } })));
    const outcome = fail(chat());
    await drive(outcome);
    expect(attests.find((a) => a.provider === 'redpill')).toEqual({ model: REDPILL_MODEL, provider: 'redpill' });
  });
});

describe('a lane whose whole chain failed', () => {
  it('surfaces the last failure as before, files exactly one error event, and marks the lane out', async () => {
    useStrictClock('2026-11-10T00:00:00Z');
    server.use(...mockGateway(() => ({ status: 502, body: { error: 'upstream gone' } })));
    redpillAttestationDown();
    const outcome = fail(chat());
    await drive(outcome);
    const err = await outcome;

    // The head's failure, as callers have always seen it; the event names where the chain ended.
    expect(err?.message).toBe('E2EE chat failed: 502');
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([QWEN36, QWEN38]);
    expect(exhaustedEvents()).toHaveLength(1);
    expect(exhaustedEvents()[0][1]).toEqual(expect.objectContaining({
      level: 'error',
      tags: { lane: 'chat-tools', profile: 'near/qwen3.8-27b', failure_class: 'upstream', routing_version: '0' },
    }));
    expect(useForYouStore.getState().laneOutage['chat-tools']).toEqual({ since: expect.any(Number) });
  });

  it('a later success ends the outage', async () => {
    useForYouStore.getState().setLaneOutage('chat-tools', { since: 1 });
    server.use(...mockGateway(() => 'back'));
    expect(textOf(await chat())).toBe('back');
    expect(useForYouStore.getState().laneOutage['chat-tools']).toBeUndefined();
  });
});

describe('failures that are not the model never switch', () => {
  it('401: one re-mint on the same model, then the error', async () => {
    server.use(...mockGateway(() => ({ status: 401, body: 'Unauthorized' })));
    const err = await fail(chat());
    expect(err).toMatchObject({ statusCode: 401 });
    expect(new Set(gatewayCalls('chat').map((c) => c.model))).toEqual(new Set([QWEN36]));
    expect(gatewayCalls('chat')).toHaveLength(2);
    expect(exhaustedEvents()).toHaveLength(0);
  });

  it('429 with a long Retry-After: the throttle surfaces on the same model', async () => {
    server.use(...mockGateway(() => ({ status: 429, body: 'slow down', headers: { 'Retry-After': '30' } })));
    const err = await fail(chat());
    expect(err?.name).toBe('RateLimitedError');
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([QWEN36]);
    expect(routeLane('chat-tools')[0].id).toBe('near/qwen3.6-35b-a3b');
  });

  it('offline: a deadline proves nothing, so nothing is marked and nothing switches', async () => {
    useStrictClock('2026-11-10T00:00:00Z');
    useNetworkStore.setState({ isConnected: false });
    server.use(...mockGateway(() => ({ chunks: ['late'], headerDelayMs: 200_000 })));
    const outcome = fail(chat());
    await drive(outcome, 60_000);
    expect(await outcome).not.toBeNull();
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([QWEN36]);
    expect(routeLane('chat-tools')[0].id).toBe('near/qwen3.6-35b-a3b');
  });
});

describe('a 429 on the translate lane', () => {
  // The mock speaks NEAR attestation only, so these legs go out unsealed: the throttle is all that is under test.
  const QWEN4 = PROFILES['redpill/qwen4-35b-a3b']?.model;
  const build: Build<null> = async (profile) => ({
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: profile.model }) },
    ctx: null,
  });
  const read = async ({ response, profile }: Leg<null>) => {
    if (!response.ok) throw Object.assign(new Error(`status ${response.status}`), { statusCode: response.status });
    return profile.id;
  };
  const answer = (throttled: (model: string) => boolean): string[] => {
    const sent: string[] = [];
    server.use(http.post('*/v1/chat/completions', async ({ request }) => {
      const { model } = (await request.json()) as { model: string };
      sent.push(model);
      return throttled(model)
        ? new HttpResponse('slow down', { status: 429, headers: { 'Retry-After': '30' } })
        : HttpResponse.json({ ok: true });
    }));
    return sent;
  };
  const send = () => sendOnLane(`${INFERENCE_ENDPOINT}/v1/chat/completions`, 'translate', build, read, { lane: 'interactive' });

  it('from a translate-only model marks it and moves on at once, with no pause on the shared limiter', async () => {
    const sent = answer((model) => model === QWEN4);
    expect(await send()).toBe('near/qwen3.6-35b-a3b');
    expect(sent).toEqual([QWEN4, QWEN36]);
    expect(isProfileMarked('redpill/qwen4-35b-a3b')).toBe(true);
    expect(msUntilNextGrant()).toBeLessThanOrEqual(MIN_INTERACTIVE_INTERVAL_MS);
  });

  it('from a model other lanes share still pauses the device, surfaces and marks nothing shared', async () => {
    const sent = answer(() => true);
    const err = await fail(send());
    expect(err?.name).toBe('RateLimitedError');
    expect(sent).toEqual([QWEN4, QWEN36]);
    expect(isProfileMarked('near/qwen3.6-35b-a3b')).toBe(false);
    expect(msUntilNextGrant()).toBeGreaterThan(20_000);
  });
});

describe("the translate lane's order", () => {
  const QWEN4_ID = 'redpill/qwen4-35b-a3b' as const;
  const translateTable = (profiles: string[]): RoutingTable => ({
    version: 21,
    lanes: { scoring: { state: 'ok', profiles: [...SCORING_MODELS] }, translate: { state: 'ok', profiles } },
  });
  const order = () => routeLane('translate').map((p) => p.id);

  it("follows the table's translate entry when it has one", () => {
    applyRoutingTable(translateTable(['near/qwen3.8-27b', QWEN4_ID, 'near/qwen3.6-35b-a3b']));
    expect(order()).toEqual(['near/qwen3.8-27b', QWEN4_ID, 'near/qwen3.6-35b-a3b']);
  });

  it('never calls qwen4 when the entry drops it, even with every listed model failing', async () => {
    applyRoutingTable(translateTable(['near/qwen3.6-35b-a3b', 'near/qwen3.8-27b']));
    const sent: string[] = [];
    server.use(http.post('*/v1/chat/completions', async ({ request }) => {
      sent.push(((await request.json()) as { model: string }).model);
      return new HttpResponse('down', { status: 503 });
    }));
    const build: Build<null> = async (profile) => ({
      init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: profile.model }) },
      ctx: null,
    });
    const read = async ({ response }: Leg<null>) => {
      if (!response.ok) throw Object.assign(new Error(`status ${response.status}`), { statusCode: response.status });
      return null;
    };
    await fail(sendOnLane(`${INFERENCE_ENDPOINT}/v1/chat/completions`, 'translate', build, read, { lane: 'interactive' }));
    expect(sent).toEqual([QWEN36, QWEN38]);
    expect(order()).not.toContain(QWEN4_ID);
  });

  it('keeps a profile whose harness does not name translate out, and marks still sink to the end', () => {
    applyRoutingTable(translateTable(['redpill/kimi-k2.6', QWEN4_ID, 'near/qwen3.6-35b-a3b']));
    reportProfileFailure(PROFILES[QWEN4_ID], 'translate', 'deadline');
    expect(order()).toEqual(['near/qwen3.6-35b-a3b', QWEN4_ID]);
  });

  it("without a translate key, leads with its own models then scoring's live chain", () => {
    applyRoutingTable({ version: 22, lanes: { scoring: { state: 'degraded', profiles: ['near/qwen3.8-27b', 'redpill/gemma-4-31b'] } } });
    expect(order()).toEqual([QWEN4_ID, 'near/qwen3.8-27b', 'redpill/gemma-4-31b']);
  });

  it('with no table, matches the built-in translate entry, which is that same order', () => {
    expect(routingVersion()).toBe(0);
    expect(order()).toEqual(DEFAULT_TABLE.translate);
    expect(DEFAULT_TABLE.translate).toEqual([...TRANSLATE_MODELS, ...DEFAULT_TABLE.scoring]);
  });

  it('raises no lane outage when the table says translate is down', () => {
    applyRoutingTable({ version: 23, lanes: { translate: { state: 'down', profiles: [] } } });
    expect(useForYouStore.getState().laneOutage.translate).toBeUndefined();
    expect(order()).toEqual([]);
  });
});

describe('how long a failure keeps a profile marked', () => {
  // A translate-only model is slow at the tail, not unwell: a missed deadline or a 429 benches it briefly.
  const QWEN4_ID = 'redpill/qwen4-35b-a3b' as const;
  const markedAfter = (id: Parameters<typeof isProfileMarked>[0], ms: number) => {
    jest.setSystemTime(Date.now() + ms);
    return isProfileMarked(id);
  };

  it.each(['deadline', 'throttled'] as const)('a translate-only model is out for 30s after %s', (failure) => {
    useStrictClock('2026-12-13T00:00:00Z');
    reportProfileFailure(PROFILES[QWEN4_ID], 'translate', failure);
    expect(markedAfter(QWEN4_ID, 29_000)).toBe(true);
    expect(markedAfter(QWEN4_ID, 1_500)).toBe(false);
    expect(routeLane('translate')[0].id).toBe(QWEN4_ID);
  });

  it.each(['attestation', 'upstream'] as const)('a translate-only model is out for the full mark after %s', (failure) => {
    useStrictClock('2026-12-13T00:00:00Z');
    reportProfileFailure(PROFILES[QWEN4_ID], 'translate', failure);
    expect(markedAfter(QWEN4_ID, MARK_MS - 1_000)).toBe(true);
    expect(markedAfter(QWEN4_ID, 2_000)).toBe(false);
  });

  it('a shared model keeps the full mark after a deadline, on the translate lane too', () => {
    useStrictClock('2026-12-13T00:00:00Z');
    reportProfileFailure(PROFILES['near/qwen3.6-35b-a3b'], 'translate', 'deadline');
    expect(markedAfter('near/qwen3.6-35b-a3b', 60_000)).toBe(true);
  });
});

describe('the routing table', () => {
  const table = (version: number, chatTools: string[]): RoutingTable => ({
    version,
    updatedAt: '2026-11-10T00:00:00Z',
    lanes: { 'chat-tools': { state: 'degraded', profiles: chatTools } },
  });

  it('a reply naming a new version refetches the table, and its order wins', async () => {
    server.use(http.get('*/v1/routing', () => HttpResponse.json(table(7, ['near/qwen3.6-35b-a3b', 'redpill/qwen3.8-27b']))));
    noteRoutingVersion('7');
    await refreshRouting();
    expect(routingVersion()).toBe(7);
    expect(routeLane('chat-tools').map((p) => p.id)).toEqual(['near/qwen3.6-35b-a3b', 'redpill/qwen3.8-27b']);
    expect(routingSnapshot().lanes['chat-tools']).toEqual({
      state: 'degraded',
      active: { id: 'near/qwen3.6-35b-a3b', provider: 'near' },
    });
  });

  it('a fast-fail 503 carries the table, which the app takes at once', async () => {
    server.use(...mockGateway((c) => (c.model === QWEN36
      ? { status: 503, body: { ...DOWN.body, routing: table(9, ['near/qwen3.6-35b-a3b', 'redpill/qwen3.8-27b']) } }
      : 'ok')));
    expect(textOf(await chat())).toBe('ok');
    expect(routingVersion()).toBe(9);
  });

  it('an unreachable /v1/routing keeps the built-in table', async () => {
    server.use(http.get('*/v1/routing', () => new HttpResponse('nope', { status: 500 })));
    await refreshRouting();
    expect(routingVersion()).toBe(0);
    expect(routeLane('scoring').map((p) => p.id)).toEqual([
      'near/qwen3.6-35b-a3b', 'near/qwen3.8-27b', 'redpill/qwen3.8-27b', 'redpill/gemma-4-31b',
    ]);
  });

  it('skips a profile the table lists in a lane its harness did not qualify for', () => {
    applyRoutingTable({
      version: 12,
      updatedAt: '2026-11-10T00:00:00Z',
      lanes: { scoring: { state: 'degraded', profiles: ['redpill/kimi-k2.6', 'redpill/gemma-4-31b'] } },
    });
    expect(routeLane('scoring').map((p) => p.id)).toEqual(['redpill/gemma-4-31b']);
  });
});

describe('a table that lists every chat profile down', () => {
  const allDown: RoutingTable = {
    version: 11,
    updatedAt: '2026-11-10T00:00:00Z',
    lanes: Object.fromEntries(LANES.map((l) => [l, { state: 'down', profiles: [] }])),
  };

  it('routes nothing, pre-attests nothing and fails chat fast with no network call', async () => {
    applyRoutingTable(allDown);
    const seen = watchAttestations();
    expect(routeLane('chat-tools')).toEqual([]);
    expect(profilesToPreattest()).toEqual([]);
    const err = await fail(chat());
    expect(err).toBeInstanceOf(LaneExhaustedError);
    expect(seen).toEqual([]);
    expect(gatewayCalls('chat')).toEqual([]);
  });
});

describe('mode and call shape', () => {
  afterEach(() => useMeraProtocolStore.setState({ processingMode: ProcessingMode.Cloud, chatInCloud: false }));

  it('on this phone routes no cloud lane, except chat while chat is in the cloud', () => {
    useMeraProtocolStore.setState({ processingMode: ProcessingMode.OnDevice, chatInCloud: false });
    expect(routeLane('chat-tools')).toEqual([]);
    expect(routeLane('scoring')).toEqual([]);
    expect(routingSnapshot().lanes.scoring.active).toBeNull();
    useMeraProtocolStore.setState({ chatInCloud: true });
    expect(routeLane('chat-single').length).toBe(4);
    expect(routeLane('topics')).toEqual([]);
  });

  it('a batch or an async job never routes to RedPill', () => {
    expect(routeLane('scoring', { batch: true }).map((p) => p.provider)).toEqual(['near', 'near']);
  });

  it('every gateway request names its provider', async () => {
    server.use(...mockGateway(() => 'ok'));
    await cloudComplete({ systemPrompt: 's', prompt: 'p', route: 'background' });
    expect(gatewayCalls('chat')[0].headers['x-mera-provider']).toBe('near');
  });
});
