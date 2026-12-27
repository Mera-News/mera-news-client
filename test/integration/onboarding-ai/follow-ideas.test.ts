// The first rows of "I want to follow": what the world follows, kept only while Mera's news has it, mixed
// with today's stories. The gateway answers each ask by its message; the news search is the mocked server.
import { resetWorldStories, suggestFollowIdeas, warmWorldStories, WORLD_WAIT_MS } from '@/lib/onboarding-ai/follow-ideas';
import { followPool, resetFollowPool } from '@/lib/onboarding-ai/follow-pool';
import { platform } from '@/lib/platform';
import { useChatReadiness } from '@/lib/llm/prewarm';
import { ProcessingMode } from '@/lib/generated/graphql-types';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { useNetworkStore } from '@/lib/stores/network-store';
import { authState, gatewayCalls, mockGateway, mockGql, sentryCalls, server } from '@/test/helpers';
import { installLlama, llamaCalls } from '@/test/integration/chat/_helpers';
import { fakeClock, resetTransport, run } from '@/test/integration/chat/transport/transport-kit';

const name = (search: string, text?: string) => ({ search, ...(text ? { text } : {}) });
const pick = (headline: number, search: string, over: object = {}) => ({ headline, kind: 'politics', news: 'weeks', search, ...over });

const WORLD = {
  wars: [name('Russia Ukraine war'), name('Israel Gaza war'), name('Sudan civil war')],
  affairs: [name('Trump hush money trial'), name('Epstein files')],
  disputes: [name('US China trade war')],
};
const TODAY = {
  national: [pick(1, 'ASML export rules'), pick(2, 'Bruna bookshops funding')],
  small: [pick(3, 'Meta glasses ban', { kind: 'product' }), pick(4, 'Feyenoord coach search', { kind: 'sport' })],
};
/** Articles the news search finds for each name; a name not listed is over. */
const LIVE: Record<string, number> = { 'Russia Ukraine war': 20, 'Israel Gaza war': 20, 'Sudan civil war': 20, 'Epstein files': 11, 'US China trade war': 20, 'Trump hush money trial': 1 };

const HEADLINES = [
  'ASML hit by new export rules',
  'Bruna bookshops win funding for another year',
  'Ban on Meta glasses takes effect',
  'Feyenoord begins search for a new coach',
  'Rents rise again',
  'Rail strike ends',
];
const searched: { text: string; strictMatch?: boolean }[][] = [];

/** `today` and `world` are the two replies; `found` null leaves the news search failing. */
function serve({ today = TODAY as unknown, world = WORLD as unknown, found = LIVE as Record<string, number> | null, searchMs = 0 } = {}) {
  const search = (variables: Record<string, unknown>) => {
    const topics = (variables.query as { topics: { text: string }[] }).topics;
    searched.push(topics);
    if (!found) throw new Error('down');
    return {
      articleIdsForPersona: {
        topicResults: topics.map((t) => ({ topicText: t.text, articleIds: Array.from({ length: found[t.text] ?? 0 }, (_, i) => `${t.text}-${i}`), matchMeta: [], scopedCounts: [] })),
        headlineResults: [],
      },
    };
  };
  const slow = async (variables: Record<string, unknown>) => {
    if (searchMs) await new Promise((r) => setTimeout(r, searchMs));
    return search(variables);
  };
  server.use(
    ...mockGateway((call) => JSON.stringify(String(call.messages[1].content).startsWith('Country:') ? today : world)),
    mockGql('GetArticleIdsForPersonaForLanguage', slow),
    mockGql('GetArticleIdsForPersona', slow),
  );
}
const suggest = (language = 'en', country = 'Netherlands', headlines = HEADLINES) =>
  run(suggestFollowIdeas({ country: { name: country }, headlines }, { language }));
const ask = async (language = 'en', country = 'Netherlands') => (await suggest(language, country))?.rows.map((r) => r.label) ?? null;

