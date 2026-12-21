// A clarifying question before a fact is saved: at most two per fact. A third is refused and the
// fact is offered with what the reader answered.
import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown = {}) => ({ name, argumentsRaw: JSON.stringify(args) });
const ask = (question: string, options: string[]) => res({ toolCalls: [tc('ask_choice', { question, options })] });
const save = (statement: string) => res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement }] })] });

function harness(script: AgentModelResult[]) {
  let i = 0;
  const saveExtractedFacts = jest.fn(async (a: Record<string, unknown>) => ({ staged: true, factsSaved: 0, groupResolutions: {}, pendingFacts: a.extracted_user_information }));
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }) as never,
      deleteUserFacts: async () => ({}),
      saveExtractedFacts,
    },
    loadSkill: (id) => (id === 'facts/interest' ? 'INTEREST BODY' : null),
    skillIds: () => ['facts/interest'],
    now: () => 0,
  };
  return { deps, saveExtractedFacts, rest: (next: AgentModelResult[]) => { script.splice(0, script.length, ...next); i = 0; } };
}
const PERSONA: AgentPersona = { surface: 'CONFIG', languageName: 'English', facts: [] };

it('asks twice at most, then offers the fact with the answers in it', async () => {
  const h = harness([res({ content: 'Traffic.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }), ask('Which city?', ['Ghent', 'Brussels'])]);
  const state = createAgentState(PERSONA);
  const t1 = await runAgentTurn({ state, userMessage: 'Show me traffic news', deps: h.deps });
  expect(t1.terminalReason).toBe('awaiting-user');

  h.rest([ask('Which roads?', ['Ring road', 'E40'])]);
  const t2 = await runAgentTurn({ state, userMessage: 'Ghent', deps: h.deps });
  expect(t2.terminalReason).toBe('awaiting-user');

  h.rest([ask('Mornings or evenings?', ['Mornings', 'Evenings']), save('Wants traffic news for the Ghent ring road'), res({ content: 'Here it is.' })]);
  await runAgentTurn({ state, userMessage: 'Ring road', deps: h.deps });
  expect(state.turn.pendingChoice).toBeNull();
  expect(h.saveExtractedFacts).toHaveBeenCalledTimes(1);
  expect(h.saveExtractedFacts.mock.calls[0][0].extracted_user_information).toEqual([{ statement: 'Wants traffic news for the Ghent ring road' }]);
});

it('counts again from zero for the next fact', async () => {
  const h = harness([res({ content: 'Weather.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }), ask('Which place?', ['Ghent', 'Brussels'])]);
  const state = createAgentState(PERSONA);
  await runAgentTurn({ state, userMessage: 'Show me the weather', deps: h.deps });
  h.rest([save('Wants weather news for Ghent')]);
  await runAgentTurn({ state, userMessage: 'Ghent', deps: h.deps });

  h.rest([res({ content: 'Traffic.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }), ask('Which road?', ['Ring road', 'E40'])]);
  const t3 = await runAgentTurn({ state, userMessage: 'Show me traffic news', deps: h.deps });
  expect(t3.terminalReason).toBe('awaiting-user');
});

it('an end day the model writes reaches the save, and a fact leg is told what day it is', async () => {
  const requests: string[] = [];
  const h = harness([
    res({ content: 'A conference.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
    res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement: 'At a conference in Oslo', ends_at: '2027-01-09' }] })] }),
    res({ content: 'Here it is.' }),
  ]);
  const callModel = h.deps.callModel;
  h.deps.callModel = async (req) => {
    requests.push(JSON.stringify(req.messages));
    return callModel(req);
  };
  await runAgentTurn({ state: createAgentState(PERSONA), userMessage: 'At a conference in Oslo until the 9th', deps: { ...h.deps, now: () => Date.parse('2027-01-05T10:00:00Z') } });
  expect(h.saveExtractedFacts.mock.calls[0][0].extracted_user_information).toEqual([expect.objectContaining({ ends_at: '2027-01-09' })]);
  expect(requests[1]).toContain('Today: 2027-01-05');
});

it('the Today line is the reader\'s local day, the day the end-date sweep uses, not the UTC day', async () => {
  const requests: string[] = [];
  const h = harness([
    res({ content: 'A conference.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
    res({ content: 'Here it is.' }),
  ]);
  const callModel = h.deps.callModel;
  h.deps.callModel = async (req) => {
    requests.push(JSON.stringify(req.messages));
    return callModel(req);
  };
  // Just after local midnight: in any zone east of UTC the UTC day is still the 21st.
  const now = new Date(2026, 11, 22, 0, 30).getTime();
  await runAgentTurn({ state: createAgentState(PERSONA), userMessage: 'At a conference in Oslo until tomorrow', deps: { ...h.deps, now: () => now } });
  expect(requests[1]).toContain('Today: 2026-12-22');
});
