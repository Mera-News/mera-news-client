// The chats outside the agent loop ask for a whole reply on RedPill while the phone has no native secp256k1.
import { TutorialHelpAgent } from '@/lib/llm/agents/TutorialHelpAgent';
import { applyRoutingTable } from '@/lib/llm/router';
import { FIXTURE_ACCOUNT } from '@/test/helpers';
import { resetChatModules } from '@/test/integration/chat/_helpers';
import { serveRedPill } from '@/test/integration/chat/transport/transport-kit';
import { articleAgent, assistantTexts, attachCloud, settle, turnDone } from './kit';

jest.setTimeout(60_000);

beforeEach(async () => {
  resetChatModules();
  applyRoutingTable({ version: 9, lanes: { 'chat-single': { state: 'ok', profiles: ['redpill/gemma-4-31b'] } } });
});
afterEach(settle);

it.each([
  ['article chat', () => articleAgent()],
  ['tutorial help', () => new TutorialHelpAgent(FIXTURE_ACCOUNT.userId, 'tutorials/a/b')],
])('%s on RedPill without a native secp256k1 answers whole', async (_name, agent) => {
  const calls = serveRedPill(() => 'Because you follow the housing market in your city.');
  const { engine } = await attachCloud(agent());
  engine.send('Why was this shown to me?');
  await turnDone();
  expect(calls.map((c) => c.body.stream)).toEqual([false]);
  expect(assistantTexts().at(-1)?.[1]).toBe('Because you follow the housing market in your city.');
});