beforeEach(async () => {
  await resetTransport({ signIn: false });
  authState.jwt = 'test-jwt';
  fakeClock();
  useMeraProtocolStore.setState({ processingMode: ProcessingMode.Cloud });
  useNetworkStore.setState({ isConnected: true });
  useChatReadiness.setState({ status: 'idle' });
  resetWorldStories();
  resetFollowPool();
  searched.length = 0;
});

it('opens on a story everyone knows, then a surprise, big and small in turn, and drops a famous one that is over', async () => {
  serve();
  expect(await ask()).toEqual([
    'Russia Ukraine war', 'Meta glasses ban', 'Epstein files', 'Feyenoord coach search',
    'Israel Gaza war', 'ASML export rules', 'Bruna bookshops funding', 'US China trade war',
  ]);
  // The search a follow makes, for the world's names only.
  expect(searched).toHaveLength(1);
  expect(searched[0].map((t) => t.text)).toEqual([...WORLD.wars, ...WORLD.affairs, ...WORLD.disputes].map((s) => s.search));
  expect(searched[0].every((t) => t.strictMatch)).toBe(true);
  // Open to readers without Mera AI access.
  expect(gatewayCalls('chat').map((c) => c.headers['x-mera-lane'])).toEqual(['follow', 'follow']);
});

it.each([
  ['a one-day story', pick(5, 'Christmas supermoon', { news: 'days' })],
  ['a crime', pick(5, 'Rotterdam double murder', { kind: 'crime' })],
  ['an accident', pick(5, 'Huissen factory fire', { kind: 'accident' })],
  ['a place', pick(5, 'Utrecht news')],
  ['a bare word', pick(5, 'Zelensky')],
  ['a headline that was not sent', pick(40, 'Moon base plan')],
  ['a second name for a story already there', pick(5, 'Ukraine peace talks')],
  ['a one-day story, however the model writes it', pick(5, 'Christmas supermoon', { news: 'Days' })],
  ['a crime, however the model writes it', pick(5, 'Rotterdam double murder', { kind: 'Crime ' })],
  ['a kind it was not given', pick(5, 'Rotterdam double murder', { kind: 'violence' })],
  ['a story with no kind', pick(5, 'Rotterdam double murder', { kind: undefined })],
  ['a violent crime called a court case', pick(5, 'Rotterdam double murder trial', { kind: 'court' })],
  ['a story named after a private person', pick(5, 'Jan Bakker fraud case', { kind: 'court', person: 'Private' })],
  ['a search the news index cannot read', pick(5, 'реформа пенсий')],
])('never offers %s', async (_what, row) => {
  serve({ today: { national: [], small: [row, ...TODAY.small] } });
  // Its headline holds every word of it, so the headline check is not what drops it.
  const rows = (await suggest('en', 'Netherlands', HEADLINES.with(4, row.search)))?.rows.map((r) => r.label);
  expect(rows).toContain('Meta glasses ban');
  expect(rows).not.toContain(row.search);
});

it('keeps a product story the model says is over in days', async () => {
  serve({ today: { national: [], small: [pick(3, 'Meta glasses ban', { kind: 'product', news: 'days' })] } });
  expect((await ask())?.[1]).toBe('Meta glasses ban');
});

it('keeps a story named after a public person, and reads its kind in any case', async () => {
  serve({ today: { national: [], small: [pick(1, 'Sam Altman oversight plan', { kind: 'Politics', person: 'public' })] } });
  expect((await suggest('en', 'Netherlands', ['Plan for oversight of Sam Altman']))?.rows[1].label).toBe('Sam Altman oversight plan');
});

it('gives an English reader the English name, also when the model adds one in another language', async () => {
  serve({ today: { national: [], small: [pick(3, 'Meta glasses ban', { text: 'Verbod op Meta-brillen' })] } });
  expect((await ask())?.[1]).toBe('Meta glasses ban');
});

