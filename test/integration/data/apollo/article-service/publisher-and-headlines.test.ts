// The two reads that fall back for a server older than the app: a publisher's articles (`order`)
// and a country's top headlines (Explore's `windowHours`), plus the headlines read's error policy.
// Real Apollo client against MSW. The fallback flags are session memory, reset in beforeEach.
import ArticleService, { __resetWorldTopicsSupport } from '@/lib/article-service';
import {
    advanceUntilDone,
    graphql,
    HttpResponse,
    mockGql,
    mockGqlError,
    server,
    useFakeClock,
} from '@/test/helpers';
import { platform } from '@/lib/platform';
import { articleFixtures } from '@/test/mock-backend/fixtures/articles';
import {
    breakerFailures,
    expectNoServiceCapture,
    failOp,
    recordOps,
    resetServiceState,
    sentOf,
    spyLogger,
} from './kit';

beforeEach(resetServiceState);

const PUBLISHER = articleFixtures.publications[0].publisherId;
const opNames = async (sent: Awaited<ReturnType<typeof recordOps>>) => (await sentOf(sent)).map((s) => s.op);
const validationFailed = (op: string) => mockGqlError(op, 'GRAPHQL_VALIDATION_FAILED', { message: 'Unknown argument' });

describe('getArticlesForPublisher', () => {
    it('sends order with the ordered document, and a validation failure on it is expected: no capture', async () => {
        const sent = recordOps();
        const result = await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST', first: 20, after: 'x' });
        expect(result.orderApplied).toBe(true);
        expect(result.articles.length).toBeGreaterThan(0);
        const [call] = await sentOf(sent, 'GetArticlesForPublisher');
        expect(call.variables).toEqual({ newsPublisherId: PUBLISHER, first: 20, after: 'x', order: 'NEWEST' });

        // The same document, refused: the service captures nothing (the host's link breadcrumbs it).
        const logs = spyLogger();
        server.use(validationFailed('GetArticlesForPublisher'));
        await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' });
        expect(logs.capture).not.toHaveBeenCalled();
    });

    it('without order uses the document without the argument, and its page counts as top headlines', async () => {
        server.use(mockGql('GetArticlesForPublisherNoOrder', { articlesForPublisher: null }));
        const sent = recordOps();
        const result = await ArticleService.getArticlesForPublisher(PUBLISHER);
        const calls = await sentOf(sent);
        expect(calls.map((c) => c.op)).toEqual(['GetArticlesForPublisherNoOrder']);
        expect(calls[0].variables).not.toHaveProperty('order');
        expect(result).toEqual({
            articles: [],
            pageInfo: { endCursor: null, hasNextPage: false, pageSize: 20 },
            itemCursors: [],
            orderApplied: true,
        });
    });

    describe('on GRAPHQL_VALIDATION_FAILED', () => {
        beforeEach(() => {
            spyLogger();
            server.use(validationFailed('GetArticlesForPublisher'));
        });

        it('asks once more without order and answers with orderApplied false for a NEWEST request', async () => {
            const sent = recordOps();
            const logs = spyLogger();
            const result = await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' });
            expect(await opNames(sent)).toEqual(['GetArticlesForPublisher', 'GetArticlesForPublisherNoOrder']);
            expect(result.orderApplied).toBe(false);
            expect(result.articles.length).toBeGreaterThan(0);
            expect(logs.capture).not.toHaveBeenCalled();
        });

        it('remembers for the session: the next call goes straight to the document without order', async () => {
            await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' });

            const sent = recordOps();
            const top = await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'TOP_HEADLINES' });
            const newest = await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' });
            expect(await opNames(sent)).toEqual(['GetArticlesForPublisherNoOrder', 'GetArticlesForPublisherNoOrder']);
            // Top headlines IS what the server answers without order.
            expect(top.orderApplied).toBe(true);
            expect(newest.orderApplied).toBe(false);
        });

        it('rejects instead of looping when the fallback fails too', async () => {
            const sent = recordOps();
            const logs = spyLogger();
            server.use(validationFailed('GetArticlesForPublisherNoOrder'));
            await expect(ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' })).rejects.toBeTruthy();
            expect(await opNames(sent)).toEqual(['GetArticlesForPublisher', 'GetArticlesForPublisherNoOrder']);
            // The fallback document does not declare the code expected, so the host's link reports it.
            expectNoServiceCapture(logs.capture);
        });
    });

    it('propagates any other error without the fallback, and the breadcrumb carries no publisher id', async () => {
        const sent = recordOps();
        const logs = spyLogger();
        server.use(mockGqlError('GetArticlesForPublisher', 'INTERNAL_SERVER_ERROR', { message: 'boom' }));
        await expect(ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' })).rejects.toThrow('boom');
        expect(await opNames(sent)).toEqual(['GetArticlesForPublisher']);
        expectNoServiceCapture(logs.capture);
        const crumb = logs.crumb.mock.calls.find((c) => String(c[0]).includes('getArticlesForPublisher failed'));
        expect(crumb).toBeDefined();
        expect(JSON.stringify(crumb)).not.toContain(PUBLISHER);
    });

    it('a transport failure is not mistaken for an old server: no fallback document, nothing remembered', async () => {
        useFakeClock(Date.now());
        spyLogger();
        server.use(failOp('GetArticlesForPublisher'));
        const sent = recordOps();
        await expect(
            advanceUntilDone(ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' })),
        ).rejects.toBeTruthy();
        expect(await opNames(sent)).not.toContain('GetArticlesForPublisherNoOrder');

        server.resetHandlers();
        const after = recordOps();
        await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' });
        expect(await opNames(after)).toEqual(['GetArticlesForPublisher']);
    });

    it('does not remember an unrelated error: the next ordered call still sends order', async () => {
        server.use(mockGqlError('GetArticlesForPublisher', 'INTERNAL_SERVER_ERROR'));
        await expect(ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' })).rejects.toBeTruthy();
        server.resetHandlers();
        const sent = recordOps();
        await ArticleService.getArticlesForPublisher(PUBLISHER, { order: 'NEWEST' });
        expect(await opNames(sent)).toEqual(['GetArticlesForPublisher']);
    });
});

const edition = {
    __typename: 'TopHeadlinesForCountryResponse',
    articles: [],
    headlines: [],
    editionBuiltAt: null,
    pageInfo: { endCursor: null, hasNextPage: false, pageSize: 10 },
};

describe('getTopHeadlinesForCountry: Explore window', () => {
    it('sends windowHours with the windowed document', async () => {
        const sent = recordOps();
        await ArticleService.getTopHeadlinesForCountry('NLD', { first: 10, windowHours: 48 });
        const [call] = await sentOf(sent);
        expect(call.op).toBe('GetTopHeadlinesForCountryWindowed');
        expect(call.variables).toEqual({ countryCode: 'NLD', first: 10, windowHours: 48 });
    });

    it('without windowHours keeps the plain document, unchanged', async () => {
        const sent = recordOps();
        await ArticleService.getTopHeadlinesForCountry('GLOBAL', { first: 10 });
        const [call] = await sentOf(sent);
        expect(call.op).toBe('GetTopHeadlinesForCountry');
        expect(call.variables).toEqual({ countryCode: null, first: 10 });
    });

    it('on GRAPHQL_VALIDATION_FAILED (server older than the app) asks the plain document, quietly, and remembers', async () => {
        server.use(validationFailed('GetTopHeadlinesForCountryWindowed'));
        server.use(mockGql('GetTopHeadlinesForCountry', { topHeadlinesForCountry: edition }));
        const sent = recordOps();
        const logs = spyLogger();

        const first = await ArticleService.getTopHeadlinesForCountry('NLD', { windowHours: 24 });
        expect(first).toEqual(edition);
        expect(await opNames(sent)).toEqual(['GetTopHeadlinesForCountryWindowed', 'GetTopHeadlinesForCountry']);
        expect(logs.capture).not.toHaveBeenCalled();
        expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('plain document this session'));

        await ArticleService.getTopHeadlinesForCountry('NLD', { windowHours: 48 });
        expect(await opNames(sent)).toEqual([
            'GetTopHeadlinesForCountryWindowed',
            'GetTopHeadlinesForCountry',
            'GetTopHeadlinesForCountry',
        ]);
    });

    it('on BAD_WINDOW (server without 6h/12h) serves that request plain, without latching', async () => {
        server.use(mockGqlError('GetTopHeadlinesForCountryWindowed', 'BAD_WINDOW', { message: 'windowHours must be 24 or 48' }));
        server.use(mockGql('GetTopHeadlinesForCountry', { topHeadlinesForCountry: edition }));
        const sent = recordOps();
        const logs = spyLogger();

        expect(await ArticleService.getTopHeadlinesForCountry('NLD', { windowHours: 6 })).toEqual(edition);
        expect(await opNames(sent)).toEqual(['GetTopHeadlinesForCountryWindowed', 'GetTopHeadlinesForCountry']);
        expect(logs.capture).not.toHaveBeenCalled();

        await ArticleService.getTopHeadlinesForCountry('NLD', { windowHours: 48 });
        // Not latched: the window is sent again (this server refuses it again, so plain follows).
        expect((await opNames(sent))[2]).toBe('GetTopHeadlinesForCountryWindowed');
    });

    it('propagates any other error without the fallback', async () => {
        const sent = recordOps();
        server.use(mockGqlError('GetTopHeadlinesForCountryWindowed', 'INTERNAL_SERVER_ERROR', { message: 'boom' }));
        await expect(ArticleService.getTopHeadlinesForCountry('NLD', { windowHours: 24 })).rejects.toThrow('boom');
        expect(await opNames(sent)).toEqual(['GetTopHeadlinesForCountryWindowed']);
    });

    it('a transport failure is not mistaken for an old server: no plain document, nothing remembered', async () => {
        useFakeClock(Date.now());
        spyLogger();
        server.use(failOp('GetTopHeadlinesForCountryWindowed'));
        const sent = recordOps();
        await expect(
            advanceUntilDone(ArticleService.getTopHeadlinesForCountry('NLD', { windowHours: 24 })),
        ).rejects.toBeTruthy();
        expect(await opNames(sent)).not.toContain('GetTopHeadlinesForCountry');

        server.resetHandlers();
        const after = recordOps();
        await ArticleService.getTopHeadlinesForCountry('NLD', { windowHours: 24 });
        expect(await opNames(after)).toEqual(['GetTopHeadlinesForCountryWindowed']);
    });
});

describe('getTopHeadlinesForCountry', () => {
    it('returns the served edition: headlines with cluster sizes, and the build time', async () => {
        const result = await ArticleService.getTopHeadlinesForCountry('NLD', {});
        expect(result.headlines.length).toBeGreaterThan(0);
        expect(result.headlines[0]).toMatchObject({ stableClusterId: expect.any(String), clusterSize: expect.any(Number) });
        expect(result.editionBuiltAt).toEqual(expect.any(String));
    });

    it('falls back to an empty edition when the field is null', async () => {
        server.use(mockGql('GetTopHeadlinesForCountry', { topHeadlinesForCountry: null }));
        const result = await ArticleService.getTopHeadlinesForCountry('USA', {});
        expect(result.headlines).toEqual([]);
        expect(result.editionBuiltAt).toBeNull();
        expect(result.pageInfo).toEqual({ endCursor: null, hasNextPage: false, pageSize: 20 });
    });

    it.each([
        ['GLOBAL', null],
        [null, null],
        [undefined, null],
        ['USA', 'USA'],
    ])('sends countryCode %p as %p', async (given, sentAs) => {
        const sent = recordOps();
        await ArticleService.getTopHeadlinesForCountry(given, {});
        const [call] = await sentOf(sent, 'GetTopHeadlinesForCountry');
        expect(call.variables.countryCode ?? null).toBe(sentAs);
    });

    it('sends first defaulting to 20, or the first and after given, and asks again every time (no-cache)', async () => {
        const sent = recordOps();
        await ArticleService.getTopHeadlinesForCountry('USA', {});
        await ArticleService.getTopHeadlinesForCountry('USA', { first: 5, after: 'cur' });
        const calls = await sentOf(sent, 'GetTopHeadlinesForCountry');
        expect(calls).toHaveLength(2);
        expect(calls[0].variables.first).toBe(20);
        expect(calls[1].variables).toMatchObject({ first: 5, after: 'cur' });
    });

    it('rethrows with a breadcrumb that names no country, and no capture of its own', async () => {
        const logs = spyLogger();
        server.use(mockGqlError('GetTopHeadlinesForCountry', 'INTERNAL_SERVER_ERROR', { message: 'top headlines error' }));
        await expect(ArticleService.getTopHeadlinesForCountry('USA', {})).rejects.toThrow('top headlines error');
        expectNoServiceCapture(logs.capture);
        expect(logs.crumb).toHaveBeenCalledWith(
            expect.stringContaining('getTopHeadlinesForCountry failed'),
            'article-service',
            { method: 'getTopHeadlinesForCountry' },
            'warning',
        );
    });

    // The 401 rule lives in the Apollo error link alone: the service breadcrumbs and
    // rethrows, so the breaker sees exactly one failure and nothing is captured.
    describe('auth failures are left to the link', () => {
        it('a network 401: no capture, the service breadcrumb and the rejection', async () => {
            const logs = spyLogger();
            server.use(
                graphql.operation(({ operationName }) =>
                    operationName === 'GetTopHeadlinesForCountry' ? new Response('no session', { status: 401 }) : undefined,
                ),
            );
            await expect(ArticleService.getTopHeadlinesForCountry('USA', {})).rejects.toBeTruthy();
            expect(logs.capture).not.toHaveBeenCalled();
            expect(logs.crumb).toHaveBeenCalledWith(
                expect.stringContaining('getTopHeadlinesForCountry failed'),
                'article-service',
                { method: 'getTopHeadlinesForCountry' },
                'warning',
            );
        });

        it('a GraphQL UNAUTHENTICATED: no capture', async () => {
            const logs = spyLogger();
            server.use(mockGqlError('GetTopHeadlinesForCountry', 'UNAUTHENTICATED', { message: 'Unauthorized' }));
            await expect(ArticleService.getTopHeadlinesForCountry('USA', {})).rejects.toBeTruthy();
            expect(logs.capture).not.toHaveBeenCalled();
        });

        it('a non-401 network error: the service captures nothing, the breaker is untouched', async () => {
            const logs = spyLogger();
            useFakeClock(Date.now());
            server.use(
                graphql.operation(({ operationName }) =>
                    operationName === 'GetTopHeadlinesForCountry' ? new HttpResponse(null, { status: 500 }) : undefined,
                ),
            );
            await expect(
                advanceUntilDone(ArticleService.getTopHeadlinesForCountry('USA', {})),
            ).rejects.toBeTruthy();
            expectNoServiceCapture(logs.capture);
            expect(breakerFailures()).toBe(0);
        });
    });
});

// World asks for the reader's language first and falls back to today's documents, in order.
describe('getWorldHeadlines: language', () => {
    beforeEach(__resetWorldTopicsSupport);
    const todays = { countryCode: 'NLD', first: 20 };

    it('sends the base language of a full tag with the language document and today\'s other variables', async () => {
        const sent = recordOps();
        const page = await ArticleService.getWorldHeadlines('NLD', { language: 'fr-CA' });
        const calls = await sentOf(sent);
        expect(calls.map((c) => c.op)).toEqual(['GetWorldHeadlinesForLanguage']);
        expect(calls[0].variables).toEqual({ ...todays, language: 'fr' });
        expect(page.topicsSupported).toBe(true);
    });

    it.each([[undefined], [null], [''], ['english'], ['f1']])('never sends %j as a language', async (language) => {
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', { language });
        const calls = await sentOf(sent);
        expect(calls.map((c) => c.op)).toEqual(['GetWorldHeadlines']);
        expect(calls[0].variables).toEqual(todays);
        expect(calls[0].variables).not.toHaveProperty('language');
    });

    it('a rejected language document latches: that call and the next send the World document', async () => {
        const logs = spyLogger();
        server.use(validationFailed('GetWorldHeadlinesForLanguage'));
        const sent = recordOps();
        const first = await ArticleService.getWorldHeadlines('NLD', { language: 'en' });
        await ArticleService.getWorldHeadlines('NLD', { language: 'en' });
        expect(await opNames(sent)).toEqual(['GetWorldHeadlinesForLanguage', 'GetWorldHeadlines', 'GetWorldHeadlines']);
        expect(first.topicsSupported).toBe(true);
        expectNoServiceCapture(logs.capture);
    });

    it('when the World document is rejected too, the country document serves, and the next call skips both', async () => {
        server.use(validationFailed('GetWorldHeadlinesForLanguage'), validationFailed('GetWorldHeadlines'));
        const sent = recordOps();
        const first = await ArticleService.getWorldHeadlines('NLD', { language: 'en' });
        expect(first.topicsSupported).toBe(false);
        const before = (await sentOf(sent)).length;
        const next = await ArticleService.getWorldHeadlines('NLD', { language: 'en' });
        expect(next.topicsSupported).toBe(false);
        const after = (await sentOf(sent)).slice(before).map((c) => c.op);
        expect(after).toEqual(['GetTopHeadlinesForCountry']);
    });

    it('any other error rethrows with the breadcrumb and does not latch', async () => {
        const logs = spyLogger();
        server.use(mockGqlError('GetWorldHeadlinesForLanguage', 'INTERNAL_SERVER_ERROR', { message: 'world failed' }));
        await expect(ArticleService.getWorldHeadlines('NLD', { language: 'en' })).rejects.toThrow('world failed');
        expect(logs.crumb).toHaveBeenCalledWith(
            expect.stringContaining('getWorldHeadlines'),
            'article-service',
            expect.anything(),
            expect.anything(),
        );
        server.resetHandlers();
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', { language: 'en' });
        expect(await opNames(sent)).toEqual(['GetWorldHeadlinesForLanguage']);
    });
});

// With the reader's countries, World asks the reader document first and falls back to the language one.
describe('getWorldHeadlines: reader countries', () => {
    beforeEach(__resetWorldTopicsSupport);
    const todays = { countryCode: 'NLD', first: 20 };

    it('sends alpha-3 countries, upper case and deduped, with the language', async () => {
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries: ['ind', 'NLD', 'IND', 'IN', 'india'] });
        const calls = await sentOf(sent);
        expect(calls.map((c) => c.op)).toEqual(['GetWorldHeadlinesForReader']);
        expect(calls[0].variables).toEqual({ ...todays, language: 'en', countries: ['IND', 'NLD'] });
    });

    it('sends at most 10 countries', async () => {
        const sent = recordOps();
        const many = Array.from({ length: 12 }, (_, i) => `A${String.fromCharCode(65 + i)}C`);
        await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries: many });
        const calls = await sentOf(sent);
        expect((calls[0].variables as { countries: string[] }).countries).toEqual(many.slice(0, 10));
    });

    it.each([[undefined], [[]], [['IN']]])('sends the language document for countries %j', async (countries) => {
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries });
        expect(await opNames(sent)).toEqual(['GetWorldHeadlinesForLanguage']);
    });

    it('a rejected reader document latches: that call and the next send the language document', async () => {
        const logs = spyLogger();
        server.use(validationFailed('GetWorldHeadlinesForReader'));
        const sent = recordOps();
        const first = await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries: ['IND'] });
        await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries: ['IND'] });
        expect(await opNames(sent)).toEqual([
            'GetWorldHeadlinesForReader',
            'GetWorldHeadlinesForLanguage',
            'GetWorldHeadlinesForLanguage',
        ]);
        expect(first.topicsSupported).toBe(true);
        expectNoServiceCapture(logs.capture);
    });

    it('any other error rethrows without the countries in the breadcrumb and does not latch', async () => {
        const logs = spyLogger();
        server.use(mockGqlError('GetWorldHeadlinesForReader', 'INTERNAL_SERVER_ERROR', { message: 'world failed' }));
        await expect(
            ArticleService.getWorldHeadlines('NLD', { language: 'en', countries: ['IND'] }),
        ).rejects.toThrow('world failed');
        expect(JSON.stringify(logs.crumb.mock.calls)).not.toContain('IND');
        server.resetHandlers();
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries: ['IND'] });
        expect(await opNames(sent)).toEqual(['GetWorldHeadlinesForReader']);
    });
});

