// The fact_link job: one cloud call when a fact is added, both directions in one answer, written in
// one write. The gateway mock is the transport edge; the handler and the queue are the real ones.
import { addFact, getFacts } from '@/lib/database/services/fact-service';
import { commitFactChoices } from '@/lib/chat-tools/fact-commit';
import { handleFactLinkJob, queueFactLinks } from '@/lib/inference/handlers/fact-link-handler';
import { inferenceQueue } from '@/lib/inference/InferenceQueue';
import { factLinkSystemPrompt } from '@/lib/mera-harness/core/fact-link-call';
import { gatewayCalls, mockGateway, server, type GatewayCall } from '@/test/helpers';
import { cleanup, driveDone, driveUntil, jobRows, prepare, setMode } from './kit';

beforeEach(prepare);
afterEach(cleanup);

// The measured five-fact profile (fact-coverage links.json), without the places suffix.
const PROFILE = [
  'Building an AI-curated news app',
  'Parents live in Bhopal',
  'From India',
  'Expat in The Netherlands',
  'Lives in Nieuw-West, Amsterdam',
];

const isLinkCall = (call: GatewayCall) => call.messages[0]?.content === factLinkSystemPrompt();
const userOf = (call: GatewayCall) => call.messages[1]?.content ?? '';

/** The short id the call gave `statement`. */
const idOf = (call: GatewayCall, statement: string) => {
  const m = new RegExp(`\\[(f\\d+)\\] "${statement}"`).exec(userOf(call));
  if (!m) throw new Error(`no id for ${statement}`);
  return m[1];
};

/** Answers the link call naming facts by statement; any other call gets an empty topic list. */
const linkReply = (readWith: string[], supports: string[], extra: string[] = []) =>
  server.use(
    ...mockGateway((call) =>
      isLinkCall(call)
        ? JSON.stringify({ read_with: [...readWith.map((s) => idOf(call, s)), ...extra], supports: supports.map((s) => idOf(call, s)) })
        : '[]',
    ),
  );

const seed = async (statements: string[]) => {
  const out: Record<string, string> = {};
  for (const s of statements) out[s] = (await driveDone(addFact(s))).id;
  return out;
};
const linksOf = async (id: string) => (await getFacts()).find((f) => f.id === id)?.supportingFactIds ?? [];

describe('fact_link', () => {
  it('writes both directions from one call: the new fact is read with its place facts, and a fact it places reads it', async () => {
    const ids = await seed(PROFILE.filter((s) => s !== 'From India'));
    const india = await driveDone(addFact('From India'));
    linkReply(['Expat in The Netherlands', 'Lives in Nieuw-West, Amsterdam'], ['Parents live in Bhopal']);

    const out = await driveDone(handleFactLinkJob({ factId: india.id }));

    expect(out).toEqual({ outcome: 'linked', readWith: 2, grown: 1 });
    const calls = gatewayCalls('chat').filter(isLinkCall);
    expect(calls).toHaveLength(1);
    expect(userOf(calls[0])).toContain('New fact: "From India"');
    expect(userOf(calls[0]).match(/^\[f\d\]/gm)).toHaveLength(4);
    expect((await linksOf(india.id)).sort()).toEqual([ids['Expat in The Netherlands'], ids['Lives in Nieuw-West, Amsterdam']].sort());
    expect(await linksOf(ids['Parents live in Bhopal'])).toEqual([india.id]);
    expect(await linksOf(ids['Building an AI-curated news app'])).toEqual([]);
    // The fact that now reads the new one asks for its topics again.
    const regen = (await jobRows('topic_gen')).filter((j) => j.payload.mode === 'regenerate');
    expect(regen.map((j) => j.payload.factId)).toEqual([ids['Parents live in Bhopal']]);
  });

  it('drops an id the call never gave out', async () => {
    await seed(['Lives in Nieuw-West, Amsterdam']);
    const parents = await driveDone(addFact('Parents live in Bhopal'));
    linkReply(['Lives in Nieuw-West, Amsterdam'], [], ['f7']);

    await driveDone(handleFactLinkJob({ factId: parents.id }));

    expect(await linksOf(parents.id)).toHaveLength(1);
  });

  it('a refused call leaves every list empty, and the fresh fact still gets its topic run', async () => {
    await seed(['Lives in Nieuw-West, Amsterdam']);
    server.use(
      ...mockGateway((call) => (isLinkCall(call) ? { status: 400, body: { error: 'nope' } } : '["Bhopal water cuts"]')),
    );

    const { savedFacts } = await driveDone(commitFactChoices([{ statement: 'Parents live in Bhopal' }]));
    const [fresh] = savedFacts;
    await driveUntil(async () => (await jobRows('topic_gen')).length === 1, 'topic job queued');
    const [link] = await jobRows('fact_link');
    expect(link.payload).toEqual({ factId: fresh.id });
    expect(link.priority).toBeLessThan((await jobRows('topic_gen'))[0].priority);

    await inferenceQueue.start();
    await driveUntil(async () => (await jobRows()).every((j) => j.status === 'done'), 'both jobs done', 60_000);

    expect((await jobRows('fact_link'))[0].result).toMatchObject({ outcome: 'error' });
    expect(await linksOf(fresh.id)).toEqual([]);
    // The link call ran first, then the topic call.
    expect(gatewayCalls('chat').map(isLinkCall)).toEqual([true, false]);
  });

  it('on device: nothing is queued and no call is made', async () => {
    const ids = await seed(['Lives in Nieuw-West, Amsterdam', 'Parents live in Bhopal']);
    await setMode('on-device');

    expect(await driveDone(queueFactLinks([ids['Parents live in Bhopal']]))).toBe(0);
    expect(await driveDone(handleFactLinkJob({ factId: ids['Parents live in Bhopal'] }))).toMatchObject({ outcome: 'skipped' });
    expect(gatewayCalls('chat')).toHaveLength(0);
    expect(await jobRows('fact_link')).toHaveLength(0);
  });

  it('a lone fact is never linked', async () => {
    const ids = await seed(['Parents live in Bhopal']);
    expect(await driveDone(queueFactLinks([ids['Parents live in Bhopal']]))).toBe(0);
  });
});
