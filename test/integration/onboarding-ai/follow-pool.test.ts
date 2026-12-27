// The headlines typed suggestions come from, fetched from the mocked server and kept on the phone.
import { addBrowsePlace, regionOf } from '@/lib/explore/browse-places';
import { followPool, resetFollowPool } from '@/lib/onboarding-ai/follow-pool';
import { platform } from '@/lib/platform';
import { authState, mockGql, server } from '@/test/helpers';
import { resetTransport } from '@/test/integration/chat/transport/transport-kit';

const article = (title: string, en: string, language: string) => ({ _id: title, title, title_en_internal_only: en, original_language_code: language });
const lists = (country: object[], world: object[]) =>
  mockGql('GetHeadlineTitles', (v) => ({ worldHeadlines: { headlines: (v.countryCode ? country : world).map((a) => ({ article: a })) } }));

beforeEach(async () => {
  await resetTransport({ signIn: false });
  authState.jwt = 'test-jwt';
  resetFollowPool();
});

it("holds the added towns', the country's and the world's headlines once each, in the reader's language or in English, never a third", async () => {
  const DUTCH = article('Kabinet valt', 'Cabinet falls', 'nl');
  server.use(
    lists([DUTCH, article('Tűzszünet Ukrajnában', 'Truce in Ukraine', 'hu')], [DUTCH, article('Rents rise', 'Rents rise', 'en')]),
    mockGql('GetArticlesForPlace', (v) => ({
      articlesForPlace: {
        articles: v.city === 'deventer' ? [article('Brug dicht', 'Bridge closed', 'nl')] : [],
        levels: ['CITY'],
        pageInfo: { endCursor: null, hasNextPage: false, pageSize: 50 },
      },
    })),
  );
  const town = { countryCode: 'NL', region: 'Overijssel', city: 'Deventer', normalized: 'deventer' };
  await addBrowsePlace(town);
  // A town's list holds its region's news already.
  const region = jest.fn();
  server.use(mockGql('GetArticlesForRegion', region));
  await addBrowsePlace(regionOf(town)!);
  let requests = 0;
  const count = () => void requests++;
  server.events.on('request:start', count);
  const pool = await followPool('NL', 'nl', true);
  const once = requests;
  expect(pool).toEqual([
    { title: 'Brug dicht', en: 'Bridge closed' },
    { title: 'Kabinet valt', en: 'Cabinet falls' },
    { title: 'Truce in Ukraine', en: 'Truce in Ukraine' },
    { title: 'Rents rise', en: 'Rents rise' },
  ]);
  expect(await followPool('NL', 'nl', true)).toEqual(pool);
  expect(requests).toBe(once);
  expect(region).not.toHaveBeenCalled();
  server.events.removeListener('request:start', count);
});

it('serves the list that came when the other failed, and asks again next time', async () => {
  let world = 0;
  server.use(mockGql('GetHeadlineTitles', (v) => {
    if (!v.countryCode && world++ === 0) throw new Error('down');
    return { worldHeadlines: { headlines: [{ article: article(v.countryCode ? 'Rents rise' : 'Truce holds', v.countryCode ? 'Rents rise' : 'Truce holds', 'en') }] } };
  }));
  expect(await followPool('NL', 'en')).toHaveLength(1);
  expect(await followPool('NL', 'en')).toHaveLength(2);
});

it('fetches in the background: a failure is shown and reported nowhere', async () => {
  const query = jest.spyOn(platform('apollo-client').apolloClient, 'query');
  server.use(mockGql('GetHeadlineTitles', () => { throw new Error('down'); }), mockGql('GetArticlesForPlace', () => { throw new Error('down'); }));
  await addBrowsePlace({ countryCode: 'NL', region: 'Overijssel', city: 'Deventer', normalized: 'deventer' });
  expect(await followPool('NL', 'en')).toBeNull();
  expect(query.mock.calls.map(([q]) => q.context?.bestEffort)).toEqual([true, true, true]);
  query.mockRestore();
});
