// A removal card holds only facts the message names. "Remove the cricket one"
// with no cricket fact, or a bare "Remove a fact", stages no removal.
import { createAgentState, runAgentTurn, type AgentPersonaFact } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });
const FACTS: AgentPersonaFact[] = [
  { id: 'n1', statement: 'Lives in Porto, Portugal', attribute: 'location: neighborhood/area, city, and country (preserve specifics)' },
  { id: 'n2', statement: 'Senior ICU nurse', attribute: 'profession: job role and industry' },
  { id: 'n3', statement: 'Follows Feyenoord', attribute: 'teams_following: teams + sport' },
  { id: 'n4', statement: 'Has a son', attribute: 'children: age group, school, interests' },
  { id: 'n5', statement: 'Has a daughter', attribute: 'children: age group, school, interests' },
];

async function removalResult(message: string, args: Record<string, unknown>) {
  let i = 0;
  const script = [
    res({ content: 'Okay.', toolCalls: [tc('load_skill', { id: 'conversation/correction' })] }),
    res({ toolCalls: [tc('deleteUserFacts', args)] }),
    res({ content: 'Which fact?' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }),
      saveExtractedFacts: async () => ({ staged: true }),
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (id === 'conversation/correction' ? 'CORRECTION' : null),
    skillIds: () => ['conversation/correction'],
  };
  const out = await runAgentTurn({ state: createAgentState({ surface: 'CONFIG', facts: FACTS }), userMessage: message, deps });
  return out.legs.flatMap((l) => l.toolResults).find((t) => t.name === 'deleteUserFacts')?.result as
    | { pendingFactIds?: string[]; error?: string }
    | undefined;
}
const removal = async (message: string, args: Record<string, unknown>) => (await removalResult(message, args))?.pendingFactIds ?? [];

it('a fact the message does not name is never on the card', async () => {
  expect(await removal('Remove the cricket one', { fact_ids: ['n2'] })).toEqual([]);
});

it('a bare "Remove a fact" puts nothing on the card', async () => {
  expect(await removal('Remove a fact', { fact_ids: ['n1', 'n2', 'n3', 'n4', 'n5'] })).toEqual([]);
});

it('a named fact is on the card, and only that one', async () => {
  expect(await removal('Remove Feyenoord', { fact_ids: ['n3', 'n2'] })).toEqual(['n3']);
});

it('"everything about my kids" holds the children', async () => {
  expect(await removal('Delete everything about my kids', { fact_ids: ['n4', 'n5'] })).toEqual(['n4', 'n5']);
});

it('"delete all my facts" holds every fact', async () => {
  expect(await removal('Delete all my facts', { all: true })).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']);
});

it('a real fact the message does not name asks which, never says it is missing', async () => {
  const r = await removalResult('Remove this fact', { fact_ids: ['n2'] });
  expect(r?.pendingFactIds).toBeUndefined();
  expect(r?.error).toMatch(/ask which/i);
  expect(r?.error).not.toMatch(/no fact on file/i);
});
