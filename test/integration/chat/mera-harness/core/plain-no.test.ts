// A plain "no" stages nothing: no fact card, no removal, no feed or follow card.
import { createAgentState, runAgentTurn } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });

it.each(['no', 'No thanks', 'nope'])('"%s" to a replace question stages no card', async (message) => {
  const saved: unknown[] = [];
  let i = 0;
  const script = [
    res({ content: 'Okay.', toolCalls: [tc('load_skill', { id: 'facts/profession' })] }),
    res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement: 'Works as a product manager', questionnaire_attribute: 'profession: job role and industry' }] })] }),
    res({ content: 'Understood, nothing changes.' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }),
      saveExtractedFacts: async (a) => { saved.push(a); return { staged: true, pendingFacts: [{}] }; },
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (id === 'facts/profession' ? 'PROFESSION' : null),
    skillIds: () => ['facts/profession'],
  };
  const state = createAgentState({ surface: 'CONFIG', facts: [{ id: 'f2', statement: 'Works as a software engineer', attribute: 'profession: job role and industry' }] });
  state.turn.lastQuestion = 'Should I replace software engineer with product manager?';
  const result = await runAgentTurn({ state, userMessage: message, deps });
  expect(saved).toHaveLength(0);
  expect(result.reply).toBe('Understood, nothing changes.');
});
