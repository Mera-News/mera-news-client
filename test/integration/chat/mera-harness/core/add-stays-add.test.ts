// Add stays add: a fact the reader states is offered as a fact card, whatever it is about.
// A follow card comes only when they ask to follow a story. A message that states a fact and
// asks for news splits into separate fact entries.
import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import { toolsForLeg } from '@/lib/mera-harness/core/tool-contracts';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return {
    content: '', toolCalls: [], finishReason: 'stop', truncated: false,
    usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over,
  };
}
const tc = (name: string, args: unknown = {}) => ({ name, argumentsRaw: JSON.stringify(args) });
const SKILLS: Record<string, string> = {
  'conversation/follow-story': 'FOLLOW BODY',
  'facts/interest': 'INTEREST BODY',
  'topics/interest': 'TOPICS',
};
const PERSONA: AgentPersona = { surface: 'CONFIG', languageName: 'English', facts: [] };
const KEY = 'topics: general interests';
const route = (id = 'facts/interest') => res({ content: 'Nice.', toolCalls: [tc('load_skill', { id })] });
const save = (...entries: unknown[]) => res({ content: '', toolCalls: [tc('saveExtractedFacts', { extracted_user_information: entries })] });

function harness(script: AgentModelResult[]) {
  const port = {
    saveExtractedFacts: jest.fn(async (a: Record<string, unknown>) => ({
      staged: true, factsSaved: 0, groupResolutions: {},
      pendingFacts: (a.extracted_user_information as unknown[]),
    })),
    proposeTrack: jest.fn(async (a: Record<string, unknown>) => ({ staged: true, proposalId: 'track-1', options: a.options })),
    searchNews: jest.fn(async (a: { query: string }) => ({ query: a.query, results: [] })),
  };
  let i = 0;
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }) as never,
      deleteUserFacts: async () => ({ deleted: [] }),
      ...port,
    },
    loadSkill: (id) => SKILLS[id] ?? null,
    skillIds: () => Object.keys(SKILLS),
    now: () => 0,
  };
  return { deps, port };
}
const savedStatements = (port: ReturnType<typeof harness>['port']) =>
  port.saveExtractedFacts.mock.calls.flatMap(([a]) => (a.extracted_user_information as { statement: string }[]).map((e) => e.statement));

describe('add stays add', () => {
  it('the interest save carries no stake slot, even where a follow card could be staged', () => {
    const tools = toolsForLeg({ skillLoaded: 'facts/interest', skillTools: ['saveExtractedFacts'], tracks: true }) as unknown as {
      function: { name: string; parameters: { properties: { extracted_user_information: { items: { properties: Record<string, unknown> } } } } };
    }[];
    const items = tools.find((t) => t.function.name === 'saveExtractedFacts')!.function.parameters.properties.extracted_user_information.items;
    expect(items.properties).not.toHaveProperty('has_stake');
    expect(items.properties).not.toHaveProperty('story_subject');
  });

  it('a pastime is a fact card, never a follow card, even when the model marks it as no stake', async () => {
    const h = harness([route(), save({ statement: 'Follows Formula 1', questionnaire_attribute: KEY, has_stake: false, story_subject: 'Formula 1' })]);
    const out = await runAgentTurn({ state: createAgentState(PERSONA), userMessage: "I'm into Formula 1", deps: h.deps });
    expect(savedStatements(h.port)).toEqual(['Follows Formula 1']);
    expect(h.port.proposeTrack).not.toHaveBeenCalled();
    // No hand-over to the follow skill: nothing searched, no leg on another skill.
    expect(h.port.searchNews).not.toHaveBeenCalled();
    expect(out.legs.some((l) => l.synthetic)).toBe(false);
    expect(out.stagedSomething).toBe(true);
  });

  it('a fact and a news ask in one message are separate fact entries, staged together', async () => {
    const h = harness([route(), save(
      { statement: 'Bikes to work', questionnaire_attribute: KEY },
      { statement: 'Wants to follow weather news', questionnaire_attribute: KEY },
    )]);
    await runAgentTurn({ state: createAgentState(PERSONA), userMessage: 'I cycle to work, show cycling news and weather', deps: h.deps });
    expect(savedStatements(h.port)).toEqual(['Bikes to work', 'Wants to follow weather news']);
    expect(h.port.proposeTrack).not.toHaveBeenCalled();
  });

  it('an explicit ask to follow a story still ends on a follow card', async () => {
    const h = harness([
      route('conversation/follow-story'),
      res({ content: 'Good one to follow.', toolCalls: [tc('proposeTrack', { options: [{ label: 'Tour de France', search: 'Tour de France' }] })] }),
    ]);
    await runAgentTurn({ state: createAgentState(PERSONA), userMessage: 'follow the Tour de France', deps: h.deps });
    expect(h.port.proposeTrack).toHaveBeenCalledTimes(1);
    expect(h.port.saveExtractedFacts).not.toHaveBeenCalled();
  });
});
