// A question turn ends on an answer from what its searches found, never on the step limit or a holding line.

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
  res({ content: 'Lisbon. One moment.', toolCalls: [tc('load_skill', { parts, id })] });
const search = (query: string, content = '') => res({ content, toolCalls: [tc('webSearch', { queries: [query] })] });
const save = (statement: string) => res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement }] })] });

const PERSONA: AgentPersona = { surface: 'CONFIG', languageName: 'English', facts: [] };
const SKILLS = ['facts/interest', 'conversation/question'];

async function run(userMessage: string, script: AgentModelResult[]) {
  const calls: { text: string; tools: number }[] = [];
  let i = 0;
  const deps: AgentDeps = {
    callModel: async (req) => {
      calls.push({ text: req.messages.map((m) => m.content).join('\n'), tools: req.tools?.length ?? 0 });
      if (i >= script.length) throw new Error(`no scripted leg ${i}`);
      return script[i++];
    },
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'unavailable' }),
      webSearch: async () => ({ searched: true, results: [{ title: 'Lisbon metro strike on 31 December' }] }),
      saveExtractedFacts: async () => ({ staged: true }),
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (SKILLS.includes(id) ? `BODY OF ${id}` : null),
    skillIds: () => SKILLS,
    now: () => new Date(2026, 11, 25, 12).getTime(),
  };
  const out = await runAgentTurn({ state: createAgentState(PERSONA), userMessage, deps });
  return { out, calls };
}

const QUESTION = 'Is there a strike in Lisbon next week?';
const ANSWER = 'The metro is on strike on 31 December.';

it('the last step has no tools left and answers from the results', async () => {
  const { out, calls } = await run(QUESTION, [
    route('conversation/question', 'asks_question'), search('Lisbon strike'), search('Lisbon airport strike'), res({ content: ANSWER }),
  ]);
  expect(calls.map((c) => c.tools > 0)).toEqual([true, true, true, false]);
  expect(calls[3].text).toContain('Lisbon metro strike on 31 December');
  expect(out).toMatchObject({ reply: ANSWER, terminalReason: 'settled', legCapped: false });
});

it('a trip beside the question: the answer survives, and the trip is still asked about', async () => {
  const { out } = await run("I'm flying to Lisbon, is there a strike there?", [
    route('facts/interest', 'tells_about_them', 'asks_question'), search('Lisbon strike'), search('Lisbon airport strike'),
    res({ content: ANSWER }), save('Trip to Lisbon'),
  ]);
  expect(out.reply).toBe(`${ANSWER}\n\nWhen are you going?`);
  expect(out.legCapped).toBe(false);
});

it('a last step that still tries to search is asked once more for the answer', async () => {
  const { out, calls } = await run(QUESTION, [
    route('conversation/question', 'asks_question'), search('Lisbon strike'), search('Lisbon airport strike'),
    search('Lisbon train strike', 'The Netherlands. One moment.'), res({ content: ANSWER }),
  ]);
  expect(calls).toHaveLength(5);
  expect(out).toMatchObject({ reply: ANSWER, terminalReason: 'settled' });
});

it.each(['One moment.', 'Um momento, por favor.'])('neither the step limit nor the line beside a search (%s) is the message when no answer comes', async (line) => {
  const { out } = await run(QUESTION, [
    route('conversation/question', 'asks_question'), search('Lisbon strike', line), search('Lisbon airport strike', line), res(), res(), res(),
  ]);
  expect(out.legCapped).toBe(false);
  expect(out.noAnswerFallbackUsed).toBe(true);
  expect(out.reply).not.toContain(line);
});

it('a holding line with no search beside it is asked again', async () => {
  const { out } = await run(QUESTION, [route('conversation/question', 'asks_question'), res({ content: 'One moment.' }), search('Lisbon strike'), res({ content: ANSWER })]);
  expect(out.reply).toBe(ANSWER);
});

it('the holding line does not stay beside a question with chips', async () => {
  const { out } = await run(QUESTION, [
    route('conversation/question', 'asks_question'),
    res({ toolCalls: [tc('ask_choice', { question: 'Which Lisbon?', options: ['Lisbon, Portugal', 'Lisbon, Ohio'] })] }),
  ]);
  expect(out.terminalReason).toBe('awaiting-user');
  expect(out.acknowledgement).toBe('');
});

it('a question step knows the date', async () => {
  const { calls } = await run(QUESTION, [route('conversation/question', 'asks_question'), search('Lisbon strike'), res({ content: ANSWER })]);
  expect(calls[1].text).toContain('Today: 2026-12-25, that is 25 December 2026. Next week is 28 December 2026, 29 December 2026,');
  // After the results, so an event gone by is not read as still coming.
  expect(calls[2].text.indexOf('What ended before 25 December 2026 is over')).toBeGreaterThan(calls[2].text.indexOf('Lisbon metro strike on 31 December'));
});
