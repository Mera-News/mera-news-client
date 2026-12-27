// The onboarding model tasks at their seams: the real router, limiter and E2EE against the gateway
// mock, the real place service against the mocked GraphQL server, and the scripted on-device model.
import {
  cleanFact,
  cleanModelText,
  completeFollow,
  suggestFactHints,
  suggestFollowHints,
  suggestHotStories,
  suggestPlaces,
} from '@/lib/onboarding-ai';
import { addBrowsePlace } from '@/lib/explore/browse-places';
import logger from '@/lib/logger';
import { resetWorldStories, suggestFollowIdeas } from '@/lib/onboarding-ai/follow-ideas';
import { followPool, resetFollowPool } from '@/lib/onboarding-ai/follow-pool';
import { ProcessingMode } from '@/lib/generated/graphql-types';
import { useChatReadiness } from '@/lib/llm/prewarm';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { useNetworkStore } from '@/lib/stores/network-store';
import { authState, gatewayCalls, mockGateway, mockGql, mockGqlError, sentryCalls, server } from '@/test/helpers';
import { installLlama, llamaCalls } from '@/test/integration/chat/_helpers';
import { fakeClock, resetTransport, run } from '@/test/integration/chat/transport/transport-kit';

const NL = { code: 'NL', name: 'Netherlands' };
const OPTS = { language: 'en' };
/** A follow-hints reply carries an object per hint; the other tasks' `hints` are strings. */
const hot = (...labels: string[]) => ({ hints: labels.map((text) => ({ text, headline: 1 })) });
const reply = (value: unknown) => () => JSON.stringify(value);
const tokens = (value: unknown) => () => [JSON.stringify(value)];
/** The one ask behind a typed story: what the words mean, and the stories of the pool's headlines. */
const follow = (options: unknown, meant: string[] = []) => mockGateway(reply({ meant, options }));
/** In small steps, so the mocked headlines answer inside their few virtual seconds. */
const complete = (...args: Parameters<typeof completeFollow>) => run(completeFollow(...args), 60_000, 5);
const asked: Record<string, unknown>[] = [];
type Title = string | [title: string, en: string, language: string];
/** The headline lists: the country's and the world's; `null` leaves every request failing. */
const news = (country: Title[] | null, world: Title[] = [], ms = 0) =>
  mockGql('GetHeadlineTitles', async (v) => {
    asked.push(v);
    if (ms) await new Promise((r) => setTimeout(r, ms));
    if (!country) throw new Error('down');
    return {
      worldHeadlines: {
        headlines: (v.countryCode ? country : world).map((h) => {
          const [title, en, lang] = typeof h === 'string' ? [h, h, 'en'] : h;
          return { article: { title, title_en_internal_only: en, original_language_code: lang } };
        }),
      },
    };
  });
const place = (city: string, extra: Record<string, unknown> = {}) => ({
  _id: city, city, region: 'North Holland', countryCode: 'NL', displayName: `${city}, NL`,
  normalized: city.toLowerCase(), population: 1000, search_keys: [city.toLowerCase()], ...extra,
});

beforeEach(async () => {
  await resetTransport({ signIn: false });
  authState.jwt = 'test-jwt';
  fakeClock();
  useMeraProtocolStore.setState({ processingMode: ProcessingMode.Cloud });
  useNetworkStore.setState({ isConnected: true });
  useChatReadiness.setState({ status: 'idle' });
  asked.length = 0;
  resetFollowPool();
  server.use(news(['Judges cap rents again', 'Mortgage rates fall', 'Rail strike halts trains']));
});

describe('cleanModelText', () => {
  it.each([
    ['one — two', 'one, two'],
    ['one – two', 'one, two'],
    ['Nieuw—West', 'Nieuw-West'],
    ['“‘Housing’”', 'Housing'],
    ['「住宅」', '住宅'],
    ['« wonen »', 'wonen'],
    ['"it\'s fine"', "it's fine"],
    ['  a \n  b  ', 'a b'],
    ['‘dogs’ owner', '‘dogs’ owner'],
  ])('%j becomes %j', (input, expected) => {
    expect(cleanModelText(input)).toBe(expected);
  });
});

