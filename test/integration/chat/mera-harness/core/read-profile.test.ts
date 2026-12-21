// read_profile: one read-only chat tool with no argument (arguments sit outside the encrypted
// body), returning the reader's home, saved facts, followed stories and languages. The answer
// goes back to the model as a tool result, inside the encrypted body.
import { makeAgentToolPort } from '@/lib/chat-tools/agent-device-port';
import { trackStory } from '@/lib/database/services/tracked-story-service';
import { upsertLocation } from '@/lib/database/services/location-service';
import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import { toolsForLeg } from '@/lib/mera-harness/core/tool-contracts';
import type { AgentDeps, AgentModelRequest, AgentModelResult } from '@/lib/mera-harness/core/types';
import { resetChatModules, seedFacts } from '@/test/integration/chat/_helpers';

jest.setTimeout(30_000);

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown = {}) => ({ name, argumentsRaw: JSON.stringify(args) });
type ToolDef = { function: { name: string; parameters: { properties: Record<string, unknown> } } };

beforeEach(() => resetChatModules());

describe('the read_profile contract', () => {
  it('is declared on a fact leg with no argument at all, and only when the device offers it', () => {
    const on = toolsForLeg({ skillLoaded: 'facts/interest', readProfile: true }) as unknown as ToolDef[];
    const tool = on.find((t) => t.function.name === 'read_profile');
    expect(tool?.function.parameters.properties).toEqual({});
    const off = toolsForLeg({ skillLoaded: 'facts/interest' }) as unknown as ToolDef[];
    expect(off.map((t) => t.function.name)).not.toContain('read_profile');
  });

  it('never reaches the route leg', () => {
    const route = toolsForLeg({ skillLoaded: null, readProfile: true }) as unknown as ToolDef[];
    expect(route.map((t) => t.function.name)).toEqual(['load_skill']);
  });
});

describe('the loop', () => {
  it('runs another leg with the profile in the tool result, and sends nothing in the call', async () => {
    const requests: AgentModelRequest[] = [];
    const script = [
      res({ content: 'Weather.', toolCalls: [tc('load_skill', { id: 'facts/interest' })] }),
      res({ toolCalls: [tc('read_profile', {})] }),
      res({ toolCalls: [tc('saveExtractedFacts', { extracted_user_information: [{ statement: 'Wants weather news for Ghent' }] })] }),
    ];
    const readProfile = jest.fn(async () => ({ home: ['Lives in Ghent'], facts: ['Lives in Ghent'], followedStories: [], languages: ['English'] }));
    const deps: AgentDeps = {
      callModel: async (req) => {
        requests.push(req);
        return script[Math.min(requests.length - 1, script.length - 1)];
      },
      tools: {
        findSimilarFacts: async () => ({ candidates: [] }),
        lookupPlace: async () => ({ status: 'no_match', query: '' }) as never,
        deleteUserFacts: async () => ({}),
        saveExtractedFacts: async (a) => ({ staged: true, factsSaved: 0, groupResolutions: {}, pendingFacts: a.extracted_user_information }),
        readProfile,
      },
      loadSkill: (id) => (id === 'facts/interest' ? 'INTEREST BODY' : null),
      skillIds: () => ['facts/interest'],
      now: () => 0,
    };
    const persona: AgentPersona = { surface: 'CONFIG', languageName: 'English', facts: [] };
    await runAgentTurn({ state: createAgentState(persona), userMessage: 'Show me the weather', deps });

    expect(readProfile).toHaveBeenCalledTimes(1);
    expect(requests.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(requests[2].messages)).toContain('Lives in Ghent');
  });
});

describe('the device port', () => {
  it('reads home, facts, followed stories and languages from the device', async () => {
    await seedFacts(['Lives in Sint-Amandsberg, Ghent', 'Plays chess']);
    await upsertLocation({ countryCode: 'BE', city: null, region: null, role: 'place', provenance: 'user', weight: 0.5 } as never);
    await trackStory({ articleId: '', title: '', originSurface: 'follow_story', llmHeadline: 'Tour de France', labelLanguage: 'en' });

    const out = await makeAgentToolPort('').readProfile!();

    expect(out.home).toEqual(['Lives in Sint-Amandsberg, Ghent', 'Belgium']);
    expect(out.facts.sort()).toEqual(['Lives in Sint-Amandsberg, Ghent', 'Plays chess']);
    expect(out.followedStories).toEqual(['Tour de France']);
    expect(out.languages).toContain('English');
  });

  it('caps each list, so a long profile cannot outgrow the prompt budget', async () => {
    await seedFacts(Array.from({ length: 50 }, (_, i) => `Follows news about subject number ${i} ${'x'.repeat(150)}`));
    const out = await makeAgentToolPort('').readProfile!();
    expect(out.facts).toHaveLength(40);
    expect(Math.max(...out.facts.map((f) => f.length))).toBeLessThanOrEqual(120);
  });
});