it("keeps two stories that share only the reader's own country", async () => {
  serve({ today: { national: [pick(1, 'India online harms draft'), pick(2, 'India railway plan')], small: [] } });
  const answer = await suggest('en', 'India', ['India drafts online harms law', 'Railway plan for India unveiled']);
  expect(answer?.rows.map((r) => r.label)).toEqual(expect.arrayContaining(['India online harms draft', 'India railway plan']));
});

it("shows the reader's language, searches in English without a year, and leaves out a name not in their script", async () => {
  serve({
    world: { wars: [name('Russia Ukraine war', 'रूस यूक्रेन युद्ध'), name('Israel Gaza war', 'Israel Gaza war')], affairs: [], disputes: [] },
    today: { national: [pick(1, 'minimum wage rise 2027', { text: 'न्यूनतम वेतन 2027' })], small: [] },
  });
  expect((await suggest('hi', 'India', ['Minimum wage to rise']))?.rows).toEqual([
    { label: 'रूस यूक्रेन युद्ध', search: 'Russia Ukraine war' },
    { label: 'न्यूनतम वेतन 2027', search: 'minimum wage rise' },
  ]);
});

it('drops a story its headline does not hold, however well known', async () => {
  serve({ today: { national: [pick(5, 'Glastonbury Tickets'), pick(6, 'rail pay talks')], small: TODAY.small } });
  const rows = await ask();
  expect(rows).toContain('Meta glasses ban');
  expect(rows).not.toContain('Glastonbury Tickets');
  // One shared word is not the story.
  expect(rows).not.toContain('rail pay talks');
});

it.each([
  ['fails', { found: null }],
  ['finds nothing at all', { found: {} }],
  ['is too slow', { searchMs: WORLD_WAIT_MS * 5 }],
])("when the news search %s, shows today's rows alone: no war from memory", async (_what, over) => {
  serve(over);
  const { live } = warmWorldStories('en');
  const answer = await suggest();
  expect(answer?.rows.map((r) => r.label)).toEqual(['ASML export rules', 'Meta glasses ban', 'Bruna bookshops funding', 'Feyenoord coach search']);
  // Not worth keeping: the next ask may have the checked stories.
  expect(answer?.complete).toBe(false);
  // A search still open would answer the next test's identical one.
  await run(live);
});

it("shows the world's checked stories when today's were not named, and keeps neither half as the answer", async () => {
  serve({ today: 'no' });
  expect(await suggest()).toEqual({
    rows: ['Russia Ukraine war', 'US China trade war', 'Epstein files', 'Sudan civil war', 'Israel Gaza war'].map((s) => ({ label: s, search: s })),
    complete: false,
  });
  serve();
  expect((await suggest())?.complete).toBe(true);
});

it.each([['failed', 'no'], ['empty', { national: [], small: [] }]])("asks for today's stories once more after a %s answer", async (_what, first) => {
  serve({ world: 'no' });
  let n = 0;
  server.use(...mockGateway((call) => JSON.stringify(!String(call.messages[1].content).startsWith('Country:') ? 'no' : n++ === 0 ? first : TODAY)));
  expect(await ask()).toEqual(['ASML export rules', 'Meta glasses ban', 'Bruna bookshops funding', 'Feyenoord coach search']);
  expect(n).toBe(2);
});

it('leaves the feed status alone when the check fails: it is no feed sync', async () => {
  const query = jest.spyOn(platform('apollo-client').apolloClient, 'query');
  serve({ found: null });
  await run(warmWorldStories('nl').live);
  await run(warmWorldStories('en').live);
  expect(query.mock.calls.length).toBeGreaterThan(1);
  expect(query.mock.calls.map(([q]) => q.context?.noSyncStatus)).toEqual(query.mock.calls.map(() => true));
  query.mockRestore();
});

it("shows today's rows when the world's stories were not named, and nothing when neither was", async () => {
  serve({ world: 'no' });
  expect(await ask()).toEqual(['ASML export rules', 'Meta glasses ban', 'Bruna bookshops funding', 'Feyenoord coach search']);
  serve({ world: 'no', today: 'no' });
  expect(await ask()).toBeNull();
  // Named, but never found in the news.
  serve({ found: null, today: 'no' });
  expect(await ask()).toBeNull();
});