describe('cloud mode', () => {
  it('dedupes hints, cleans them and keeps five', async () => {
    server.use(...mockGateway(reply(hot('Rail strikes', '"rail strikes"', 'Housing — rents', 'A', 'B'))));
    const hints = await run(suggestFollowHints({ country: NL, headlines: ['Rail strike halts trains'], world: ['Epstein files released'] }, OPTS));
    expect(hints).toEqual(['Rail strikes', 'Housing, rents', 'A', 'B']);
    const [call] = gatewayCalls('chat');
    const content: string = call.messages[1].content;
    expect(content).toContain('Country: Netherlands');
    expect(content.indexOf('Rail strike halts trains')).toBeLessThan(content.indexOf('World headlines:'));
    expect(content.indexOf('World headlines:')).toBeLessThan(content.indexOf('Epstein files released'));
  });

  it('numbers the headlines, the country first, and reads which one each story comes from', async () => {
    server.use(...mockGateway(reply({ hints: [{ text: 'Rail strikes', headline: 2 }, { text: 'Utrecht news', headline: 0 }, { text: 'No number' }] })));
    const stories = await run(suggestHotStories({ country: NL, headlines: ['Rents rise', 'Rail strike halts trains'], world: ['Epstein files released'] }, OPTS));
    expect(stories).toEqual([{ label: 'Rail strikes', headline: 2 }, { label: 'Utrecht news', headline: 0 }, { label: 'No number', headline: 0 }]);
    const sent = JSON.stringify(gatewayCalls('chat'));
    expect(sent).toContain('1. Rents rise');
    expect(sent).toContain('3. Epstein files released');
  });

  it('ends the hints message with the language line', async () => {
    server.use(...mockGateway(reply(hot('पंजाब चुनाव'))));
    await run(suggestFollowHints({ country: NL, headlines: ['Rail strike halts trains'] }, { language: 'hi' }));
    const content: string = gatewayCalls('chat')[0].messages[1].content;
    expect(content.trim().split('\n').pop()).toMatch(/^Write every hint in Hindi/);
  });

  it('drops English hints from a mixed answer for a Hindi reader, with no second ask', async () => {
    server.use(...mockGateway(reply(hot('IPL 2027 Auction', 'पंजाब चुनाव', 'Russia Ukraine War', 'चीनी जासूस Nvidia'))));
    const hints = await run(suggestFollowHints({ country: NL, headlines: ['IPL auction list out'] }, { language: 'hi' }));
    expect(hints).toEqual(['पंजाब चुनाव', 'चीनी जासूस Nvidia']);
    expect(gatewayCalls('chat')).toHaveLength(1);
  });

  it('asks once more when no hint is in the reader script, and keeps a Latin-script reader as is', async () => {
    let n = 0;
    server.use(...mockGateway(() => JSON.stringify(n++ === 0 ? hot('IPL 2027 Auction') : hot('आईपीएल 2027 नीलामी'))));
    expect(await run(suggestFollowHints({ country: NL, headlines: ['IPL auction list out'] }, { language: 'hi' }))).toEqual(['आईपीएल 2027 नीलामी']);
    expect(gatewayCalls('chat')).toHaveLength(2);
    n = 0;
    expect(await run(suggestFollowHints({ country: NL, headlines: ['IPL auction list out'] }, { language: 'nl' }))).toEqual(['IPL 2027 Auction']);
    expect(gatewayCalls('chat')).toHaveLength(3);
  });

  it('labels follow suggestions with the follow lane, which stays open without Mera AI access', async () => {
    server.use(...mockGateway(reply({ ...hot('Rail strikes'), meant: ['rents'], options: [{ headline: 1, label: 'Rent Caps', search: 'rent caps' }] })));
    await run(suggestFollowHints({ country: NL, headlines: ['Rail strike halts trains'] }, OPTS));
    await complete({ typed: 'housing', country: NL, picked: [] }, OPTS);
    expect(gatewayCalls('chat').map((c) => c.headers['x-mera-lane'])).toEqual(['follow', 'follow']);
  });

  it('puts the typed row first, before Mera rows, when no Mera row says the same thing', async () => {
    server.use(...follow([{ headline: 1, label: 'Rent Caps', search: 'rent caps Netherlands' }], ['rents']));
    const rows = await complete({ typed: 'housing', country: NL, picked: [] }, OPTS);
    expect(rows).toEqual([
      { label: 'housing', search: 'housing', own: true },
      { label: 'Rent Caps', search: 'rent caps Netherlands' },
    ]);
  });

  it('asks for the same headlines whatever is typed, once, and the typed words reach no news server', async () => {
    const sent: Promise<string>[] = [];
    const seen = ({ request }: { request: Request }) => void (request.url.includes('graphql') && sent.push(request.clone().text()));
    server.events.on('request:start', seen);
    server.use(...follow([]));
    for (const typed of ['My mother has breast cancer', 'Jan Testerman', 'glasto']) await complete({ typed, country: NL, picked: [] }, OPTS);
    expect(asked).toEqual([
      { countryCode: 'NLD', first: 200, windowHours: 48, language: 'en' },
      { countryCode: null, first: 200, windowHours: 48, language: 'en' },
    ]);
    server.events.removeListener('request:start', seen);
    expect(sent).toHaveLength(2);
    expect((await Promise.all(sent)).join()).not.toMatch(/mother|Testerman|glasto/);
  });

  it("drops the typed row when Mera has the same words, drops picked labels, and keeps no year in a search", async () => {
    server.use(news(['Housing crisis: rents rise', 'Mortgage rates fall', 'Rail strike halts trains']), ...follow([
      { headline: 1, label: 'Housing Crisis', search: 'housing crisis' },
      { headline: 1, label: 'Rent Caps', search: 'rents Netherlands' },
      { headline: 3, label: 'Rail Strikes', search: 'rail strikes' },
      { headline: 1, label: 'Other', search: 'housing  crisis' },
      { headline: 2, label: 'Mortgages', search: 'mortgage rates 2026' },
    ], ['housing crisis', 'mortgage']));
    const rows = await complete({ typed: 'housing crisis', country: NL, picked: ['Rail Strikes'] }, OPTS);
    expect(rows).toEqual([
      { label: 'Housing Crisis', search: 'housing crisis' },
      { label: 'Rents Netherlands', search: 'rents Netherlands' },
      { label: 'Mortgages', search: 'mortgage rates' },
    ]);
  });

  it('offers only stories a headline on the phone holds: no number, a number of nothing, or a headline without a word of it drops the row', async () => {
    server.use(
      news(['Supermoon over Glastonbury Tor', 'Rents rise again'], ['Band splits up', 'Film festival opens in Venice']),
      ...follow(
        [
          { headline: 1, label: 'Glastonbury Tor', search: 'Glastonbury Tor' },
          { headline: 2, label: 'Glastonbury Tickets', search: 'Glastonbury tickets' },
          { headline: 1, label: 'Glastonbury Tickets', search: 'Glastonbury tickets' },
          { headline: 4, label: 'Glastonbury Festival', search: 'Glastonbury Festival' },
          { headline: 5, label: 'Glastonbury Lineup', search: 'Glastonbury lineup' },
          { headline: 0, label: 'Glastonbury Weather', search: 'Glastonbury weather' },
          { label: 'Glastonbury Mud', search: 'Glastonbury mud' },
        ],
        ['Glastonbury'],
      ),
    );
    const rows = await complete({ typed: 'glasto', country: NL, picked: [] }, OPTS);
    expect(rows).toEqual([
      { label: 'glasto', search: 'glasto', own: true },
      { label: 'Glastonbury Tor', search: 'Glastonbury Tor' },
    ]);
    // The country's headlines, then the world's.
    expect(String(gatewayCalls('chat')[0].messages[1].content)).toContain('Headlines:\n1. Supermoon over Glastonbury Tor\n2. Rents rise again\n3. Band splits up\n4. Film festival opens in Venice\n');
  });

  it('shows an English reader the name Mera gave when the headline holds it, else the checked words; other readers keep the name in their language', async () => {
    const options = [{ headline: 1, label: 'Glastonbury Tickets', search: 'Glastonbury' }];
    server.use(news(['Supermoon rises over Glastonbury Tor']), ...follow(options, ['Glastonbury']));
    const rows = await complete({ typed: 'glasto', country: NL, picked: [] }, OPTS);
    expect(rows).toEqual([{ label: 'glasto', search: 'glasto', own: true }, { label: 'Glastonbury', search: 'Glastonbury' }]);
    resetFollowPool();
    server.use(
      news(['Donald Trump discusses Home Alone 2 and Iran in chats with children and military']),
      ...follow([{ headline: 1, label: 'Trump chats with children', search: 'Donald Trump' }], ['Donald Trump']),
    );
    expect((await complete({ typed: 'trump', country: NL, picked: [] }, OPTS))?.[1]).toEqual({ label: 'Trump chats with children', search: 'Donald Trump' });
    resetFollowPool();
    server.use(news(['Supermoon rises over Glastonbury Tor']), ...follow([{ headline: 1, label: 'Supermaan Glastonbury', search: 'Glastonbury supermoon' }], ['Glastonbury']));
    const dutch = await complete({ typed: 'glasto', country: NL, picked: [] }, { language: 'nl' });
    expect(dutch?.[1]).toEqual({ label: 'Supermaan Glastonbury', search: 'Glastonbury supermoon' });
  });

  it('drops a story that is not about the typed words, and a second name for one story', async () => {
    server.use(
      news(['Ferry sinks off Crete', 'Harbour bridge closed for repairs', 'Harbour bridge repairs take longer', 'Port of Piraeus up for sale']),
      ...follow([
        { headline: 1, label: 'Crete ferry disaster', search: 'Crete ferry disaster' },
        { headline: 2, label: 'Harbour bridge repairs', search: 'harbour bridge repairs' },
        { headline: 3, label: 'Longer bridge repairs', search: 'harbour bridge repairs delay' },
        // Only the search says it, and Mera wrote that.
        { headline: 4, label: 'Piraeus sale', search: 'Piraeus harbour sale' },
      ], ['harbour']),
    );
    const rows = await complete({ typed: 'haven', country: NL, picked: [] }, OPTS);
    expect(rows?.map((r) => r.label)).toEqual(['haven', 'Harbour bridge repairs']);
  });

  describe('stories Mera knows itself', () => {
    const known = (search: string, over: object = {}) => ({ open: 'who pays', kind: 'dispute', search, label: search, ...over });
    const labels = async (value: unknown, typed = 'epstein files', opts = OPTS, headline?: true) => {
      server.use(...mockGateway(reply(value)));
      return (await complete({ typed, country: NL, picked: [], headline }, opts))?.map((r) => r.label);
    };

    it('come with no headline on the subject, are marked, and stand under a story a headline holds', async () => {
      server.use(news(['Jeffrey Epstein estate sued again', 'Rents rise']));
      server.use(...mockGateway(reply({
        meant: ['Epstein files', 'Jeffrey Epstein'],
        known: [known('Jeffrey Epstein files release'), known('Epstein Maxwell appeal', { kind: 'court' })],
        options: [{ headline: 1, label: 'Epstein estate', search: 'Epstein estate' }],
      })));
      expect(await complete({ typed: 'epstein files', country: NL, picked: [] }, OPTS)).toEqual([
        { label: 'epstein files', search: 'epstein files', own: true },
        { label: 'Epstein estate', search: 'Epstein estate' },
        { label: 'Jeffrey Epstein files release', search: 'Jeffrey Epstein files release', known: true },
        { label: 'Epstein Maxwell appeal', search: 'Epstein Maxwell appeal', known: true },
      ]);
      resetFollowPool();
      server.use(news(['Rents rise']));
      expect(await labels({ meant: ['Epstein files'], options: [], known: [known('Epstein files release')] })).toEqual(['epstein files', 'Epstein files release']);
    });

    it('fill up to eight and no more', async () => {
      const many = ['release', 'estate', 'flights', 'island', 'bank', 'prince', 'jail', 'trial', 'emails', 'lawyers'].map((w) => known(`Epstein ${w}`));
      expect(await labels({ meant: ['Epstein'], options: [], known: many })).toHaveLength(9);
    });

    it('are never a bare subject, one event, a ticket page, the typed words again, another subject or a second name for one', async () => {
      expect(await labels({ meant: ['Jeffrey Epstein', 'Epstein files'], options: [], known: [
        known('Epstein island history', { kind: 'subject' }),
        known('Epstein memorial evening', { kind: 'event' }),
        known('Epstein maxims', { kind: undefined }),
        known('Epstein exhibition tickets'),
        known('Epstein files'),
        known('Trump tariffs'),
        known('Epstein bank settlement 2026'),
        known('Epstein bank settlement talks'),
        'no object',
      ] })).toEqual(['epstein files', 'Epstein bank settlement']);
    });

    it("say the subject, not the reader's country, and keep two stories on it apart", async () => {
      const housing = [known('Netherlands housing shortage'), known('Netherlands social housing rents'), known('Netherlands coalition talks')];
      expect(await labels({ meant: ['housing shortage in the Netherlands', 'housing crisis'], options: [], known: housing }, 'woningnood'))
        .toEqual(['woningnood', 'Netherlands housing shortage', 'Netherlands social housing rents']);
    });

    it("keep their label in the reader's language, and an English reader gets the search for a label said twice", async () => {
      const both = [known('Epstein files release', { label: 'Epstein' }), known('Epstein bank settlement', { label: 'Epstein' })];
      expect(await labels({ meant: ['Epstein'], options: [], known: both })).toEqual(['epstein files', 'Epstein', 'Epstein bank settlement']);
      expect(await labels({ meant: ['Epstein'], options: [], known: [known('Epstein files release', { label: 'Vrijgave Epstein' })] }, 'epstein files', { language: 'nl' }))
        .toEqual(['epstein files', 'Vrijgave Epstein']);
    });

    it('never state an accusation as the name of a story', async () => {
      const value = { meant: ['Epstein'], options: [], known: [
        known('Epstein bank cover-up allegations', { label: 'Epstein bank cover-up' }), known('Epstein estate lawsuits', { kind: 'court' }),
      ] };
      expect(await labels(value)).toEqual(['epstein files', 'Epstein bank', 'Epstein estate lawsuits']);
      expect(await labels(value, 'epstein files', { language: 'nl' })).toEqual(['epstein files', 'Epstein estate lawsuits']);
    });

    it.each([
      ['european uni', ['European Union', 'EU'], 'EU migration pact dispute'],
      ['united nat', ['United Nations', 'UN'], 'UN funding cuts'],
      ['verenigde staten', ['United States', 'US'], 'US tariffs court case'],
      ['kunstmatige', ['artificial intelligence', 'AI'], 'AI copyright lawsuits'],
    ])('count initials as a word of what was meant: %s', async (typed, meant, search) => {
      expect(await labels({ meant, options: [], known: [known(search)] }, typed)).toEqual([typed, search]);
    });

    it('name no private person, and no crime beside a person', async () => {
      expect(await labels({ meant: ['Donald Trump', 'Joe Biden', 'pension fraud'], options: [], known: [
        known('Trump sexual abuse allegations', { person: 'public' }),
        known('Biden family corruption investigation', { person: 'public' }),
        known('Biden bribery case'),
        known('Trump accusations by Jan Testerman', { person: 'private' }),
        known('Trump neighbour dispute', { person: 'private' }),
        known('Trump tariffs court case', { person: 'public' }),
        known('Pension fraud case', { kind: 'court', person: 'none' }),
      ] }, 'biden trump')).toEqual(['biden trump', 'Trump tariffs court case', 'Pension fraud case']);
    });

    it('keep a word that only looks like an accusation', async () => {
      const search = 'Cervical smear test shortage';
      expect(await labels({ meant: ['cervical smear'], options: [], known: [known(search, { kind: 'shortage' })] }, 'cervical')).toEqual(['cervical', search]);
    });

    it('stay apart when only the subject is the same word, also when few of them say it', async () => {
      const mixed = ['Netherlands housing shortage', 'Netherlands housing affordability', 'Netherlands Airbnb ban', 'Netherlands health premiums'].map((s) => known(s));
      expect(await labels({ meant: ['housing shortage', 'housing crisis'], options: [], known: mixed }, 'woningnood'))
        .toEqual(['woningnood', 'Netherlands housing shortage', 'Netherlands housing affordability']);
    });

    it('are one row when their names on screen say the same, whatever they search for', async () => {
      const twins = [known('Epstein files US Justice Department', { label: 'Epstein files release demand' }), known('Epstein files Democrats', { label: 'Jeffrey Epstein files release demand' })];
      expect(await labels({ meant: ['Epstein files', 'Jeffrey Epstein'], options: [], known: twins })).toEqual(['epstein files', 'Epstein files release demand']);
    });

    it("lend their label to the same headline story when that one is not in the reader's script", async () => {
      server.use(news(['Democrats demand Epstein files']), ...mockGateway(reply({
        meant: ['Epstein files'],
        options: [{ headline: 1, label: 'Epstein files demand', search: 'Democrats demand Epstein files' }],
        known: [known('Epstein files demand', { label: 'एपस्टीन फाइलों की मांग' }), known('Epstein estate lawsuits', { label: 'एपस्टीन संपत्ति मुकदमे' })],
      })));
      expect((await complete({ typed: 'एपस्टीन', country: NL, picked: [] }, { language: 'hi' }))?.slice(1)).toEqual([
        { label: 'एपस्टीन फाइलों की मांग', search: 'Democrats demand Epstein files' },
        { label: 'एपस्टीन संपत्ति मुकदमे', search: 'Epstein estate lawsuits', known: true },
      ]);
    });

    it('leave out a story already picked, also in other words', async () => {
      server.use(...mockGateway(reply({ meant: ['Epstein files'], options: [], known: [known('Epstein bank settlement talks'), known('Epstein estate lawsuits')] })));
      const rows = await complete({ typed: 'epstein files', country: NL, picked: ['Epstein bank settlement'] }, OPTS);
      expect(rows?.map((r) => r.label)).toEqual(['epstein files', 'Epstein estate lawsuits']);
    });

    it("are not added to an article's own headline", async () => {
      expect(await labels({ meant: ['rent caps'], options: [], known: [known('rent caps appeal')] }, 'Judges cap rents again', OPTS, true)).toEqual(['Judges cap rents again']);
    });
  });

  it('keeps the good rows of an answer with a broken one', async () => {
    server.use(...follow([{ headline: 1 }, { headline: 1, label: 'Rent Caps', search: 'rent caps' }], ['rents']));
    expect((await complete({ typed: 'housing', country: NL, picked: [] }, OPTS))?.map((r) => r.label)).toEqual(['housing', 'Rent Caps']);
  });

  it('does not ask Mera about a held key', async () => {
    server.use(...follow([]));
    expect(await complete({ typed: 'mmmmm', country: NL, picked: [] }, OPTS)).toEqual([{ label: 'mmmmm', search: 'mmmmm', own: true }]);
    expect(gatewayCalls('chat')).toHaveLength(0);
  });

  it("names the stories of an article's own headline, with or without the pool", async () => {
    const typed = 'Tenants in 12 cities win their case as judges cap the yearly rise in rents';
    const options = [{ headline: 1, label: 'Rent Caps', search: 'rent caps' }, { headline: 1, label: 'Band Splits', search: 'band splits' }];
    for (const lists of [news(['Rail strike halts trains']), news(null)]) {
      resetFollowPool();
      server.use(lists, ...follow(options, ['rent caps']));
      const rows = await complete({ typed, headline: true, country: NL, picked: [] }, OPTS);
      expect(rows?.map((r) => r.label)).toEqual([typed, 'Rent Caps']);
    }
  });

  it('gives up after about 6 seconds in all, whichever step hangs', async () => {
    for (const [lists, model] of [[60_000, 0], [3_500, 60_000]]) {
      resetFollowPool();
      server.use(news(['Rents rise'], [], lists), ...mockGateway(() => ({ chunks: [JSON.stringify({ options: [] })], headerDelayMs: model })));
      const started = Date.now();
      // Its own language: Apollo joins an equal request still in flight, and this one never ends.
      expect(await complete({ typed: 'housing', country: NL, picked: [] }, { language: 'fr' })).toBeNull();
      expect(Date.now() - started).toBeLessThan(6_500);
    }
  });

  it('headlines that fail suggest nothing, and are asked for again next time', async () => {
    server.use(news(null), ...follow([{ headline: 1, label: 'Rent Caps', search: 'rent caps' }], ['rents']));
    expect(await complete({ typed: 'housing', country: NL, picked: [] }, OPTS)).toBeNull();
    expect(gatewayCalls('chat')).toHaveLength(0);
    server.use(news(['Judges cap rents again']));
    expect((await complete({ typed: 'housing', country: NL, picked: [] }, OPTS))?.map((r) => r.label)).toEqual(['housing', 'Rent Caps']);
  });

  it('asks for failing headlines once more while the reader types, then only when a field opens again', async () => {
    server.use(news(null), ...follow([]));
    for (const typed of ['hou', 'hous', 'housi', 'housin']) expect(await complete({ typed, country: NL, picked: [] }, OPTS)).toBeNull();
    // The country's and the world's list, twice.
    expect(asked).toHaveLength(4);
    server.use(news(['Rents rise again']));
    expect(await run(followPool('NL', 'en'), 60_000, 5)).toHaveLength(1);
    await complete({ typed: 'housing', country: NL, picked: [] }, OPTS);
    expect(asked).toHaveLength(6);
  });

  it('never logs what was typed, a headline, a story or a town, whatever goes wrong', async () => {
    const spies = [
      ...(['debug', 'info', 'warn', 'error', 'captureException', 'captureMessage', 'addBreadcrumb'] as const).map((m) => jest.spyOn(logger, m)),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined)),
    ];
    await addBrowsePlace({ countryCode: 'NL', region: 'Zzregion', city: 'Zztown', normalized: 'zztown' });
    const ask = async () => {
      await complete({ typed: 'zztyped words', country: NL, picked: ['zzpicked story'] }, OPTS);
      await complete({ typed: 'Zzheadline of an article', headline: true, country: NL, picked: [] }, OPTS);
      await run(suggestFollowIdeas({ country: NL, headlines: ['Zzheadline today'] }, OPTS));
    };
    const good = () => mockGateway(reply({
      meant: ['zzmeant', 'zztyped'],
      options: [{ headline: 1, label: 'Zzstory', search: 'zzheadline zzstory' }],
      known: [{ kind: 'dispute', label: 'Zzknown', search: 'zztyped zzknown' }],
    }));
    for (const handlers of [
      () => [news(['Zzheadline one', 'Zztyped words here']), ...good()],
      () => [news(null), mockGql('GetArticlesForPlace', () => { throw new Error('down'); }), ...good()],
      () => [news(['Zzheadline one']), ...mockGateway(() => 'zzanswer that is not JSON')],
      () => [news(['Zzheadline one']), ...mockGateway(() => { throw new Error('gateway down'); })],
    ]) {
      resetFollowPool();
      resetWorldStories();
      server.use(...handlers());
      await ask();
    }
    const said = JSON.stringify([...spies.map((s) => s.mock.calls), sentryCalls]);
    for (const outcome of ['ok', 'unreadable', 'failed']) expect(said).toContain(`"outcome":"${outcome}"`);
    expect(said).not.toMatch(/zz/i);
    spies.forEach((s) => s.mockRestore());
  });

  it('a pod from before the list of titles serves its whole articles', async () => {
    server.use(mockGqlError('GetHeadlineTitles', 'NOT_ALLOWED', { message: 'no' }), ...follow([]));
    await complete({ typed: 'housing', country: NL, picked: [] }, OPTS);
    expect(String(gatewayCalls('chat')[0].messages[1].content)).toMatch(/Headlines:\n1\. \S/);
  });

  it('for a reader in a non-Latin script, asks once more when no label is in that script', async () => {
    const english = { meant: ['space'], options: [{ headline: 1, label: 'ISRO Gaganyaan Mission', search: 'ISRO space mission' }] };
    const hindi = { meant: ['space'], options: [{ headline: 1, label: 'इसरो गगनयान मिशन', search: 'ISRO space mission' }] };
    let n = 0;
    server.use(news(['ISRO readies Gaganyaan space mission']), ...mockGateway(() => JSON.stringify(n++ === 0 ? english : hindi)));
    const rows = await complete({ typed: 'अंतरिक्ष', country: NL, picked: [] }, { language: 'hi' });
    expect(rows?.map((r) => r.label)).toEqual(['अंतरिक्ष', 'इसरो गगनयान मिशन']);
    expect(gatewayCalls('chat')).toHaveLength(2);
  });

  it('drops Latin-only labels from a mixed answer for a non-Latin reader, with no second ask', async () => {
    server.use(news(['ISRO space probe lands', 'NASA delays Artemis space flight', 'SpaceX Starship lost in space']), ...follow([
      { headline: 1, label: 'ISRO चंद्रयान मिशन', search: 'ISRO space probe' },
      { headline: 2, label: 'NASA Artemis Moon Program', search: 'NASA Artemis space program' },
      { headline: 3, label: 'SpaceX Starship Launch', search: 'SpaceX Starship space launch' },
    ], ['space']));
    const rows = await complete({ typed: 'अंतरिक्ष अन्वेषण', country: NL, picked: [] }, { language: 'hi' });
    expect(rows?.map((r) => r.label)).toEqual(['अंतरिक्ष अन्वेषण', 'ISRO चंद्रयान मिशन']);
    expect(gatewayCalls('chat')).toHaveLength(1);
  });

  it('keeps the second answer as it is, and never asks again for a Latin-script reader', async () => {
    server.use(news(['ISRO readies Gaganyaan space mission']), ...follow([{ headline: 1, label: 'ISRO Gaganyaan Mission', search: 'ISRO Gaganyaan mission' }]));
    const hi = await complete({ typed: 'isro', country: NL, picked: [] }, { language: 'hi' });
    expect(hi?.map((r) => r.label)).toEqual(['isro', 'ISRO Gaganyaan Mission']);
    expect(gatewayCalls('chat')).toHaveLength(2);
    await complete({ typed: 'isro', country: NL, picked: [] }, { language: 'nl' });
    expect(gatewayCalls('chat')).toHaveLength(3);
  });

  it('drops a place whose city does not resolve and resolves each city once', async () => {
    const asked: string[] = [];
    server.use(
      ...mockGateway(reply({ places: [
        { name: 'Nieuw-West', kind: 'Neighbourhood in Amsterdam', city: 'Amsterdam' },
        { name: 'Slotermeer', kind: 'Neighbourhood in Amsterdam', city: 'amsterdam' },
        { name: 'Nowhere', kind: 'Made up', city: 'Atlantis' },
      ] })),
      mockGql('PlaceSearch', (v) => {
        asked.push(String(v.query));
        return { placeSearch: v.query === 'Amsterdam' ? [place('Amstelveen'), place('Amsterdam'), place('Amsterdam', { countryCode: 'US' })] : [] };
      }),
    );
    const out = await run(suggestPlaces({ typed: 'niew west', country: NL }, OPTS));
    expect(out?.map((p) => p.name)).toEqual(['Nieuw-West', 'Slotermeer']);
    expect(out?.[0].city).toMatchObject({ locality: 'Amsterdam', countryCode: 'NL' });
    expect(asked.sort()).toEqual(['Amsterdam', 'Atlantis']);
  });

  it('reads the fact versions: unknown kind is generic, repeats go, three at most, text is cleaned, the statement starts with a capital', async () => {
    server.use(...mockGateway(reply({ versions: [
      { display: '"Werk als verpleegkundige"', statement: 'Works as a nurse — in Amsterdam', kind: 'profession' },
      { display: 'x', statement: 'works as a Nurse - in Amsterdam', kind: 'profession' },
      { display: 'Ik hou van fietsen', statement: 'likes cycling', kind: 'hobby' },
    ] })));
    const out = await run(cleanFact({ typed: 'werk als verpleegkundige', country: NL, place: 'Amsterdam' }, { language: 'nl' }));
    expect(out).toEqual([
      { display: 'Werk als verpleegkundige', statement: 'Works as a nurse, in Amsterdam', skillId: 'topics/profession' },
      { display: 'Ik hou van fietsen', statement: 'Likes cycling', skillId: 'topics/generic' },
    ]);
    expect(gatewayCalls('chat')[0].messages[0].content).toContain('Dutch');
  });

  it('says a reading is the same only when it is the one reading of a text holding one thing, names kept', async () => {
    const version = (statement: string, same: unknown = true) => ({ display: statement, statement, kind: 'residence', same });
    const read = async (typed: string, things: unknown, ...versions: object[]) => {
      server.use(...mockGateway(reply({ things, versions })));
      return (await run(cleanFact({ typed, country: NL }, OPTS)))!.map((v) => v.same);
    };
    expect(await read('live in niew west', ['lives in Nieuw-West'], version('Lives in Nieuw-West'))).toEqual([true]);
    expect(await read('أسكن في الزمالق', ['lives in Zamalek'], version('Lives in Zamalek'))).toEqual([true]);
    // The model's own word is not enough.
    expect(await read('live in utrecht, want weather', ['lives in Utrecht', 'wants weather'], version('Lives in Utrecht'))).toEqual([undefined]);
    expect(await read('live in utrecht', undefined, version('Lives in Utrecht'))).toEqual([undefined]);
    expect(await read('live in utrecht', ['x'], version('Lives in Utrecht', false))).toEqual([undefined]);
    expect(await read('live in utrecht', ['x'], version('Lives in Utrecht'), version('Lives near Utrecht'))).toEqual([undefined, undefined]);
    // A mistyped town "corrected" into another one.
    expect(await read('live in jablpur', ['x'], version('Lives in Jalpur'))).toEqual([undefined]);
    expect(await read('live in jablpur', ['x'], version('Lives in Jabalpur'))).toEqual([true]);
    // A short word like "in" must not vouch for another town, nor a name that only shares letters.
    expect(await read('i live in Bonn', ['x'], version('Lives in Linz'))).toEqual([undefined]);
    expect(await read('lives in Nice', ['x'], version('Lives in Venice'))).toEqual([undefined]);
    expect(await read('live in Manchster', ['x'], version('Lives in Manchester'))).toEqual([true]);
  });

  it('reads a fact and a news ask in one text as separate facts: the first fact leads, each later one carries its part', async () => {
    server.use(...mockGateway(reply({ versions: [
      { display: 'Ik wil weernieuws volgen', statement: 'Wants to follow weather news', kind: 'interest', fact: 2 },
      { display: 'Ik fiets naar mijn werk', statement: 'Bikes to work', kind: 'interest', fact: 1 },
      { display: 'Ik fiets naar kantoor', statement: 'Cycles to the office', kind: 'interest', fact: 1 },
    ] })));
    const out = await run(cleanFact({ typed: 'fiets naar werk, laat fietsnieuws en weer zien', country: NL }, OPTS));
    expect(out).toEqual([
      { display: 'Ik fiets naar mijn werk', statement: 'Bikes to work', skillId: 'topics/interest' },
      { display: 'Ik fiets naar kantoor', statement: 'Cycles to the office', skillId: 'topics/interest' },
      { display: 'Ik wil weernieuws volgen', statement: 'Wants to follow weather news', skillId: 'topics/interest', part: 1 },
    ]);
  });

  it('carries a question for a missing detail on the first version, and none when the reply has none', async () => {
    server.use(...mockGateway(reply({
      versions: [{ display: 'Ik wil weernieuws', statement: 'Wants weather news', kind: 'interest' }],
      ask: { question: 'Voor welke plek?', options: ['Amsterdam', 'Utrecht', 'Amsterdam'] },
    })));
    const out = await run(cleanFact({ typed: 'laat het weer zien', country: NL, place: 'Amsterdam' }, OPTS));
    expect(out).toEqual([
      { display: 'Ik wil weernieuws', statement: 'Wants weather news', skillId: 'topics/interest', ask: { question: 'Voor welke plek?', options: ['Amsterdam', 'Utrecht'] } },
    ]);

    server.use(...mockGateway(reply({ versions: [{ display: 'Ik speel cello', statement: 'Plays the cello', kind: 'interest' }] })));
    expect((await run(cleanFact({ typed: 'speel cello', country: NL }, OPTS)))?.[0]).not.toHaveProperty('ask');
  });

  it('asks nothing back about someone else', async () => {
    server.use(...mockGateway(reply({
      versions: [{ display: 'Mijn broer werkt in Oslo', statement: 'Has a brother working in Oslo', kind: 'family' }],
      ask: { question: 'Waar woon je?', options: ['Amsterdam'] },
    })));
    expect((await run(cleanFact({ typed: 'mijn broer werkt in Oslo', country: NL }, OPTS)))?.[0]).not.toHaveProperty('ask');
  });

  it('drops a question that would stand on the card about someone else, whatever the other fact is', async () => {
    const ask = { question: 'Voor welke plaats wil je het weer?', options: ['Amsterdam'] };
    const parents = { display: 'Mijn ouders wonen in Nagpur', statement: 'Has parents living in Nagpur', fact: 1, kind: 'family' };
    const weather = { display: 'Ik wil weernieuws', statement: 'Wants to follow weather news', kind: 'interest' };
    const typed = 'mijn ouders wonen in Nagpur, toon het weer';
    server.use(...mockGateway(reply({ versions: [parents, { ...weather, fact: 2 }], ask })));
    const family = await run(cleanFact({ typed, country: NL }, OPTS));
    expect(family).toHaveLength(2);
    expect(family?.some((v) => v.ask)).toBe(false);
    server.use(...mockGateway(reply({ versions: [{ ...weather, fact: 1 }, { ...parents, fact: 2 }], ask })));
    expect((await run(cleanFact({ typed: 'toon het weer, mijn ouders wonen in Nagpur', country: NL }, OPTS)))?.[0].ask).toEqual(ask);
  });

  it('reads a home kind written in capitals or as home or location as residence, so the home key is not lost', async () => {
    server.use(...mockGateway(reply({ versions: [
      { display: 'Ik woon in Amsterdam', statement: 'Lives in Amsterdam', kind: 'Residence' },
      { display: 'Ik woon in Utrecht', statement: 'Lives in Utrecht', kind: ' home ' },
      { display: 'Ik woon in Delft', statement: 'Lives in Delft', kind: 'location' },
    ] })));
    const out = await run(cleanFact({ typed: 'woon in amsterdam', country: NL }, OPTS));
    expect(out?.map((v) => v.skillId)).toEqual(['topics/residence', 'topics/residence', 'topics/residence']);
  });

  it('keeps up to ten follow hints, and no more than five fact hints', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `Topic ${i}`);
    server.use(...mockGateway(reply(hot(...many))));
    expect(await run(suggestFollowHints({ country: NL, headlines: ['Rail strike halts trains'] }, OPTS))).toHaveLength(10);
    server.use(...mockGateway(reply({ hints: many })));
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toHaveLength(5);
  });

  it('keeps no more than five hints and three fact versions', async () => {
    server.use(...mockGateway(reply({ hints: ['a', 'b', 'c', 'd', 'e', 'f'], versions: ['1', '2', '3', '4'].map((n) => ({ display: n, statement: `S${n}`, kind: 'family' })) })));
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toHaveLength(5);
    expect(await run(cleanFact({ typed: 'x', country: NL }, OPTS))).toHaveLength(3);
  });

  it('skips offline without a call', async () => {
    useNetworkStore.setState({ isConnected: false });
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toBeNull();
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('skips when the readiness ping said error', async () => {
    useChatReadiness.setState({ status: 'error' });
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toBeNull();
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('skips a call whose signal is already stopped, and empty typed text', async () => {
    const stop = new AbortController();
    stop.abort();
    expect(await run(suggestFactHints({ country: NL }, { language: 'en', signal: stop.signal }))).toBeNull();
    expect(await run(cleanFact({ typed: '  ', country: NL }, OPTS))).toBeNull();
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('gives null after the overall deadline when the gateway never answers', async () => {
    server.use(...mockGateway(() => ({ chunks: ['{}'], headerDelayMs: 120_000 })));
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toBeNull();
  });

  it('gives null when the reader stops it mid-call', async () => {
    server.use(...mockGateway(() => ({ chunks: ['{}'], headerDelayMs: 120_000 })));
    const stop = new AbortController();
    const pending = suggestFactHints({ country: NL }, { language: 'en', signal: stop.signal });
    setTimeout(() => stop.abort(), 2_000);
    expect(await run(pending)).toBeNull();
  });

  it('gives null for a reply that is not the schema', async () => {
    server.use(...mockGateway(() => 'sorry, no'));
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toBeNull();
  });

  it('never reaches the device model', async () => {
    installLlama(tokens({ hints: ['device'] }));
    useMeraProtocolStore.setState({ processingMode: ProcessingMode.Cloud });
    server.use(...mockGateway(reply({ hints: ['cloud'] })));
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toEqual(['cloud']);
    expect(llamaCalls()).toHaveLength(0);
  });
});

describe('on-device mode', () => {
  it('gives the phone only the headlines that hold a typed word, and does not ask it when none does', async () => {
    server.use(news([...Array.from({ length: 60 }, (_, i) => `Storm number ${i} passes`), ['Huurplafond op komst', 'Rent cap on its way', 'nl']]));
    installLlama(tokens({ options: [{ headline: 1, label: 'Huurplafond', search: 'Rent cap' }] }));
    const rows = await complete({ typed: 'huurpl', country: NL, picked: [] }, { language: 'nl' });
    expect(rows?.map((r) => r.label)).toEqual(['huurpl', 'Huurplafond']);
    expect(JSON.stringify(llamaCalls())).not.toContain('Storm number');
    const calls = llamaCalls().length;
    expect(await complete({ typed: 'glasto', country: NL, picked: [] }, { language: 'nl' })).toEqual([{ label: 'glasto', search: 'glasto', own: true }]);
    expect(llamaCalls()).toHaveLength(calls);
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('runs on the phone and never reaches the gateway', async () => {
    installLlama(tokens({ hints: ['device one', 'device two'] }));
    expect(await run(suggestFactHints({ country: NL, place: 'Amsterdam' }, OPTS))).toEqual(['device one', 'device two']);
    expect(llamaCalls()).toHaveLength(1);
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('answers offline: the phone needs no network', async () => {
    installLlama(tokens({ hints: ['offline one'] }));
    useNetworkStore.setState({ isConnected: false });
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toEqual(['offline one']);
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('gives null on a device error and still never reaches the gateway', async () => {
    installLlama({ tokens: [], error: 'ERR_AFM_BUSY' });
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toBeNull();
    expect(gatewayCalls()).toHaveLength(0);
  });

  it('gives null at the deadline and drops a result that lands after it', async () => {
    installLlama({ tokens: [JSON.stringify({ hints: ['late'] })], tokenDelayMs: 15_000 });
    expect(await run(suggestFactHints({ country: NL }, OPTS))).toBeNull();
    expect(gatewayCalls()).toHaveLength(0);
  });
});
