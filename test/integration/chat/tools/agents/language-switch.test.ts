// An agent built before the reader switches language answers in the new language: each reads the
// app language when it builds a prompt, never when it is constructed. And the one label an agent
// stages as UI text, the whole-article fact-check pill, is a key the card resolves when it renders.
import { ArticleFeedbackAgent } from '@/lib/llm/agents/ArticleFeedbackAgent';
import { FollowStoryAgent } from '@/lib/llm/agents/FollowStoryAgent';
import { PersonaUpdateAgent } from '@/lib/llm/agents/PersonaUpdateAgent';
import { TutorialHelpAgent } from '@/lib/llm/agents/TutorialHelpAgent';
import { useFloatingChatStore } from '@/lib/stores/floating-chat-store';
import { testHost } from '@/test/helpers/platform-host';
import { resetAgentWorld, setLanguage } from './agents-kit';

jest.setTimeout(30_000);

beforeEach(async () => {
  await resetAgentWorld();
});

describe('agents read the language at each prompt', () => {
  const agents: [string, () => { buildSystemPrompt(needsToolFormat: boolean): Promise<string> }][] = [
    ['ArticleFeedbackAgent', () => new ArticleFeedbackAgent('u1', { articleId: 'art-1' })],
    ['FollowStoryAgent', () => new FollowStoryAgent('u1')],
    ['PersonaUpdateAgent', () => new PersonaUpdateAgent('u1', 'CONFIG' as never)],
    ['TutorialHelpAgent', () => new TutorialHelpAgent('u1', null)],
  ];

  it.each(agents)('%s: built in English, prompted after a switch to French and back', async (_name, make) => {
    setLanguage('en');
    const agent = make();
    expect(await agent.buildSystemPrompt(false)).not.toContain('French');

    setLanguage('fr');
    expect(await agent.buildSystemPrompt(false)).toContain('French');

    setLanguage('en');
    expect(await agent.buildSystemPrompt(false)).not.toContain('French');
  });
});

describe('the whole-article fact-check pill', () => {
  it('is staged as its i18n key, so a card kept across a language switch resolves it afresh', async () => {
    // With copy loaded, a pill resolved at stage time would carry this English text.
    testHost.i18n.addResourceBundle('en', 'translation', { factCheck: { optionWholeArticle: 'The whole article' } }, true, true);
    useFloatingChatStore.setState({ context: { kind: 'article-suggestion', articleId: 'art-1', articleTitle: 'T' } as never });
    const result = await new ArticleFeedbackAgent('u1', { articleId: 'art-1' }).executeTool('proposeFactCheck', {
      options: [{ label: 'A claim', claim: 'a claim to check' }],
    });

    const options = (result.result as { options: { label: string; mode?: string }[] }).options;
    expect(options.at(-1)).toMatchObject({ mode: 'article', label: 'factCheck.optionWholeArticle' });
  });
});
