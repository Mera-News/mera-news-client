// A follow card needs a story the user named. "Thanks", "never mind", a bare
// "Follow a story" and "the first two" beside a waiting card name none, so no
// card is staged on them; a label that repeats a word is staged without it.
import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown = {}) => ({ name, argumentsRaw: JSON.stringify(args) });
const PERSONA: AgentPersona = { surface: 'CONFIG', languageName: 'English', facts: [] };
const CARD = {
  options: [
    { label: 'Schiphol Expansion Expansion Plans', search: 'Schiphol airport expansion plans' },
    { label: 'Netherlands Airport Policy', search: 'Netherlands airport policy' },
  ],
};

async function turn(message: string, waitingFollowCard = false) {
  const proposeTrack = jest.fn(async (a: unknown) => ({ staged: true, proposalId: 'track-2', options: (a as typeof CARD).options }));
  let i = 0;
  const script = [
    res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'conversation/follow-story' })] }),
    res({ toolCalls: [tc('proposeTrack', CARD)] }),
    res({ content: 'Which story would you like to follow?' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }) as never,
      saveExtractedFacts: async () => ({ staged: true }),
      deleteUserFacts: async () => ({ deleted: [] }),
      proposeTrack,
      searchNews: async () => ({ results: [] }),
    },
    loadSkill: (id) => (id === 'conversation/follow-story' ? 'FOLLOW BODY' : null),
    skillIds: () => ['conversation/follow-story'],
  };
  const state = createAgentState(PERSONA);
  if (waitingFollowCard) {
    state.pendingProposal = { id: 'track-1', summary: 'Schiphol Expansion Plans, Netherlands Airport Policy', chooseOne: false, appliable: false, multiSelect: true };
    state.turn.lastCard = { proposalId: 'track-1', skill: 'conversation/follow-story', turn: 0 };
  }
  const out = await runAgentTurn({ state, userMessage: message, deps });
  return { out, proposeTrack };
}

it.each(['Follow a story', 'I want to keep up with a story', 'Thanks', 'never mind', 'nothing else'])(
  '"%s" stages no follow card',
  async (message) => {
    const { proposeTrack, out } = await turn(message);
    expect(proposeTrack).not.toHaveBeenCalled();
    expect(out.legs.some((l) => l.toolResults.some((r) => r.name === 'proposeTrack' && (r.result as { refused?: boolean }).refused))).toBe(true);
  },
);

it.each(['yes', 'the first two', 'Thanks'])('"%s" beside a waiting follow card stages no second card', async (message) => {
  const { proposeTrack } = await turn(message, true);
  expect(proposeTrack).not.toHaveBeenCalled();
});

it('a named story still gets its card, with a repeated label word dropped', async () => {
  const { proposeTrack } = await turn('Schiphol expansion');
  expect(proposeTrack).toHaveBeenCalledTimes(1);
  expect((proposeTrack.mock.calls[0][0] as typeof CARD).options.map((o) => o.label))
    .toEqual(['Schiphol Expansion Plans', 'Netherlands Airport Policy']);
});

it('"keep me updated on that" refers back to a story and gets its card', async () => {
  const { proposeTrack } = await turn('Keep me updated on that');
  expect(proposeTrack).toHaveBeenCalledTimes(1);
});

it.each(['yes', 'Thanks'])('"%s" never drops the waiting follow card', async (message) => {
  const cancelProposal = jest.fn(async () => ({ cancelled: true }));
  let i = 0;
  const script = [
    res({ content: 'Okay.', toolCalls: [tc('cancelProposal', {})] }),
    res({ content: 'Tick the ones you want on the card above, then tap Follow.' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }) as never,
      saveExtractedFacts: async () => ({ staged: true }),
      deleteUserFacts: async () => ({ deleted: [] }),
      proposeTrack: async () => ({ staged: true }),
      proposeChanges: async () => ({ staged: true }),
      cancelProposal,
    },
    loadSkill: (id) => (id === 'conversation/follow-story' ? 'FOLLOW BODY' : null),
    skillIds: () => ['conversation/follow-story'],
  };
  const state = createAgentState(PERSONA);
  state.pendingProposal = { id: 'track-1', summary: 'Schiphol Expansion Plans', chooseOne: false, appliable: false, multiSelect: true };
  state.turn.lastCard = { proposalId: 'track-1', skill: 'conversation/follow-story', turn: 0 };
  await runAgentTurn({ state, userMessage: message, deps });
  expect(cancelProposal).not.toHaveBeenCalled();
});
