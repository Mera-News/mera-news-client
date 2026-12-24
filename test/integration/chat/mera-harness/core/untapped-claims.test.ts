// Nothing changes until the user taps a card. Neither the acknowledgement nor
// the reply may say a fact was noted, removed or updated on a turn that only
// offered it.

import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import { claimsChangeHappened, claimsFactChange, claimsSaveHappened, withoutTurnClaims } from '@/lib/mera-harness/core/prose';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

const PERSONA: AgentPersona = {
  surface: 'CONFIG',
  facts: [{ id: 'f1', statement: 'Follows Feyenoord', attribute: 'teams_following: teams + sport' }],
};

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });

function run(message: string, script: AgentModelResult[]) {
  let i = 0;
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }),
      saveExtractedFacts: async () => ({ staged: true, pendingFacts: [{}] }),
      deleteUserFacts: async (args) => ({ pending: (args as { fact_ids: string[] }).fact_ids }),
    },
    loadSkill: (id) => (id.startsWith('facts/') || id.startsWith('conversation/') ? 'SKILL' : null),
    skillIds: () => ['facts/family', 'facts/interest', 'conversation/correction'],
  };
  return runAgentTurn({ state: createAgentState(PERSONA), userMessage: message, deps });
}

describe('the claim detectors read removals, updates and promises', () => {
  it.each([
    'Feyenoord has been removed from your profile.',
    'I have removed the facts about your son and daughter.',
    "I've removed \"Into surfing\".",
    'The residence change has been confirmed.',
    'I have updated your role from teacher to school principal.',
    "Got it. I'll update your profile to note that your partner is a teacher.",
    "Understood, you are interested in chess and jazz. I'll note that down.",
  ])('%s is a claim', (text) => expect(claimsChangeHappened(text) || claimsFactChange(text) || claimsSaveHappened(text)).toBe(true));

  it.each([
    'Tap the card to remove Feyenoord.',
    "If you want, I'll add it to your profile.",
    "I'll update it once you tap the card.",
    'Would you like me to remove it?',
    'Your partner is a teacher. The card will add it.',
  ])('%s is not a claim', (text) => expect(claimsChangeHappened(text) || claimsFactChange(text) || claimsSaveHappened(text)).toBe(false));
});

describe('only the words that call this turn stored are taken out', () => {
  it.each([
    'From what I have saved, you live in Amsterdam and work as a teacher.',
    'The visa rules have been changed this year.',
    "Here is what I've saved about you: you live in Amsterdam.",
    'Amsterdam is saved in your profile as your home.',
    "I've already saved your home.",
    'Entry fees were added in 2026, and the ESTA has been updated twice.',
    'Stored luggage costs about 10 dollars a day.',
    "I'll add that Amsterdam is busy in March.",
    "I'll save it once you tap Add.",
    'You need an ESTA.\n\n- Apply early\n- Bring your passport',
  ])('%s stays whole', (text) => expect(withoutTurnClaims(text)).toBe(text));

  it.each([
    ["I've saved your trip to New York.", ''],
    ["Got it, I've just added your trip to your profile.", ''],
    ['Your trip has been saved.', ''],
    ['Yes, it is saved.', ''],
    ['I have added these details to your profile.', ''],
    ['Noted, saved.', ''],
    ['Noted.', ''],
    ['Amsterdam, noted.', ''],
    ["I've saved your trip to St. Petersburg.", ''],
    ['Feyenoord has been removed from your profile.', ''],
    ["I've saved your trip. The visa rules have been changed this year.", 'The visa rules have been changed this year.'],
    ["You need an ESTA. I'll update your profile.", 'You need an ESTA.'],
    ['Noted, you need an ESTA for that.', 'You need an ESTA for that.'],
    ["I've saved your trip, and you need an ESTA for it.", 'You need an ESTA for it.'],
  ])('%s', (text, left) => expect(withoutTurnClaims(text)).toBe(left));
});

describe('beside a chip question', () => {
  const ask = (ack: string, beside: string) => run('What do I need for a trip?', [
    res({ content: ack, toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
    res({ content: beside, toolCalls: [tc('ask_choice', { question: 'How long is the trip?', options: ['One week', 'Two weeks'] })] }),
  ]);

  it.each([
    'From what I have saved, you live in Amsterdam, so you need an ESTA.',
    'The visa rules have been changed this year.',
  ])('the answer stays: %s', async (text) => {
    const out = await ask('A trip.', text);
    expect(out.terminalReason).toBe('awaiting-user');
    expect(out.reply).toBe(text);
  });

  it('a first-leg "Noted, saved." does not fill the bubble a dropped claim left empty', async () => {
    const out = await ask('Noted, saved.', "I've saved your trip.");
    expect(out.reply).toBe('');
    expect(out.acknowledgement).toBe('');
  });
});

it('a turn that offered nothing does not fall back to a first-leg "Noted, saved."', async () => {
  const claim = res({ content: "I've saved your trip." });
  const out = await run('A trip to Rome', [
    res({ content: 'Noted, saved.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }), claim,
  ]);
  expect(out.reply).toBe('');
  expect(out.acknowledgement).toBe('');
});

it('an acknowledgement claiming a save is dropped beside a fact card', async () => {
  const result = await run('My parents live in Pune', [
    res({ content: 'Noted, your parents live in Pune.', toolCalls: [tc('load_skill', { id: 'facts/family' })] }),
    res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement: 'Parents live in Pune', questionnaire_attribute: 'family: parents' }] })] }),
    res({ content: '' }),
  ]);
  expect(result.reply).toBe('');
  expect(result.acknowledgement).toBe('');
});

it('a plain acknowledgement beside a fact card stays', async () => {
  const result = await run('My parents live in Pune', [
    res({ content: 'Your parents live in Pune.', toolCalls: [tc('load_skill', { id: 'facts/family' })] }),
    res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement: 'Parents live in Pune', questionnaire_attribute: 'family: parents' }] })] }),
    res({ content: '' }),
  ]);
  expect(result.acknowledgement).toBe('Your parents live in Pune.');
});

it('a reply saying a staged removal already happened is rewritten', async () => {
  const result = await run('Remove Feyenoord', [
    res({ content: 'Removing Feyenoord.', toolCalls: [tc('load_skill', { id: 'conversation/correction' })] }),
    res({ content: 'Feyenoord has been removed from your profile.', toolCalls: [tc('deleteUserFacts', { fact_ids: ['f1'] })] }),
    res({ content: 'Tap the card to remove Feyenoord.' }),
  ]);
  expect(result.reply).toBe('Tap the card to remove Feyenoord.');
});

it('a promise to update on a fact turn that offered nothing is not shown', async () => {
  const claim = "Got it, Nieuw-West is a district in Amsterdam. I'll update your residence to reflect that.";
  const result = await run('Nieuw-West actually', [
    res({ content: 'Nieuw-West.', toolCalls: [tc('load_skill', { id: 'facts/family' })] }),
    res({ content: claim }),
    res({ content: claim }),
    res({ content: claim }),
    res({ content: 'Which part of Amsterdam is home?' }),
  ]);
  expect(result.reply).not.toContain("I'll update");
});
