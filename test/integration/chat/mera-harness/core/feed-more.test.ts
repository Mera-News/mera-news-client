// "More news about X" never stages a filter that hides X.
import { createAgentState, runAgentTurn } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });
const HOUSING = { explanation: 'More housing news.', expected_effects: 'More housing.', actions: [{ type: 'add_suppression', suppressionPattern: 'housing', strength: 0.5 }] };

async function turn(message: string) {
  const proposeChanges = jest.fn(async () => ({ staged: true, proposalId: 'p1' }));
  let i = 0;
  const script = [
    res({ content: 'Housing.', toolCalls: [tc('load_skill', { id: 'conversation/feed-tuning' })] }),
    res({ content: 'This card adds more housing news.', toolCalls: [tc('proposeChanges', HOUSING)] }),
    res({ content: 'I can follow housing as a story for you.' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }),
      saveExtractedFacts: async () => ({ staged: true }),
      deleteUserFacts: async () => ({ deleted: [] }),
      proposeChanges,
    },
    loadSkill: (id) => (id === 'conversation/feed-tuning' ? 'FEED' : null),
    skillIds: () => ['conversation/feed-tuning'],
  };
  await runAgentTurn({ state: createAgentState({ surface: 'CONFIG', facts: [] }), userMessage: message, deps });
  return proposeChanges;
}

it.each(['More news about housing', 'Meer nieuws over wonen'])('"%s" stages no filter', async (message) => {
  expect(await turn(message)).not.toHaveBeenCalled();
});

it('"less housing news" still stages its filter', async () => {
  expect(await turn('less housing news')).toHaveBeenCalledTimes(1);
});