it('names the world once a day per language, ahead of the rows, and again after a failed check', async () => {
  serve({ found: null });
  await run(warmWorldStories('en').live);
  serve();
  await run(warmWorldStories('en').live);
  expect(await ask()).toContain('Epstein files');
  expect(await ask('en', 'India')).toContain('Epstein files');
  expect(searched).toHaveLength(2);
  expect(gatewayCalls('chat').filter((c) => String(c.messages[1].content).startsWith('Today:'))).toHaveLength(2);
});

it("adds the world's headlines on each checked story to the typed suggestions' pool, late, and once a day", async () => {
  serve();
  const names: string[] = [];
  let down = true;
  server.use(
    mockGql('GetHeadlineTitles', () => ({ worldHeadlines: { headlines: [{ article: { title: 'Rents rise', title_en_internal_only: 'Rents rise', original_language_code: 'en' } }] } })),
    mockGql('SearchNews', (v) => {
      names.push(String(v.query));
      if (down) throw new Error('down');
      return { searchNews: [{ _id: String(v.query), title_en: `${v.query} goes on`, image_url: null, publication_name: null, country_code: null, pubDate: null, score: 1 }] };
    }),
  );
  const titles = async (language = 'en') => (await run(followPool('NL', language), 60_000, 5))?.map((h) => h.en);
  // Nobody waits for them, and a failure is silent.
  expect(await titles()).toEqual(['Rents rise']);
  await run(warmWorldStories('en').live);
  await run(new Promise((r) => setTimeout(r, 500)));
  expect(await titles()).toEqual(['Rents rise']);
  expect(sentryCalls.exceptions).toHaveLength(0);
  down = false;
  names.length = 0;
  expect(await titles('nl')).toEqual(['Rents rise']);
  await run(warmWorldStories('nl').live);
  await run(new Promise((r) => setTimeout(r, 500)));
  const checked = ['Russia Ukraine war', 'Israel Gaza war', 'Sudan civil war', 'Epstein files', 'US China trade war'];
  expect(await titles('nl')).toEqual(['Rents rise', ...checked.map((s) => `${s} goes on`)]);
  await titles('nl');
  // The hush money trial is over, so it is not searched, and no story is searched twice.
  expect(names).toEqual(checked);
});

it("keeps the reader's own title of a headline that is also one of a world story", async () => {
  serve();
  const TALKS = 'Ukraine and Russia talk';
  server.use(
    mockGql('GetHeadlineTitles', () => ({ worldHeadlines: { headlines: [{ article: { title: 'Oekraïne en Rusland praten', title_en_internal_only: TALKS, original_language_code: 'nl' } }] } })),
    mockGql('SearchNews', () => ({ searchNews: [{ _id: 'a', title_en: TALKS, image_url: null, publication_name: null, country_code: null, pubDate: null, score: 1 }] })),
  );
  await run(followPool('NL', 'nl'), 60_000, 5);
  await run(warmWorldStories('nl').live);
  await run(new Promise((r) => setTimeout(r, 500)));
  expect(await run(followPool('NL', 'nl', true), 60_000, 5)).toEqual([{ title: 'Oekraïne en Rusland praten', en: TALKS }]);
});

it.each([
  ['a field that opens names the world stories', ProcessingMode.Cloud, false, 1],
  ['a pause in typing does not', ProcessingMode.Cloud, true, 0],
  ["nor does the phone's own model", ProcessingMode.OnDevice, false, 0],
])('%s', async (_name, processingMode, typing, times) => {
  serve();
  installLlama({ tokens: ['{}'] });
  useMeraProtocolStore.setState({ processingMode });
  await run(followPool('NL', 'en', typing), 60_000, 5);
  await run(new Promise((r) => setTimeout(r, 500)));
  expect(gatewayCalls('chat')).toHaveLength(times);
  expect(searched).toHaveLength(times);
  expect(llamaCalls()).toHaveLength(0);
});
