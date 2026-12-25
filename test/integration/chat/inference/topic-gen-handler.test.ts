// The topic_gen job, ISOLATED per fact: one fact at a time, never another fact, never a
// location line. Cloud runs the skill core through the gateway mock; on-device runs the local
// engine against the scripted on-device model. Jobs are enqueued through the app's own entry points
// (`startTopicGeneration`, `generateMoreTopicsForFact`) and the handler is the real one.
//
// Covers:
//   cloud: this fact only; guideline from the attribute; a named skill kept; exclusions (own +
//   declined, read at run time); never mints a declined or owned topic; append that finds nothing
//   settles; empty first run fails; empty run reaches Sentry fingerprinted without persona text; a
//   filter that eats everything; an empty append is not reported; a throw records a failure;
//   deleted fact is a no-op. On-device: no location and no other facts; first run with nothing
//   usable settles as an error. Only non-combo own topics listed.
import { addFact, getFacts, getTopicsStatus, deleteFact, patchMetadata, setFactTopicsAuto, updateFact } from '@/lib/database/services/fact-service';
import * as changeLog from '@/lib/database/services/persona-change-log-service';
import { completeTopicGeneration } from '@/lib/database/services/topic-generation-status-service';
import { generateMoreTopicsForFact } from '@/lib/database/services/topic-planning-service';
import { TOPIC_GENERATION_VERSION, retireReplacedFactTopics } from '@/lib/database/services/topic-regeneration-service';
import { createTopics, getByFact } from '@/lib/database/services/topic-service';
import { recordDecline } from '@/lib/database/services/topic-decline-service';
import { upsertLocation } from '@/lib/database/services/location-service';
import { startTopicGeneration } from '@/lib/chat-tools/tool-handlers';
import { handleTopicGenJob } from '@/lib/inference/handlers/topic-gen-handler';
import { __setJobHandlerForTests, inferenceQueue } from '@/lib/inference/InferenceQueue';
import logger from '@/lib/logger';
import { TOPIC_CALL_MAX_TOKENS, loadSkill } from '@/lib/mera-harness';
import { EMPTY_RETRY_NUDGE, JUDGEMENT_NUDGE } from '@/lib/mera-harness/core/topic-call';
import { ACTION_NAMES } from '@/lib/news-harness/persona-management/action-names';
import { useFloatingChatStore } from '@/lib/stores/floating-chat-store';
import { useForYouStore } from '@/lib/stores/for-you-store';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { AppScheduler } from '@/lib/scheduler/AppScheduler';
import { useSchedulerStore } from '@/lib/scheduler/scheduler-store';
import { gatewayCalls, mockGateway, server } from '@/test/helpers';
import { installLlama, llamaCalls } from '@/test/integration/chat/_helpers';
import { cleanup, driveDone, driveUntil, jobRow, jobRows, prepare, untilJob, watchBodies, setMode } from './kit';
import { SCORING_HEAD } from '@/test/helpers/models';

const HOME = 'location: neighborhood/area, city, and country (preserve specifics)';
const JOB = 'Works as a paediatric nurse';

beforeEach(async () => {
  useMeraProtocolStore.getState().setModelState('downloaded');
  installLlama([]); // the built-in model, with a clean call log: llamaCalls() counts this test's calls only
  await prepare();
});
afterEach(cleanup);

/** Adds a fact stamped pending, the way a commit does, and returns it. */
const pendingFact = (statement: string, attribute?: string) =>
  addFact(statement, undefined, attribute ? { attribute } : undefined, { topicsStatus: 'pending' });

const reply = (text: string) => server.use(...mockGateway(() => text));
const run = (payload: Parameters<typeof handleTopicGenJob>[0]) => driveDone(handleTopicGenJob(payload));
// Sorted: rows minted in one write share a created_at, so the read order is not a fact.
const texts = async (factId: string) => (await getByFact(factId)).map((t) => t.text).sort();

describe('cloud: the reader\'s home', () => {
  const COMMUTE = 'Cycles to work';
  const homeRow = () => upsertLocation({ countryCode: 'BE', provenance: 'user' });
  const userMessage = () => gatewayCalls('chat')[0].messages[1].content;

  it('sends a Home line from the residence statement, with the onboarding country when it names none', async () => {
    await homeRow();
    await pendingFact('Lives in Sint-Amandsberg, Ghent', HOME);
    const commute = await pendingFact(COMMUTE);
    reply('["Ghent cycle lanes"]');
    await run({ factId: commute.id, factStatement: COMMUTE, useCloud: true });
    expect(userMessage()).toContain('Home: Sint-Amandsberg, Ghent, Belgium');
  });

  it('adds no country to a statement that names one', async () => {
    await homeRow();
    await pendingFact('Lives in Porto, Portugal', HOME);
    const commute = await pendingFact(COMMUTE);
    reply('["Porto cycle lanes"]');
    await run({ factId: commute.id, factStatement: COMMUTE, useCloud: true });
    expect(userMessage()).toContain('Home: Porto, Portugal\n');
  });

  it('never sends one for the residence fact itself, nor with no residence fact', async () => {
    await homeRow();
    const home = await pendingFact('Lives in Sint-Amandsberg, Ghent', HOME);
    reply('["Ghent news"]');
    await run({ factId: home.id, factStatement: home.statement, useCloud: true });
    expect(userMessage()).not.toContain('Home:');
  });

  it('reads the home at run time and stamps the line it used on the fact', async () => {
    await homeRow();
    const old = await pendingFact('Lives in Sint-Amandsberg, Ghent', HOME);
    const commute = await pendingFact(COMMUTE);
    await deleteFact(old.id);
    await pendingFact('Lives in Ledeberg, Ghent', HOME);
    reply('["Ghent cycle lanes"]');
    await run({ factId: commute.id, factStatement: COMMUTE, useCloud: true });
    expect(userMessage()).toContain('Home: Ledeberg, Ghent, Belgium');
    expect((await getFacts()).find((f) => f.id === commute.id)?.metadata?.topic_home).toEqual(['Ledeberg, Ghent, Belgium']);
  });
});

