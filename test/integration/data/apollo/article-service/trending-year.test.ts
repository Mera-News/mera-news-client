// "Trending this year": asked at most once a day and kept on the phone; a server without the field,
// or a failed ask, means no list. Real Apollo client against MSW, the in-memory database.
import { trendingThisYear } from '@/lib/onboarding-data/trending-year';
import { graphql, HttpResponse, mockGqlError, server } from '@/test/helpers';
import { recordOps, resetServiceState, sentOf } from './kit';

const DAY = 24 * 60 * 60 * 1000;
const STORY = { name: 'Oorlog in Oekraïne', searchText: 'Russia Ukraine war' };
const answer = (stories: (typeof STORY)[]) =>
    server.use(graphql.query('TrendingThisYear', () => HttpResponse.json({ data: { trendingThisYear: stories } })));

let now: jest.SpyInstance;
const at = (ms: number) => now.mockReturnValue(1_800_000_000_000 + ms);
beforeEach(() => {
    resetServiceState();
    now = jest.spyOn(Date, 'now');
    at(0);
});
afterEach(() => now.mockRestore());

it('asks with the alpha-3 country and the server locale, then answers from the phone for a day', async () => {
    const sent = await recordOps();
    answer([STORY]);
    expect(await trendingThisYear('NL', 'pt')).toEqual([STORY]);
    answer([]);
    at(DAY - 1);
    expect(await trendingThisYear('NL', 'pt')).toEqual([STORY]);
    expect((await sentOf(sent)).map((s) => [s.op, s.variables])).toEqual([
        ['TrendingThisYear', { countryCode: 'NLD', language: 'pt-BR' }],
    ]);
    at(DAY);
    expect(await trendingThisYear('NL', 'pt')).toEqual([]);
});

it('another country or language asks again', async () => {
    const sent = await recordOps();
    answer([STORY]);
    await trendingThisYear('NL', 'en');
    await trendingThisYear('IN', 'en');
    await trendingThisYear('IN', 'nl');
    expect(await sentOf(sent)).toHaveLength(3);
});

it.each(['GRAPHQL_VALIDATION_FAILED', 'NOT_ALLOWED', 'INTERNAL_SERVER_ERROR'])(
    'a refusal (%s) gives no list and is not asked again that day',
    async (code) => {
        const sent = await recordOps();
        server.use(mockGqlError('TrendingThisYear', code));
        expect(await trendingThisYear('NL', 'en')).toEqual([]);
        expect(await trendingThisYear('NL', 'en')).toEqual([]);
        expect(await sentOf(sent)).toHaveLength(1);
    },
);
