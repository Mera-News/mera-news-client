// A trip leaves from home. With a home on file, a trip is saved as its departure,
// one fact naming both ends, so news about getting there shows at once. A trip with no time is
// asked when first; a departure with no mode is asked how, with three chips.

import { createAgentState, runAgentTurn, type AgentPersona, type AgentState } from '@/lib/mera-harness/core/core';
import { departureEntry, losesWords, monthOfUnclearYear, notBeforeStart, ownTripIn, readTripAnswer, readTripEnd, saysItsEnd, similarTripOnFile, travelModeOf, TRAVEL_KEY, tripFromWords, tripOnFile, tripsCalledOff, whenOf } from '@/lib/mera-harness/core/trip';
import type { AgentDeps, AgentModelResult, AgentTurnResult, Place } from '@/lib/mera-harness/core/types';

const HOME_KEY = 'location: neighborhood/area, city, and country (preserve specifics)';
const TRIP_KEY = 'planned_travel: upcoming trips';
const LONDON = { id: 'h', statement: 'Lives in London', attribute: HOME_KEY, placeParts: [{ city: 'London', country: 'United Kingdom' }] };
const CANARY = { id: 'h', statement: 'Lives in Canary Wharf', attribute: HOME_KEY, placeParts: [{ city: 'London', country: 'United Kingdom' }] };

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });
const trip = (statement: string) => ({ statement, questionnaire_attribute: TRIP_KEY });

/** Route to facts/interest, save what the model writes, then one closing line. */
function interestTurn(entries: Record<string, unknown>[]): AgentModelResult[] {
  return [
    res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
    res({ content: '', toolCalls: [tc('saveExtractedFacts', { extracted_user_information: entries })] }),
    res({ content: 'Here it is.' }),
  ];
}

function harness(persona: AgentPersona, opts: { follow?: boolean } = {}) {
  const state: AgentState = createAgentState(persona);
  const saved: string[][] = [];
  const entries: Record<string, unknown>[] = [];
  let place: Place | null = null;
  let script: AgentModelResult[] = [];
  let calls = 0;
  let tracked = 0;
  const sent: string[] = [];
  const deps: AgentDeps = {
    callModel: async (req) => {
      calls++;
      sent.push(JSON.stringify(req));
      return script.shift() ?? res({ content: 'Okay.' });
    },
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => (place ? { status: 'resolved', places: [place] } : { status: 'no_match', query: 'x' }),
      saveExtractedFacts: async (args) => {
        const list = (args as { extracted_user_information: Record<string, unknown>[] }).extracted_user_information;
        saved.push(list.map((e) => String(e.statement)));
        entries.push(...list);
        return { staged: true, pendingFacts: list.map(() => ({})) };
      },
      deleteUserFacts: async () => ({ deleted: [] }),
      ...(opts.follow
        ? {
            proposeTrack: async () => { tracked++; return { staged: true }; },
            searchNews: async () => ({ results: [] }),
          }
        : {}),
    },
    loadSkill: (id) => (id === 'facts/interest' ? 'INTEREST BODY' : id === 'conversation/question' ? 'QUESTION BODY' : null),
    skillIds: () => ['facts/interest', 'topics/interest', 'conversation/question'],
  };
  const turn = async (message: string, next: AgentModelResult[] = []): Promise<AgentTurnResult & { calls: number }> => {
    script = next;
    calls = 0;
    const out = await runAgentTurn({ state, userMessage: message, deps });
    return { ...out, calls };
  };
  return { state, saved, entries, sent, turn, get tracked() { return tracked; }, resolve: (p: Place) => { place = p; } };
}