describe("a trip's visa and currency topics follow the reader's home country", () => {
  const TRIP = 'planned_travel: upcoming trips';
  const topicsOf = async (country: string, statement: string, places: string[], answer: string[], useCloud = true) => {
    await upsertLocation({ countryCode: country, provenance: 'user' });
    const trip = await pendingFact(statement, TRIP);
    await patchMetadata(trip.id, { places });
    if (useCloud) reply(JSON.stringify(answer));
    await run({ factId: trip.id, factStatement: statement, useCloud });
    return texts(trip.id);
  };
  const LISBON = ['Lisbon airport strikes', 'Portugal visa requirements', 'Schengen entry rules', 'Portugal currency exchange', 'Portugal storm warnings'];

  it.each([
    ['one area, one currency', 'NL', LISBON, ['Lisbon airport strikes', 'Portugal storm warnings']],
    ['one area, two currencies', 'PL', LISBON, ['Lisbon airport strikes', 'Portugal currency exchange', 'Portugal storm warnings']],
    ['another area, another currency', 'IN', LISBON, [...LISBON].sort()],
    ['a British reader', 'GB', LISBON, [...LISBON].sort()],
  ])('%s', async (_, country, answer, kept) => {
    expect(await topicsOf(country, 'Flying to Lisbon, 2 Jan to 9 Jan', ['PT'], answer)).toEqual(kept);
  });

  it('a trip inside one country has neither', async () => {
    expect(await topicsOf('IN', 'Train from Mumbai to Goa, 2 Jan', ['IN'], ['Goa weather warnings', 'Goa visa entry rules', 'Goa currency exchange rates']))
      .toEqual(['Goa weather warnings']);
  });

  it('a trip on to a country that does need one keeps that topic', async () => {
    expect(await topicsOf('NL', 'Flying to Lisbon and New York, 2 Jan', ['PT', 'US'], ['Portugal visa rules', 'US visa waiver updates', 'Entry requirements updates']))
      .toEqual(['Entry requirements updates', 'US visa waiver updates']);
  });

  it('a fact that is not a trip keeps them', async () => {
    await upsertLocation({ countryCode: 'NL', provenance: 'user' });
    const origin = await pendingFact('From Portugal', 'background: country of origin');
    reply('["Portugal visa rule changes"]');
    await run({ factId: origin.id, factStatement: 'From Portugal', useCloud: true });
    expect(await texts(origin.id)).toEqual(['Portugal visa rule changes']);
  });
});

