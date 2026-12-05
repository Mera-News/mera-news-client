// A chip question the next message does not answer is dropped: it never comes
// back as the question every later turn answers.
import { createAgentState, runAgentTurn } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });

it('a typed message that is no chip drops the waiting choice', async () => {
  let i = 0;
  const script = [
    res({ content: 'Data handling.', toolCalls: [tc('load_skill', { id: 'conversation/question' })] }),
    res({ content: 'It stays on your phone.' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }),
      saveExtractedFacts: async () => ({ staged: true }),
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (id === 'conversation/question' ? 'QUESTION' : null),
    skillIds: () => ['conversation/question'],
  };
  const state = createAgentState({ surface: 'CONFIG', facts: [] });
  state.turn.pendingChoice = { question: 'Which Springfield?', options: [{ text: 'Springfield, Illinois', payload: null }, { text: 'Springfield, Massachusetts', payload: null }] };
  state.turn.choiceTurn = state.turn.turnNumber;
  state.turn.lastQuestion = 'Which Springfield?';
  const result = await runAgentTurn({ state, userMessage: 'Where is my data kept?', deps });
  expect(result.reply).toBe('It stays on your phone.');
  expect(state.turn.pendingChoice).toBeNull();
  expect(state.turn.lastQuestion).not.toBe('Which Springfield?');
});