describe('the departure fact', () => {
  it.each([
    ['Trip to Amsterdam next week', null, 'Travelling from London to Amsterdam, next week'],
    ['Traveling to Amsterdam', null, 'Travelling from London to Amsterdam'],
    ['Trip to Paris next week', 'train', 'Taking the train from London to Paris, next week'],
    ['Trip to Amsterdam next week', 'flight', 'Flying from London to Amsterdam, next week'],
    ['Trip to Manchester next month', 'car', 'Driving from London to Manchester, next month'],
    ['Trip to Gothenburg for a book fair, 3 to 5 May', null, 'Travelling from London to Gothenburg, 3 to 5 May'],
  ] as const)('%s (%s) -> %s', (statement, mode, from) => {
    expect(departureEntry(trip(statement), [LONDON], mode)?.statement).toBe(from);
  });

  it('leaves from the city in the place data, not the words of the home', () => {
    expect(departureEntry(trip('Trip to Amsterdam next week'), [CANARY], null)?.statement)
      .toBe('Travelling from London to Amsterdam, next week');
  });

  it('leaves from the home as written when the home has no place data', () => {
    const bare = { id: 'h', statement: 'Lives in Canary Wharf', attribute: HOME_KEY };
    expect(departureEntry(trip('Trip to Amsterdam next week'), [bare], null)?.statement)
      .toBe('Travelling from Canary Wharf to Amsterdam, next week');
  });

  it('none without a home, or for a trip to the home city itself', () => {
    expect(departureEntry(trip('Trip to Amsterdam next week'), [], null)).toBeNull();
    expect(departureEntry(trip('Trip to London next week'), [LONDON], null)).toBeNull();
    expect(departureEntry(trip('On holiday in London'), [LONDON], null)).toBeNull();
  });

  it('reads time and mode apart', () => {
    expect(whenOf("I'm going to Paris next week by train")).toBe('next week');
    expect(travelModeOf("I'm going to Paris next week by train")).toBe('train');
    expect(travelModeOf('flying to Rome')).toBe('flight');
    expect(travelModeOf("I'm travelling to Amsterdam")).toBeNull();
  });

  it('reads an answer, and a new subject as no answer', () => {
    expect(readTripAnswer('when', 'next week')).toEqual({ when: 'next week', mode: null });
    expect(readTripAnswer('when', "I'm going in March, by train")).toEqual({ when: 'in March', mode: 'train' });
    expect(readTripAnswer('when', 'not sure yet')).toEqual({ when: null, mode: null });
    expect(readTripAnswer('when', 'I also love jazz')).toBeNull();
    expect(readTripAnswer('when', 'next week, and I work as a nurse at the Royal London Hospital')).toBeNull();
    expect(readTripAnswer('how', 'by train')).toEqual({ when: null, mode: 'train' });
    expect(readTripAnswer('how', 'I also love jazz')).toBeNull();
    expect(readTripAnswer('how', 'Also Rome in May by train')).toBeNull();
    expect(readTripAnswer('how', 'Train, probably')).toEqual({ when: null, mode: 'train' });
    // The return day is when the trip ends, not when it starts.
    expect(whenOf('From Amsterdam by plane, back on 10 January')).toBeNull();
    expect(readTripAnswer('when', 'back on 10 January')).toBeNull();
  });
});

describe('a trip turn with a home on file', () => {
  it('a dated trip that says how gets the narrowed departure and no question', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const out = await h.turn("I'm going to Paris next week by train", interestTurn([trip('Trip to Paris next week')]));
    expect(h.saved.flat()).toEqual(['Taking the train from London to Paris, next week']);
    expect(h.state.turn.pendingChoice).toBeNull();
    expect(out.terminalReason).not.toBe('awaiting-user');
  });

  it('a dated trip asks how, and the chip narrows the departure with no model call', async () => {
    const h = harness({ surface: 'CONFIG', facts: [CANARY] });
    const first = await h.turn("I'm travelling to Amsterdam next week", interestTurn([trip('Trip to Amsterdam next week')]));
    // One fact per trip: the trip waits for the answer instead of showing as its own card.
    expect(h.saved.flat()).toEqual([]);
    expect(h.state.turn.pendingChoice?.question).toBe('How are you getting there?');
    expect(h.state.turn.pendingChoice?.options.map((o) => o.text)).toEqual(['Flight', 'Train', 'Car']);
    expect(first.terminalReason).toBe('awaiting-user');
    const ask = first.legs.flatMap((l) => l.toolCalls).find((c) => c.name === 'ask_choice');
    expect(JSON.parse(ask!.argumentsRaw).options).toEqual(['Flight', 'Train', 'Car']);

    const second = await h.turn('Flight');
    expect(second.calls).toBe(0);
    expect(h.saved.flat()).toEqual(['Flying from London to Amsterdam, next week']);
    expect(h.state.turn.pendingChoice).toBeNull();
    expect(h.state.turn.resolvedChoice).toBeNull();
  });

  it('a domestic trip still leaves from home', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn('Trip to Manchester next month', interestTurn([trip('Trip to Manchester next month')]));
    await h.turn('Car');
    expect(h.saved.flat()).toEqual(['Driving from London to Manchester, next month']);
  });

  it('a reader who ignores the how question still gets the departure', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm travelling to Amsterdam next week", interestTurn([trip('Trip to Amsterdam next week')]));
    await h.turn('I also love jazz', interestTurn([{ statement: 'Loves jazz', questionnaire_attribute: 'entertainment_genres: preferred genres' }]));
    expect(h.saved.flat()).toEqual(['Loves jazz', 'Travelling from London to Amsterdam, next week']);
    expect(h.state.turn.pendingChoice).toBeNull();
  });

  it('a trip with no time is asked when first, then how, then carded', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const first = await h.turn("I'm travelling to Amsterdam", interestTurn([trip('Traveling to Amsterdam')]));
    expect(h.saved.flat()).toEqual([]);
    expect(first.reply).toBe('When are you going?');
    expect(h.state.turn.pendingChoice).toBeNull();

    const second = await h.turn('next week');
    expect(second.calls).toBe(0);
    expect(h.saved.flat()).toEqual([]);
    expect(h.state.turn.pendingChoice?.question).toBe('How are you getting there?');

    await h.turn('Train');
    expect(h.saved.flat()).toEqual(['Taking the train from London to Amsterdam, next week']);
  });

  it('an answer to when that also says how asks nothing more', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm travelling to Amsterdam", interestTurn([trip('Traveling to Amsterdam')]));
    await h.turn('in March, flying');
    expect(h.saved.flat()).toEqual(['Flying from London to Amsterdam, in March']);
    expect(h.state.turn.pendingChoice).toBeNull();
  });

  it('the when question is asked once: a reader who moves on keeps the trip', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm travelling to Amsterdam", interestTurn([trip('Traveling to Amsterdam')]));
    await h.turn('I also love jazz', interestTurn([{ statement: 'Loves jazz', questionnaire_attribute: 'entertainment_genres: preferred genres' }]));
    expect(h.saved.flat()).toEqual(['Loves jazz', 'Travelling from London to Amsterdam']);
  });
});

