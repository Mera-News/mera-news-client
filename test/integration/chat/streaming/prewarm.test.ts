// lib/llm/prewarm.ts against the gateway mock: what a launch really sends. Real attestation fetches,
// real JWT, real limiter, real cloudComplete. A chat open (`ping`) sends the readiness ping every time
// and drives the header badge's status; app launch (no `ping`) warms attestation and the JWT only.
// Every test runs on its own fake date, three hours after the last, so no client cache carries over.
import { invalidateJwtCache } from '@/lib/platform/auth';
import { ProcessingMode } from '@/lib/generated/graphql-types';
import { cloudChatStream } from '@/lib/llm/cloudComplete';
import { PING_DEADLINE_MS, prewarmCloudChat, useChatReadiness } from '@/lib/llm/prewarm';
import { useCloudChatStore } from '@/lib/stores/cloud-chat-store';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { useUserStore } from '@/lib/stores/user-store';
import {
  attestationRequests,
  gatewayCalls,
  http,
  HttpResponse,
  mockGateway,
  authState,
  server,
} from '@/test/helpers';
import { seedFacts, useStrictClock } from '@/test/integration/chat/_helpers';
import {
  advanceUntil,
  captureChatBodies,
  collect,
  drive,
  installChatHooks,
  loggerSpies,
  MESSAGES,
  respond,
} from './support';
import { CHAT_HEAD } from '@/test/helpers/models';
import { leaveRequests } from '@/test/helpers/limiter';

installChatHooks();

let clock = Date.UTC(2026, 9, 9);
beforeEach(() => {
  clock += 3 * 3600_000;
  useStrictClock(clock);
  useChatReadiness.setState({ status: 'idle' });
});
afterEach(() => {
  useMeraProtocolStore.setState({ processingMode: ProcessingMode.Cloud, chatInCloud: false });
  useCloudChatStore.getState().reset();
  useUserStore.setState({ userPersona: null });
});

const status = () => useChatReadiness.getState().status;

/** Let everything prewarm started finish, then long enough for anything it should NOT send to show up. */
async function settled(): Promise<void> {
  await advanceUntil(() => gatewayCalls('chat').length >= 1, 60_000);
  await jest.advanceTimersByTimeAsync(20_000);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}
async function quiet(ms = 20_000): Promise<void> {
  for (let t = 0; t < ms; t += 500) {
    await jest.advanceTimersByTimeAsync(500);
    await new Promise((r) => setImmediate(r));
  }
}
const requestCounter = () => {
  let n = 0;
  server.events.on('request:start', () => (n += 1));
  return () => n;
};

