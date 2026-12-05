// A saved fact keeps the reader's own wording (resolved region and country live in the place, not the text),
// and a place is asked about at most once per fact.
import { createAgentState, runAgentTurn } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelResult, Place } from '@/lib/mera-harness/core/types';

const HOME_KEY = 'location: neighborhood/area, city, and country (preserve specifics)';
const NY: Place = { locality: 'New York', admin1: 'New York', countryCode: 'US', countryName: 'United States', bloc: 'North America' };
const NY_ENGLAND: Place = { locality: 'New York', admin1: 'Lincolnshire', countryCode: 'GB', countryName: 'United Kingdom', bloc: 'UK' };
const AMS: Place = { locality: 'Amsterdam', admin1: 'North Holland', countryCode: 'NL', countryName: 'The Netherlands', bloc: 'EU' };
const BOSTON: Place = { locality: 'Boston', admin1: 'Massachusetts', countryCode: 'US', countryName: 'United States', bloc: 'North America' };

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });

function makeDeps(script: AgentModelResult[], places: Place[], saved: Record<string, unknown>[] = []): AgentDeps {
  let i = 0;
  return {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'resolved', places }),
      saveExtractedFacts: async (args) => {
        saved.push(...((args as { extracted_user_information: Record<string, unknown>[] }).extracted_user_information));
        return { staged: true, pendingFacts: [{}] };
      },
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (id === 'facts/residence' || id === 'facts/family' ? id.toUpperCase() : null),
    skillIds: () => ['facts/residence', 'facts/family', 'topics/residence'],
  };
}

async function saveOne(message: string, skill: string, place: Place, entry: Record<string, unknown>) {
  const saved: Record<string, unknown>[] = [];
  const deps = makeDeps([
    res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: skill })] }),
    res({ toolCalls: [tc('lookup_place', { query: place.locality })] }),
    res({ content: 'Here it is.', toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [entry] })] }),
    res({ content: 'Here it is.' }),
  ], [place], saved);
  await runAgentTurn({ state: createAgentState({ surface: 'CONFIG', facts: [] }), userMessage: message, deps });
  return saved.map((s) => s.statement);
}

describe('a saved place fact keeps the reader\'s own wording', () => {
  it('home: no country or bloc the reader did not say', async () => {
    expect(await saveOne('I live in Manhattan, New York', 'facts/residence', NY, {
      statement: 'Lives in Manhattan, New York, United States, North America', questionnaire_attribute: HOME_KEY,
    })).toEqual(['Lives in Manhattan, New York']);
  });

  it('a friend: the verb stays and so does the district', async () => {
    expect(await saveOne('My friend lives in De Pijp, Amsterdam', 'facts/family', AMS, {
      statement: 'Friend lives in De Pijp, Amsterdam, North Holland, The Netherlands, EU',
    })).toEqual(['Friend lives in De Pijp, Amsterdam']);
  });

  it('a relative', async () => {
    expect(await saveOne('My parents live in Boston', 'facts/family', BOSTON, {
      statement: 'Parents live in Boston, Massachusetts, United States',
    })).toEqual(['Parents live in Boston']);
  });

  it('a rung the reader did say stays', async () => {
    expect(await saveOne('My parents live in Boston, Massachusetts', 'facts/family', BOSTON, {
      statement: 'Parents live in Boston, Massachusetts, United States, North America',
    })).toEqual(['Parents live in Boston, Massachusetts']);
  });

  it('a home written as a bare chain gets its verb back', async () => {
    expect(await saveOne('I live in Manhattan, New York', 'facts/residence', NY, {
      statement: 'Manhattan, New York, United States', questionnaire_attribute: HOME_KEY,
    })).toEqual(['Lives in Manhattan, New York']);
  });
});

describe('a place is asked at most once per fact', () => {
  it('after one answer the loop refuses a second place question and saves', async () => {
    const saved: Record<string, unknown>[] = [];
    const ask = (options: string[]) => res({ toolCalls: [tc('ask_choice', { question: 'Which New York do you mean?', options })] });
    const deps = makeDeps([
      res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/residence' })] }),
      res({ toolCalls: [tc('lookup_place', { query: 'Manhattan, New York' })] }),
      ask(['New York, New York', 'New York, England']),
      // the reader taps; the model looks up again and asks again with other options
      res({ toolCalls: [tc('lookup_place', { query: 'New York' })] }),
      ask(['New York City', 'New York, England']),
      res({ content: 'Here it is.', toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement: 'Lives in Manhattan, New York', questionnaire_attribute: HOME_KEY }] }), ] }),
      res({ content: 'Here it is.' }),
    ], [NY, NY_ENGLAND], saved);
    const state = createAgentState({ surface: 'CONFIG', facts: [] });

    const first = await runAgentTurn({ state, userMessage: 'I live in Manhattan, New York', deps });
    expect(first.terminalReason).toBe('awaiting-user');
    const tap = state.turn.pendingChoice!.options[0].text;

    await runAgentTurn({ state, userMessage: tap, deps });

    expect(state.turn.pendingChoice).toBeNull();
    expect(saved.map((s) => s.statement)).toEqual(['Lives in Manhattan, New York']);
  });
});
