// A card or a sentence says "saved" only once the fact is in the facts table. A trip is held while
// the chat asks how the reader travels, so nothing on screen may claim it before their tap.
import { emitFactChoiceGroups, deriveCard } from '@/lib/chat-session/cards/derive-fact-cards';
import { resolveGroup } from '@/lib/chat-session/cards/fact-choice-actions';
import type { ChatThreadItem } from '@/lib/chat-session/cards/types';
import { commitFactChoices } from '@/lib/chat-tools/fact-commit';
import { readGroupResolutions } from '@/lib/chat-tools/fact-choice-resolution';
import { addFact, getFacts } from '@/lib/database/services/fact-service';
import { useFloatingChatStore } from '@/lib/stores/floating-chat-store';
import { mockGateway, server } from '@/test/helpers';
import { isRouteLeg, reply, resetChatModules, toolCall } from '@/test/integration/chat/_helpers';
import { assistantTexts, attachCloud, cloud, settle, turnDone } from './kit';

jest.setTimeout(60_000);
beforeEach(() => resetChatModules());
afterEach(settle);

const HOME_KEY = 'location: neighborhood/area, city, and country (preserve specifics)';
const TRIP = 'Trip to New York, 27 March to 10 April';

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
const savedCards = () => factCards().filter((c) => c.kind === 'fact-card' && c.action === 'saved');
const facts = async () => (await getFacts()).map((f) => f.statement);
const openQuestion = () => cloud().messages.flatMap((m) => m.toolCalls ?? []).filter((t) => t.name === 'ask_choice').at(-1)?.input;

/** The model: asks when the trip ends, then saves the trip with `beside` as its words. */
function tripModel(beside = '') {
  server.use(...mockGateway((call) => {
    if (isRouteLeg(call)) return { chunks: [reply('One moment.', toolCall('load_skill', { id: 'facts/interest' }))] };
    if (call.messages.some((m) => m.role === 'user' && m.content.startsWith("I'm traveling"))) {
      return { chunks: [reply('A trip to New York on March 27.', toolCall('ask_choice', { question: 'When does this trip end?', options: ['One week', 'Two weeks', 'One month'] }))] };
    }
    return { chunks: [reply(beside, toolCall('saveExtractedFacts', {
      extracted_user_information: [{ statement: TRIP, questionnaire_attribute: 'planned_travel: upcoming trips' }],
    }))] };
  }));
}

it('a trip is called saved only after the tap that stores it, never while the travel question is open', async () => {
  await addFact('Lives in Amsterdam', undefined, { attribute: HOME_KEY } as never);
  tripModel();
  const { engine } = await attachCloud();

  engine.send("I'm traveling to new york in march 27");
  await turnDone();
  expect(savedCards()).toEqual([]);

  engine.send('Two weeks');
  await turnDone();
  expect(openQuestion()).toMatchObject({ options: ['chat.tripFlight', 'chat.tripTrain', 'chat.tripCar'] });
  expect(await facts()).toEqual(['Lives in Amsterdam']);
  expect(factCards()).toEqual([]);

  engine.send('chat.tripFlight');
  await turnDone();
  const [offer, ...rest] = factCards();
  expect(rest).toEqual([]);
  if (offer?.kind !== 'fact-choice-card') throw new Error('no offer card');
  expect(offer.options[0]).toContain('Flying from Amsterdam to New York');
  expect(await facts()).toEqual(['Lives in Amsterdam']);

  // The card's own tap: store, then settle.
  const statement = offer.options[0];
  const { savedFacts, conflicts } = await commitFactChoices([{ statement }]);
  resolveGroup(offer.resultKey, offer.groupId, { status: 'saved', statements: [statement], savedFacts, conflicts }, offer.baseResult);
  expect(await facts()).toContain(statement);
  expect(savedCards()).toMatchObject([{ statements: [statement] }]);
});

it("the model's own words beside the open travel question do not claim a save either", async () => {
  await addFact('Lives in Amsterdam', undefined, { attribute: HOME_KEY } as never);
  tripModel("I've saved your trip to New York to your profile.");
  const { engine } = await attachCloud();
  engine.send("I'm traveling to new york in march 27");
  await turnDone();
  engine.send('Two weeks');
  await turnDone();
  expect(await facts()).toEqual(['Lives in Amsterdam']);
  expect(assistantTexts().map(([, text]) => text).join(' ')).not.toContain('saved');
});

it('an answer beside the open travel question stays; only its claim and its own question go', async () => {
  await addFact('Lives in Amsterdam', undefined, { attribute: HOME_KEY } as never);
  tripModel("I've saved your trip. The visa rules have been changed this year. Are you flying?");
  const { engine } = await attachCloud();
  engine.send("I'm traveling to new york in march 27");
  await turnDone();
  engine.send('Two weeks');
  await turnDone();
  expect(assistantTexts().at(-1)?.[1]).toBe('The visa rules have been changed this year.');
});

describe('a save call that stored nothing draws no Saved card', () => {
  const input = { extracted_user_information: [{ statement: TRIP }] };
  it.each([
    ['held for the travel question', { staged: false, note: 'The app asks how they travel. Write nothing.' }],
    ['already waiting on a card', { staged: false, alreadyWaiting: [TRIP] }],
    ['refused after a no', { error: 'They said no.', refused: true }],
    ['no result fields', {}],
  ])('%s', (_name, result) => {
    expect(deriveCard({ id: 't', name: 'saveExtractedFacts', input, status: 'done', result })).toBeNull();
  });

  it('an older result that counts its stored facts still does', () => {
    expect(deriveCard({ id: 't', name: 'saveExtractedFacts', input, status: 'done', result: { success: true, factsSaved: 1 } }))
      .toEqual({ action: 'saved', statements: [TRIP], factIds: [] });
  });
});