describe('prewarmCloudChat, cloud mode, signed in', () => {
  it('attests the top two of each lane once each and sends BIG the one fixed ping: nothing else', async () => {
    const bodies = captureChatBodies();
    server.use(...mockGateway(respond('ready')));

    expect(prewarmCloudChat({ ping: true })).toBeUndefined();
    await settled();

    // Both lanes head on Qwen3.6 (BIG = SMALL); the seconds are RedPill Qwen3.8 (chat) and NEAR Qwen3.8 (bulk).
    expect(attestationRequests(CHAT_HEAD)).toBe(1);
    expect(attestationRequests('Qwen/Qwen3.8-27B')).toBe(1);
    expect(attestationRequests()).toBe(3);
    expect(gatewayCalls().map((c) => c.route)).toEqual(['chat']);
    const [call] = gatewayCalls('chat');
    expect(call).toMatchObject({ model: CHAT_HEAD, stream: false });
    expect(call.messages).toEqual([
      { role: 'system', content: 'Reply with the single word "ready" and nothing else.' },
      { role: 'user', content: 'ping' },
    ]);
    const body = JSON.parse(bodies[0]);
    expect(body).toMatchObject({
      model: CHAT_HEAD,
      max_tokens: 8,
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false },
    });
    // Sealed: the prompt is not on the wire in clear.
    expect(bodies[0]).not.toContain('ping');
    expect(bodies[0]).not.toContain('single word');
    expect(status()).toBe('ready');
  });

  it('carries no user data: facts on file stay out, the request is the two constants', async () => {
    await drive(seedFacts(['Lives in Porto', 'Works as a nurse']));
    server.use(...mockGateway(respond('ready')));
    prewarmCloudChat({ ping: true });
    await settled();
    const [call] = gatewayCalls('chat');
    expect(JSON.stringify(call.messages)).not.toMatch(/Porto|nurse|e2e-fixture|English/);
    expect(call.messages).toHaveLength(2);
  });

  it('says warming while the ping is in flight, then ready on any non-empty reply', async () => {
    server.use(...mockGateway(() => ({ chunks: ['Ready!'], headerDelayMs: 5_000 })));
    prewarmCloudChat({ ping: true });
    expect(status()).toBe('warming');
    await advanceUntil(() => gatewayCalls('chat').length === 1, 60_000);
    expect(status()).toBe('warming');
    await advanceUntil(() => status() !== 'warming', 60_000);
    expect(status()).toBe('ready');
  });

  it('no reply within the deadline is an error, and a late reply (from the next profile) still turns it ready', async () => {
    // The head never sends a first token; the router leaves it at 30s and the next profile answers
    // just inside its own 30s deadline. The first key fetch queues, which lands that past the badge's 60s.
    leaveRequests('attestation');
    server.use(...mockGateway((c) => ({ chunks: ['ready'], headerDelayMs: c.model === CHAT_HEAD ? 200_000 : 29_900 })));
    prewarmCloudChat({ ping: true });
    await advanceUntil(() => gatewayCalls('chat').length === 1, 60_000);
    await advanceUntil(() => status() !== 'warming', PING_DEADLINE_MS + 5_000);
    expect(status()).toBe('error');
    await advanceUntil(() => status() === 'ready', 60_000);
    // RedPill fails the mock's NEAR-shaped attestation, so the next profile that answers is NEAR Qwen3.8.
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([CHAT_HEAD, 'Qwen/Qwen3.8-27B']);
  });

  it("a failed turn's banner clears when the next open's ping answers: Mera is reachable again", async () => {
    useCloudChatStore.getState().setError('Cloud chat failed: empty reply');
    server.use(...mockGateway(respond('ready')));
    prewarmCloudChat({ ping: true });
    await settled();
    expect(status()).toBe('ready');
    expect(useCloudChatStore.getState().error).toBeNull();
  });

  it('a failure that lands while the ping is in flight is kept: it is newer than the proof', async () => {
    server.use(...mockGateway(() => ({ chunks: ['ready'], headerDelayMs: 5_000 })));
    prewarmCloudChat({ ping: true });
    await advanceUntil(() => gatewayCalls('chat').length === 1, 60_000);
    useCloudChatStore.getState().setError('Cloud chat failed: 502');
    await advanceUntil(() => status() !== 'warming', 60_000);
    expect(status()).toBe('ready');
    expect(useCloudChatStore.getState().error).toBe('Cloud chat failed: 502');
  });

  it('a failed ping leaves a failed turn\'s banner up', async () => {
    useCloudChatStore.getState().setError('Cloud chat failed: empty reply');
    server.use(...mockGateway(respond('')));
    prewarmCloudChat({ ping: true });
    await settled();
    expect(status()).toBe('error');
    expect(useCloudChatStore.getState().error).toBe('Cloud chat failed: empty reply');
  });

  it('an empty reply is an error', async () => {
    server.use(...mockGateway(respond('')));
    prewarmCloudChat({ ping: true });
    await settled();
    expect(gatewayCalls('chat')).toHaveLength(1);
    expect(status()).toBe('error');
  });

  it('pings on every open, and concurrent opens fire once', async () => {
    server.use(...mockGateway(respond('ready')));
    prewarmCloudChat({ ping: true });
    prewarmCloudChat({ ping: true });
    await settled();
    expect(gatewayCalls('chat')).toHaveLength(1);

    // A later open, even right after a chat turn, pings again.
    await drive(collect(cloudChatStream({ messages: MESSAGES, route: 'chat-tools' })));
    prewarmCloudChat({ ping: true });
    await advanceUntil(() => gatewayCalls('chat').length === 3, 60_000);
    expect(gatewayCalls('chat')[2].messages[1]).toEqual({ role: 'user', content: 'ping' });
    expect(attestationRequests(CHAT_HEAD)).toBe(1);
  });

  it('app launch (no ping) attests and mints a JWT but sends no model call', async () => {
    server.use(...mockGateway(respond('ok')));
    prewarmCloudChat();
    await quiet();
    expect(gatewayCalls('chat')).toHaveLength(0);
    expect(attestationRequests(CHAT_HEAD)).toBe(1);
    expect(status()).toBe('idle');
  });

  it('a launch that asks for both pings once and fetches the routing table; a chat open never fetches it', async () => {
    const routing: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname.endsWith('/v1/routing')) routing.push(request.url);
    });
    server.use(...mockGateway(respond('ready')));

    prewarmCloudChat({ ping: true, routing: true });
    await settled();
    expect(gatewayCalls('chat')).toHaveLength(1);
    expect(routing).toHaveLength(1);
    expect(status()).toBe('ready');

    prewarmCloudChat({ ping: true });
    await settled();
    expect(gatewayCalls('chat')).toHaveLength(2);
    expect(routing).toHaveLength(1);
  });

  it('swallows a failing secondary attestation: the primary is still warmed', async () => {
    server.use(
      http.get('*/api/attestation/report', ({ request }) =>
        new URL(request.url).searchParams.get('model') === 'Qwen/Qwen3.8-27B'
          ? new HttpResponse('nope', { status: 403 })
          : undefined,
      ),
      ...mockGateway(respond('ok')),
    );
    expect(() => prewarmCloudChat({ ping: true })).not.toThrow();
    await settled();
    expect(attestationRequests(CHAT_HEAD)).toBe(1);
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([CHAT_HEAD]);
  });

  it('swallows every attestation failing: nothing throws and no completion is sent', async () => {
    server.use(http.get('*/api/attestation/report', () => new HttpResponse('nope', { status: 403 })));
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    process.on('unhandledRejection', onUnhandled);
    try {
      expect(() => prewarmCloudChat({ ping: true })).not.toThrow();
      await quiet();
      jest.useRealTimers();
      await new Promise((r) => setTimeout(r, 20));
      expect(gatewayCalls()).toEqual([]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a failing completion is an error, and silent: nothing throws, no Sentry event', async () => {
    server.use(...mockGateway(respond({ status: 400, body: 'inference down' })));
    expect(() => prewarmCloudChat({ ping: true })).not.toThrow();
    await settled();
    expect(gatewayCalls('chat')).toHaveLength(1);
    expect(status()).toBe('error');
    // Silent: a failed warm-up is no Sentry event.
    expect(loggerSpies().captureException).not.toHaveBeenCalled();
    expect(loggerSpies().captureMessage).not.toHaveBeenCalled();
  });
  it('a 402 plan-required (Free, or a tier cached from before the plan changed) is no badge, not an error', async () => {
    // An error here made onboarding skip its free follow suggestions for the session (not-ready).
    server.use(...mockGateway(respond({ status: 402, body: JSON.stringify({ code: 'plan-required' }) })));
    prewarmCloudChat({ ping: true });
    await settled();
    expect(gatewayCalls('chat')).toHaveLength(1);
    expect(status()).toBe('idle');
  });
});

