// Browser page translation against the gateway mock: the real router, limiter and E2EE both ways.
// What the model saw comes from the mock's decrypted call log.
import { isCallerAbort } from '@/lib/llm/cloudComplete';
import { useChatReadiness } from '@/lib/llm/prewarm';
import { PROFILES, SCORING_MODELS } from '@/lib/llm/profiles';
import { applyRoutingTable, isProfileMarked, profilesToPreattest, routeLane } from '@/lib/llm/router';
import {
  CloudTranslateError,
  TRANSLATE_MAX_ITEMS,
  translatePageCloud,
} from '@/lib/llm/translate-page';
import { useForYouStore } from '@/lib/stores/for-you-store';
import { useNetworkStore } from '@/lib/stores/network-store';
import { authState, gatewayCalls, mockGateway, sentryCalls, server } from '@/test/helpers';
import { leaveRequests } from '@/test/helpers/limiter';
import { errorOf, fakeClock, resetTransport, respond, run } from './transport-kit';

const GERMAN = ['Guten Morgen', 'Die Regierung hat heute neue Regeln für Mieten beschlossen.', 'Wetter in Berlin'];
const ENGLISH = { 0: 'Good morning', 1: 'The government passed new rent rules today.', 2: 'Weather in Berlin' };
const reply = (value: unknown) => respond(JSON.stringify(value));
const translate = (texts: string[], signal = new AbortController().signal) => translatePageCloud(texts, 'de', 'en', { signal });

beforeEach(async () => {
  await resetTransport({ signIn: false });
  authState.jwt = 'test-jwt';
  fakeClock();
  useNetworkStore.setState({ isConnected: true });
  useChatReadiness.setState({ status: 'idle' });
});

afterEach(() => {
  server.events.removeAllListeners();
});

it('sends a keyed object to the scoring head and reads every key back', async () => {
  server.use(...mockGateway(reply(ENGLISH)));
  expect(await run(translate(GERMAN))).toEqual(Object.values(ENGLISH));
  const [call] = gatewayCalls('chat');
  expect(call.model).toBe(PROFILES[SCORING_MODELS[0]].model);
  expect(call.messages[0].content).toContain('from German to English');
  expect(JSON.parse(call.messages[1].content)).toEqual({ 0: GERMAN[0], 1: GERMAN[1], 2: GERMAN[2] });
});

it('labels the call for the gateway: X-Mera-Lane translate', async () => {
  server.use(...mockGateway(reply(ENGLISH)));
  await run(translate(GERMAN));
  expect(gatewayCalls('chat')[0].headers['x-mera-lane']).toBe('translate');
});

it('reads a fenced reply and leaves a missing key null', async () => {
  server.use(...mockGateway(respond('```json\n{"0": "Good morning", "2": "Weather in Berlin"}\n```')));
  expect(await run(translate(GERMAN))).toEqual(['Good morning', null, 'Weather in Berlin']);
});

it('keeps the well-formed pairs of a reply that is not valid JSON', async () => {
  server.use(...mockGateway(respond('{"0": "Good morning", "1": "The "new" rules", "2": "Weather in Ber')));
  expect(await run(translate(GERMAN))).toEqual(['Good morning', null, null]);
});

it('throws failed on garbage', async () => {
  server.use(...mockGateway(respond('I cannot help with that.')));
  const err = await run(errorOf(translate(GERMAN)));
  expect(err).toBeInstanceOf(CloudTranslateError);
  expect((err as CloudTranslateError).reason).toBe('failed');
});

it('drops a value that cannot be the translation of its key', async () => {
  server.use(...mockGateway(reply({ ...ENGLISH, 1: 'OK' })));
  expect(await run(translate(GERMAN))).toEqual(['Good morning', null, 'Weather in Berlin']);
});

it('throws busy on a 429', async () => {
  server.use(...mockGateway(respond({ status: 429, headers: { 'Retry-After': '30' } })));
  const err = await run(errorOf(translate(GERMAN)));
  expect((err as CloudTranslateError).reason).toBe('busy');
});

