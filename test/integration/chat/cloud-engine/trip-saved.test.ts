// A trip the reader states as their own plan is stored at once, with no tap, and every answer to the
// questions that follow rewords that same fact and its one Saved card. The facts table is read after
// each message. Only the model, at the gateway edge, is faked.
import database from '@/lib/database';
import type InferenceJob from '@/lib/database/models/InferenceJob';
import { deriveCard, emitFactChoiceGroups } from '@/lib/chat-session/cards/derive-fact-cards';
import type { ChatThreadItem } from '@/lib/chat-session/cards/types';
import { readGroupResolutions } from '@/lib/chat-tools/fact-choice-resolution';
import { fetchMessagesForConversation } from '@/lib/database/services/conversation-service';
import { factEndsAt, factStartsAt } from '@/lib/database/services/fact-expiry';
import { addFact, deleteFact, getFacts } from '@/lib/database/services/fact-service';
import { getByFact } from '@/lib/database/services/topic-service';
import { shiftDay } from '@/lib/news-harness/persona-management/fact-rules';
import { handleTopicGenJob, type TopicGenPayload } from '@/lib/inference/handlers/topic-gen-handler';
import { useFloatingChatStore } from '@/lib/stores/floating-chat-store';
import { mockGateway, mockGql, server } from '@/test/helpers';
import { isRouteLeg, reply, resetChatModules, systemOf, toolCall } from '@/test/integration/chat/_helpers';
import { assistantTexts, attachCloud, cloud, settle, turnDone } from './kit';

jest.setTimeout(60_000);
beforeEach(async () => {
  resetChatModules();
  server.use(mockGql('PlaceSearch', (variables) => ({ placeSearch: towns(String(variables.query)) })));
  await addFact('Lives in Amsterdam', undefined, { attribute: 'location: neighborhood/area, city, and country (preserve specifics)' });
});
afterEach(settle);

/** The place service knows these towns, and nothing else a reader may be "going to". */
const towns = (query: string) => ['Lisbon', 'Paris', 'Rome', 'New York City'].filter((t) => t.toLowerCase().startsWith(query.toLowerCase()))
  .map((city) => ({ _id: city, city, region: '', countryCode: 'PT', displayName: city, normalized: city.toLowerCase(), population: 500_000, search_keys: [city.toLowerCase()] }));
const TRIP_KEY = 'planned_travel: upcoming trips';
const HOME = 'Lives in Amsterdam';
/** The dates stay ahead whenever this runs. */
const YEAR = new Date().getFullYear() + 1;

/** What the thread draws for every save call so far, card commits applied. */
function factCards(): ChatThreadItem[] {
  const overrides = useFloatingChatStore.getState().toolCallResults;
  const cards: ChatThreadItem[] = [];
  for (const m of cloud().messages) {
    (m.toolCalls ?? []).forEach((tc, i) => {
      if (tc.name !== 'saveExtractedFacts') return;
      const result = overrides[`${m.id}::${i}`] ?? tc.result ?? {};
      const card = deriveCard({ ...tc, result });
      if (card) cards.push({ kind: 'fact-card', key: `${m.id}-${i}`, ...card });
      const resolutions = readGroupResolutions(result);
      if (resolutions) emitFactChoiceGroups(cards, m.id, i, result, resolutions, false);
    });
  }
  return cards;
}
const saved = () => factCards().flatMap((c) => (c.kind === 'fact-card' && c.action === 'saved' ? [c.statements] : []));
const offers = () => factCards().flatMap((c) => (c.kind === 'fact-choice-card' ? [c.options[0]] : []));
/** Every fact but the home. */
const trips = async () => (await getFacts()).filter((f) => f.statement !== HOME);
const question = () => cloud().messages.flatMap((m) => m.toolCalls ?? []).filter((t) => t.name === 'ask_choice' && t.result?.awaiting === 'user').at(-1)?.input;
const jobs = async () => (await database.get<InferenceJob>('inference_jobs').query().fetch()).filter((j) => j.jobType === 'topic_gen' && j.status === 'pending');