describe('the trip questions: the model\'s first, else the loop\'s', () => {
  it('a stay happening now is not asked when', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const out = await h.turn("I'm on holidays in Lisbon", interestTurn([trip('Trip to Lisbon for a holiday')]));
    expect(out.reply).not.toBe('When are you going?');
    expect(h.saved.flat()).toContain('Trip to Lisbon for a holiday');
  });

  it('the model\'s own question about a stay under way is shown with its chips', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const out = await h.turn("I'm on holidays in Lisbon", [
      res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
      res({ toolCalls: [tc('ask_choice', { question: 'When are you back?', options: ['Next week', 'Later'] })] }),
    ]);
    expect(out.terminalReason).toBe('awaiting-user');
    expect(h.state.turn.pendingChoice?.question).toBe('When are you back?');
  });

  it('the model asking about a trip replaces the loop\'s question, and the trip waits for the answer', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const out = await h.turn("I'm travelling to New York", [
      res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
      res({ toolCalls: [
        tc('ask_choice', { question: 'When is your trip?', options: ['Next week', 'Next month'] }),
        tc('saveExtractedFacts', { extracted_user_information: [trip('Trip to New York')] }),
      ] }),
    ]);
    expect(out.reply).not.toBe('When are you going?');
    expect(h.state.turn.pendingChoice?.question).toBe('When is your trip?');
    expect(h.state.turn.tripAsk ?? null).toBeNull();
    expect(h.saved.flat()).toEqual([]);
  });

  it('an answer that gives the return day is the trip\'s end, never its departure, and is not asked when again', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm travelling to New York", [
      res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
      res({ toolCalls: [tc('ask_choice', { question: 'When is your trip?', options: ['Next week', 'Next month'] })] }),
    ]);
    const out = await h.turn('From London by plane, back on 10 January', interestTurn([{ ...trip('Trip to New York, back on 10 January'), ends_at: '2027-01-10' }]));
    expect(out.reply).not.toBe('When are you going?');
    expect(h.saved.flat()).toEqual(['Flying from London to New York']);
  });

  it('an undated trip is held and asked when, never a follow card', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] }, { follow: true });
    const out = await h.turn("I'm travelling to Amsterdam", interestTurn([trip('Trip to Amsterdam')]));
    expect(out.reply).toBe('When are you going?');
    expect(h.tracked).toBe(0);
    expect(h.saved.flat()).toEqual([]);
  });

  it('a time the reader never said is not the trip\'s: it is asked when', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const out = await h.turn("I'm travelling to Amsterdam", interestTurn([trip('Trip to Amsterdam next weekend')]));
    expect(out.reply).toBe('When are you going?');
    await h.turn('in May');
    expect(h.saved.flat()).toEqual([]);
    expect(h.state.turn.pendingChoice?.question).toBe('How are you getting there?');
  });

  it('keeps the dates of an earlier message when the reader answers a question about the trip', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm travelling to Lisbon from 19 to 30 January", [
      res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
      res({ toolCalls: [tc('ask_choice', { question: 'How are you getting there?', options: ['Plane', 'Train'] })] }),
    ]);
    await h.turn('By plane', interestTurn([trip('Trip to Lisbon from 19 to 30 January, by plane')]));
    expect(h.saved.flat()).toEqual(['Flying from London to Lisbon, from 19 to 30 January']);
  });

  it('a dated event that is no trip keeps the reader\'s date in its statement', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn('My sister is getting married in Pune on 14 February', interestTurn([{ statement: 'Has a sister getting married in Pune', ends_at: '2027-02-14' }]));
    expect(h.saved.flat()).toEqual(['Has a sister getting married in Pune, on 14 February']);
  });

  it('a looked-up destination is never offered back as the home', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const amsterdam = { locality: 'Amsterdam', admin1: 'North Holland', countryCode: 'NL', countryName: 'Netherlands', bloc: 'EU' as const };
    h.resolve(amsterdam);
    const out = await h.turn("I'm travelling to Amsterdam", [
      res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
      res({ toolCalls: [tc('lookup_place', { query: 'Amsterdam' })] }),
      res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [trip('Traveling to Amsterdam')] })] }),
    ]);
    expect(h.saved.flat()).toEqual([]);
    expect(out.reply).toBe('When are you going?');
  });
});