it('throws offline without a call when offline or after a failed readiness ping', async () => {
  server.use(...mockGateway(reply(ENGLISH)));
  useNetworkStore.setState({ isConnected: false });
  expect(((await run(errorOf(translate(GERMAN)))) as CloudTranslateError).reason).toBe('offline');
  useNetworkStore.setState({ isConnected: true });
  useChatReadiness.setState({ status: 'error' });
  expect(((await run(errorOf(translate(GERMAN)))) as CloudTranslateError).reason).toBe('offline');
  expect(gatewayCalls('chat')).toHaveLength(0);
});

it('a caller abort marks no profile, so chat keeps its head', async () => {
  server.use(...mockGateway(respond({ chunks: ['late'], headerDelayMs: 900_000 })));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 5_000);
  const err = await run(errorOf(translate(GERMAN, controller.signal)), 60_000, 250);
  expect((err as CloudTranslateError).reason).toBe('failed');
  expect(isCallerAbort((err as CloudTranslateError).cause)).toBe(true);
  for (const id of SCORING_MODELS) expect(isProfileMarked(id)).toBe(false);
  expect(routeLane('chat-tools')[0].id).toBe('near/qwen3.6-35b-a3b');
  expect(sentryCalls.exceptions).toHaveLength(0);
});

it('an exhausted lane raises no chat outage and no Sentry event', async () => {
  server.use(...mockGateway(respond({ status: 503, body: 'model_unavailable' })));
  const err = await run(errorOf(translate(GERMAN)));
  expect((err as CloudTranslateError).reason).toBe('failed');
  // The mock attests NEAR only, so the RedPill profiles fail their key fetch before any chat call.
  expect(gatewayCalls('chat').map((c) => c.model)).toEqual(
    SCORING_MODELS.filter((id) => PROFILES[id].provider === 'near').map((id) => PROFILES[id].model));
  expect(sentryCalls.exceptions).toHaveLength(0);
  expect(useForYouStore.getState().laneOutage).toEqual({});
});

it('sends only the head that fits the caps', async () => {
  const many = Array.from({ length: 50 }, (_, i) => `Satz ${i}`);
  server.use(...mockGateway((call) => {
    const keys = Object.keys(JSON.parse(call.messages[1].content) as object);
    return JSON.stringify(Object.fromEntries(keys.map((k) => [k, `Sentence ${k}`])));
  }));
  const out = await run(translate(many));
  expect(out.filter((t) => t !== null)).toHaveLength(TRANSLATE_MAX_ITEMS);
  expect(out.slice(TRANSLATE_MAX_ITEMS)).toEqual(Array(10).fill(null));

  const long = ['a'.repeat(1500), 'b'.repeat(1500), 'c'.repeat(1500)];
  await run(errorOf(translate(long)));
  expect(Object.keys(JSON.parse(gatewayCalls('chat')[1].messages[1].content) as object)).toEqual(['0', '1']);
});

it('leads with the translate-only model, then follows the scoring chain, until the table carries its own translate entry', () => {
  const ids = (lane: 'translate' | 'scoring') => routeLane(lane).map((p) => p.id);
  expect(ids('translate')).toEqual(['redpill/qwen4-35b-a3b', ...ids('scoring')]);
  expect(ids('translate')).toEqual(['redpill/qwen4-35b-a3b', ...SCORING_MODELS]);
  applyRoutingTable({ version: 7, lanes: {
    scoring: { state: 'ok', profiles: ['redpill/gemma-4-31b', 'near/qwen3.8-27b'] },
  } });
  expect(ids('translate')).toEqual(['redpill/qwen4-35b-a3b', 'redpill/gemma-4-31b', 'near/qwen3.8-27b']);
  applyRoutingTable({ version: 8, lanes: {
    scoring: { state: 'ok', profiles: ['redpill/gemma-4-31b', 'near/qwen3.8-27b'] },
    translate: { state: 'ok', profiles: ['near/qwen3.6-35b-a3b'] },
  } });
  expect(ids('translate')).toEqual(['near/qwen3.6-35b-a3b']);
});

