// Article chat on RedPill. Every piece of a streamed RedPill reply costs a secp256k1 step, slow in JS,
// so without the host's own secp256k1 the reply is asked for whole: one envelope, one step. Decided
// for each profile tried, never once per chat.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { setNativeSecp256k1 } from '@/lib/e2ee/e2ee-crypto';
import { CallerAbortError, cloudChatStream, type SseEvent } from '@/lib/llm/cloudComplete';
import { CHAT_REASONING_HEADROOM_TOKENS } from '@/lib/llm/constants';
import { applyRoutingTable, isProfileMarked } from '@/lib/llm/router';
import type { ProfileId } from '@/lib/llm/profiles';
import { gatewayCalls, http, HttpResponse, mockGateway, server, setAppState } from '@/test/helpers';
import { useStrictClock } from '@/test/integration/chat/_helpers';
import { serveRedPill } from '@/test/integration/chat/transport/transport-kit';
import { redpillAttestationBody, sealForClientV2 } from '@/test/mock-backend/gateway/crypto';
import { advanceUntil, captureChatBodies, CHAT_URL, drive, installChatHooks, MESSAGES, textOf } from './support';

installChatHooks();

const GEMMA: ProfileId = 'redpill/gemma-4-31b';
const NEAR: ProfileId = 'near/qwen3.6-35b-a3b';
const isRedPill = (request: Request) => request.headers.get('x-mera-provider') === 'redpill';

function order(...profiles: ProfileId[]): void {
  applyRoutingTable({ version: 9, lanes: { 'chat-single': { state: 'ok', profiles } } });
}

/** The `stream` field of every chat request, by provider, in the order they left. */
function watchStream(): string[] {
  const seen: string[] = [];
  server.events.on('request:start', ({ request }) => {
    if (!request.url.endsWith(CHAT_URL)) return;
    const provider = isRedPill(request) ? 'redpill' : 'near';
    void request.clone().json().then((b: { stream: boolean }) => seen.push(`${provider} ${b.stream ? 'streams' : 'whole'}`));
  });
  return seen;
}

function chat(extra: object = {}) {
  const events: SseEvent[] = [];
  const phases: string[] = [];
  const done = (async () => {
    const stream = cloudChatStream({
      messages: MESSAGES, route: 'chat-single', stream: 'when-cheap', maxTokens: 1024, onPhase: (p) => phases.push(String(p)), ...extra,
    });
    for await (const e of stream) events.push(e);
    return events;
  })();
  return { events, phases, done };
}

/** RedPill hands out its key; its chat answer comes only when `answer` lets it. */
function heldRedPill(answer: (request: Request) => Promise<Response>): () => number {
  let posts = 0;
  server.use(
    http.get('*/api/attestation/report', ({ request }) => (isRedPill(request) ? HttpResponse.json(redpillAttestationBody()) : undefined)),
    http.post(`*${CHAT_URL}`, ({ request }) => {
      if (!isRedPill(request)) return undefined;
      posts += 1;
      return answer(request);
    }),
  );
  return () => posts;
}