describe('cloud: the skill core, isolated', () => {
  it('makes ONE terminal call for THIS fact only: the small model, 600 tokens, no other fact, only the Home line', async () => {
    await pendingFact('Lives in Alkmaar, North Holland, Netherlands, EU', HOME);
    const nurse = await pendingFact(JOB, 'profession: job role and industry');
    await pendingFact('From India', 'background: country of origin');
    const bodies = watchBodies('/v1/chat/completions');
    reply('["Paediatric nursing pay", "Paediatric ward staffing"]');

    const out = await run({ factId: nurse.id, factStatement: JOB, useCloud: true });

    expect(out.topics).toEqual(['Paediatric nursing pay', 'Paediatric ward staffing']);
    expect(gatewayCalls('chat')).toHaveLength(1);
    expect(gatewayCalls('batch')).toHaveLength(0);
    const [body] = await bodies.bodies();
    expect(body).toMatchObject({ model: SCORING_HEAD, max_tokens: TOPIC_CALL_MAX_TOKENS, stream: false });
    expect(TOPIC_CALL_MAX_TOKENS).toBe(600);
    const [, user] = gatewayCalls('chat')[0].messages;
    expect(user.content).toContain('paediatric nurse');
    expect(user.content).toContain('Home: Alkmaar, North Holland, Netherlands, EU');
    expect(user.content).not.toMatch(/India|Other user facts|User location/);
  });

  it('reads the fact places at RUN time and sends them as a Place line', async () => {
    const fact = await addFact('Interested in water supply', { places: ['IN|Madhya Pradesh|Bhopal'] }, undefined, { topicsStatus: 'pending' });
    reply('["bhopal water cuts"]');
    const out = await run({ factId: fact.id, factStatement: fact.statement, useCloud: true });
    expect(gatewayCalls('chat')[0].messages[1].content).toContain('Place: Bhopal, Madhya Pradesh, India');
    expect(out.topics).toEqual(['Bhopal water cuts']);
  });

  it('settles done and mints the topics as active, weighted rows, and tells the fact UI', async () => {
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    reply('["Paediatric nursing pay", "Paediatric ward staffing"]');
    const before = useFloatingChatStore.getState().factMutationVersion;

    await run({ factId: fact.id, factStatement: JOB, useCloud: true });

    expect(await getTopicsStatus(fact.id)).toBe('done');
    const rows = await getByFact(fact.id);
    expect(rows.map((t) => [t.text, t.status, t.provenance]).sort()).toEqual([
      ['Paediatric nursing pay', 'active', 'llm'],
      ['Paediatric ward staffing', 'active', 'llm'],
    ]);
    expect(rows.every((t) => t.weight > 0)).toBe(true);
    expect(useFloatingChatStore.getState().factMutationVersion).toBe(before + 1);
  });

  it('derives the guideline from the attribute when the payload names none', async () => {
    const fact = await pendingFact('Lives in Alkmaar, North Holland, Netherlands, EU', HOME);
    await run({ factId: fact.id, factStatement: fact.statement, useCloud: true });
    expect(gatewayCalls('chat')[0].messages[0].content).toMatch(/The fact is the user's own residence/);
  });

  it('keeps a skill the chat turn named, over the attribute', async () => {
    const fact = await pendingFact('From India', HOME);
    await run({ factId: fact.id, factStatement: 'From India', useCloud: true, skillId: 'topics/origin' });
    expect(gatewayCalls('chat')[0].messages[0].content).toBe(loadSkill('topics/origin'));
  });

  it('a skill id this bundle does not know falls back to the generic guideline instead of failing', async () => {
    const fact = await pendingFact('Plays chess');
    await run({ factId: fact.id, factStatement: 'Plays chess', useCloud: true, skillId: 'topics/from-a-newer-build' });
    expect(gatewayCalls('chat')[0].messages[0].content).toBe(loadSkill('topics/generic'));
    expect(await getTopicsStatus(fact.id)).toBe('done');
  });

  it('lists THIS fact\'s own non-combo topics and every declined topic as already covered', async () => {
    const fact = await pendingFact('Lives in Alkmaar, North Holland, Netherlands, EU', HOME);
    await createTopics([
      { factId: fact.id, text: 'Alkmaar cheese market', weight: 1, provenance: 'llm' },
      // Combo rows name OTHER facts' subjects: shown to an isolated call they pull it off its fact.
      { factId: fact.id, text: 'Alkmaar nurse housing', weight: 1, provenance: 'combo' },
    ]);
    await recordDecline('Alkmaar weather', null);

    await run({ factId: fact.id, factStatement: fact.statement, useCloud: true });

    const user = gatewayCalls('chat')[0].messages[1].content;
    expect(user).toContain('Alkmaar cheese market');
    expect(user).toContain('alkmaar weather');
    expect(user).not.toContain('Alkmaar nurse housing');
  });

  it('reads the exclusion lists when the job RUNS, not when it was queued', async () => {
    const fact = await pendingFact('Plays chess');
    await driveDone(startTopicGeneration([{ id: fact.id, statement: 'Plays chess' }]));
    // After the enqueue, before the run: the person declines a topic and another run adds one.
    await recordDecline('Chess openings', fact.id);
    await createTopics([{ factId: fact.id, text: 'Chess endgames', weight: 1, provenance: 'llm' }]);
    const [job] = await jobRows('topic_gen');
    expect(job.payload).not.toHaveProperty('excludeTopics');

    await inferenceQueue.start();
    await untilJob(job.id, ['done']);

    const user = gatewayCalls('chat')[0].messages[1].content;
    expect(user).toContain('chess openings');
    expect(user).toContain('Chess endgames');
  });

  it('never mints a declined topic, or one the fact already owns (case and spacing folded)', async () => {
    const fact = await pendingFact('Lives in Alkmaar, North Holland, Netherlands, EU', HOME);
    await createTopics([{ factId: fact.id, text: 'Alkmaar news', weight: 1, provenance: 'llm' }]);
    await recordDecline('Alkmaar street safety', null);
    reply('["alkmaar   NEWS", "ALKMAAR Street  Safety", "North Holland dyke works"]');

    const out = await run({ factId: fact.id, factStatement: fact.statement, useCloud: true, mode: 'append' });

    expect(out.topics).toEqual(['North Holland dyke works']);
    expect(await texts(fact.id)).toEqual(['Alkmaar news', 'North Holland dyke works']);
  });

  // Intended: the declined-topic veto is an exact match on normalized_text, which folds case and
  // whitespace only. Near-duplicates are the similarity filter's job, not the veto's. Pinned so a
  // normaliser merge cannot start stripping punctuation here unnoticed.
  it('a punctuation variant of a declined topic is NOT vetoed (exact match on case and whitespace only)', async () => {
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    await recordDecline('alkmaar street safety', null);
    reply('["Alkmaar, street safety!"]');

    const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true });

    expect(out.topics).toEqual(['Alkmaar, street safety!']);
    expect(await texts(fact.id)).toEqual(['Alkmaar, street safety!']);
  });

  it('"Generate more" that finds nothing new settles done and reports nothing', async () => {
    const captured = jest.spyOn(logger, 'captureMessage');
    const fact = await pendingFact('Lives in Alkmaar, North Holland, Netherlands, EU', HOME);
    await createTopics([
      { factId: fact.id, text: 'Alkmaar news', weight: 1, provenance: 'llm' },
      { factId: fact.id, text: 'Alkmaar street safety', weight: 1, provenance: 'llm' },
    ]);
    reply('["Alkmaar news", "Alkmaar street safety"]');

    const out = await driveDone(generateMoreTopicsForFact(fact.id, fact.statement, { skillId: 'topics/residence' }));

    expect(out).toEqual({ mode: 'inline', added: 0 });
    expect(await getTopicsStatus(fact.id)).toBe('done');
    expect((await getFacts())[0].metadata?.topicGenError).toBeUndefined();
    expect(captured).not.toHaveBeenCalled();
  });

  it('an empty append run is not reported and settles', async () => {
    const captured = jest.spyOn(logger, 'captureMessage');
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    reply('[]');

    await run({ factId: fact.id, factStatement: JOB, useCloud: true, mode: 'append' });

    expect(captured).not.toHaveBeenCalled();
    expect(await getTopicsStatus(fact.id)).toBe('done');
  });

  describe('a first run that yields nothing', () => {
    it('walks the ladder, ending on judgement, and settles done with the clock running, never an error', async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      reply('[]');

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(out).toEqual({ topics: [], outcome: 'empty' });
      const calls = gatewayCalls('chat');
      expect(calls).toHaveLength(3);
      expect(calls[0].messages[1].content).not.toContain(EMPTY_RETRY_NUDGE);
      expect(calls[1].messages[1].content).toContain(EMPTY_RETRY_NUDGE);
      expect(calls[1].messages[0].content).toBe(calls[0].messages[0].content);
      expect(calls[2].messages[0].content).toBe(loadSkill('topics/generic'));
      expect(calls[2].messages[1].content).toContain(JUDGEMENT_NUDGE);
      expect(await getTopicsStatus(fact.id)).toBe('done');
      const metadata = (await getFacts())[0].metadata as Record<string, unknown>;
      expect(metadata.topicGenError).toBeUndefined();
      expect(metadata.topics_empty_since).toEqual(expect.any(Number));
      expect(metadata.topics_empty_runs).toBe(0);
      expect(await getByFact(fact.id)).toEqual([]);
    });

    it('is not reported to Sentry: an empty answer is a normal state', async () => {
      const captured = jest.spyOn(logger, 'captureMessage');
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      reply('[]');

      await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(captured).not.toHaveBeenCalled();
    });

    it('a filter that ate everything settles the same way, and the model was answering so there is no ladder', async () => {
      const fact = await pendingFact('Lives in Alkmaar, North Holland, Netherlands, EU', HOME);
      await recordDecline('Alkmaar news', null);
      await recordDecline('Alkmaar street safety', null);
      reply('["Alkmaar news", "Alkmaar street safety"]');

      const out = await run({ factId: fact.id, factStatement: fact.statement, useCloud: true });

      expect(out.outcome).toBe('empty');
      expect(await getTopicsStatus(fact.id)).toBe('done');
      expect(gatewayCalls('chat')).toHaveLength(1);
    });

    it('a fact that holds topics never starts the clock', async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      await createTopics([{ factId: fact.id, text: 'Nurse staffing', weight: 1, provenance: 'llm' }]);
      reply('[]');

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(out.outcome).toBe('nothing-new');
      expect((await getFacts())[0].metadata).not.toHaveProperty('topics_empty_since');
    });

    it('a blank answer is an error with Retry, never an empty, and stops the ladder', async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      reply('   ');

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(out).toEqual({ topics: [], outcome: 'error' });
      expect(gatewayCalls('chat')).toHaveLength(1);
      expect(await getTopicsStatus(fact.id)).toBe('error');
    });

    it('an unreadable answer is an error with Retry, never an empty', async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      reply('I cannot help with that.');

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(out.outcome).toBe('error');
      expect(await getTopicsStatus(fact.id)).toBe('error');
      expect((await getFacts())[0].metadata).not.toHaveProperty('topics_empty_since');
    });

    it('marks a re-added fact to keep: its statement was removed before', async () => {
      await changeLog.append({ actionType: ACTION_NAMES.HYGIENE_DELETE_FACT, action: { statement: JOB.toUpperCase() }, source: 'digest', summary: 'x' });
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      reply('[]');

      await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect((await getFacts())[0].metadata).toMatchObject({ topics_keep: true });
    });
  });

  describe('the lifecycle of an empty fact', () => {
    const lifecycle = async () => (await getFacts())[0].metadata as Record<string, unknown>;
    const emptied = async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      reply('[]');
      await run({ factId: fact.id, factStatement: JOB, useCloud: true });
      return fact;
    };

    it('a background ladder counts one run, keeps the clock and never shows pending', async () => {
      const fact = await emptied();
      const since = (await lifecycle()).topics_empty_since;

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true, background: true });

      expect(out.outcome).toBe('empty');
      expect(await lifecycle()).toMatchObject({ topics_empty_since: since, topics_empty_runs: 1 });
      expect(await getTopicsStatus(fact.id)).toBe('done');
    });

    it('a background error changes nothing and counts nothing', async () => {
      const fact = await emptied();
      const before = await lifecycle();
      const captured = jest.spyOn(logger, 'captureException');
      server.use(...mockGateway(() => ({ status: 400, body: { error: 'nope' } })));

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true, background: true });

      expect(out.outcome).toBe('error');
      expect(await lifecycle()).toEqual(before);
      expect(await getTopicsStatus(fact.id)).toBe('done');
      expect(captured).not.toHaveBeenCalled();
    });

    it('a failed run logs the error\'s kind and status, never its text or the fact', async () => {
      const fact = await emptied();
      const warn = jest.spyOn(logger, 'warn');
      const debug = jest.spyOn(logger, 'debug');
      server.use(...mockGateway(() => ({ status: 400, body: { error: 'echoed: paediatric nurse' } })));

      await run({ factId: fact.id, factStatement: JOB, useCloud: true, background: true });

      const failed = warn.mock.calls.find(([m]) => m === '[topic-gen] run failed');
      expect(failed?.[1]).toEqual({ factId: fact.id, error: 'Error', status: 400 });
      expect(JSON.stringify([warn.mock.calls, debug.mock.calls])).not.toMatch(/paediatric|nurse/i);
    });

    it('a generated run logs counts, never the fact', async () => {
      const nurse = await pendingFact(JOB);
      const debug = jest.spyOn(logger, 'debug');
      reply('["NHS staffing"]');

      await run({ factId: nurse.id, factStatement: JOB, useCloud: true });

      expect(debug).toHaveBeenCalledWith('[topic-gen] generated', expect.objectContaining({ factId: nurse.id }));
      expect(JSON.stringify(debug.mock.calls)).not.toMatch(/paediatric/i);
    });

    it('a blank background ladder counts as unreadable, so its retries end', async () => {
      const fact = await emptied();
      reply('   ');

      await run({ factId: fact.id, factStatement: JOB, useCloud: true, background: true });

      expect(await lifecycle()).toMatchObject({ topics_empty_runs: 0, topics_unreadable_runs: 1 });
    });

    it('an unreadable background ladder is counted apart, and a tap clears the count', async () => {
      const fact = await emptied();
      reply('Sorry, I cannot do that.');

      await run({ factId: fact.id, factStatement: JOB, useCloud: true, background: true });

      expect(await lifecycle()).toMatchObject({ topics_empty_runs: 0, topics_unreadable_runs: 1 });
      reply('[]');
      await run({ factId: fact.id, factStatement: JOB, useCloud: true, mode: 'append' });
      expect(await lifecycle()).not.toHaveProperty('topics_unreadable_runs');
    });

    it('anything added clears every lifecycle key', async () => {
      const fact = await emptied();
      reply('["Nurse staffing"]');

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true, background: true });

      expect(out.outcome).toBe('added');
      const metadata = await lifecycle();
      expect(metadata).not.toHaveProperty('topics_empty_since');
      expect(metadata).not.toHaveProperty('topics_empty_runs');
      expect(metadata).not.toHaveProperty('topics_retry_at');
    });

    it('a tap on Generate more that finds nothing restarts a running clock', async () => {
      const fact = await emptied();
      await run({ factId: fact.id, factStatement: JOB, useCloud: true, background: true });
      reply('[]');

      await run({ factId: fact.id, factStatement: JOB, useCloud: true, mode: 'append' });

      expect((await lifecycle()).topics_empty_runs).toBe(0);
    });

    it('Generate more with nothing new never starts a clock on a fact outside the lifecycle', async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      reply('[]');

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true, mode: 'append' });

      expect(out.outcome).toBe('nothing-new');
      expect(await lifecycle()).not.toHaveProperty('topics_empty_since');
    });

    it('a new empty result after an error starts the clock', async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      server.use(...mockGateway(() => ({ status: 400, body: { error: 'nope' } })));
      await run({ factId: fact.id, factStatement: JOB, useCloud: true });
      reply('[]');

      await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(await getTopicsStatus(fact.id)).toBe('done');
      expect(await lifecycle()).toMatchObject({ topics_empty_runs: 0 });
      expect(await lifecycle()).not.toHaveProperty('topicGenError');
    });

    it('rewording a fact drops its clock', async () => {
      const fact = await emptied();

      await updateFact(fact.id, { statement: 'Works as a midwife' });

      expect(await lifecycle()).not.toHaveProperty('topics_empty_since');
    });

    it('drops an answer for words the fact no longer says, and a first run owes the new wording a run', async () => {
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      server.use(...mockGateway(() => {
        void updateFact(fact.id, { statement: 'Works as a midwife' });
        return '["Nurse staffing"]';
      }));

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(out).toEqual({ topics: [], outcome: 'nothing-new' });
      expect(await getByFact(fact.id)).toEqual([]);
      expect((await jobRows('topic_gen')).map((j) => j.payload.factStatement)).toContain('Works as a midwife');
    });
  });

  describe('a transport failure', () => {
    // 400 is not retried by the transport, so one chat call here is the core's own "a transport
    // error is not retried" rule rather than authFetch giving up.
    const refuse = () => server.use(...mockGateway(() => ({ status: 400, body: { error: 'nope' } })));

    it('records a failure instead of leaving pending, and reaches Sentry as a throw', async () => {
      const captured = jest.spyOn(logger, 'captureException');
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      refuse();

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true });

      expect(out.topics).toEqual([]);
      expect(gatewayCalls('chat')).toHaveLength(1);
      expect(await getTopicsStatus(fact.id)).toBe('error');
      expect((await getFacts())[0].metadata?.topicGenError?.[0]).toContain('E2EE completion failed: 400');
      expect(captured).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ fingerprint: ['topic-gen-failed', 'threw'], level: 'warning' }),
      );
    });

    it('an append run that throws leaves the fact as it was and is not reported', async () => {
      const captured = jest.spyOn(logger, 'captureException');
      const fact = await pendingFact(JOB, 'profession: job role and industry');
      await completeTopicGeneration(fact.id, ['Nurse staffing']);
      refuse();

      const out = await run({ factId: fact.id, factStatement: JOB, useCloud: true, mode: 'append' });

      expect(out.outcome).toBe('error');
      expect(await getTopicsStatus(fact.id)).toBe('done');
      expect(await texts(fact.id)).toEqual(['Nurse staffing']);
      expect(captured).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ fingerprint: ['topic-gen-failed', 'threw'] }));
    });
  });

  it('a fact deleted before its job ran is a no-op: no model call, no status write, the job completes', async () => {
    const gone = await pendingFact('Plays chess');
    const other = await pendingFact('Plays go');
    await setFactTopicsAuto(other.id, false); // so the launch queues nothing of its own for it
    await driveDone(startTopicGeneration([{ id: gone.id, statement: 'Plays chess' }]));
    await deleteFact(gone.id);
    const [job] = await jobRows('topic_gen');

    await inferenceQueue.start();
    const row = await untilJob(job.id, ['done']);

    expect(row).toMatchObject({ status: 'done', attempts: 1, result: { topics: [] } });
    expect(gatewayCalls()).toHaveLength(0);
    expect(await getTopicsStatus(other.id)).toBe('pending');
  });
});