// The World list shows how many publications carry a story, so both documents it sends ask for it.
describe('getWorldHeadlines: the documents a World list sends', () => {
    beforeEach(__resetWorldTopicsSupport);

    it.each([[undefined], [['IND']]])('ask for publisherCount (countries %j)', async (countries) => {
        const queries: string[] = [];
        server.use(
            graphql.operation(({ query }) => {
                queries.push(query);
                return undefined;
            }),
        );
        await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries });
        expect(queries).toHaveLength(1);
        expect(queries[0]).toContain('publisherCount');
    });
});

// The count of publications behind each story is its own document, with today's chain behind it.
describe('getWorldHeadlines: publisher counts', () => {
    beforeEach(__resetWorldTopicsSupport);

    it('asks the counted document first and returns the count', async () => {
        const sent = recordOps();
        const page = await ArticleService.getWorldHeadlines('NLD', { language: 'en', counted: true });
        expect(await opNames(sent)).toEqual(['GetWorldHeadlinesCounted']);
        expect(page.headlines[0]).toHaveProperty('publisherCount');
    });

    it.each(['GRAPHQL_VALIDATION_FAILED', 'NOT_ALLOWED'])('a server that refuses it (%s) serves today\'s document from then on', async (code) => {
        const logs = spyLogger();
        server.use(mockGqlError('GetWorldHeadlinesCounted', code, { message: 'no' }));
        const sent = recordOps();
        const first = await ArticleService.getWorldHeadlines('NLD', { language: 'en', counted: true });
        await ArticleService.getWorldHeadlines('NLD', { language: 'en', counted: true });
        expect(await opNames(sent)).toEqual(['GetWorldHeadlinesCounted', 'GetWorldHeadlinesForLanguage', 'GetWorldHeadlinesForLanguage']);
        expect(first.headlines.length).toBeGreaterThan(0);
        expectNoServiceCapture(logs.capture);
    });
});

