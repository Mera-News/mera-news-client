// A message that asks something is answered before anything is offered, in the same turn.

import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return {
    content: '', toolCalls: [], finishReason: 'stop', truncated: false,
    usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over,
  };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });
const route = (id: string, ...parts: string[]) =>
  res({ content: 'One moment.', toolCalls: [tc('load_skill', { ...(parts.length > 0 ? { parts } : {}), id })] });
const BOTH = ['tells_about_them', 'asks_question'];
const save = (statement: string) => res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement }] })] });
const SEARCH = res({ toolCalls: [tc('webSearch', { queries: ['electric cars'] })] });

const PERSONA: AgentPersona = {
  surface: 'CONFIG', languageName: 'English',
  facts: [{ id: 'home', statement: 'Lives in Amsterdam', attribute: 'location: neighborhood/area, city, and country (preserve specifics)' }],
};

const SKILLS = [
  'facts/family', 'facts/interest', 'facts/profession', 'conversation/question', 'conversation/about-mera',
  'conversation/follow-story', 'conversation/feed-tuning',
];

function harness(script: AgentModelResult[]) {
  const calls: { body: string; text: string; forced: boolean }[] = [];
  const events: string[] = [];
  const saves: string[] = [];
  let i = 0;
  const deps: AgentDeps = {
    callModel: async (req) => {
      const body = SKILLS.find((id) => req.systemPrompt.includes(`BODY OF ${id}`)) ?? 'route';
      calls.push({ body, text: req.messages.map((m) => m.content).join('\n'), forced: req.toolChoice === 'required' });
      if (i >= script.length) throw new Error(`no scripted leg ${i} (${body})`);
      return script[i++];
    },
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'unavailable' }),
      webSearch: async () => { events.push('search'); return { searched: true, results: [{ title: 'Volta Nine on sale' }] }; },
      saveExtractedFacts: async (args) => {
        for (const e of args.extracted_user_information as { statement: string }[]) {
          events.push('card');
          saves.push(e.statement);
        }
        return { staged: true };
      },
      deleteUserFacts: async () => ({ deleted: [] }),
      proposeTrack: async () => ({ staged: true, proposalId: 't1' }),
    },
    loadSkill: (id) => (SKILLS.includes(id) ? `BODY OF ${id}` : null),
    skillIds: () => SKILLS,
  };
  return { deps, calls, events, saves };
}
const run = (h: ReturnType<typeof harness>, userMessage: string, state = createAgentState(PERSONA)) =>
  runAgentTurn({ state, userMessage, deps: h.deps });

it('answers the question first and puts the fact on a card after it', async () => {
  const h = harness([
    route('facts/interest', ...BOTH), SEARCH, res({ content: 'The Volta Nine is on sale. Want more on it?' }), save('Owns a Tesla'),
  ]);
  const state = createAgentState(PERSONA);
  const out = await run(h, 'I just bought a Tesla. What is new with electric cars?', state);
  expect(h.calls.map((c) => c.body)).toEqual(['route', 'conversation/question', 'conversation/question', 'facts/interest']);
  expect(h.events).toEqual(['search', 'card']);
  expect(h.saves).toEqual(['Owns a Tesla']);
  // One question per turn: the card asks it.
  expect(out.reply).toBe('The Volta Nine is on sale.');
  expect(out.terminalReason).toBe('settled');
  expect(state.turn.lastSkill).toBe('facts/interest');
});

it('a question typed instead of an answer to Mera gets the answer, and no card is forced', async () => {
  const state = createAgentState(PERSONA);
  Object.assign(state.turn, {
    lastTurnAskedQuestion: true, lastQuestion: 'Are they both in primary school yet?', lastSkill: 'facts/family',
    lastUserMessage: 'I also have two young children',
  });
  const h = harness([
    route('facts/family', 'asks_question'), SEARCH, res({ content: 'The Volta Nine is on sale. Want more on it?' }), res({ content: 'Nothing to add.' }),
  ]);
  const out = await run(h, 'What is new with electric cars', state);
  expect(out.reply).toBe('The Volta Nine is on sale. Want more on it?');
  expect(h.saves).toEqual([]);
  expect(h.calls.some((c) => c.forced)).toBe(false);
  expect(h.calls.slice(1).some((c) => c.text.includes('primary school yet'))).toBe(false);
  // "Yes" next is about the answer, never the children.
  expect(state.turn.lastQuestion).toBe('Want more on it?');
  expect(state.turn.lastSkill).toBe('conversation/question');
});

