// A provider that retires a model answers 404 for it, on the key request as well as on chat. That
// is a verdict on the model, so the call moves to the next profile at once.
import { cloudChatStream, cloudComplete } from '@/lib/llm/cloudComplete';
import { PROFILES } from '@/lib/llm/profiles';
import { applyRoutingTable, isProfileMarked, routeLane } from '@/lib/llm/router';
import { authState, gatewayCalls, http, HttpResponse, mockGateway, server } from '@/test/helpers';
import { redpillAttestationBody } from '@/test/mock-backend/gateway/crypto';
import { collect, textOf } from '@/test/integration/chat/streaming/support';
import { CHAT_PATH, errorOf, fakeClock, resetTransport, run, watchRequests } from './transport-kit';

const GEMMA = PROFILES['redpill/gemma-4-31b'].model;
const QWEN38 = PROFILES['near/qwen3.8-27b'].model;
const CHAT_GONE = { error: { message: `no route available for model ${GEMMA}`, type: 'model_not_found', code: null, param: null } };
const KEY_GONE = { error: { message: `model ${GEMMA} is not served on this host`, type: 'not_found', code: null, param: null } };
const isRedPill = (request: Request) => request.headers.get('x-mera-provider') === 'redpill';

const chat = () => run(collect(cloudChatStream({ messages: [{ role: 'user', content: 'hello' }], route: 'chat-tools' })));
const complete = () => run(cloudComplete({ systemPrompt: 's', prompt: 'p', route: 'chat-single' }));

/** RedPill hands out a key, then answers chat with `body`. */
function redPillAnswers(status: number, body: object): void {
  server.use(
    http.get('*/api/attestation/report', ({ request }) => (isRedPill(request) ? HttpResponse.json(redpillAttestationBody()) : undefined)),
    http.post(`*${CHAT_PATH}`, ({ request }) => (isRedPill(request) ? HttpResponse.json(body, { status }) : undefined)),
  );
}

beforeEach(async () => {
  await resetTransport({ signIn: false });
  authState.jwt = 'test-jwt';
  fakeClock();
  server.use(...mockGateway(() => 'from the next model'));
  // The retired model leads, with a live one behind it.
  applyRoutingTable({ version: 3, lanes: Object.fromEntries((['chat-tools', 'chat-single'] as const).map((lane) => (
    [lane, { state: 'ok' as const, profiles: ['redpill/gemma-4-31b', 'near/qwen3.8-27b'] }]
  ))) });
});

afterEach(() => server.events.removeAllListeners());

describe('a model the provider has retired', () => {
  it.each([['a chat', async () => textOf(await chat())], ['a completion', complete]])('404 model_not_found moves %s to the next model at once', async (_, send) => {
    redPillAnswers(404, CHAT_GONE);
    const posts = watchRequests(CHAT_PATH);
    expect(await send()).toBe('from the next model');
    expect(posts.count()).toBe(2);
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([QWEN38]);
    expect(isProfileMarked('redpill/gemma-4-31b')).toBe(true);
  });

  it.each([['a chat', async () => textOf(await chat())], ['a completion', complete]])('a 404 on the key request moves %s to the next model', async (_, send) => {
    server.use(http.get('*/api/attestation/report', ({ request }) => (isRedPill(request) ? HttpResponse.json(KEY_GONE, { status: 404 }) : undefined)));
    expect(await send()).toBe('from the next model');
    expect(gatewayCalls('chat').map((c) => c.model)).toEqual([QWEN38]);
    expect(isProfileMarked('redpill/gemma-4-31b')).toBe(true);
  });

  it('any other 404 still surfaces with its status and body, and marks nothing', async () => {
    redPillAnswers(404, { error: 'Not found' });
    const err = await errorOf(complete());
    expect(err).toMatchObject({ statusCode: 404 });
    expect(err?.message).toContain('Not found');
    expect(gatewayCalls('chat')).toHaveLength(0);
    expect(isProfileMarked('redpill/gemma-4-31b')).toBe(false);
  });
});

it('a table that still names a profile this build no longer ships skips it', () => {
  applyRoutingTable({ version: 4, lanes: {
    'chat-tools': { state: 'ok', profiles: ['redpill/qwen3.8-27b', 'near/qwen3.8-27b'] },
    scoring: { state: 'ok', profiles: ['redpill/qwen3.8-27b'] },
  } });
  expect(routeLane('chat-tools').map((p) => p.id)).toEqual(['near/qwen3.8-27b']);
  // Nothing it knows: the built-in order serves the lane.
  expect(routeLane('scoring')[0].id).toBe('near/qwen3.6-35b-a3b');
});