describe('prewarmCloudChat, the cases where it stays quiet', () => {
  it('sends nothing at all under on-device processing', async () => {
    useMeraProtocolStore.setState({ processingMode: ProcessingMode.OnDevice });
    const requests = requestCounter();
    expect(prewarmCloudChat({ ping: true })).toBeUndefined();
    await quiet();
    expect(requests()).toBe(0);
    expect(gatewayCalls()).toEqual([]);
    expect(attestationRequests()).toBe(0);
    expect(status()).toBe('idle');
  });

  it('pings on device while cloud chat is on: the ping is a chat call', async () => {
    useMeraProtocolStore.setState({ processingMode: ProcessingMode.OnDevice, chatInCloud: true });
    server.use(...mockGateway(respond('ready')));

    prewarmCloudChat({ ping: true });
    await settled();

    expect(gatewayCalls('chat')).toHaveLength(1);
    expect(status()).toBe('ready');
  });

  it('a restricted account is never pinged and shows no badge', async () => {
    useCloudChatStore.setState({ isBlocked: true });
    prewarmCloudChat({ ping: true });
    await quiet();
    expect(gatewayCalls('chat')).toEqual([]);
    expect(status()).toBe('idle');

    useCloudChatStore.setState({ isBlocked: false });
    useUserStore.setState({ userPersona: { blockedByLlm: true } as never });
    prewarmCloudChat({ ping: true });
    await quiet();
    expect(gatewayCalls('chat')).toEqual([]);
    expect(status()).toBe('idle');
  });

  it('signed out: no gateway request, no throw, no badge, and a ping after sign-in', async () => {
    authState.jwt = null;
    invalidateJwtCache();
    expect(() => prewarmCloudChat({ ping: true })).not.toThrow();
    await quiet();
    expect(gatewayCalls()).toEqual([]);
    expect(attestationRequests()).toBe(0);
    expect(status()).toBe('idle');

    // Auth now available: the released claim lets the next call warm.
    authState.jwt = 'test-jwt';
    invalidateJwtCache();
    prewarmCloudChat({ ping: true });
    await settled();
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([CHAT_HEAD]);
  });
});
