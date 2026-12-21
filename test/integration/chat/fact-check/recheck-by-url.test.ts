// "Fact check again" sends the article URL the stored check was served with, so a server that has
// already deleted its copy (it keeps a check only until the phone has it) can still find the
// article. A server without that document rejects it (GRAPHQL_VALIDATION_FAILED); the client then
// uses today's recheck for the rest of the session.
import { requestFactCheck, requestFactCheckAgain } from '@/lib/fact-check/fact-check-graphql-client';
import { mockGql, mockGqlError, server } from '@/test/helpers';
import { resetChatModules } from '@/test/integration/chat/_helpers';
import { askedIds, checkRow, storedFor } from './kit';

const URL = 'https://example.com/story/a1';

function recordOps(): string[] {
  const ops: string[] = [];
  server.events.on('request:start', async ({ request }) => {
    const body = (await request.clone().json().catch(() => null)) as { operationName?: string } | null;
    if (body?.operationName && /FactCheck/.test(body.operationName)) ops.push(body.operationName);
  });
  return ops;
}

async function storeComplete(): Promise<void> {
  server.use(mockGql('GetFactCheckSourced', { factCheck: checkRow({ articleUrl: URL }) }));
  await requestFactCheck('a1', 'Title', undefined, true);
}

beforeEach(() => resetChatModules());
afterEach(() => resetChatModules());

it('sends the stored article URL and stores the new pending check', async () => {
  await storeComplete();
  const sent: unknown[] = [];
  server.use(
    mockGql('RecheckFactCheckSourced', (v) => {
      sent.push(v);
      return { recheckFactCheck: checkRow({ status: 'pending', articleUrl: URL }) };
    }),
  );
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('asked');
  expect(sent).toEqual([{ articleId: 'a1', articleUrl: URL, articleTitle: 'Title' }]);
  expect((await storedFor('a1'))[0]).toMatchObject({ status: 'pending' });
});

it('keeps the stored answer when the server says it was checked recently', async () => {
  await storeComplete();
  server.use(mockGql('RecheckFactCheckSourced', { recheckFactCheck: null }));
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('not-asked');
  expect((await storedFor('a1'))[0]).toMatchObject({ status: 'complete' });
  expect(await askedIds()).not.toContain('a1');
});

it('falls back once to today\'s recheck on a server without the document, then stays there', async () => {
  await storeComplete();
  const ops = recordOps();
  server.use(
    mockGqlError('RecheckFactCheckSourced', 'GRAPHQL_VALIDATION_FAILED', { httpStatus: 400 }),
    mockGql('RequestFactCheckAgainSourced', { requestFactCheck: checkRow({ status: 'pending' }) }),
  );
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('asked');
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('asked');
  expect(ops).toEqual(['RecheckFactCheckSourced', 'RequestFactCheckAgainSourced', 'RequestFactCheckAgainSourced']);
});

it('uses today\'s recheck when no URL is stored', async () => {
  const ops = recordOps();
  server.use(mockGql('RequestFactCheckAgainSourced', { requestFactCheck: checkRow({ status: 'pending' }) }));
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('asked');
  expect(ops).toEqual(['RequestFactCheckAgainSourced']);
});