describe('the first feed follows the topics', () => {
  const sync = ['feed-sync', undefined, { bypassDebounce: true }];

  it('a cloud run that mints topics starts a feed sync past the debounce', async () => {
    const trigger = jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('ran');
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    reply('["Paediatric nursing pay"]');

    await run({ factId: fact.id, factStatement: JOB, useCloud: true });

    expect(trigger).toHaveBeenCalledWith(...sync);
    trigger.mockRestore();
  });

  it('a new reader\'s topics that land after the run ended open it again, once for all of them', async () => {
    const trigger = jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('ran');
    const facts = [await pendingFact(JOB, 'profession: job role and industry'), await pendingFact('Plays chess')];
    useForYouStore.setState({ lastProcessingRunFinishedAt: Date.now(), relevantArticleCount: 0 });
    const reopened = jest.fn();
    const stop = useForYouStore.subscribe((s, prev) => {
      if (s.lastProcessingRunFinishedAt === null && prev.lastProcessingRunFinishedAt !== null) reopened();
    });
    reply('["Paediatric nursing pay"]');

    for (const f of facts) await run({ factId: f.id, factStatement: f.statement, useCloud: true });
    stop();

    expect(trigger).toHaveBeenCalledWith(...sync);
    expect(reopened).toHaveBeenCalledTimes(1);
    expect(useForYouStore.getState().lastProcessingRunFinishedAt).toBeNull();
    trigger.mockRestore();
  });

  it('an on-device run that mints topics does too', async () => {
    const trigger = jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('ran');
    const fact = await pendingFact('Plays chess');
    await setMode('on-device');
    installLlama(['{"topics":["Chess openings"]}']);

    await run({ factId: fact.id, factStatement: 'Plays chess', useCloud: false });

    expect(trigger).toHaveBeenCalledWith(...sync);
    trigger.mockRestore();
  });

  it('topics that land during a running feed sync start another one when it ends', async () => {
    // The running sync built its topic list before these topics existed; dropping the
    // trigger left the fact's news waiting for the next 5 minute poll.
    const store = useSchedulerStore.getState();
    store.reserveTask('feed-sync');
    const trigger = jest.spyOn(AppScheduler, 'trigger').mockImplementation(async () =>
      useSchedulerStore.getState().isRunning('feed-sync') ? 'busy' : 'ran');
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    reply('["Paediatric nursing pay"]');

    await run({ factId: fact.id, factStatement: JOB, useCloud: true });
    expect(trigger).toHaveBeenCalledTimes(1);

    store.clearTaskReservation('feed-sync');
    await driveUntil(() => trigger.mock.calls.length === 2, 'the second feed sync');
    expect(trigger).toHaveBeenLastCalledWith(...sync);
    trigger.mockRestore();
  });

  it('a run with no usable topics starts one only while the first Feed run waits for it', async () => {
    const trigger = jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('ran');
    useForYouStore.setState({ lastProcessingRunFinishedAt: null });
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    reply('[]');

    await run({ factId: fact.id, factStatement: JOB, useCloud: true });
    expect(trigger).toHaveBeenCalledTimes(1);

    useForYouStore.setState({ lastProcessingRunFinishedAt: Date.now() });
    await run({ factId: fact.id, factStatement: JOB, useCloud: true });
    expect(trigger).toHaveBeenCalledTimes(1);
    trigger.mockRestore();
  });
});