it('keeps the translate-only model out of every other lane, even when the table lists it', () => {
  applyRoutingTable({ version: 8, lanes: {
    scoring: { state: 'ok', profiles: ['redpill/qwen4-35b-a3b', 'near/qwen3.8-27b'] },
    'chat-tools': { state: 'ok', profiles: ['redpill/qwen4-35b-a3b', 'near/qwen3.6-35b-a3b'] },
  } });
  expect(routeLane('scoring').map((p) => p.id)).toEqual(['near/qwen3.8-27b']);
  expect(routeLane('chat-tools').map((p) => p.id)).toEqual(['near/qwen3.6-35b-a3b']);
  expect(routeLane('translate').map((p) => p.id)).toEqual(['redpill/qwen4-35b-a3b', 'near/qwen3.8-27b']);
});

it('still offers the translate-only model when the gateway has scoring down', () => {
  applyRoutingTable({ version: 9, lanes: { scoring: { state: 'down', profiles: [] } } });
  expect(routeLane('scoring')).toEqual([]);
  expect(routeLane('translate').map((p) => p.id)).toEqual(['redpill/qwen4-35b-a3b']);
});

it('attests nothing at launch for page translation alone: the first page fetches its key', () => {
  expect(profilesToPreattest().map((p) => p.id)).not.toContain('redpill/qwen4-35b-a3b');
});

it('reads the answer after a reasoning trace the model leaked into its reply', async () => {
  server.use(...mockGateway(respond(`<think>{"0": "draft"}</think>${JSON.stringify(ENGLISH)}`)));
  expect(await run(translate(GERMAN))).toEqual(Object.values(ENGLISH));
});

describe('the follow-up for lost pieces', () => {
  const PIECES = ['Eerder deze zaterdag waren', 'dertien mensen in Pernis', ', kilometers verderop. Na een paar uur vertrok het merendeel van de groep weer.'];
  const FIRST = { 0: 'Earlier this Saturday,', 1: 'thirteen people in Pernis' };
  const translateNl = (signal = new AbortController().signal) => translatePageCloud(PIECES, 'nl', 'en', { signal });

  it('asks again for a dropped piece, with its neighbours, and fills it', async () => {
    server.use(...mockGateway((call) =>
      JSON.stringify(call.index === 0 ? FIRST : { 2: { text: ', kilometres away. After a few hours most of the group left again.' } })));
    expect(await run(translateNl())).toEqual([...Object.values(FIRST), ', kilometres away. After a few hours most of the group left again.']);
    const calls = gatewayCalls('chat');
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1].messages[1].content)).toEqual({ 2: { before: PIECES[1], text: PIECES[2], after: '' } });
  });

  it('sends no follow-up once the caller aborted', async () => {
    const controller = new AbortController();
    leaveRequests('chat', 1); // the follow-up has to queue, and the abort lands meanwhile
    server.use(...mockGateway((call) => {
      if (call.index === 0) setTimeout(() => controller.abort(), 300);
      return JSON.stringify(call.index === 0 ? FIRST : { 2: 'too late' });
    }));
    expect(await run(translateNl(controller.signal))).toEqual([...Object.values(FIRST), null]);
    expect(gatewayCalls('chat')).toHaveLength(1);
  });

  it('a follow-up that fails too leaves the piece null and does not throw', async () => {
    server.use(...mockGateway((call) => (call.index === 0 ? JSON.stringify(FIRST) : 'Sorry, I cannot help with that.')));
    expect(await run(translateNl())).toEqual([...Object.values(FIRST), null]);
    expect(gatewayCalls('chat')).toHaveLength(2);
  });
});
