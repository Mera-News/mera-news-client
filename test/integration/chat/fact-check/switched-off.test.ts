// While the reader has switched Mera AI off no fact check starts and none is repeated, whoever asks. A
// check already running is still read through the read-only operation, and stored results stay. A host
// that only says there is no access (no plan) asks as before: fact checks need no plan.
import { upsertFactCheck } from '@/lib/database/services/fact-check-record-service';
import {
  reconcileAskedFactChecks,
  requestFactCheck,
  requestFactCheckAgain,
  stopAskedFactCheckPollerForTest,
} from '@/lib/fact-check/fact-check-graphql-client';
import { recordFactCheckAsked } from '@/lib/fact-check/fact-check-settled';
import { requestArticleFactCheck } from '@/lib/fact-check/request-article-fact-check';
import { mockGql, server, testHost } from '@/test/helpers';
import { resetChatModules } from '@/test/integration/chat/_helpers';
import { ASK_OP, askedIds, checkRow, fullArticle, opsOf, pendingRow, retainedAs, serveChecks, storedFor, until } from './kit';

let off = true;
beforeEach(() => {
  resetChatModules();
  off = true;
  testHost.meraAiSwitchedOff = () => off;
});
afterEach(() => {
  delete testHost.meraAiSwitchedOff;
  delete testHost.meraAiAllowed;
  stopAskedFactCheckPollerForTest();
});

const tick = () => requestArticleFactCheck({ articleId: 'a1', title: 'Title', article: fullArticle('a1') });
const waiting = async () => {
  await upsertFactCheck({ articleId: 'a1', factCheckId: 'x', status: 'pending', payload: null });
  await recordFactCheckAsked({ articleId: 'a1', suggestionId: null, title: 'Title' });
};

it('the tick and the panel poll ask nothing, and leave no trace', async () => {
  const wire = serveChecks({ ask: () => pendingRow() });

  expect(tick()).toBe(false);
  expect(await requestFactCheck('a1')).toEqual({ terminal: false, row: null });

  expect(wire).toEqual([]);
  expect(await askedIds()).toEqual([]);
  expect(await storedFor('a1')).toEqual([]);
  expect(await retainedAs('a1')).toBeNull();
});

it('"Fact check again" asks nothing, and the result on file stays', async () => {
  const sent: string[] = [];
  server.use(
    mockGql('RecheckFactCheckSourced', () => (sent.push('by url'), { recheckFactCheck: pendingRow() })),
    mockGql('RequestFactCheckAgainSourced', () => (sent.push('by id'), { requestFactCheck: pendingRow() })),
  );
  const row = checkRow({ articleUrl: 'https://example.com/a1' });
  await upsertFactCheck({ articleId: 'a1', factCheckId: 'x', status: 'complete', payload: row });

  expect(await requestFactCheckAgain('a1', 'Title')).toBe('not-asked');

  expect(sent).toEqual([]);
  expect((await storedFor('a1'))[0]).toMatchObject({ status: 'complete', payload: { articleUrl: 'https://example.com/a1' } });
  expect(await askedIds()).toEqual([]);
});

it('a check the server lost is not asked for again until Mera AI is on', async () => {
  const wire = serveChecks({ reread: () => null, ask: () => pendingRow() });
  await waiting();

  expect(await reconcileAskedFactChecks()).toBe(1);
  expect(opsOf(wire, ASK_OP)).toEqual([]);

  off = false;
  expect(await reconcileAskedFactChecks()).toBe(1);
  expect(opsOf(wire, ASK_OP)).toEqual(['a1']);
});

it('a check that was already running still gets its answer', async () => {
  const wire = serveChecks({ reread: () => checkRow() });
  await waiting();

  expect(await reconcileAskedFactChecks()).toBe(0);

  expect(opsOf(wire, ASK_OP)).toEqual([]);
  expect((await storedFor('a1')).map((r) => r.status)).toEqual(['complete']);
});

it.each(['says it is on', 'has no such member'])('no plan, and a host that %s: the tick asks as before', async (host) => {
  if (host === 'says it is on') off = false;
  else delete testHost.meraAiSwitchedOff;
  testHost.meraAiAllowed = () => false;
  const wire = serveChecks({ ask: () => pendingRow() });

  expect(tick()).toBe(true);

  await until(() => opsOf(wire, ASK_OP).length === 1);
  await until(async () => (await storedFor('a1')).length === 1);
});
