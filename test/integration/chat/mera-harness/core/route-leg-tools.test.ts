// The route leg only routes: a tool it was not offered is refused and the leg
// is re-asked for a route, never run.

import { createAgentState, runAgentTurn } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });

function harness(script: AgentModelResult[]) {
  const tools: string[][] = [];
  let i = 0;
  const deps: AgentDeps = {
    callModel: async (req) => {
      tools.push(((req.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name));
      return script[Math.min(i++, script.length - 1)];
    },
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }),
      saveExtractedFacts: async () => ({ staged: true }),
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (id === 'conversation/question' ? 'QUESTION SKILL BODY' : null),
    skillIds: () => ['conversation/question'],
  };
  return { deps, tools };
}

it('an ask_choice on the route leg is refused, and the turn routes and answers', async () => {
  const h = harness([
    res({ content: 'Who can read this chat.', toolCalls: [tc('ask_choice', { question: 'Which one?', options: ['A', 'B'] })] }),
    res({ content: 'Who can read this chat.', toolCalls: [tc('load_skill', { id: 'conversation/question' })] }),
    res({ content: 'Only you can read it.' }),
  ]);
  const state = createAgentState({ surface: 'CONFIG', facts: [] });
  const result = await runAgentTurn({ state, userMessage: 'Who can read this chat?', deps: h.deps });
  expect(result.terminalReason).toBe('settled');
  expect(result.skillLoaded).toBe('conversation/question');
  expect(result.reply).toBe('Only you can read it.');
  expect(state.turn.pendingChoice).toBeNull();
  expect(result.legs[0].toolResults[0].result).toMatchObject({ refused: true });
});
