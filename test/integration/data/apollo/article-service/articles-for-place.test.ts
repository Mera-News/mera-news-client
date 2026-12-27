// One request per place page, holding the three place fields and the page; a failure names no place.
import { ArticleService } from '@/lib/article-service';
import { platform } from '@/lib/platform';
import logger from '@/lib/logger';
import { graphql, HttpResponse, mockGqlError, sentryCalls, server } from '@/test/helpers';
import { failOp, recordOps, resetServiceState, sentOf, spyLogger } from './kit';

const PLACE = { countryCode: 'NL', region: 'Zzregion', city: 'Zzshown', normalized: 'zztown' };
const REGION = { ...PLACE, city: '', normalized: '' };

const article = (id: string) => ({
    __typename: 'NewsArticle',
    _id: id,
    title: `Article ${id}`,
    title_en_internal_only: null,
    description: null,
    description_en_internal_only: null,
    pubDate: '2024-01-01T00:00:00.000Z',
    article_url: `https://example.com/${id}`,
    image_url: null,
    creator: null,
    source_uri: null,
    original_language_code: 'nl',
    geo_tags: [],
    publicationSource: null,
});

const answer = (ids: string[], levels: string[], op = 'GetArticlesForPlace') =>
    server.use(graphql.operation(({ operationName }) =>
        operationName === op
            ? HttpResponse.json({
                  data: {
                      articlesForPlace: {
                          __typename: 'ArticlesForPlaceResponse',
                          articles: ids.map(article),
                          levels,
                          pageInfo: { __typename: 'CursorPageInfo', endCursor: 'next', hasNextPage: true, pageSize: 20 },
                      },
                  },
              })
            : undefined,
    ));

beforeEach(() => resetServiceState());

it('sends the normalized town, the region and the country, and the page', async () => {
    spyLogger();
    const sent = recordOps();
    answer([], []);
    await ArticleService.getArticlesForPlace(PLACE);
    await ArticleService.getArticlesForPlace({ ...PLACE, region: null }, { first: 5, after: 'c1' });
    const ops = await sentOf(sent);
    expect(ops.map((o) => o.op)).toEqual(['GetArticlesForPlace', 'GetArticlesForPlace']);
    expect(ops[0].variables).toEqual({ countryCode: 'NL', region: 'Zzregion', city: 'zztown', first: 20 });
    expect(ops[1].variables).toEqual({ countryCode: 'NL', region: null, city: 'zztown', first: 5, after: 'c1' });
});

it('a server with no town news is no failed sync and no error report', async () => {
    const query = jest.spyOn(platform('apollo-client').apolloClient, 'query');
    answer([], []);
    await ArticleService.getArticlesForPlace(PLACE);
    expect(query.mock.calls[0][0].context).toEqual({ noSyncStatus: true, expectedErrorCodes: ['GRAPHQL_VALIDATION_FAILED'] });
    query.mockRestore();
});

it('pairs each article with its level, in order', async () => {
    answer(['a', 'b'], ['CITY', 'REGION']);
    const page = await ArticleService.getArticlesForPlace(PLACE);
    expect(page.articles.map((a) => [a._id, a.placeLevel])).toEqual([['a', 'CITY'], ['b', 'REGION']]);
    expect(page.pageInfo).toMatchObject({ endCursor: 'next', hasNextPage: true });
});

it('ends the pairing at an article without a level', async () => {
    answer(['a', 'b', 'c'], ['CITY']);
    const page = await ArticleService.getArticlesForPlace(PLACE);
    expect(page.articles.map((a) => a._id)).toEqual(['a']);
});

it('asks for a region without a town', async () => {
    const sent = recordOps();
    answer(['a'], ['REGION'], 'GetArticlesForRegion');
    const page = await ArticleService.getArticlesForPlace(REGION, { after: 'c1' });
    expect(page.articles.map((a) => [a._id, a.placeLevel])).toEqual([['a', 'REGION']]);
    const ops = await sentOf(sent);
    expect(ops.map((o) => [o.op, o.variables])).toEqual([['GetArticlesForRegion', { countryCode: 'NL', region: 'Zzregion', first: 20, after: 'c1' }]]);
});

it.each(['GRAPHQL_VALIDATION_FAILED', 'NOT_ALLOWED'])('a server that needs a town (%s) is asked for the one named like the region, for the session', async (code) => {
    const spies = spyLogger();
    answer(['a', 'b'], ['CITY', 'REGION']);
    server.use(mockGqlError('GetArticlesForRegion', code, { message: 'needs a city' }));
    const sent = recordOps();
    const page = await ArticleService.getArticlesForPlace(REGION);
    expect(page.articles.map((a) => a._id)).toEqual(['a', 'b']);
    await ArticleService.getArticlesForPlace(REGION);
    const ops = await sentOf(sent);
    expect(ops.map((o) => o.op)).toEqual(['GetArticlesForRegion', 'GetArticlesForPlace', 'GetArticlesForPlace']);
    expect(ops[1].variables).toEqual({ countryCode: 'NL', region: 'Zzregion', city: 'Zzregion', first: 20 });
    expect(JSON.stringify([...Object.values(spies)].map((s) => s.mock.calls).concat([sentryCalls as never]))).not.toMatch(/zzregion/i);
});

it('any other failure of a region is its own', async () => {
    spyLogger();
    answer(['a'], ['CITY']);
    server.use(mockGqlError('GetArticlesForRegion', 'INTERNAL_SERVER_ERROR', { message: 'boom' }));
    await expect(ArticleService.getArticlesForPlace(REGION)).rejects.toThrow('boom');
});

it('throws on a failure, and no breadcrumb, log or report holds the place', async () => {
    const spies = spyLogger();
    const more = (['warn', 'error', 'debug'] as const).map((m) => jest.spyOn(logger, m));
    const consoles = (['log', 'info', 'warn', 'error'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined));
    server.use(failOp('GetArticlesForPlace'));
    await expect(ArticleService.getArticlesForPlace(PLACE)).rejects.toThrow();
    expect(spies.crumb).toHaveBeenCalledWith(
        '[ArticleService] getArticlesForPlace failed',
        'article-service',
        { method: 'getArticlesForPlace' },
        'warning',
    );
    const said = JSON.stringify([...Object.values(spies), ...more, ...consoles].map((s) => s.mock.calls).concat([sentryCalls as never]));
    expect(said).not.toMatch(/zztown|zzshown|zzregion|"NL"/i);
    [...more, ...consoles].forEach((s) => s.mockRestore());
});