describe('a background top-up', () => {
  const CHESS = 'Plays chess';
  const topUp = (factId: string) => run({ factId, factStatement: CHESS, useCloud: true, mode: 'append', background: true });
  const metaOf = async (id: string) => (await getFacts()).find((f) => f.id === id)?.metadata as unknown as Record<string, unknown>;
  const asked = async (id: string) => (await metaOf(id)).topic_topup_version === TOPIC_GENERATION_VERSION;
  const owned = async (n: number) => {
    const fact = await addFact(CHESS);
    await createTopics(Array.from({ length: n }, (_, i) => ({ factId: fact.id, text: `Chess club ${i}`, weight: 1, provenance: 'llm' as const })));
    return fact;
  };

  it('asks only for what the fact lacks, adds it and stamps the fact as asked', async () => {
    const fact = await owned(12);
    reply('["Grandmaster titles", "FIDE rating rules", "Junior world final", "Bullet cheating bans"]');

    const out = await topUp(fact.id);

    expect(gatewayCalls('chat')[0].messages[1].content).toContain('Generate at most 3 topics.');
    expect(out.topics).toHaveLength(3);
    expect(await getByFact(fact.id)).toHaveLength(15);
    expect(await asked(fact.id)).toBe(true);
  });

  it('never brings back a topic that was removed, retired, hidden or made by a combination', async () => {
    const fact = await owned(1);
    await recordDecline('Chess openings', fact.id);
    await createTopics([
      { factId: fact.id, text: 'Chess boxing bans', weight: 1, provenance: 'llm', status: 'retired' },
      { factId: fact.id, text: 'Blitz finals', weight: 1, provenance: 'llm', status: 'suppressed' },
      { factId: fact.id, text: 'Ghent chess cafes', weight: 1, provenance: 'combo' },
    ]);
    reply('["Chess openings", "chess boxing bans", "Blitz finals", "Ghent chess cafes", "FIDE rating rules"]');

    const out = await topUp(fact.id);

    expect(out.topics).toEqual(['FIDE rating rules']);
    const user = gatewayCalls('chat')[0].messages[1].content;
    expect(user).toContain('- Chess boxing bans');
    expect(user).toContain('- Blitz finals');
    expect(user).not.toContain('Ghent chess cafes');
  });

  it('that finds nothing new, or answers in no readable form, counts as asked and changes nothing else', async () => {
    for (const text of ['["Chess club 0"]', 'I cannot help with that.']) {
      const fact = await owned(2);
      const before = (await getFacts()).find((f) => f.id === fact.id)!;
      reply(text);

      expect((await topUp(fact.id)).topics).toEqual([]);

      const after = (await getFacts()).find((f) => f.id === fact.id)!;
      expect(await asked(fact.id)).toBe(true);
      expect(after.metadata).not.toHaveProperty('topics_unreadable_runs');
      expect(after.topicsStatus).toBe(before.topicsStatus);
      expect(after.topicsUpdatedAt).toBe(before.topicsUpdatedAt);
    }
  });

  it('that gets a blank reply is not counted as asked', async () => {
    const fact = await owned(2);
    reply('  ');

    expect((await topUp(fact.id)).outcome).toBe('error');

    expect(await asked(fact.id)).toBe(false);
  });

  it('that fails is not counted as asked', async () => {
    const fact = await owned(2);
    server.use(...mockGateway(() => ({ status: 400, body: { error: 'nope' } })));

    expect((await topUp(fact.id)).outcome).toBe('error');

    expect(await asked(fact.id)).toBe(false);
    expect(await texts(fact.id)).toEqual(['Chess club 0', 'Chess club 1']);
  });

  it.each([
    ['the fact filled up', async (id: string) => { await createTopics(Array.from({ length: 13 }, (_, i) => ({ factId: id, text: `Rook ${i}`, weight: 1 }))); }],
    ['its news was stopped', (id: string) => patchMetadata(id, { news_stopped: true })],
    ['the reader took its topics over', (id: string) => patchMetadata(id, { topics_auto: false })],
    ['the phone went to on-device mode', () => setMode('on-device')],
  ])('asks nothing when %s after it was queued', async (_name, change) => {
    const fact = await owned(2);
    await change(fact.id);
    const before = await texts(fact.id);

    expect((await topUp(fact.id)).outcome).toBe('nothing-new');

    expect(gatewayCalls('chat')).toHaveLength(0);
    expect(llamaCalls()).toHaveLength(0);
    expect(await texts(fact.id)).toEqual(before);
  });

  it('never opens a finished first Feed run again, and its topics start a feed sync', async () => {
    const trigger = jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('ran');
    const finishedAt = Date.now();
    useForYouStore.setState({ lastProcessingRunFinishedAt: finishedAt, relevantArticleCount: 0 });
    const fact = await owned(2);
    reply('["FIDE rating rules"]');

    await topUp(fact.id);

    expect(useForYouStore.getState().lastProcessingRunFinishedAt).toBe(finishedAt);
    expect(trigger).toHaveBeenCalled();
    trigger.mockRestore();
  });

  it('is due again once the fact\'s topics were rebuilt', async () => {
    const fact = await owned(2);
    await patchMetadata(fact.id, { topic_topup_version: TOPIC_GENERATION_VERSION });

    await retireReplacedFactTopics(fact.id, new Set());

    expect(await asked(fact.id)).toBe(false);
  });
});

