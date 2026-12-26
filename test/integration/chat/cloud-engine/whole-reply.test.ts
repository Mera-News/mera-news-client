// Which chats ask for a whole reply on RedPill: article chat does, the tutorial help chat streams.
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
  ['article chat', () => articleAgent(), false],
  ['tutorial help', () => new TutorialHelpAgent(FIXTURE_ACCOUNT.userId, 'tutorials/a/b'), true],
])('%s on RedPill without a native secp256k1: stream %s', async (_name, agent, streams) => {
  const calls = serveRedPill(() => 'Because you follow the housing market in your city.');
  const { engine } = await attachCloud(agent());
  engine.send('Why was this shown to me?');
  await turnDone();
  expect(calls.map((c) => c.body.stream)).toEqual([streams]);
  expect(assistantTexts().at(-1)?.[1]).toBe('Because you follow the housing market in your city.');
});
