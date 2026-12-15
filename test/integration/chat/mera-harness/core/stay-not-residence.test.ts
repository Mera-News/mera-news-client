// A stay is never residence. The route leg sent "I'm travelling to china next month"
// to the residence skill, which looked the country up as a home town and asked which
// one; the loop runs such a turn as an interest instead.

import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import { speaksOfStayNotMove } from '@/lib/mera-harness/core/fact-normalise';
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

it('a dated trip turn offers the departure from home beside the trip', async () => {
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
  await runAgentTurn({ state: createAgentState(PERSONA), userMessage: "I'm flying to china next month", deps });
  expect(saved.map((e) => e.statement)).toEqual(['Trip to China next month', 'Flying from Amsterdam to China, next month']);
  expect(saved[1]).toMatchObject({ questionnaire_attribute: 'planned_travel: upcoming trips', topic_skill_id: 'topics/interest' });
});
