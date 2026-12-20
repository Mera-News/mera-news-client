// Card metadata (byline, topic path, content kind, image credit) on article_suggestions: stored
// at insert from the hydrated article, read back on the suggestion, and copied by both saves.
import { loadSuggestions } from '@/lib/database/services/article-suggestion-reads';
import {
  loadSavedItems,
  saveStandaloneArticle,
  saveSuggestion,
} from '@/lib/database/services/saved-article-suggestion-service';
import type { NewsArticle } from '@/lib/generated/graphql-types';
import { article, freezeClock, seed } from './support';

beforeEach(() => freezeClock());

const META = {
  creator: 'Ana Ruiz, Tom Berg',
  topic_path: '/Finance',
  content_kind: 'podcast',
  image_credit: '© Harbour Photo',
};
const EXPECTED = { author: 'Ana Ruiz, Tom Berg', topicPath: '/Finance', kind: 'podcast', imageCredit: '© Harbour Photo' };
const NONE = { author: null, topicPath: null, kind: null, imageCredit: null };

const suggestion = async (id: string) => (await loadSuggestions()).find((s) => s._id === id)!;

describe('card metadata on a stored suggestion', () => {
  it('lands on the row and reads back on the suggestion', async () => {
    await seed([article('a', META)]);
    expect(await suggestion('a')).toMatchObject(EXPECTED);
  });

  it('reads null for an article the server sent without it', async () => {
    await seed([article('a')]);
    expect(await suggestion('a')).toMatchObject(NONE);
  });

  it('saving the suggestion copies the metadata onto the saved row', async () => {
    await seed([article('a', META)]);
    await saveSuggestion(await suggestion('a'));
    const [item] = await loadSavedItems();
    expect(item.origin).toBe('suggestion');
    expect(item.origin === 'suggestion' && item.suggestion).toMatchObject(EXPECTED);
  });

  it('saving a standalone article copies its creator and metadata and gives them back on the article', async () => {
    const standalone = {
      _id: 'art-1',
      title: 'Harbour fees rise',
      article_url: 'https://example.com/a',
      pubDate: '2026-10-09T10:00:00.000Z',
      ...META,
    } as NewsArticle;
    await saveStandaloneArticle(standalone);
    const [item] = await loadSavedItems();
    expect(item.origin).toBe('article');
    expect(item.origin === 'article' && item.article).toMatchObject(META);
  });
});