// With starred publications World asks for their copy of each story, by name.
describe('getWorldHeadlines: starred publications', () => {
    beforeEach(__resetWorldTopicsSupport);
    const todays = { countryCode: 'NLD', first: 20 };
    const starred = { preferredPublications: ['nrc'], subscribedPublications: ['de volkskrant'] };

    it('sends both lists with the publications document, asked first', async () => {
        const sent = recordOps();
        const page = await ArticleService.getWorldHeadlines('NLD', { language: 'en', countries: ['IND'], ...starred });
        const calls = await sentOf(sent);
        expect(calls.map((c) => c.op)).toEqual(['GetWorldHeadlinesForPublications']);
        expect(calls[0].variables).toEqual({ ...todays, language: 'en', countries: ['IND'], ...starred });
        expect(calls[0].query).toContain('publisherCount');
        expect(page.topicsSupported).toBe(true);
    });

    it('sends only the list that has names, with or without a language', async () => {
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', { preferredPublications: ['nrc'], subscribedPublications: [] });
        const calls = await sentOf(sent);
        expect(calls.map((c) => c.op)).toEqual(['GetWorldHeadlinesForPublications']);
        expect(calls[0].variables).toEqual({ ...todays, preferredPublications: ['nrc'] });
    });

    it('stays inside what the server takes, so a long list never empties World', async () => {
        const sent = recordOps();
        const many = Array.from({ length: 250 }, (_, i) => `paper ${i}`);
        await ArticleService.getWorldHeadlines('NLD', { preferredPublications: ['x'.repeat(201), ...many], subscribedPublications: ['x'.repeat(201)] });
        const calls = await sentOf(sent);
        expect(calls[0].variables).toEqual({ ...todays, preferredPublications: many.slice(0, 200) });
    });

    it('with both lists empty sends today\'s request', async () => {
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', {
            language: 'en',
            countries: ['IND'],
            preferredPublications: [],
            subscribedPublications: [],
        });
        const calls = await sentOf(sent);
        expect(calls.map((c) => c.op)).toEqual(['GetWorldHeadlinesForReader']);
        expect(calls[0].variables).toEqual({ ...todays, language: 'en', countries: ['IND'] });
    });

    it.each(['GRAPHQL_VALIDATION_FAILED', 'NOT_ALLOWED'])(
        'a server that refuses the lists (%s) gets today\'s documents from then on',
        async (code) => {
            const logs = spyLogger();
            server.use(mockGqlError('GetWorldHeadlinesForPublications', code, { message: 'no' }));
            const sent = recordOps();
            const options = { language: 'en', countries: ['IND'], ...starred };
            const first = await ArticleService.getWorldHeadlines('NLD', options);
            await ArticleService.getWorldHeadlines('NLD', options);
            const calls = await sentOf(sent);
            expect(calls.map((c) => c.op)).toEqual([
                'GetWorldHeadlinesForPublications',
                'GetWorldHeadlinesForReader',
                'GetWorldHeadlinesForReader',
            ]);
            expect(calls[1].variables).toEqual({ ...todays, language: 'en', countries: ['IND'] });
            expect(first.headlines.length).toBeGreaterThan(0);
            expectNoServiceCapture(logs.capture);
        },
    );

    it('any other error rethrows, does not latch, and no breadcrumb names a publication', async () => {
        const logs = spyLogger();
        server.use(
            mockGqlError('GetWorldHeadlinesForPublications', 'INTERNAL_SERVER_ERROR', { message: 'failed for nrc' }),
        );
        await expect(ArticleService.getWorldHeadlines('NLD', starred)).rejects.toThrow();
        expect(logs.crumb).toHaveBeenCalled();
        expect(JSON.stringify([logs.crumb.mock.calls, logs.info.mock.calls])).not.toMatch(/nrc|volkskrant/);
        server.resetHandlers();
        const sent = recordOps();
        await ArticleService.getWorldHeadlines('NLD', starred);
        expect(await opNames(sent)).toEqual(['GetWorldHeadlinesForPublications']);
    });
});

