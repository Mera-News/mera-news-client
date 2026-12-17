// A host whose chat goes to an AI service the person chose (a pod) sets `chatGoesToOwnAiService`.
// Chat's privacy answers then say where chat goes, never that it travels encrypted to a confidential
// model. Without the flag every answer is the one the app has always sent.
import { makeAgentDeps } from '@/lib/chat-tools/agent-device-port';
import { loadSkill } from '@/lib/mera-harness';
import { MERA_EXPLAINER_SECTIONS } from '@/lib/news-harness/prompts/mera-explainer-content';
import { testHost } from '@/test/helpers/platform-host';
import { resetChatModules } from '@/test/integration/chat/_helpers';

const TOPICS = ['privacy_what_leaves_device', 'encryption_and_inference', 'what_is_mera'];

async function explain(): Promise<Record<string, string>> {
  const out = (await makeAgentDeps('m', jest.fn()).tools.explainMera!({ topics: TOPICS })) as {
    sections: { topic: string; text: string }[];
  };
  return Object.fromEntries(out.sections.map((s) => [s.topic, s.text]));
}

const aboutMera = () => makeAgentDeps('m', jest.fn()).loadSkill('conversation/about-mera') ?? '';

beforeEach(() => resetChatModules());

describe('with the flag on', () => {
  beforeEach(() => {
    testHost.chatGoesToOwnAiService = true;
  });

  it('the privacy and inference answers name the AI service the person chose, and claim no encryption', async () => {
    const text = await explain();
    for (const topic of ['privacy_what_leaves_device', 'encryption_and_inference']) {
      expect(text[topic]).toMatch(/AI service you chose/);
      expect(text[topic]).not.toMatch(/confidential|encrypt|enclave|attestation|private cloud/i);
      expect(text[topic]).not.toMatch(/[—–]/);
    }
    expect(text.privacy_what_leaves_device).toMatch(/Mera keeps no copy of it/);
  });

  it('leaves every other section as it is', async () => {
    expect((await explain()).what_is_mera).toBe(MERA_EXPLAINER_SECTIONS.what_is_mera);
  });

  it('the about-Mera skill tells the model where chat goes, not that it goes out encrypted', () => {
    const body = aboutMera();
    expect(body).toMatch(/goes to the AI service they chose/);
    expect(body).not.toMatch(/goes out encrypted/);
  });

  it('every other skill is unchanged', () => {
    const deps = makeAgentDeps('m', jest.fn());
    expect(deps.loadSkill('facts/generic')).toBe(loadSkill('facts/generic'));
  });
});

describe('without the flag (the app)', () => {
  it('sends the app sections and skill byte for byte', async () => {
    const text = await explain();
    expect(text.privacy_what_leaves_device).toBe(MERA_EXPLAINER_SECTIONS.privacy_what_leaves_device);
    expect(text.encryption_and_inference).toBe(MERA_EXPLAINER_SECTIONS.encryption_and_inference);
    expect(aboutMera()).toBe(loadSkill('conversation/about-mera'));
    expect(aboutMera()).toMatch(/goes out encrypted for the AI to process/);
  });
});