describe('one fact per trip', () => {
  it('the departure keeps the trip\'s end day', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn('Trip to Madeira from 24 Dec to 2 Jan', interestTurn([{ ...trip('Trip to Madeira from 24 Dec to 2 Jan'), ends_at: '2027-01-02' }]));
    expect(h.saved.flat()).toEqual([]);
    expect(departureEntry({ ...trip('Trip to Madeira from 24 Dec to 2 Jan'), ends_at: '2027-01-02' }, [LONDON], 'flight'))
      .toMatchObject({ statement: 'Flying from London to Madeira, from 24 Dec to 2 Jan', ends_at: '2027-01-02' });
    await h.turn('Flight');
    expect(h.saved.flat()).toEqual(['Flying from London to Madeira, from 24 Dec to 2 Jan']);
  });

  it('a forced leg after the how question never stages the trip a second time', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const t = trip('Trip to Amsterdam next week');
    const first = await h.turn("I'm travelling to Amsterdam next week", [
      ...interestTurn([t]).slice(0, 2),
      res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [t] })] }),
      res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [t] })] }),
    ]);
    expect(first.calls).toBe(2);
    expect(h.saved.flat()).toEqual([]);
    await h.turn('Flight');
    expect(h.saved.flat()).toEqual(['Flying from London to Amsterdam, next week']);
  });

  it('only a trip filed as one, to the same place, is replaced', () => {
    const blogger = { id: 'p', statement: 'Travel blogger covering Madeira', attribute: 'profession: job title and industry' };
    const santo = { id: 's', statement: 'Trip to Porto Santo next week', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to Madeira in March'), [LONDON, blogger], null)).not.toHaveProperty('replaces');
    expect(departureEntry(trip('Trip to Porto in March'), [LONDON, santo], null)).not.toHaveProperty('replaces');
    const bogota = { id: 'b', statement: 'Trip to Bogotá in March', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to Bogotá in March'), [LONDON, bogota], 'flight')).toMatchObject({ replaces: 'b' });
    expect(departureEntry(trip('Trip to Malmö next week'), [{ ...LONDON, statement: 'Lives in Malmö', placeParts: [{ city: 'Malmö', country: 'Sweden' }] }], null)).toBeNull();
  });

  it('a reader who moves on to another trip keeps the first one too', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm going to Paris next week", interestTurn([trip('Trip to Paris next week')]));
    expect(h.state.turn.pendingChoice?.question).toBe('How are you getting there?');
    await h.turn('And a work trip to Rome in May, by train', interestTurn([trip('Trip to Rome in May')]));
    expect(h.saved.flat()).toEqual(['Taking the train from London to Rome, in May', 'Travelling from London to Paris, next week']);
  });

  it('a turn that fails keeps the how question for the next message', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm going to Paris next week", interestTurn([trip('Trip to Paris next week')]));
    await h.turn('What is the weather like?', [res({ error: 'network', finishReason: 'error' })]);
    expect(h.state.turn.tripAsk?.stage).toBe('how');
  });

  it('the model\'s own departure stands for the trip, with the trip\'s end day', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn("I'm flying to Rome from 3 to 9 May", interestTurn([
      { ...trip('Trip to Rome from 3 to 9 May'), ends_at: '2027-05-09' },
      trip('Flying from London to Rome, from 3 to 9 May'),
    ]));
    expect(h.saved.flat()).toEqual(['Flying from London to Rome, from 3 to 9 May']);
  });

  it('the model\'s own departure updates a saved trip to the same place', async () => {
    const saved = { id: 'l', statement: 'Trip to Lisbon next week', attribute: TRIP_KEY };
    const h = harness({ surface: 'CONFIG', facts: [LONDON, saved] });
    await h.turn("I'm flying to Lisbon next week", interestTurn([
      { ...trip('Trip to Lisbon next week'), replaces: 'l' },
      trip('Flying from London to Lisbon, next week'),
    ]));
    expect(h.entries).toEqual([expect.objectContaining({ statement: 'Flying from London to Lisbon, next week', replaces: 'l' })]);
  });

  it('time words the reader cannot be asked about stay with the departure', () => {
    expect(departureEntry(trip('Trip to Madrid at Easter'), [LONDON], null)?.statement).toBe('Travelling from London to Madrid, at Easter');
    expect(departureEntry(trip('Trip to Berlin for two weeks'), [LONDON], null)?.statement).toBe('Travelling from London to Berlin, for two weeks');
    expect(departureEntry(trip('Trip to Gothenburg for a book fair'), [LONDON], null)?.statement).toBe('Travelling from London to Gothenburg');
    expect(departureEntry(trip('Trip in Christmas week to Vienna'), [LONDON], null)?.statement).toMatch(/^Travelling from London to Vienna, /);
  });

  it('a follow-up naming another place is not the answer', () => {
    expect(readTripAnswer('how', 'Also driving to Paris')).toBeNull();
    expect(readTripAnswer('how', 'Flying to Rome')).toBeNull();
    expect(readTripAnswer('when', 'Also Rome in May')).toBeNull();
    expect(readTripAnswer('when', 'next week I think')).not.toBeNull();
    expect(readTripAnswer('when', 'in May')).toMatchObject({ when: 'in May' });
  });

  it('a reply with a lowercase word after to or in still answers', () => {
    expect(readTripAnswer('how', 'Flying in economy')).toMatchObject({ mode: 'flight' });
    expect(readTripAnswer('how', 'By train to save money')).toMatchObject({ mode: 'train' });
    expect(readTripAnswer('when', 'Next Friday to see my mum')).not.toBeNull();
  });

  it('a when answer with a name after its time still answers', () => {
    expect(readTripAnswer('when', 'Next week, flying KLM')).toMatchObject({ mode: 'flight' });
    expect(readTripAnswer('when', "Next month, Dad's birthday")).not.toBeNull();
    expect(departureEntry(trip('Trip to Lisbon New Year'), [LONDON], null)?.statement).toBe('Travelling from London to Lisbon, New Year');
  });

  it('a when answer that adds another trip after its time is not the answer', () => {
    for (const reply of ['In May, and Paris in June', 'Next week, also Paris', 'In May, Rome in June', 'In March, then Berlin', 'Over Christmas, Rome too', 'Next week, plus Madrid', 'Not sure, maybe Rome']) {
      expect(readTripAnswer('when', reply)).toBeNull();
    }
    expect(readTripAnswer('when', 'Not sure yet')).toEqual({ when: null, mode: null });
    for (const reply of ['Also Rome next week with Anna', 'And Paris in May with Sarah', 'Also Rome. In May', 'Next week. Also Paris', 'In May. And Paris in June']) {
      expect(readTripAnswer('when', reply)).toBeNull();
    }
    for (const reply of ['Next week with Mum and Dad', 'In May with my wife and Sarah', 'Not sure. Thanks', 'Unsure. Sorry', 'Next week. Back on Sunday']) {
      expect(readTripAnswer('when', reply)).not.toBeNull();
    }
  });

  it('a month or holiday right after the place is not the place', () => {
    expect(departureEntry(trip('Trip to Lisbon May 2027'), [LONDON], null)?.statement).toBe('Travelling from London to Lisbon, May 2027');
    const saved = { id: 'r', statement: 'Trip to Rome', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to Rome Christmas week'), [LONDON, saved], null)).toHaveProperty('replaces', 'r');
  });

  it('the model\'s own undated departure takes the trip\'s time words', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn('Flying to Lisbon next week', interestTurn([trip('Trip to Lisbon next week'), trip('Flying from London to Lisbon')]));
    expect(h.saved.flat()).toEqual(['Flying from London to Lisbon, next week']);
  });

  it('a span of named days or holidays keeps its end', () => {
    expect(departureEntry(trip('Trip to Rome from Friday to Sunday'), [LONDON], null)?.statement).toBe('Travelling from London to Rome, from Friday to Sunday');
    expect(departureEntry(trip('Trip to Paris over Christmas to New Year'), [LONDON], null)?.statement).toBe('Travelling from London to Paris, over Christmas to New Year');
    expect(departureEntry(trip('Trip in March to New York'), [LONDON], null)?.statement).toBe('Travelling from London to New York, in March');
    expect(readTripAnswer('when', 'from Friday to Sunday')).toMatchObject({ when: 'from Friday to Sunday' });
  });

  it('the destination stops before who they go with or why', () => {
    expect(departureEntry(trip('Trip to Lisbon with friends next week'), [LONDON], null)?.statement).toBe('Travelling from London to Lisbon, next week');
    expect(departureEntry(trip('Trip to Lisbon to see family'), [LONDON], null)?.statement).toBe('Travelling from London to Lisbon');
    const saved = { id: 'l', statement: 'Trip to Lisbon with friends next week', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to Lisbon next month'), [LONDON, saved], null)).toMatchObject({ replaces: 'l' });
  });

  it('a bare date or a time word after the place is not the place', () => {
    expect(departureEntry(trip('Trip to Madeira 24 Dec to 2 Jan'), [LONDON], null)?.statement).toBe('Travelling from London to Madeira, 24 Dec to 2 Jan');
    expect(departureEntry(trip('Trip to Lisbon early next month'), [LONDON], null)?.statement).toBe('Travelling from London to Lisbon, next month');
    const saved = { id: 'm', statement: 'Flying from London to Madeira, 24 Dec to 2 Jan', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to Madeira 20 Dec to 2 Jan'), [LONDON, saved], 'flight')).toHaveProperty('replaces', 'm');
  });

  it('the model\'s own undated departure goes with a trip held for when', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    const out = await h.turn("I'm flying to Madeira", interestTurn([trip('Trip to Madeira'), { statement: 'Flying from London to Madeira', questionnaire_attribute: TRIP_KEY }]));
    expect(out.reply).toBe('When are you going?');
    expect(h.saved.flat()).toEqual([]);
    await h.turn('next week');
    expect(h.saved.flat()).toEqual(['Flying from London to Madeira, next week']);
  });

  it('two trips in one message are two departures, each with its own end day', async () => {
    const h = harness({ surface: 'CONFIG', facts: [LONDON] });
    await h.turn('I am flying to Rome in March and to Lisbon in May', interestTurn([
      { ...trip('Trip to Rome in March'), ends_at: '2027-03-20' },
      { ...trip('Trip to Lisbon in May'), ends_at: '2027-05-20' },
    ]));
    expect(h.saved.flat()).toEqual(['Flying from London to Rome, in March', 'Flying from London to Lisbon, in May']);
  });

  it('reads the place, not the reason or the month', () => {
    expect(departureEntry(trip('Trip to visit family in Delhi in May'), [LONDON], null)?.statement).toBe('Travelling from London to Delhi, in May');
    expect(departureEntry(trip('Trip in March to Lisbon'), [LONDON], null)?.statement).toBe('Travelling from London to Lisbon, in March');
    const porto = { id: 'x', statement: 'Travelling from London to visit family in Porto, in March', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to visit family in Delhi in May'), [LONDON, porto], null)).not.toHaveProperty('replaces');
  });

  it('a how answer with a name in it still answers', () => {
    expect(readTripAnswer('how', 'Flying KLM')).toEqual({ when: null, mode: 'flight' });
    expect(readTripAnswer('how', 'Train, leaving Friday')).toEqual({ when: null, mode: 'train' });
  });

  it('the trip\'s own replace carries over to the departure', () => {
    expect(departureEntry({ ...trip('Trip to Lisbon next week'), replaces: 'v' }, [LONDON], null)).toMatchObject({ replaces: 'v' });
  });

  it('a trip to the same place already saved is updated, never added beside it', () => {
    const saved = { id: 't1', statement: 'Trip to Madeira from 24 Dec to 2 Jan', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to Madeira from 24 Dec to 2 Jan'), [LONDON, saved], 'flight'))
      .toMatchObject({ statement: 'Flying from London to Madeira, from 24 Dec to 2 Jan', replaces: 't1' });
    const other = { id: 't2', statement: 'Trip to Lisbon in March', attribute: TRIP_KEY };
    expect(departureEntry(trip('Trip to Madeira next week'), [LONDON, other], 'flight')).not.toHaveProperty('replaces');
  });
});

describe('a trip turn with no home on file', () => {
  it('offers the trip alone and asks nothing', async () => {
    const h = harness({ surface: 'CONFIG', facts: [] });
    const out = await h.turn("I'm travelling to Amsterdam next week", interestTurn([trip('Trip to Amsterdam next week')]));
    expect(h.saved.flat()).toEqual(['Trip to Amsterdam next week']);
    expect(h.state.turn.pendingChoice).toBeNull();
    expect(out.terminalReason).not.toBe('awaiting-user');
  });

  it('still asks when for an undated trip', async () => {
    const h = harness({ surface: 'CONFIG', facts: [] });
    const out = await h.turn("I'm travelling to Amsterdam", interestTurn([trip('Traveling to Amsterdam')]));
    expect(h.saved.flat()).toEqual([]);
    expect(out.reply).toBe('When are you going?');
    await h.turn('next week');
    expect(h.saved.flat()).toEqual(['Traveling to Amsterdam, next week']);
    expect(h.state.turn.pendingChoice).toBeNull();
  });
});

describe('the reader\'s own trip', () => {
  it.each([
    "I'm traveling to New York in March",
    'i am flying to rome on friday',
    'We’re visiting my parents in Delhi in December',
    "We've booked a holiday in Spain",
    "I'm planning a trip to Japan in May",
    'My wife and I are driving to Paris next week',
    'My trip to Oslo is in June',
    'Work trip to Berlin next week',
    'Flying to Lisbon tomorrow',
    "What's new? I'm going to Lisbon in May. Is it safe?",
  ])('%s', (message) => expect(ownTripIn(message)).not.toBeNull());

  it.each([
    'My sister is traveling to Lisbon in May',
    'My parents are flying to Rome on Friday',
    "I'd love to go to Japan one day",
    'Maybe we are going to Lisbon in May',
    'I might fly to Rome',
    'We may go to Rome in June',
    'I want to visit Japan',
    'If I go to Rome in May',
    'Should I travel to Lisbon in May?',
    'Are we going to Rome?',
    'Is New York safe in March?',
    'Travel news from Lisbon',
    'I went to Lisbon last year',
    "I'm not going to Lisbon in May",
    'I often fly to London',
    'I loved my trip to Oslo',
    'Trip in Lissabon volgende week',
    "I'm going to vote in March",
    "I'm going to retire next year",
    "I'm going to stop eating meat",
    "I'm going to invest in Tesla",
    "I'm no longer going to New York",
    'I called off my trip to Rome',
    "I'm skipping my trip to Oslo",
    'Back from my holiday to Spain',
    "I'm back from my holiday to Spain",
    'I go to Amsterdam for work on Mondays',
    'I travel to London for work',
    'I took a trip to Rome',
    'I work in the travel industry in Paris',
    'I write about flying to Mars',
    'I booked a flight to Rome for my parents',
  ])('not: %s', (message) => expect(ownTripIn(message)).toBeNull());

  it('names travel, or only a place to look up', () => {
    expect(ownTripIn("I'm flying to Rome")?.namesTravel).toBe(true);
    expect(ownTripIn("I booked a flight to Paris for my sister's wedding")?.namesTravel).toBe(true);
    expect(ownTripIn("I'm going to Rome")?.namesTravel).toBe(false);
  });

  it('a dropped trip is the one it names, or the only one; a hotel, a stopover or another plan is not one', () => {
    const rome = { id: 'rome', statement: 'Travelling from Berlin to Rome, in May', attribute: TRAVEL_KEY };
    const york = { id: 'york', statement: 'Trip to New York City', attribute: TRAVEL_KEY };
    const dropped = (message: string, facts = [rome, york]) => tripsCalledOff(message, facts).map((f) => f.id);
    expect(dropped('I called off my trip to Rome')).toEqual(['rome']);
    expect(dropped("I'm no longer going to New York")).toEqual(['york']);
    expect(dropped("We aren't flying to Rome any more")).toEqual(['rome']);
    expect(dropped('My trip was cancelled')).toEqual([]);
    expect(dropped('My trip was cancelled', [rome])).toEqual(['rome']);
    expect(dropped('I cancelled my trip to Oslo', [rome])).toEqual([]);
    for (const kept of ["I'm flying to Rome with free cancellation", "I'm flying to Rome with a stop in Milan", "I cancelled my old flight, I'm flying to Rome on Monday", "I'm not going to work today"]) {
      expect(dropped(kept, [rome])).toEqual([]);
    }
  });

  it('one place has one name, and a longer name is not the same place', () => {
    const facts = [{ id: 'a', statement: 'Trip to New York', attribute: TRAVEL_KEY }, { id: 'b', statement: 'Trip to Porto', attribute: TRAVEL_KEY }];
    expect(tripOnFile('New York City', facts)).toBe('a');
    expect(tripOnFile('Porto Santo', facts)).toBeNull();
    expect(similarTripOnFile('Porto Santo', facts)).toBe(true);
    expect(similarTripOnFile('Lisbon', facts)).toBe(false);
  });

  it('a trip that says more than its place, time and mode loses words to one that does not', () => {
    expect(losesWords("Trip to Paris for my sister's wedding", 'Taking the train from Amsterdam to Paris')).toBe(true);
    expect(losesWords('Travelling from Amsterdam to Paris, in May', 'Flying from Amsterdam to Paris, in June')).toBe(false);
    expect(losesWords('Trip to Paris', 'Taking the train from Amsterdam to Paris')).toBe(false);
  });

  it('gives the trip in the reader\'s words, from where they state it', () => {
    const from = (message: string) => tripFromWords(ownTripIn(message)?.words ?? '')?.statement ?? null;
    expect(from("I'm traveling to new york in march")).toBe('Trip to New York, in march');
    expect(from("I live in Berlin and I'm flying to Rome next week")).toBe('Trip to Rome, next week');
    expect(from("I'm going to Lisbon. I live in Berlin")).toBe('Trip to Lisbon');
    expect(from("I'm going to the office")).toBeNull();
    expect(from("I'm going to see my mum")).toBeNull();
  });

  it('a number after "in March" is the day or the year only when it is clear', () => {
    const now = new Date(2026, 11, 24).getTime();
    expect(monthOfUnclearYear("I'm going to Rome in march 27", now)).toBe('in march');
    for (const clear of ['on March 27', 'in March 5', 'in March 27 to 30', 'in March 27-30', 'in March 27th', 'in March 27, 2027', 'in March 2027', 'March 27']) {
      expect(monthOfUnclearYear(clear, now)).toBeNull();
    }
  });

  it('reads when a stored trip ends', () => {
    const now = new Date(2026, 11, 24).getTime();
    const end = (message: string, when = '27 March', asked: string | null = null) => readTripEnd(message, `Travelling from London to Rome, ${when}`, asked, now);
    expect(end('Two weeks')).toEqual({ when: '27 March for two weeks', endsAt: '2027-04-10' });
    expect(end('about 10 days')).toEqual({ when: '27 March for 10 days', endsAt: '2027-04-06' });
    expect(end('One month', 'in march')).toEqual({ when: 'in march for one month', endsAt: '2027-05-01' });
    // A rough start counts from the latest day it can mean (24 December 2026 is a Thursday).
    for (const [when, endsAt] of [
      ['next week', '2027-01-17'], ['this week', '2027-01-10'], ['this weekend', '2027-01-10'], ['tomorrow', '2027-01-08'],
      ['on Friday', '2027-01-08'], ['next month', '2027-02-14'], ['in summer', '2027-10-06'], ['in 2 weeks', '2027-01-21'],
    ]) {
      expect(end('Two weeks', when)).toEqual({ when: `${when} for two weeks`, endsAt });
    }
    expect(end("I'll be back on 10 april")).toEqual({ when: '27 March until 10 April', endsAt: '2027-04-10' });
    expect(end('10 April')).toEqual({ when: '27 March until 10 April', endsAt: '2027-04-10' });
    expect(end('3 January', '28 December')).toEqual({ when: '28 December until 3 January', endsAt: '2027-01-03' });
    expect(end('10 April', 'in March', 'When does this trip end?')).toEqual({ when: 'in March until 10 April', endsAt: '2027-04-10' });
    expect(notBeforeStart('2026-12-31', 'next week', now)).toBe('2027-01-03');
    expect(notBeforeStart('2027-01-10', 'next week', now)).toBe('2027-01-10');
    expect(notBeforeStart('2027-01-15', 'on 27 March', now)).toBe('2027-01-15');
    // Not an end: a first day, a second trip, a question, or a trip that already has one.
    expect(end('27 March', 'in March', 'When are you going?')).toBeNull();
    expect(end('Also Paris for two weeks')).toBeNull();
    for (const other of ['no news for two weeks', 'mute sport for a week', 'show me less for two weeks', 'jazz for two weeks']) expect(end(other)).toBeNull();
    expect(readTripAnswer('when', 'mute sport next week')).toBeNull();
    expect(readTripAnswer('when', 'no idea')).not.toBeNull();
    expect(end('Is two weeks enough?')).toBeNull();
    expect(end('Two weeks', '27 March to 3 April')).toBeNull();
    expect(end('I worked there for two weeks as a nurse')).toBeNull();
  });

  it('an end day needs words that say one', () => {
    for (const said of ['27 March to 10 April', 'from 3 to 9 May', 'back on 10 April', 'for two weeks', 'next weekend']) expect(saysItsEnd(said)).toBe(true);
    for (const said of ['in March', 'on 27 March', 'next month']) expect(saysItsEnd(said)).toBe(false);
  });
});