// The titles a typed suggestion comes from, fetched as a page opens: the reader asked for nothing.
describe('getHeadlineTitles on a server from before it', () => {
    beforeEach(__resetWorldTopicsSupport);

    it.each([
        ['a page of whole articles', [], ['GetWorldHeadlinesForLanguage']],
        ['the country page, step by step', ['GetWorldHeadlinesForLanguage', 'GetWorldHeadlines', 'GetTopHeadlinesForCountryWindowed'], ['GetTopHeadlinesForCountry']],
    ])('gives %s, and every step of it stays in the background', async (_, refused, last) => {
        const query = jest.spyOn(platform('apollo-client').apolloClient, 'query');
        const sent = recordOps();
        server.use(...['GetHeadlineTitles', ...refused].map(validationFailed));
        const titles = await ArticleService.getHeadlineTitles('NLD', { first: 200, windowHours: 48, language: 'en' });
        expect(titles.length).toBeGreaterThan(0);
        expect(await opNames(sent)).toEqual(['GetHeadlineTitles', ...refused, ...last]);
        // Without both flags the host shows the reader a network message.
        expect(query.mock.calls.map(([q]) => q.context)).toEqual(query.mock.calls.map(() => expect.objectContaining({ bestEffort: true, noSyncStatus: true })));
        query.mockRestore();
    });
});