/** The whole reply as RedPill seals it for the client that sent `request`. */
async function sealedReply(request: Request, text: string): Promise<string> {
  const h = request.headers;
  const { model } = (await request.clone().json()) as { model: string };
  const p = { model, nonce: h.get('x-e2ee-nonce') ?? '', ts: Number(h.get('x-e2ee-timestamp')) };
  const content = sealForClientV2(text, h.get('x-client-pub-key') ?? '', p, 'choices.0.message.content', 'req_1');
  return JSON.stringify({ id: 'req_1', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
}

beforeEach(() => {
  useStrictClock('2026-12-26T00:00:00Z');
  setAppState('active');
  server.use(...mockGateway(() => 'from near'));
});
afterEach(() => {
  setNativeSecp256k1(null);
  setAppState('active');
});

describe('which attempts come whole', () => {
  it('RedPill without a native secp256k1 answers whole', async () => {
    order(GEMMA);
    serveRedPill(() => 'the whole answer');
    const seen = watchStream();
    const { events, done } = chat();
    await drive(done);
    expect(seen).toEqual(['redpill whole']);
    expect(events).toEqual([{ type: 'text-delta', delta: 'the whole answer' }, { type: 'finish', reason: 'stop' }]);
  });

  it('RedPill with a native secp256k1 streams', async () => {
    order(GEMMA);
    serveRedPill(() => 'ok');
    setNativeSecp256k1(() => {
      throw new Error('lent, and JS answers');
    });
    const seen = watchStream();
    await drive(chat().done);
    expect(seen).toEqual(['redpill streams']);
  });

  it('NEAR streams', async () => {
    order(NEAR);
    const seen = watchStream();
    await drive(chat().done);
    expect(seen).toEqual(['near streams']);
  });

  it('a turn that starts on NEAR and falls over to RedPill goes whole from there', async () => {
    order(NEAR, GEMMA);
    server.use(...mockGateway(() => ({ status: 502, body: 'down' })));
    serveRedPill(() => 'from redpill');
    const seen = watchStream();
    const { events, phases, done } = chat();
    await drive(done);
    expect(seen).toEqual(['near streams', 'redpill whole']);
    expect(textOf(events)).toBe('from redpill');
    expect(phases.at(-1)).toBe('thinking');
  });

  it('a turn that falls back from RedPill to NEAR streams again', async () => {
    order(GEMMA, NEAR);
    serveRedPill(() => ({ status: 502 }));
    const seen = watchStream();
    const { events, done } = chat();
    await drive(done);
    expect(seen).toEqual(['redpill whole', 'near streams']);
    expect(textOf(events)).toBe('from near');
  });

  it.each([
    ['is off for a whole RedPill reply', GEMMA, false, false, 1024],
    ['stays on once RedPill streams', GEMMA, true, true, 1024 + CHAT_REASONING_HEADROOM_TOKENS],
    ['stays on for NEAR', 'near/qwen3.8-27b' as const, false, true, 1024 + CHAT_REASONING_HEADROOM_TOKENS],
  ])('thinking %s', async (_name, profile, native, thinks, maxTokens) => {
    order(profile);
    serveRedPill(() => 'ok');
    if (native) setNativeSecp256k1((s, p) => secp256k1.getSharedSecret(s, p, false));
    const bodies = captureChatBodies();
    await drive(chat({ enableThinking: true }).done);
    expect(bodies.map((b) => JSON.parse(b))).toMatchObject([{ chat_template_kwargs: { enable_thinking: thinks }, max_tokens: maxTokens }]);
  });

  it('a caller that asks for a plain stream keeps it on RedPill', async () => {
    order(GEMMA);
    serveRedPill(() => 'ok');
    const seen = watchStream();
    await drive(chat({ stream: true }).done);
    expect(seen).toEqual(['redpill streams']);
  });
});

describe('waiting for a whole reply', () => {
  beforeEach(() => order(GEMMA, NEAR));
  const after = (ms: number) => async (request: Request) => {
    const body = await sealedReply(request, 'a long answer');
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      request.signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
    });
    return new HttpResponse(body, { headers: { 'content-type': 'application/json' } });
  };

  it('the wait line says thinking as soon as the request is sent', async () => {
    const posts = heldRedPill(after(20_000));
    const { events, phases, done } = chat();
    await advanceUntil(() => posts() === 1);
    expect(phases).toEqual(['reset', 'attesting', 'securing', 'thinking']);
    expect(events).toEqual([]);
    await drive(done);
    expect(phases).toEqual(['reset', 'attesting', 'securing', 'thinking']);
  });

  it('has 60 seconds to arrive, twice the time a stream has to start', async () => {
    heldRedPill(after(50_000));
    const { events, done } = chat();
    await drive(done);
    expect(textOf(events)).toBe('a long answer');
    expect(isProfileMarked(GEMMA)).toBe(false);
  });

  it.each([false, true])('past its time the next profile answers, as a stream (thinking asked for: %s)', async (enableThinking) => {
    heldRedPill(after(110_000));
    const seen = watchStream();
    const start = Date.now();
    const { events, done } = chat({ enableThinking });
    await drive(done);
    expect(textOf(events)).toBe('from near');
    expect(seen).toEqual(['redpill whole', 'near streams']);
    expect(Date.now() - start).toBeLessThan(65_000);
    expect(isProfileMarked(GEMMA)).toBe(true);
  });

  it('Stop ends the wait at once, with no other profile tried', async () => {
    const posts = heldRedPill(after(50_000));
    const stop = new AbortController();
    const outcome = chat({ signal: stop.signal }).done.then(() => null, (e: unknown) => e);
    await advanceUntil(() => posts() === 1);
    stop.abort();
    expect(await drive(outcome)).toBeInstanceOf(CallerAbortError);
    expect(gatewayCalls('chat')).toHaveLength(0);
    expect(isProfileMarked(GEMMA)).toBe(false);
  });

  it('a reply finished while the app was away is read back whole from the turn store', async () => {
    let stored = '';
    const posts = heldRedPill(async (request) => {
      stored = await sealedReply(request, 'finished while away');
      await new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve(), { once: true }));
      return new HttpResponse(null, { status: 499 });
    });
    server.use(
      http.get('*/v1/chat/turns/:id', () => new HttpResponse(stored, { headers: { 'x-mera-turn-status': 'done' } })),
    );
    const { events, done } = chat();
    await advanceUntil(() => posts() === 1 && stored !== '');
    setAppState('background');
    jest.setSystemTime(Date.now() + 65_000);
    await jest.advanceTimersByTimeAsync(65_000);
    setAppState('active');
    await drive(done);
    expect(textOf(events)).toBe('finished while away');
    expect(events.some((e) => e.type === 'restart')).toBe(false);
    expect(posts()).toBe(1);
    expect(isProfileMarked(GEMMA)).toBe(false);
  });
});
