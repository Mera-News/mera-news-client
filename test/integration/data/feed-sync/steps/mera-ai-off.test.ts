// Without Mera AI access the feed fetch asks for followed stories only, so every id hydrates through
// the story query and nothing waits to be scored. A host with no gate member is unaffected.
jest.mock('@/lib/logger', () => ({
  __esModule: true,
  default: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    captureException: jest.fn(),
    captureMessage: jest.fn(),
    addBreadcrumb: jest.fn(),
  },
}));

import { stepFetchTopicIds } from '@/lib/scheduler/feed-sync/feed-sync-steps';
import { testHost } from '@/test/helpers';
import {
  cleanupFeedSync,
  makeCtx,
  markPersonaMigrated,
  recordOps,
  resetFeedSyncMemory,
  seedInterest,
  seedLocation,
  seedTracked,
} from './support';

beforeEach(resetFeedSyncMemory);
afterEach(() => {
  delete testHost.meraAiAllowed;
  cleanupFeedSync();
});

describe('feed fetch without Mera AI access', () => {
  it('sends only followed topics, strict, with no headline scopes', async () => {
    await markPersonaMigrated();
    await seedInterest('I follow Formula 1 racing', ['formula 1', 'motogp']);
    await seedTracked('Gaza ceasefire talks');
    await seedLocation('NL', 0.9);
    testHost.meraAiAllowed = () => false;
    const sent = recordOps();

    const out = await stepFetchTopicIds('', makeCtx().ctx);

    const [persona] = await sent.named('GetArticleIdsForPersona');
    expect(persona.variables.query.topics.map((t: { text: string }) => t.text)).toEqual(['Gaza ceasefire talks']);
    expect(persona.variables.query.topics[0].strictMatch).toBe(true);
    expect(persona.variables.query.topHeadlines ?? null).toBeNull();
    expect(out.freeTopicTexts).toEqual(new Set(['gaza ceasefire talks']));
  });

  it('a followed text equal to a kept fact topic still hydrates as a followed story', async () => {
    await markPersonaMigrated();
    await seedInterest('I follow Formula 1 racing', ['formula 1']);
    await seedTracked('Formula 1');
    testHost.meraAiAllowed = () => false;

    const out = await stepFetchTopicIds('', makeCtx().ctx);

    expect(out.freeTopicTexts).toEqual(new Set(['formula 1']));
  });

  it('follows nothing: no request at all, an empty result and no error', async () => {
    await markPersonaMigrated();
    await seedInterest('I follow Formula 1 racing', ['formula 1']);
    testHost.meraAiAllowed = () => false;
    const sent = recordOps();

    const out = await stepFetchTopicIds('', makeCtx().ctx);

    expect(out.serverArticleIds).toEqual([]);
    expect(await sent.all()).toEqual([]);
  });

  it('a host with no gate member sends everything, as before', async () => {
    await markPersonaMigrated();
    await seedInterest('I follow Formula 1 racing', ['formula 1']);
    await seedTracked('Gaza ceasefire talks');
    const sent = recordOps();

    await stepFetchTopicIds('', makeCtx().ctx);

    const [persona] = await sent.named('GetArticleIdsForPersona');
    expect(persona.variables.query.topics).toHaveLength(2);
    expect(persona.variables.query.topHeadlines).toBeDefined();
  });
});
