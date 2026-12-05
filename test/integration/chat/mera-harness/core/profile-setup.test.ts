// "Help me set up my persona": the router has a destination for it, and the
// subject the reply asks about comes from Known Facts, never the model's pick.

import { createAgentState, runAgentTurn, type AgentPersonaFact } from '@/lib/mera-harness/core/core';
import { nextProfileSubject } from '@/lib/mera-harness/core/profile-gap';
import { loadSkill, renderSkillIndex } from '@/lib/mera-harness/core/skill-loader';
import type { AgentDeps, AgentModelResult } from '@/lib/mera-harness/core/types';

const HOME: AgentPersonaFact = { id: 'f1', statement: 'Lives in Utrecht, Utrecht, Netherlands', attribute: 'location: neighborhood/area, city, and country (preserve specifics)' };
const WORK: AgentPersonaFact = { id: 'f2', statement: 'Works as a nurse', attribute: 'profession: job role and industry' };
const KIDS: AgentPersonaFact = { id: 'f3', statement: 'Has two children in primary school', attribute: 'children: age group, school, interests' };
const FROM: AgentPersonaFact = { id: 'f4', statement: 'From India', attribute: 'background: country of origin' };

describe('nextProfileSubject', () => {
  it('asks home, then work, then family, then origin, then an interest', () => {
    expect(nextProfileSubject([])).toBe('home');
    expect(nextProfileSubject([HOME])).toBe('work');
    expect(nextProfileSubject([HOME, WORK])).toBe('family');
    expect(nextProfileSubject([HOME, WORK, KIDS])).toBe('origin');
    expect(nextProfileSubject([HOME, WORK, KIDS, FROM])).toBe('interest');
  });

  it('never asks for a subject already on file, whatever the order of the facts', () => {
    expect(nextProfileSubject([WORK])).toBe('home');
    expect(nextProfileSubject([KIDS, FROM, WORK])).toBe('home');
  });

  it('reads a fact with no key by its statement', () => {
    expect(nextProfileSubject([{ id: 'a', statement: 'Lives in Haarlem' }])).toBe('work');
    expect(nextProfileSubject([{ id: 'a', statement: 'Lives in Haarlem' }, { id: 'b', statement: 'Works at a port' }])).toBe('family');
    // A relative's home is family, never the user's home.
    expect(nextProfileSubject([{ id: 'a', statement: 'Parents live in Pune' }])).toBe('home');
  });
});

describe('the profile setup skill', () => {
  it('is a router destination', () => {
    expect(loadSkill('conversation/profile-setup')).toContain('Ask them about');
    expect(renderSkillIndex()).toContain('conversation/profile-setup');
    expect(loadSkill('router')).toContain('`conversation/profile-setup`');
  });

  it('its leg carries the subject the loop computed', async () => {
    const seen: { role: string; content: string }[][] = [];
    const script: AgentModelResult[] = [
      { content: 'Happy to help.', toolCalls: [{ name: 'load_skill', argumentsRaw: JSON.stringify({ id: 'conversation/profile-setup' }) }] },
      { content: 'Glad to help. What do you do for work?', toolCalls: [] },
    ].map((r) => ({ finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...r }));
    let i = 0;
    const deps: AgentDeps = {
      callModel: async (req) => { seen.push(req.messages); return script[Math.min(i++, script.length - 1)]; },
      tools: {
        findSimilarFacts: async () => ({ candidates: [] }),
        lookupPlace: async () => ({ status: 'no_match', query: '' }),
        saveExtractedFacts: async () => ({ staged: true }),
        deleteUserFacts: async () => ({ deleted: [] }),
      },
      loadSkill,
      skillIds: () => ['conversation/profile-setup', 'conversation/question', 'facts/interest'],
    };
    const result = await runAgentTurn({
      state: createAgentState({ surface: 'CONFIG', facts: [HOME] }),
      userMessage: 'Help me set up my persona',
      deps,
    });
    expect(result.skillLoaded).toBe('conversation/profile-setup');
    expect(seen[1].some((m) => m.content === 'Ask them about: what they do for work.')).toBe(true);
    expect(seen[0].some((m) => m.content.startsWith('Ask them about'))).toBe(false);
    expect(result.reply).toBe('Glad to help. What do you do for work?');
  });
});
