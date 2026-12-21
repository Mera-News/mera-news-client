// A bundle ahead of its server. The client sends the sourced documents first (claim `sources`,
// citation `publisherUri`); a server deployed before them rejects the whole document
// (GRAPHQL_VALIDATION_FAILED), and the client falls back to today's documents once and stays on
// them for the session. A server older still also lacks `recheckAvailableAt`: the client then reads
// with the legacy documents and offers no recheck call.
import {
  reconcileAskedFactChecks,
  requestFactCheck,
  requestFactCheckAgain,
} from '@/lib/fact-check/fact-check-graphql-client';
import { recordFactCheckAsked } from '@/lib/fact-check/fact-check-settled';
import { mockGql, mockGqlError, server } from '@/test/helpers';
import { resetChatModules } from '@/test/integration/chat/_helpers';
import { checkRow, storedFor } from './kit';

const invalid = (op: string) => mockGqlError(op, 'GRAPHQL_VALIDATION_FAILED', { httpStatus: 400 });

function recordOps(): string[] {
  const ops: string[] = [];
  server.events.on('request:start', async ({ request }) => {
    const body = (await request.clone().json().catch(() => null)) as { operationName?: string } | null;
    if (body?.operationName) ops.push(body.operationName);
  });
  return ops;
}

const factCheckOps = (ops: string[]) =>
  ops.filter((o) => /^(GetFactCheck|GetCachedFactCheck|RequestFactCheckAgain)/.test(o));

beforeEach(async () => {
  resetChatModules();
});
afterEach(() => resetChatModules());

it('keeps claim sources and publisher links from a server that has them', async () => {
  const ops = recordOps();
  server.use(
    mockGql('GetFactCheckSourced', {
      factCheck: checkRow({
        citations: [{ uri: 'https://vertexaisearch.cloud.google.com/r/1', title: 'bbc.com', publisherUri: 'https://www.bbc.com/a' }],
        claims: [{ claim: 'A', assessment: 'supported', sources: [0] }],
      }),
    }),
  );
  await requestFactCheck('a1', 'Title', undefined, true);
  const [stored] = await storedFor('a1');
  expect(stored.payload).toMatchObject({
    citations: [{ publisherUri: 'https://www.bbc.com/a' }],
    claims: [{ sources: [0] }],
  });
  expect(factCheckOps(ops)).toEqual(['GetFactCheckSourced']);
});

it('falls back once to today\'s documents when the server lacks claim sources, then stays there', async () => {
  const ops = recordOps();
  const recheckAsked: unknown[] = [];
  server.use(
    invalid('GetFactCheckSourced'),
    invalid('GetCachedFactCheckSourced'),
    invalid('RequestFactCheckAgainSourced'),
    mockGql('GetFactCheck', { factCheck: checkRow() }),
    mockGql('GetCachedFactCheck', { cachedFactCheck: checkRow() }),
    mockGql('RequestFactCheckAgain', (v) => {
      recheckAsked.push(v);
      return { requestFactCheck: checkRow({ status: 'pending' }) };
    }),
  );

  expect((await requestFactCheck('a1', 'Title', undefined, true)).terminal).toBe(true);
  expect((await storedFor('a1'))[0]).toMatchObject({ status: 'complete' });
  await requestFactCheck('a2', 'Title', undefined, true);
  await recordFactCheckAsked({ articleId: 'a3', suggestionId: null, title: 'Title' });
  await reconcileAskedFactChecks();
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('asked');

  // One rejected sourced document latches the session: nothing sourced is sent again.
  expect(factCheckOps(ops)).toEqual([
    'GetFactCheckSourced',
    'GetFactCheck',
    'GetFactCheck',
    'GetCachedFactCheck',
    'RequestFactCheckAgain',
  ]);
  expect(recheckAsked).toEqual([{ articleId: 'a1' }]);
});

it('a recheck that meets the old server first falls back and latches the reads too', async () => {
  const ops = recordOps();
  server.use(
    invalid('RequestFactCheckAgainSourced'),
    invalid('GetFactCheckSourced'),
    mockGql('RequestFactCheckAgain', { requestFactCheck: checkRow({ status: 'pending' }) }),
    mockGql('GetFactCheck', { factCheck: checkRow() }),
  );
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('asked');
  await requestFactCheck('a2', 'Title', undefined, true);
  expect(factCheckOps(ops)).toEqual(['RequestFactCheckAgainSourced', 'RequestFactCheckAgain', 'GetFactCheck']);
});

it('reads through the legacy document when the server also lacks recheckAvailableAt, and asks no recheck', async () => {
  const ops = recordOps();
  server.use(
    invalid('GetFactCheckSourced'),
    invalid('GetFactCheck'),
    mockGql('GetFactCheckLegacy', { factCheck: checkRow() }),
  );

  const first = await requestFactCheck('a1', 'Title', undefined, true);
  expect(first.terminal).toBe(true);
  expect((await storedFor('a1'))[0]).toMatchObject({ status: 'complete' });

  await requestFactCheck('a2', 'Title', undefined, true);
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('not-asked');

  expect(factCheckOps(ops)).toEqual(['GetFactCheckSourced', 'GetFactCheck', 'GetFactCheckLegacy', 'GetFactCheckLegacy']);
});

it('asks for a recheck on a server that has the option', async () => {
  const asked: unknown[] = [];
  server.use(
    mockGql('RequestFactCheckAgainSourced', (v) => {
      asked.push(v);
      return { requestFactCheck: checkRow({ status: 'pending' }) };
    }),
  );
  expect(await requestFactCheckAgain('a1', 'Title')).toBe('asked');
  expect(asked).toEqual([{ articleId: 'a1' }]);
  expect((await storedFor('a1'))[0]).toMatchObject({ status: 'pending' });
});