it('a trip beside a question: the answer first, then the trip question', async () => {
  const h = harness([
    route('facts/interest', ...BOTH), SEARCH, res({ content: 'Baggage staff strike on Friday.' }), save('Trip to Portugal'),
  ]);
  const out = await run(h, "I'm flying to Portugal. Is there a strike at the airport?");
  expect(out.reply).toBe('Baggage staff strike on Friday.\n\nWhen are you going?');
});

it('a fact beside a question the router sent straight to its answer still gets its card', async () => {
  const h = harness([route('conversation/question', ...BOTH), SEARCH, res({ content: 'The Volta Nine is on sale.' }), save('Owns a Tesla')]);
  const out = await run(h, 'I just bought a Tesla, what is new with electric cars');
  expect(h.calls.map((c) => c.body)).toEqual(['route', 'conversation/question', 'conversation/question', 'facts/interest']);
  expect(h.saves).toEqual(['Owns a Tesla']);
  expect(out.reply).toBe('The Volta Nine is on sale.');
});

it('a question alone runs the question skill alone', async () => {
  const h = harness([route('conversation/question', 'asks_question'), SEARCH, res({ content: 'The Volta Nine is on sale.' })]);
  const out = await run(h, 'What is new with electric cars?');
  expect(h.calls).toHaveLength(3);
  expect(out.reply).toBe('The Volta Nine is on sale.');
});

it('an answer that says the rest is done loses that sentence', async () => {
  const CLAIMS = res({ content: "I've saved that to your profile. The Volta Nine is on sale." });
  const h = harness([route('facts/interest', ...BOTH), CLAIMS, CLAIMS, save('Owns a Tesla')]);
  const out = await run(h, 'I just bought a Tesla. What is new with electric cars?');
  expect(out.reply).toBe('The Volta Nine is on sale.');
});

it('a question about Mera itself is answered from its own skill', async () => {
  const h = harness([route('facts/interest', 'tells_about_them', 'asks_about_mera'), res({ content: 'Your facts stay on this device.' }), save('Has a dog')]);
  const out = await run(h, 'I have a dog. Where do you keep that?');
  expect(h.calls.map((c) => c.body)).toEqual(['route', 'conversation/about-mera', 'facts/interest']);
  expect(out.reply).toBe('Your facts stay on this device.');
  expect(h.saves).toEqual(['Has a dog']);
});

it('a question that got no answer still leaves the fact its card and its words', async () => {
  const h = harness([
    route('facts/interest', ...BOTH), res({ content: 'Let me check that for you.' }), res({ content: 'Let me check that for you.' }),
    save('Owns a Tesla'), res({ content: 'Here is what I can add.' }),
  ]);
  const out = await run(h, 'I just bought a Tesla. What is new with electric cars?');
  expect(h.saves).toEqual(['Owns a Tesla']);
  expect(out.reply).toBe('Here is what I can add.');
});

it.each([
  ['a plain fact', 'facts/profession', ['tells_about_them'], 'I work as a nurse'],
  ['a fact asked to be added', 'facts/profession', ['asks_for_change', 'tells_about_them'], 'Can you add that I am a nurse?'],
  ['no value at all', 'facts/profession', [], 'I work as a nurse'],
])('%s runs the one skill, as before', async (_, id, parts, message) => {
  const h = harness([route(id, ...parts), save('Nurse'), res({ content: 'A nurse, then.' })]);
  const out = await run(h, message);
  expect(h.calls.map((c) => c.body)).toEqual(['route', id, id]);
  expect(out.reply).toBe('A nurse, then.');
});

it('a request to follow a story goes straight to its card', async () => {
  const h = harness([route('conversation/follow-story', 'asks_question'), res({ toolCalls: [tc('proposeTrack', { options: [{ label: 'War in Ukraine', search: 'Ukraine war' }] })] })]);
  const out = await run(h, 'Can you follow the war in Ukraine for me?');
  expect(h.events).toEqual([]);
  expect(out.skillsLoaded).toEqual(['conversation/follow-story']);
});