describe('a deferrable failure', () => {
  const busy = () => server.use(...mockGateway(() => ({ status: 503, body: { error: 'busy' } })));

  it('rethrows for the queue, leaving the fact pending and reporting nothing', async () => {
    const captured = jest.spyOn(logger, 'captureException');
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    busy();

    await expect(run({ factId: fact.id, factStatement: JOB, useCloud: true })).rejects.toThrow(/503/);

    expect(await getTopicsStatus(fact.id)).toBe('pending');
    expect(captured).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ fingerprint: ['topic-gen-failed', 'threw'] }));
  });

  it('through the queue it goes back to pending with its attempt given back', async () => {
    const handler = jest.fn(async () => {
      throw new Error('E2EE completion failed: 503 busy');
    });
    __setJobHandlerForTests('topic_gen', handler);
    const fact = await pendingFact('Plays chess');
    await driveDone(startTopicGeneration([{ id: fact.id, statement: 'Plays chess' }]));
    const [job] = await jobRows('topic_gen');

    await inferenceQueue.start();
    await driveUntil(() => handler.mock.calls.length === 1, 'first run');
    await driveUntil(async () => (await jobRow(job.id))?.errorMessage != null, 'deferred');

    expect(await jobRow(job.id)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(await getTopicsStatus(fact.id)).toBe('pending');
  });
});

