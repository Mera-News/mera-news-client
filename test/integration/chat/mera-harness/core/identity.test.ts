// The one identity every chat surface takes: it states web search only where the tool is offered,
// keeps the page rule off the route leg, and says what each surface really does.
import { IDENTITY_LINE, WHY_NO_PAGES, meraIdentity, meraRouteIdentity } from '@/lib/mera-harness/core/identity';
import { buildRouterPrompt } from '@/lib/mera-harness/core/router-prompt';
import { buildArticleFeedbackSystemPrompt } from '@/lib/news-harness/article-feedback/agent-core';
import { buildFollowStorySystemPrompt } from '@/lib/news-harness/follow-story';
import { countTokens } from '@/lib/news-harness/on-device/shared';
import { buildTutorialHelpPrompt } from '@/lib/news-harness/tutorial-help';

const CAN_SEARCH = 'You can make a web search request';
const NO_PAGES = 'You do not open a page or read an article.';
const TOGGLE = 'Web search in chat';

it('with search offered it can search, cannot open a page, offers a search and keeps the reason', () => {
  const text = meraIdentity({ abilities: ['follow'], webSearch: true });
  for (const line of [CAN_SEARCH, NO_PAGES, 'offer to search for it instead', WHY_NO_PAGES]) expect(text).toContain(line);
  expect(text).not.toContain(TOGGLE);
});

it('with search off it claims no search and names the toggle', () => {
  const text = meraIdentity({ abilities: ['follow'], webSearch: false });
  expect(text).not.toContain(CAN_SEARCH);
  expect(text).not.toContain('offer to search');
  for (const line of [NO_PAGES, TOGGLE, 'Mera Protocol settings', WHY_NO_PAGES]) expect(text).toContain(line);
});

it('the route leg says who it is and leaves the page rule to the skill legs', () => {
  const text = meraRouteIdentity({ abilities: ['follow'], webSearch: true });
  expect(text).toContain(CAN_SEARCH);
  expect(text).not.toContain('open a page');
  expect(meraRouteIdentity({ abilities: ['follow'], webSearch: false })).not.toContain('search');
});

it('the router states search only when the flag says it is offered', () => {
  expect(buildRouterPrompt({ surface: 'CONFIG', webSearch: true })).toContain(CAN_SEARCH);
  const off = buildRouterPrompt({ surface: 'CONFIG', webSearch: false });
  expect(off).not.toContain(CAN_SEARCH);
  expect(off).not.toContain('updating the user');
  expect(off).not.toContain('Redirect anything else');
});

it('each cloud surface opens on the shared identity and lists only what it does', () => {
  const article = buildArticleFeedbackSystemPrompt({ needsToolFormat: false, webSearch: true, factCheck: true });
  const follow = buildFollowStorySystemPrompt({ needsToolFormat: false, webSearch: false });
  const tutorial = buildTutorialHelpPrompt({ webSearch: false });
  for (const prompt of [article, follow, tutorial]) expect(prompt.startsWith('## Who you are\nYou are Mera, a news assistant.')).toBe(true);
  expect(article).toContain('get more context on this news article');
  expect(article).toContain(CAN_SEARCH);
  expect(follow).toContain('- follow news stories');
  expect(follow).not.toContain('manage their profile');
  expect(tutorial).not.toContain('follow news stories');
  expect(tutorial).toContain(TOGGLE);
});

it('the on-device line stays short and promises no search', () => {
  expect(countTokens(IDENTITY_LINE)).toBeLessThan(50);
  expect(IDENTITY_LINE).not.toContain('search');
  expect(IDENTITY_LINE).toContain('You open no pages.');
});

describe('the persona loop tells a skill leg about pages only where it can act on it', () => {
  const { createAgentState, runAgentTurn } = jest.requireActual('@/lib/mera-harness/core/core') as typeof import('@/lib/mera-harness/core/core');
  const bodies: Record<string, string> = { 'facts/residence': 'RES', 'conversation/question': 'Q', 'conversation/about-mera': 'ABOUT' };
  async function skillLegPrompt(skill: string, message: string): Promise<string> {
    const prompts: string[] = [];
    const script = [
      { content: 'One moment.', toolCalls: [{ name: 'load_skill', argumentsRaw: JSON.stringify({ id: skill }) }] },
      { content: 'Done.', toolCalls: [] },
    ];
    let i = 0;
    await runAgentTurn({
      state: createAgentState({ surface: 'CONFIG', facts: [] }),
      userMessage: message,
      deps: {
        callModel: async (req) => {
          prompts.push(req.systemPrompt);
          return { finishReason: 'stop', truncated: false, usage: null, modelSent: 'fake', latencyMs: 1, error: null, ...script[Math.min(i++, 1)] };
        },
        tools: {
          findSimilarFacts: async () => ({ candidates: [] }),
          lookupPlace: async () => ({ status: 'no_match', query: '' }),
          saveExtractedFacts: async () => ({ staged: true }),
          deleteUserFacts: async () => ({ deleted: [] }),
          webSearch: async () => ({ results: [] }),
        },
        loadSkill: (id) => bodies[id] ?? null,
        skillIds: () => Object.keys(bodies),
      },
    });
    return prompts[1];
  }

  it('a fact leg hears nothing about pages, links or search', async () => {
    const p = await skillLegPrompt('facts/residence', 'I live in Utrecht');
    for (const line of [NO_PAGES, WHY_NO_PAGES, CAN_SEARCH, 'shares a link']) expect(p).not.toContain(line);
  });

  it('a question leg keeps search and the page rule, and the link rule only beside a link', async () => {
    const plain = await skillLegPrompt('conversation/question', 'Who is behind a publication?');
    for (const line of [CAN_SEARCH, NO_PAGES]) expect(plain).toContain(line);
    for (const line of [WHY_NO_PAGES, 'shares a link']) expect(plain).not.toContain(line);
    const link = await skillLegPrompt('conversation/question', 'Can you open this link https://example.com/article');
    for (const line of [CAN_SEARCH, NO_PAGES, WHY_NO_PAGES, 'shares a link']) expect(link).toContain(line);
  });

  it('an about-mera leg keeps all of it', async () => {
    const p = await skillLegPrompt('conversation/about-mera', 'How does Mera work?');
    for (const line of [NO_PAGES, WHY_NO_PAGES]) expect(p).toContain(line);
  });
});
