// Fast or Thinking: the reader's choice turns thinking on for every skill leg of a chat turn,
// never for the route leg, and is kept on the device.
import { getSetting } from '@/lib/database/services/setting-service';
import { createAgentState, runAgentTurn, type AgentPersona } from '@/lib/mera-harness/core/core';
import type { AgentDeps, AgentModelRequest, AgentModelResult } from '@/lib/mera-harness/core/types';
import { useChatModeStore } from '@/lib/stores/chat-mode-store';
import { resetChatModules } from '@/test/integration/chat/_helpers';

jest.setTimeout(30_000);

function res(over: Partial<AgentModelResult> = {}): AgentModelResult {
  return { content: '', toolCalls: [], finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...over };
}
const tc = (name: string, args: unknown = {}) => ({ name, argumentsRaw: JSON.stringify(args) });

beforeEach(() => resetChatModules());

async function legs(thinking: boolean | undefined): Promise<AgentModelRequest[]> {
  const requests: AgentModelRequest[] = [];
  const script = [res({ content: 'Sure.', toolCalls: [tc('load_skill', { id: 'conversation/question' })] }), res({ content: 'Chess is a board game.' })];
  const deps: AgentDeps = {
    callModel: async (req) => {
      requests.push(req);
      return script[Math.min(requests.length - 1, script.length - 1)];
    },
    tools: {
      findSimilarFacts: async () => ({ candidates: [] }),
      lookupPlace: async () => ({ status: 'no_match', query: '' }) as never,
      deleteUserFacts: async () => ({}),
      saveExtractedFacts: async () => ({ staged: true, factsSaved: 0, groupResolutions: {} }) as never,
    },
    loadSkill: (id) => (id === 'conversation/question' ? 'QUESTION BODY' : null),
    skillIds: () => ['conversation/question'],
    now: () => 0,
  };
  const persona: AgentPersona = { surface: 'CONFIG', languageName: 'English', facts: [] };
  await runAgentTurn({ state: createAgentState(persona), userMessage: 'What is chess?', deps, thinking });
  return requests;
}

describe('Thinking', () => {
  it('turns thinking on for the skill legs and leaves the route leg off', async () => {
    const requests = await legs(true);
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(requests[0].enableThinking).toBe(false);
    expect(requests.slice(1).every((r) => r.enableThinking === true)).toBe(true);
  });

  it('Fast keeps a skill without thinking off', async () => {
    const requests = await legs(undefined);
    expect(requests.every((r) => r.enableThinking === false)).toBe(true);
  });

  it('is Fast by default and kept on the device', async () => {
    await useChatModeStore.getState().hydrate();
    expect(useChatModeStore.getState().thinking).toBe(false);
    useChatModeStore.getState().setThinking(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(await getSetting('chat_thinking')).toBe('1');
    useChatModeStore.setState({ thinking: false });
    await useChatModeStore.getState().hydrate();
    expect(useChatModeStore.getState().thinking).toBe(true);
  });
});

describe('whether Thinking can change a turn', () => {
  const { applyRoutingTable, __resetRouterForTests } = require('@/lib/llm/router') as typeof import('@/lib/llm/router');
  afterEach(() => __resetRouterForTests());

  it('is false while chat runs first on a harness that cannot think, and true once it runs on one that can', async () => {
    const { chatCanThink } = require('@/lib/llm/chat-cloud') as typeof import('@/lib/llm/chat-cloud');
    expect(chatCanThink()).toBe(false); // the default head, Qwen3.6, never thinks
    applyRoutingTable({ version: 99, lanes: { 'chat-tools': { state: 'ok', profiles: ['redpill/qwen3.8-27b'] } } });
    expect(chatCanThink()).toBe(true);
    const { setProcessingMode } = require('@/test/integration/chat/_helpers') as typeof import('@/test/integration/chat/_helpers');
    await setProcessingMode('on-device');
    expect(chatCanThink()).toBe(false);
  });
});
