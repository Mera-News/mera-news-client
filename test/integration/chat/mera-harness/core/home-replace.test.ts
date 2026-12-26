// Only a home replaces the home on file. A commute or a tenancy filed under the
// home key, or the same home written again, never becomes a replace card.

import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import { currentHomeFact, isHomeEntry, sameHome, statesHome, withExactKey, withHomeVerb } from '@/lib/mera-harness/core/fact-normalise';
import type { AgentDeps, AgentModelResult, Place } from '@/lib/mera-harness/core/types';

const HOME_KEY = 'location: neighborhood/area, city, and country (preserve specifics)';
const PERSONA: AgentPersona = {
  surface: 'CONFIG',
  facts: [{ id: 'f1', statement: 'Lives in Amsterdam, North Holland, Netherlands', attribute: HOME_KEY }],
};
const HAARLEM: Place = { locality: 'Haarlem', admin1: 'North Holland', countryCode: 'NL', countryName: 'Netherlands', bloc: 'EU' };

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown) => ({ name, argumentsRaw: JSON.stringify(args) });

async function offer(message: string, entry: Record<string, unknown>, place: Place = HAARLEM) {
  const saved: Record<string, unknown>[] = [];
  let i = 0;
  const script = [
    res({ content: 'One moment.', toolCalls: [tc('load_skill', { id: 'facts/residence' })] }),
    res({ toolCalls: [tc('lookup_place', { query: place.locality })] }),
    res({ content: 'Here it is.', toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [entry] })] }),
    res({ content: 'Here it is.' }),
  ];
  const deps: AgentDeps = {
    callModel: async () => script[Math.min(i++, script.length - 1)],
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'resolved', places: [place] }),
      saveExtractedFacts: async (args) => {
        saved.push(...((args as { extracted_user_information: Record<string, unknown>[] }).extracted_user_information));
        return { staged: true, pendingFacts: [{}] };
      },
      deleteUserFacts: async () => ({ deleted: [] }),
    },
    loadSkill: (id) => (id === 'facts/residence' ? 'RESIDENCE' : null),
    skillIds: () => ['facts/residence', 'topics/residence'],
  };
  const result = await runAgentTurn({ state: createAgentState(PERSONA), userMessage: message, deps });
  return { saved, result };
}

it('a commute under the home key is a secondary location beside the home, never its replacement', async () => {
  const { saved } = await offer('I commute to Haarlem by train', {
    statement: 'Commutes to Haarlem, North Holland, Netherlands, for work', questionnaire_attribute: HOME_KEY, replaces: 'f1',
  });
  expect(saved).toHaveLength(1);
  expect(saved[0].replaces).toBeUndefined();
  expect(saved[0].questionnaire_attribute).toBe('secondary_location: second home or frequent location');
});

it('a tenancy under the home key replaces nothing and leaves the home key', async () => {
  const { saved } = await offer('I rent my apartment', { statement: 'Rents an apartment', questionnaire_attribute: HOME_KEY, replaces: 'f1' });
  expect(saved).toHaveLength(1);
  expect(saved[0].replaces).toBeUndefined();
  expect(saved[0].questionnaire_attribute).toBe('topics: general interests');
});

it('the home on file written again is not offered', async () => {
  const ams: Place = { locality: 'Amsterdam', admin1: 'North Holland', countryCode: 'NL', countryName: 'Netherlands', bloc: 'EU' };
  const { saved, result } = await offer('Add where I live', {
    statement: 'Lives in Amsterdam, North Holland, Netherlands, EU', questionnaire_attribute: HOME_KEY, replaces: 'f1',
  }, ams);
  expect(saved).toHaveLength(0);
  expect(result.reProposals).toBe(1);
});

it('a move still replaces the home on file (control)', async () => {
  const { saved } = await offer('I moved to Haarlem', { statement: 'Lives in Haarlem, North Holland, Netherlands', questionnaire_attribute: HOME_KEY });
  expect(saved).toHaveLength(1);
  expect(saved[0].replaces).toBe('f1');
});

describe('sameHome', () => {
  const ON_FILE = 'Lives in Amsterdam, North Holland, Netherlands';
  it.each([
    ['Lives in Amsterdam, North Holland, Netherlands, EU', true],
    ['Lives in North Holland, Amsterdam, Netherlands, EU', true],
    ['Lives in Amsterdam, Noord-Holland, Netherlands', true],
    ['Lives in Amsterdam', true],
    ['Lives in Nieuw-West, Amsterdam, North Holland, Netherlands', false],
    ['Lives in Haarlem, North Holland, Netherlands', false],
  ])('%s -> %s', (statement, same) => expect(sameHome(statement, ON_FILE)).toBe(same));

  it('a different region that shares no word is a different home', () => {
    expect(sameHome('Lives in Springfield, Massachusetts', 'Lives in Springfield, Illinois')).toBe(false);
    expect(sameHome('Lives in Springfield, Massachusetts, United States', 'Lives in Springfield, Illinois, United States')).toBe(false);
  });
});

it('a commute written as "Lives in" is not offered as the home', async () => {
  const { saved } = await offer('I commute to Haarlem by train', {
    statement: 'Lives in Haarlem, North Holland, Netherlands', questionnaire_attribute: HOME_KEY, replaces: 'f1',
  });
  expect(saved).toHaveLength(0);
});

it('"my office is still in Haarlem" is not a home either', async () => {
  const { saved } = await offer('My office is still in Haarlem', { statement: 'Lives in Haarlem, North Holland, Netherlands', questionnaire_attribute: HOME_KEY });
  expect(saved).toHaveLength(0);
});

describe('a home in the reader\'s own words', () => {
  const own = 'I live in the Netherlands';

  it('is a home, asks to replace the one on file, and can be replaced', () => {
    expect(isHomeEntry({ statement: own, questionnaire_attribute: '' })).toBe(true);
    expect(withExactKey({ statement: own, questionnaire_attribute: '' }).questionnaire_attribute).toBe(HOME_KEY);
    expect(statesHome(own)).toBe(true);
    expect(withHomeVerb(own, [{ locality: 'the Netherlands' } as Place])).toBe(own);
    expect(currentHomeFact(PERSONA.facts, own)?.id).toBe('f1');
    expect(currentHomeFact([{ id: 'f2', statement: own }], 'Lives in Haarlem, Netherlands')?.id).toBe('f2');
    expect(sameHome('I live in Amsterdam, Netherlands', 'Lives in Amsterdam, Netherlands')).toBe(true);
  });

  it.each(['My parents live in Porto', 'I am visiting Porto in May', 'I lived in Porto as a child'])('%s is no home', (statement) => {
    expect(isHomeEntry({ statement, questionnaire_attribute: '' })).toBe(false);
    expect(statesHome(statement)).toBe(false);
  });
});