const trip = (statement: string, more: Record<string, unknown> = {}) =>
  toolCall('saveExtractedFacts', { extracted_user_information: [{ statement, questionnaire_attribute: TRIP_KEY, ...more }] });
const askEnd = toolCall('ask_choice', { question: 'When does this trip end?', options: ['One week', 'Two weeks', 'One month'] });

/** The model: the interest skill, then what `skill` answers to the reader's message. Topics name the fact's first word. */
function model(skill: (message: string) => string) {
  server.use(...mockGateway((call) => {
    if (isRouteLeg(call)) return { chunks: [reply('One moment.', toolCall('load_skill', { id: 'facts/interest' }))] };
    if (!systemOf(call).includes('saveExtractedFacts')) {
      const verb = /(\w+) from Amsterdam/.exec(call.messages.filter((m) => m.role !== 'system').map((m) => m.content).join(' '))?.[1];
      return { chunks: [JSON.stringify(['visa rules', 'airport strikes', 'hotel prices', 'subway works', 'storm warnings', 'museum shows'].map((t) => `${verb} ${t}`))] };
    }
    const mine = call.messages.filter((m) => m.role === 'user' && !/^(<|Today:|\w+: [{[]|They were|Their previous|Nothing was)/.test(m.content));
    return { chunks: [skill(mine.at(-1)?.content ?? '')] };
  }));
}

async function chat(skill: Parameters<typeof model>[0]) {
  model(skill);
  const { engine, conversationId } = await attachCloud();
  return { conversationId, say: async (text: string) => { engine.send(text); await turnDone(); } };
}
/** Runs what is queued, the way the queue does: one at a time, until nothing waits. */
async function runTopicJobs(): Promise<number> {
  let ran = 0;
  for (let next = (await jobs())[0]; next; next = (await jobs())[0]) {
    await handleTopicGenJob(next.payload as unknown as TopicGenPayload);
    await database.write(() => next.destroyPermanently());
    ran++;
  }
  return ran;
}
const activeTopics = async (factId: string) => (await getByFact(factId)).filter((t) => t.status === 'active').map((t) => t.text);

describe('a trip the reader states', () => {
  it('is stored by the first message, and each answer rewords the same fact and the same card', async () => {
    const { say, conversationId } = await chat(() => reply('', askEnd));

    await say(`I'm traveling to New York in March ${YEAR}`);
    const [first, ...more] = await trips();
    expect(more).toEqual([]);
    expect(first).toMatchObject({ statement: `Travelling from Amsterdam to New York, in March ${YEAR}`, questionnaireAttribute: TRIP_KEY });
    expect([factStartsAt(first), factEndsAt(first)]).toEqual([shiftDay(`${YEAR}-03-01`, -7), null]);
    expect(saved()).toEqual([[first.statement]]);
    expect(offers()).toEqual([]);
    expect(question()).toMatchObject({ question: 'When does this trip end?', options: ['One week', 'Two weeks', 'One month'] });

    await say('Two weeks');
    const [second] = await trips();
    expect(await trips()).toHaveLength(1);
    expect(second).toMatchObject({ id: first.id, statement: `Travelling from Amsterdam to New York, in March ${YEAR} for two weeks` });
    // Only the month is known, so it ends on the last day it could.
    expect([factStartsAt(second), factEndsAt(second)]).toEqual([shiftDay(`${YEAR}-03-01`, -7), `${YEAR}-04-14`]);
    expect(saved()).toEqual([[second.statement]]);
    expect(question()).toMatchObject({ options: ['chat.tripFlight', 'chat.tripTrain', 'chat.tripCar'] });

    await say('chat.tripFlight');
    const [third] = await trips();
    expect(await trips()).toHaveLength(1);
    expect(third).toMatchObject({ id: first.id, statement: `Flying from Amsterdam to New York, in March ${YEAR} for two weeks` });
    expect([factStartsAt(third), factEndsAt(third)]).toEqual([shiftDay(`${YEAR}-03-01`, -7), `${YEAR}-04-14`]);
    expect(saved()).toEqual([[third.statement]]);
    expect(offers()).toEqual([]);
    expect(assistantTexts().at(-1)?.[1]).toBe('kevChat.reply.applied');

    // A reopened chat draws the same one card.
    await settle();
    const rows = await fetchMessagesForConversation(conversationId);
    const kept = rows.flatMap((r) => (r.toolCalls ?? []) as { name: string; result?: Record<string, unknown> }[])
      .filter((t) => t.name === 'saveExtractedFacts').flatMap((t) => (t.result?.savedFacts as { statement: string }[] | undefined) ?? []);
    expect(kept.map((f) => f.statement)).toEqual([third.statement]);
  });

  it('takes the way back given in place of an answer, and an end day the model made up is not stored', async () => {
    const { say } = await chat(() => reply('', trip(`Trip to New York, 27 March ${YEAR}`, { ends_at: `${YEAR}-04-30` })));
    await say(`I'm traveling to New York on 27 March ${YEAR}`);
    expect(factEndsAt((await trips())[0])).toBeNull();
    await say("I'll be back on 10 April");
    const [fact] = await trips();
    expect(fact.statement).toBe(`Travelling from Amsterdam to New York, 27 March ${YEAR} until 10 April`);
    expect([factStartsAt(fact), factEndsAt(fact)]).toEqual([`${YEAR}-03-20`, `${YEAR}-04-10`]);
    expect(question()).toMatchObject({ question: 'chat.tripHow' });
  });

  it("the model's own rewording of the stored trip keeps the first day, never ends before it, and asks how", async () => {
    const { say } = await chat((message) => message.startsWith("I'm")
      ? reply('', askEnd)
      : reply('', trip('Travelling from Amsterdam to New York until 10 April', { ends_at: `${YEAR}-01-15` })));
    await say(`I'm traveling to New York on 27 March ${YEAR}`);
    await say('Sometime around then, my friend knows');
    const [fact, ...more] = await trips();
    expect(more).toEqual([]);
    expect(fact.statement).toBe(`Travelling from Amsterdam to New York, on 27 March ${YEAR} until 10 April`);
    expect(factEndsAt(fact)).toBe(`${YEAR}-04-10`);
    expect(question()).toMatchObject({ question: 'chat.tripHow' });
  });

  it('with no time is stored, then asked when, then how', async () => {
    const { say } = await chat(() => reply('', trip('Trip to Lisbon')));
    await say("I'm traveling to Lisbon");
    const [first] = await trips();
    expect(first.statement).toBe('Travelling from Amsterdam to Lisbon');
    expect(assistantTexts().at(-1)?.[1]).toBe('chat.tripWhen');

    await say('in May');
    expect(await trips()).toMatchObject([{ id: first.id, statement: 'Travelling from Amsterdam to Lisbon, in May' }]);
    expect(question()).toMatchObject({ question: 'chat.tripHow' });

    await say('chat.tripTrain');
    expect(await trips()).toMatchObject([{ id: first.id, statement: 'Taking the train from Amsterdam to Lisbon, in May' }]);
    expect(saved()).toEqual([['Taking the train from Amsterdam to Lisbon, in May']]);
  });

  it('that says when and how is stored and asks nothing', async () => {
    const { say } = await chat(() => reply('', trip('Trip to Paris next week')));
    await say("I'm going to Paris next week by train");
    expect(await trips()).toMatchObject([{ statement: 'Taking the train from Amsterdam to Paris, next week' }]);
    expect(saved()).toHaveLength(1);
    expect(offers()).toEqual([]);
    expect(question()).toBeUndefined();
  });

  it('beside another one is two facts, and the question is about the first', async () => {
    const { say } = await chat(() => reply('', toolCall('saveExtractedFacts', { extracted_user_information: [
      { statement: 'Trip to Paris in May', questionnaire_attribute: TRIP_KEY },
      { statement: 'Trip to Rome in June', questionnaire_attribute: TRIP_KEY },
    ] })));
    await say("I'm going to Paris in May and Rome in June");
    await say('chat.tripTrain');
    expect((await trips()).map((f) => f.statement).sort()).toEqual([
      'Taking the train from Amsterdam to Paris, in May', 'Travelling from Amsterdam to Rome, in June',
    ]);
    expect(saved()).toHaveLength(2);
  });

  it('stays as it was when the reader moves on, and is not offered again', async () => {
    const { say } = await chat((message) => reply('', message.includes('jazz')
      ? toolCall('saveExtractedFacts', { extracted_user_information: [{ statement: 'Loves jazz', questionnaire_attribute: 'entertainment_genres: preferred genres' }] })
      : trip('Trip to Lisbon in May')));
    await say("I'm traveling to Lisbon in May");
    await say('I also love jazz');
    expect(await trips()).toMatchObject([{ statement: 'Travelling from Amsterdam to Lisbon, in May' }]);
    expect(offers()).toEqual(['Loves jazz']);
  });

  it('survives a new chat after the first message, and gets its time there', async () => {
    const { say } = await chat(() => reply('', trip('Trip to Lisbon')));
    await say("I'm traveling to Lisbon");
    const [first] = await trips();
    resetChatModules();
    expect(await trips()).toMatchObject([{ id: first.id, statement: 'Travelling from Amsterdam to Lisbon' }]);

    const again = await chat(() => reply('', trip('Trip to Lisbon in May')));
    await again.say("I'm going to Lisbon in May");
    expect(await trips()).toMatchObject([{ id: first.id, statement: 'Travelling from Amsterdam to Lisbon, in May' }]);
  });

  it('a second trip to the same place at another time is a card, never written over the first', async () => {
    const { say } = await chat((message) => reply('', trip(message.includes('October') ? 'Trip to Lisbon in October' : 'Trip to Lisbon in May')));
    await say("I'm traveling to Lisbon in May");
    await say('chat.tripFlight');
    await say("I'm traveling to Lisbon in October by train");
    expect(await trips()).toMatchObject([{ statement: 'Flying from Amsterdam to Lisbon, in May' }]);
    expect(offers()).toEqual(['Taking the train from Amsterdam to Lisbon, in October']);
  });

  it('removed by the reader before they answer is not put back: the answer is a card', async () => {
    const { say } = await chat(() => reply('', trip('Trip to Lisbon in May')));
    await say("I'm traveling to Lisbon in May");
    await deleteFact((await trips())[0].id);
    await say('chat.tripFlight');
    expect(await trips()).toEqual([]);
    expect(offers()).toEqual(['Flying from Amsterdam to Lisbon, in May']);
  });

  it('with a year that could be a day is stored with its month and asked when', async () => {
    const { say } = await chat(() => reply('', askEnd));
    const yy = String(YEAR % 100);
    await say(`I'm traveling to new york in march ${yy}`);
    expect(await trips()).toMatchObject([{ statement: 'Travelling from Amsterdam to New York, in march' }]);
    expect(assistantTexts().at(-1)?.[1]).toBe('chat.tripWhen');
    expect(question()).toBeUndefined();

    await say(`March ${YEAR}`);
    expect(await trips()).toMatchObject([{ statement: `Travelling from Amsterdam to New York, March ${YEAR}` }]);
  });
});

describe('what is not a trip, or not a new one, is never stored without a tap', () => {
  it.each([
    ['not a trip', "I'm going to vote in March", 'Trip to vote in March'],
    ['not a place', "I'm going to Wobblefest in March", 'Trip to Wobblefest in March'],
    ['dropped', "I'm no longer going to Lisbon", 'Trip to Lisbon'],
    ['a routine to where they live', 'I go to Amsterdam for work on Mondays', 'Trip to Amsterdam for work'],
    ['the city they live in', "I'm travelling to Amsterdam in May", 'Trip to Amsterdam in May'],
  ])('%s', async (_name, message, statement) => {
    const { say } = await chat(() => reply('', trip(statement)));
    await say(message);
    expect(await trips()).toEqual([]);
    expect(saved()).toEqual([]);
  });

  it('a question asked first does not store what is not a trip', async () => {
    const { say } = await chat(() => reply('', askEnd));
    await say("I'm going to vote in March");
    expect(await trips()).toEqual([]);
  });

  it('a stored trip they called off is offered for removal, and never asked about', async () => {
    await addFact('Travelling from Amsterdam to Rome', undefined, { attribute: TRIP_KEY });
    const { say } = await chat(() => reply('', trip('Trip to Rome')));
    await say('I called off my trip to Rome');
    expect(assistantTexts().map(([, t]) => t)).not.toContain('chat.tripWhen');
    expect(offers()).toEqual([]);
    const removal = cloud().messages.flatMap((m) => m.toolCalls ?? []).find((t) => t.name === 'deleteUserFacts');
    expect(removal?.result).toMatchObject({ pendingStatements: ['Travelling from Amsterdam to Rome'] });
    expect(await trips()).toHaveLength(1);
  });

  it('a trip that says why keeps its words: the change is a card', async () => {
    await addFact("Trip to Paris for my sister's wedding", undefined, { attribute: TRIP_KEY });
    const { say } = await chat(() => reply('', trip('Trip to Paris next week')));
    await say("I'm travelling to Paris next week by train");
    expect(await trips()).toMatchObject([{ statement: "Trip to Paris for my sister's wedding" }]);
    expect(offers()).toEqual(['Taking the train from Amsterdam to Paris, next week']);
  });

  it('the longer name of a stored place is that trip, and a different place with a longer name is a card', async () => {
    await addFact('Travelling from Amsterdam to New York', undefined, { attribute: TRIP_KEY });
    await addFact('Travelling from Amsterdam to Porto', undefined, { attribute: TRIP_KEY });
    const { say } = await chat((message) => reply('', trip(message.includes('Porto') ? 'Trip to Porto Santo in June' : 'Trip to New York City in May')));
    await say("I'm travelling to New York City in May by train");
    await say("I'm flying to Porto Santo in June");
    expect((await trips()).map((f) => f.statement).sort()).toEqual([
      'Taking the train from Amsterdam to New York City, in May', 'Travelling from Amsterdam to Porto',
    ]);
    expect(offers()).toEqual(['Flying from Amsterdam to Porto Santo, in June']);
  });

  it('a message about the news leaves the open trip alone', async () => {
    const { say } = await chat((message) => reply('', message.startsWith("I'm") ? trip('Trip to Lisbon next week') : toolCall('saveExtractedFacts', { extracted_user_information: [] })));
    await say("I'm travelling to Lisbon next week");
    const [{ statement }] = await trips();
    await say('no news for two weeks');
    expect(await trips()).toMatchObject([{ statement }]);
  });
});

it('a trip told by a rough start and its length ends', async () => {
  const { say } = await chat(() => reply('', askEnd));
  await say("I'm travelling to New York next week");
  await say('Two weeks');
  const [fact] = await trips();
  expect(fact.statement).toBe('Travelling from Amsterdam to New York, next week for two weeks');
  expect(factEndsAt(fact)).not.toBeNull();
});

it.each([
  ['with its question open', 'Trip to Lisbon in May'],
  ['with nothing left to ask', 'Trip to Lisbon in May by train'],
])('a trip the phone could not store is on a card, and nothing says it is saved (%s)', async (_name, statement) => {
  const write = jest.spyOn(database.get('facts'), 'create').mockRejectedValue(new Error('disk full'));
  const { say } = await chat(() => reply("I've saved your trip.", trip(statement)));
  await say(`I'm travelling to Lisbon in May${statement.endsWith('train') ? ' by train' : ''}`);
  write.mockRestore();
  expect(await trips()).toEqual([]);
  expect(saved()).toEqual([]);
  expect(offers()).toHaveLength(1);
  expect(assistantTexts().map(([, t]) => t).join(' ')).not.toContain('saved');
});

describe('a trip told in another language is on its card at once', () => {
  it.each([
    ['Dutch', 'Ik ga in maart naar Lissabon'],
    ['Japanese', '3月にリスボンに行きます'],
  ])('%s: with its time, and no question in front of it', async (_name, message) => {
    const { say } = await chat(() => reply('', trip('Trip to Lisbon, in March')));
    await say(message);
    expect(offers()).toEqual(['Travelling from Amsterdam to Lisbon, in March']);
    expect(question()).toBeUndefined();
    expect(assistantTexts().map(([, t]) => t)).not.toContain('chat.tripWhen');
    expect(await trips()).toEqual([]);
  });
});

it("somebody else's trip beside the reader's own is not stored", async () => {
  const { say } = await chat(() => reply('', toolCall('saveExtractedFacts', { extracted_user_information: [
    { statement: 'Trip to Lisbon in May', questionnaire_attribute: TRIP_KEY },
    { statement: 'Sister is travelling to Rome in May', questionnaire_attribute: TRIP_KEY },
  ] })));
  await say("My sister is travelling to Rome in May and I'm flying to Lisbon in May");
  expect((await trips()).map((f) => f.statement)).toEqual(['Flying from Amsterdam to Lisbon, in May']);
  expect(offers()).toEqual(['Sister is travelling to Rome in May']);
});

describe('what is not the reader\'s own plan stays a card', () => {
  it.each([
    ['a wish', "I'd love to travel to Lisbon one day", 'Trip to Lisbon'],
    ['a maybe', "Maybe I'm going to Lisbon in May", 'Trip to Lisbon in May'],
    ["a relative's trip", 'My sister is traveling to Lisbon in May', 'Trip to Lisbon in May'],
    ['a question', 'Should I travel to Lisbon in May?', 'Trip to Lisbon in May'],
  ])('%s', async (_name, message, statement) => {
    const { say } = await chat(() => reply('', trip(statement)));
    await say(message);
    expect(await trips()).toEqual([]);
    expect(saved()).toEqual([]);
  });

  it("the model's words beside its open question claim no save, and an answer beside them stays", async () => {
    const { say } = await chat(() => reply("I've saved your trip. The visa rules have been changed this year. Are you flying?", trip('Trip to Lisbon in May')));
    await say("Maybe I'm going to Lisbon in May");
    expect(await trips()).toEqual([]);
    expect(assistantTexts().at(-1)?.[1]).toBe('The visa rules have been changed this year.');
  });

  it('a question about a place that the skill answers with its own question', async () => {
    const { say } = await chat(() => reply('', askEnd));
    await say('Is New York safe in March?');
    expect(await trips()).toEqual([]);
  });
});

describe('the topics of a trip', () => {
  it('follow the last wording, and none of an earlier one stays', async () => {
    const { say } = await chat(() => reply('', trip('Trip to Lisbon in May')));
    await say("I'm traveling to Lisbon in May");
    await runTopicJobs();
    const [{ id }] = await trips();
    expect(await activeTopics(id)).toContain('Travelling visa rules');

    await say('chat.tripFlight');
    expect(await jobs()).toHaveLength(1);
    await runTopicJobs();
    const topics = await activeTopics(id);
    expect(topics).toContain('Flying visa rules');
    expect(topics.filter((t) => t.startsWith('Travelling'))).toEqual([]);
  });

  it('are made once when the answers come before the first run', async () => {
    const { say } = await chat(() => reply('', trip('Trip to Lisbon')));
    await say("I'm traveling to Lisbon");
    await say('in May');
    await say('chat.tripCar');
    expect(await jobs()).toHaveLength(1);
    expect(await runTopicJobs()).toBe(1);
    const topics = await activeTopics((await trips())[0].id);
    expect(topics.every((t) => t.startsWith('Driving'))).toBe(true);
    expect(topics.length).toBeGreaterThan(0);
  });
});