describe('through the queue', () => {
  it('startTopicGeneration then a started queue: the job completes with its topics and the fact settles done', async () => {
    const fact = await pendingFact('Plays chess');
    await driveDone(startTopicGeneration([{ id: fact.id, statement: 'Plays chess' }]));
    const [job] = await jobRows('topic_gen');
    expect(job.payload).toEqual({ factId: fact.id, factStatement: 'Plays chess', useCloud: true });

    await inferenceQueue.start();
    const row = await untilJob(job.id, ['done']);

    expect(row?.result?.topics).toEqual(['Plays chess news', 'Plays chess results']);
    expect(await getTopicsStatus(fact.id)).toBe('done');
    expect(await texts(fact.id)).toEqual(['Plays chess news', 'Plays chess results']);
  });
});

describe('on-device: the local engine, isolated too', () => {
  beforeEach(async () => {
    await setMode('on-device');
  });

  it('passes no location and no other facts, lists own and declined topics, mints rows, settles done, makes zero gateway calls', async () => {
    const nurse = await pendingFact(JOB, 'profession: job role and industry');
    await pendingFact('Lives in Porto, Portugal, EU', HOME);
    await createTopics([{ factId: nurse.id, text: 'Paediatric wards', weight: 1, provenance: 'llm' }]);
    await recordDecline('Nurse pay', null);
    await setMode('on-device');
    installLlama(['{"topics":["Nurse staffing"]}']);

    const out = await run({ factId: nurse.id, factStatement: JOB, useCloud: false });

    expect(out.topics).toEqual(['Nurse staffing']);
    const user = llamaCalls()[0].messages.find((m) => m.role === 'user')?.content ?? '';
    expect(user).toContain('paediatric nurse');
    expect(user).toContain('Paediatric wards');
    expect(user.toLowerCase()).toContain('nurse pay');
    expect(user).not.toMatch(/Porto|User location|Other user facts/);
    expect(await texts(nurse.id)).toEqual(['Nurse staffing', 'Paediatric wards']);
    expect((await getFacts()).find((f) => f.id === nurse.id)?.metadata?.topics).toEqual(['Paediatric wards', 'Nurse staffing']);
    expect(await getTopicsStatus(nurse.id)).toBe('done');
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('a job queued in cloud mode (useCloud true) runs its LOCAL branch once the mode is on-device, with zero gateway calls', async () => {
    const fact = await pendingFact('Plays chess');
    await setMode('cloud');
    await driveDone(startTopicGeneration([{ id: fact.id, statement: 'Plays chess' }]));
    const [job] = await jobRows('topic_gen');
    expect(job.payload.useCloud).toBe(true);
    await setMode('on-device');
    await setMode('on-device');
    installLlama(['{"topics":["Chess openings"]}']);

    await inferenceQueue.start();
    await untilJob(job.id, ['done']);

    expect(llamaCalls()).toHaveLength(1);
    expect(gatewayCalls()).toHaveLength(0);
    expect(await texts(fact.id)).toEqual(['Chess openings']);
    expect(await getTopicsStatus(fact.id)).toBe('done');
  });

  it('a first run with nothing usable settles done with the clock running, unreported', async () => {
    const captured = jest.spyOn(logger, 'captureMessage');
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    await setMode('on-device');
    installLlama(['{"topics":[]}']);

    const out = await run({ factId: fact.id, factStatement: JOB, useCloud: false });

    expect(out).toEqual({ topics: [], outcome: 'empty' });
    expect(await getTopicsStatus(fact.id)).toBe('done');
    expect((await getFacts())[0].metadata).toMatchObject({ topics_empty_runs: 0 });
    expect(captured).not.toHaveBeenCalled();
  });

  it('a model failure is an error with Retry and starts no clock', async () => {
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    await setMode('on-device');
    installLlama({ tokens: [], error: 'ERR_AFM_GUARDRAIL' });

    const out = await run({ factId: fact.id, factStatement: JOB, useCloud: false });

    expect(out.outcome).toBe('error');
    expect(await getTopicsStatus(fact.id)).toBe('error');
    expect((await getFacts())[0].metadata).not.toHaveProperty('topics_empty_since');
  });

  it('busy still reaches the queue, so the job defers', async () => {
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    await setMode('on-device');
    installLlama({ tokens: [], error: 'ERR_AFM_BUSY' });

    await expect(run({ factId: fact.id, factStatement: JOB, useCloud: false })).rejects.toMatchObject({ code: 'ERR_AFM_BUSY' });
  });

  it('keeps fact.metadata.topics in step with the rows, on a fact that already holds some', async () => {
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    await createTopics([{ factId: fact.id, text: 'Paediatric wards', weight: 1, provenance: 'llm' }]);
    await setMode('on-device');
    installLlama(['{"topics":["Nurse staffing"]}']);

    await run({ factId: fact.id, factStatement: JOB, useCloud: false });

    expect((await getFacts())[0].metadata?.topics).toEqual(['Paediatric wards', 'Nurse staffing']);
    expect(await texts(fact.id)).toEqual(['Nurse staffing', 'Paediatric wards']);
  });

  it('"Generate more" is queued as an append job and merges into the fact\'s topics', async () => {
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    await createTopics([{ factId: fact.id, text: 'Paediatric wards', weight: 1, provenance: 'llm' }]);
    await setMode('on-device');
    installLlama(['{"topics":["Nurse staffing"]}']);

    const out = await generateMoreTopicsForFact(fact.id, JOB);
    expect(out).toEqual({ mode: 'queued', added: 0 });
    const [job] = await jobRows('topic_gen');
    expect(job.payload).toMatchObject({ useCloud: false, mode: 'append' });

    await inferenceQueue.start();
    await untilJob(job.id, ['done']);

    expect(await texts(fact.id)).toEqual(['Nurse staffing', 'Paediatric wards']);
    expect(await getTopicsStatus(fact.id)).toBe('done');
  });

  it('an append run with nothing new settles instead of failing', async () => {
    const fact = await pendingFact(JOB, 'profession: job role and industry');
    await createTopics([{ factId: fact.id, text: 'Paediatric wards', weight: 1, provenance: 'llm' }]);
    await setMode('on-device');
    installLlama(['{"topics":["paediatric wards"]}']);

    await run({ factId: fact.id, factStatement: JOB, useCloud: false, mode: 'append' });

    expect(await getTopicsStatus(fact.id)).toBe('done');
    expect(await texts(fact.id)).toEqual(['Paediatric wards']);
  });
});
