// searchNewsPage over the real Apollo client against MSW: the paged document, and the one-page
// answer a server without it gets.
import {
  __resetSearchPagingSupport,
  SEARCH_NEWS_MAX_RESULTS,
  searchNewsPage,
} from '@/lib/news-search/search-news-service';
import { mockGql, mockGqlError, server } from '@/test/helpers';

type Vars = Record<string, unknown>;

const hit = (id: string) => ({
  _id: id,
  title_en: `Story ${id}`,
  image_url: null,
  publication_name: null,
  country_code: null,
  pubDate: null,
  score: 1,
});

function serve(name: 'SearchNewsPage' | 'SearchNews', data: Vars): Vars[] {
  const seen: Vars[] = [];
  server.use(
    mockGql(name, (variables) => {
      seen.push(variables);
      return data;
    }),
  );
  return seen;
}

beforeEach(() => __resetSearchPagingSupport());

it('asks for a page and then for the one after its cursor', async () => {
  const seen = serve('SearchNewsPage', { searchNewsPage: { hits: [hit('a')], nextCursor: 'c1' } });

  const first = await searchNewsPage('  delta floods  ');
  await searchNewsPage('delta floods', 'c1');

  expect(first).toMatchObject({ ok: true, hits: [{ _id: 'a' }], nextCursor: 'c1' });
  expect(seen).toEqual([
    { query: 'delta floods', limit: SEARCH_NEWS_MAX_RESULTS, after: null },
    { query: 'delta floods', limit: SEARCH_NEWS_MAX_RESULTS, after: 'c1' },
  ]);
});

it('sends no more of a long query than a paging server accepts', async () => {
  const seen = serve('SearchNewsPage', { searchNewsPage: { hits: [], nextCursor: null } });

  await searchNewsPage('x'.repeat(300));

  expect(seen[0].query).toBe('x'.repeat(200));
});

it.each(['GRAPHQL_VALIDATION_FAILED', 'NOT_ALLOWED'])(
  'reads one page from searchNews after %s, and does not ask for pages again',
  async (code) => {
    let asked = 0;
    server.use(mockGqlError('SearchNewsPage', code, { message: 'unknown field' }));
    server.events.on('request:start', async ({ request }) => {
      const body = (await request.clone().json()) as { operationName?: string };
      if (body.operationName === 'SearchNewsPage') asked += 1;
    });
    serve('SearchNews', { searchNews: [hit('old')] });

    for (let i = 0; i < 2; i++) {
      expect(await searchNewsPage('delta floods')).toMatchObject({
        ok: true,
        hits: [{ _id: 'old' }],
        nextCursor: null,
      });
    }
    // A cursor left over from before the latch has no next page.
    expect(await searchNewsPage('delta floods', 'c1')).toEqual({ ok: true, hits: [], nextCursor: null });
    expect(asked).toBe(1);
    server.events.removeAllListeners('request:start');
  },
);

it('reports a failure without latching', async () => {
  server.use(mockGqlError('SearchNewsPage', 'INTERNAL_SERVER_ERROR', { message: 'down' }));
  expect(await searchNewsPage('delta floods')).toEqual({ ok: false, kind: 'unknown' });

  serve('SearchNewsPage', { searchNewsPage: { hits: [hit('a')], nextCursor: null } });
  expect(await searchNewsPage('delta floods')).toMatchObject({ ok: true, hits: [{ _id: 'a' }] });
});
