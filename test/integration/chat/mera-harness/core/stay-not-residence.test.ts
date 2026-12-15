// A stay is never residence. The route leg sent "I'm travelling to china next month"
// to the residence skill, which looked the country up as a home town and asked which
// one; the loop runs such a turn as an interest instead.

import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import { fromHomeEntry, speaksOfStayNotMove } from '@/lib/mera-harness/core/fact-normalise';
import type { AgentDeps, AgentModelRequest, AgentModelResult } from '@/lib/mera-harness/core/types';

const HOME_KEY = 'location: neighborhood/area, city, and country (preserve specifics)';
const PERSONA: AgentPersona = {
  surface: 'CONFIG',
  facts: [{ id: 'f1', statement: 'Lives in Amsterdam, North Holland, Netherlands', attribute: HOME_KEY }],
};

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });

async function routedToResidence(message: string) {
  const prompts: string[] = [];
  let i = 0;
  const script = [
    res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/residence' })] }),
    res({ content: 'Here it is.', toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [] })] }),
    res({ content: 'Here it is.' }),
  ];
  const deps: AgentDeps = {
    callModel: async (req: AgentModelRequest) => {
      prompts.push(req.systemPrompt);
      return script[Math.min(i++, script.length - 1)];
    },
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: 'x' }),
      saveExtractedFacts: async () => ({ staged: true, pendingFacts: [] }),
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => ({ 'facts/residence': 'RESIDENCE BODY', 'facts/interest': 'INTEREST BODY' } as Record<string, string>)[id] ?? null,
    skillIds: () => ['facts/residence', 'facts/interest', 'topics/residence', 'topics/interest'],
  };
  const result = await runAgentTurn({ state: createAgentState(PERSONA), userMessage: message, deps });
  return { result, prompts };
}

it('a trip the router sent to residence runs as an interest', async () => {
  const { result, prompts } = await routedToResidence("I'm travelling to china next month");
  expect(result.skillLoaded).toBe('facts/interest');
  expect(result.routeKind).toBe('interest');
  expect(prompts[1]).toContain('INTEREST BODY');
  expect(prompts.some((p) => p.includes('RESIDENCE BODY'))).toBe(false);
});

it('a move stays residence (control)', async () => {
  const { result } = await routedToResidence("I'm moving to Lisbon next month");
  expect(result.skillLoaded).toBe('facts/residence');
});

describe('speaksOfStayNotMove', () => {
  it.each([
    ["I'm travelling to china next month", true],
    ['Going to Madeira in March', true],
    ['On holiday in Lisbon', true],
    ['Visiting my parents in Pune', true],
    ['Trip to Oslo next week', true],
    ['I live in Utrecht', false],
    ['I moved to Porto', false],
    ['Relocating to Berlin for work, going there in May', false],
    ['I am going to live in Rome', false],
  ])('%s -> %s', (message, stay) => expect(speaksOfStayNotMove(message)).toBe(stay));
});

describe('fromHomeEntry: a trip also leaves from home', () => {
  const TRIP_KEY = 'planned_travel: upcoming trips';
  const trip = (statement: string) => ({ statement, questionnaire_attribute: TRIP_KEY });
  const home = [{ id: 'h', statement: 'Lives in Amsterdam, North Holland, Netherlands, EU', attribute: HOME_KEY }];
  const funchal = { locality: 'Funchal', admin1: 'Madeira', countryCode: 'PT', countryName: 'Portugal', bloc: 'EU' as const };

  it.each([
    ['Trip to China next month', 'Travelling from Netherlands, next month'],
    ['Trip to Madeira in March', 'Travelling from Netherlands, in March'],
    ['Trip to Gothenburg for a book fair, 3 to 5 May', 'Travelling from Netherlands, 3 to 5 May'],
    ['Trip to Lyon next weekend', 'Travelling from Netherlands, next weekend'],
  ])('%s -> %s', (statement, from) => {
    expect(fromHomeEntry(trip(statement), home, [])).toEqual({ statement: from, questionnaire_attribute: TRIP_KEY });
  });

  it('nothing without time words, without a home, for a trip at home, or for another key', () => {
    expect(fromHomeEntry(trip('Trip to China'), home, [])).toBeNull();
    expect(fromHomeEntry(trip('Trip to China next month'), [], [])).toBeNull();
    expect(fromHomeEntry(trip('Trip to Rotterdam, Netherlands, next week'), home, [])).toBeNull();
    expect(fromHomeEntry(trip('Trip to Amsterdam next week'), home, [])).toBeNull();
    expect(fromHomeEntry({ statement: 'Follows AI next month', questionnaire_attribute: 'topics: general interests' }, home, [])).toBeNull();
  });

  it('a destination in the home country, found by the lookup, is no departure', () => {
    const lisbonHome = [{ id: 'h', statement: 'Lives in Lisbon, Lisbon, Portugal, EU', attribute: HOME_KEY }];
    expect(fromHomeEntry(trip('Trip to Funchal in March'), lisbonHome, [funchal])).toBeNull();
    expect(fromHomeEntry(trip('Trip to Funchal in March'), home, [funchal])).not.toBeNull();
  });
});

it('a trip turn offers the departure from home beside the trip', async () => {
  const saved: Record<string, unknown>[] = [];
  let i = 0;
  const script = [
    res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
    res({ content: 'Here it is.', toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [
      { statement: 'Trip to China next month', has_stake: true, story_subject: 'China', questionnaire_attribute: 'planned_travel: upcoming trips' },
    ] })] }),
    res({ content: 'Here it is.' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: 'China' }),
      saveExtractedFacts: async (args) => {
        saved.push(...((args as { extracted_user_information: Record<string, unknown>[] }).extracted_user_information));
        return { staged: true, pendingFacts: [{}] };
      },
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (id === 'facts/interest' ? 'INTEREST BODY' : null),
    skillIds: () => ['facts/interest', 'topics/interest'],
  };
  await runAgentTurn({ state: createAgentState(PERSONA), userMessage: "I'm travelling to china next month", deps });
  expect(saved.map((e) => e.statement)).toEqual(['Trip to China next month', 'Travelling from Netherlands, next month']);
  expect(saved[1]).toMatchObject({ questionnaire_attribute: 'planned_travel: upcoming trips', topic_skill_id: 'topics/interest' });
});
