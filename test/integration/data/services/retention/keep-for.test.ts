// "Keep articles for" on a followed story, and the gaps a reconcile records, on the in-memory DB with
// a fake clock. Rows come from the app's own services (follow, feed-sync persist, reconcile, save);
// a story from before the setting existed comes through the real restore path.
import '@/lib/scheduler/tasks/data-cleanup-task';

import { createTopics } from '@/lib/database/services/topic-service';
import { saveSuggestion } from '@/lib/database/services/saved-article-suggestion-service';
import { getTrackedStoryById, stampChecked, trackStory } from '@/lib/database/services/tracked-story-service';
import { AppScheduler } from '@/lib/scheduler/AppScheduler';
import { reconcileTrackedStories } from '@/lib/scheduler/feed-sync/tracked-story-reconcile';
import { useSchedulerStore } from '@/lib/scheduler/scheduler-store';
import { useDatabaseStore } from '@/lib/stores/database-store';
import { useNetworkStore } from '@/lib/stores/network-store';
import { pruneAllStoriesByKeep, setStoryKeepFor } from '@/lib/tracking/track-actions';
import { FOLLOW_LOOKBACK_MS, readKeepFor } from '@/lib/tracking/story-keep';
import { setAppState, useFakeClock } from '@/test/helpers';
import { testHost } from '@/test/helpers/platform-host';
import { landSuggestions, originsById, rawTracked, restoreFaults, restoreRows } from './support';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

const story = async (id: string) => (await getTrackedStoryById(id))!;
const snapshotIds = async (id: string) => (await story(id)).memberSnapshots.map((s) => s.articleId).sort();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

/** A follow, on 2 days unless said; null is the app's own default. */
async function followTopic(text: string, keepFor: '2d' | '1w' | '1m' | 'always' | null = '2d') {
  const [topic] = await createTopics([{ text, weight: 0.85, status: 'active', provenance: 'tracked', highPriority: true }]);
  const created = await trackStory({
    articleId: 'seed',
    title: 'Seed',
    originSurface: 'feed',
    topicId: topic.id,
    topicText: text,
    llmHeadline: text,
    // an unknown publication date: the seed is stored at 0
    initialSnapshot: { articleId: 'seed', title: 'Seed', pubDateMs: 0 },
    keepFor: keepFor ?? undefined,
  });
  return { topicId: topic.id, id: created.id };
}

beforeEach(() => {
  useFakeClock(NOW);
  testHost.podCommand = undefined;
});

afterEach(() => {
  testHost.podCommand = undefined;
  restoreFaults();
});

describe('the setting', () => {
  it('a new follow keeps 1 week; a story from before the setting reads Always and is never pruned', async () => {
    await restoreRows({
      tracked_stories: [
        rawTracked('old', {
          member_article_ids_json: '["a-old"]',
          member_snapshots_json: JSON.stringify([{ articleId: 'a-old', title: 'Old', pubDateMs: NOW - 300 * DAY }]),
        }),
      ],
    });
    const { id } = await followTopic('titan inquiry', null);

    expect((await story(id)).keepFor).toBe('1w');
    expect((await story('old')).keepFor).toBeNull();
    expect(readKeepFor((await story('old')).keepFor)).toBe('always');
    expect(readKeepFor('3d')).toBe('always');

    await pruneAllStoriesByKeep();

    expect(await snapshotIds('old')).toEqual(['a-old']);
  });

  it('a follow rebuilt from its orphaned topic keeps Always', async () => {
    jest.setSystemTime(NOW - HOUR);
    const [topic] = await createTopics([{ text: 'orphan story', weight: 0.85, status: 'active', provenance: 'tracked' }]);
    jest.setSystemTime(NOW);

    await reconcileTrackedStories();

    const { default: database } = await import('@/lib/database');
    const rows = await database.get<any>('tracked_stories').query().fetch();
    const rebuilt = rows.find((r: any) => r.topicId === topic.id);
    expect(rebuilt.originSurface).toBe('rebuilt');
    expect(rebuilt.keepFor).toBe('always');
  });
});

describe('the first keep window after a follow', () => {
  it('takes and keeps older matches, not counted as new, until the window has passed', async () => {
    const { id, topicId } = await followTopic('titan inquiry');
    await landSuggestions(['d4'], { pubDate: ago(4 * DAY) }, topicId);
    await landSuggestions(['d5'], { pubDate: ago(5 * DAY) }, topicId);

    await reconcileTrackedStories();

    expect(await snapshotIds(id)).toEqual(['d4', 'd5', 'seed']);
    expect((await story(id)).unseenCount).toBe(0);
    expect((await originsById()).d5).toBe('tracked_story');

    jest.setSystemTime(NOW + 47 * HOUR);
    await pruneAllStoriesByKeep();
    expect(await snapshotIds(id)).toEqual(['d4', 'd5', 'seed']);

    jest.setSystemTime(NOW + 49 * HOUR);
    expect(await pruneAllStoriesByKeep()).toBe(2);
    await reconcileTrackedStories();
    expect(await snapshotIds(id)).toEqual(['seed']);
  });

  it('keeps the older article a story was followed from', async () => {
    const { id } = await trackStory({
      articleId: 'from',
      title: 'From',
      originSurface: 'detail',
      keepFor: '2d',
      initialSnapshot: { articleId: 'from', title: 'From', pubDateMs: NOW - 4 * DAY },
    });

    await pruneAllStoriesByKeep();
    expect(await snapshotIds(id)).toEqual(['from']);

    jest.setSystemTime(NOW + 49 * HOUR);
    await pruneAllStoriesByKeep();
    expect(await snapshotIds(id)).toEqual([]);
  });

  it('a shorter pick inside it still drops older articles at once', async () => {
    const { id, topicId } = await followTopic('titan inquiry', '1w');
    await landSuggestions(['d10'], { pubDate: ago(10 * DAY) }, topicId);
    await landSuggestions(['d4'], { pubDate: ago(4 * DAY) }, topicId);
    await reconcileTrackedStories();
    expect(await snapshotIds(id)).toEqual(['d10', 'd4', 'seed']);

    await setStoryKeepFor(id, '2d');

    expect(await snapshotIds(id)).toEqual(['seed']);
  });

  it('a restored story counts the window from the time it was followed', async () => {
    const restored = (key: string, followedAgo: number) =>
      rawTracked(key, {
        keep_for: '2d',
        created_at: NOW - followedAgo,
        member_article_ids_json: `["a-${key}"]`,
        member_snapshots_json: JSON.stringify([{ articleId: `a-${key}`, title: key, pubDateMs: NOW - 5 * DAY }]),
      });
    await restoreRows({ tracked_stories: [restored('new', HOUR), restored('old', 3 * DAY)] });

    await pruneAllStoriesByKeep();

    expect(await snapshotIds('new')).toEqual(['a-new']);
    expect(await snapshotIds('old')).toEqual([]);
  });
});

/** A story followed three days ago: its first keep window has passed. */
async function followedEarlier(text: string) {
  jest.setSystemTime(NOW - 3 * DAY);
  const followed = await followTopic(text);
  jest.setSystemTime(NOW);
  return followed;
}

describe('the reconcile', () => {
  it('a 2 day story given an older match keeps its id in the ledger but shows and retains nothing', async () => {
    const { id, topicId } = await followedEarlier('titan inquiry');
    await landSuggestions(['d5'], { pubDate: ago(5 * DAY) }, topicId);
    await landSuggestions(['d1'], { pubDate: ago(1 * DAY) }, topicId);

    await reconcileTrackedStories();

    expect(await snapshotIds(id)).toEqual(['d1', 'seed']);
    expect((await story(id)).memberArticleIds).toEqual(expect.arrayContaining(['d5', 'd1', 'seed']));
    const origins = await originsById();
    expect(origins.d5).toBeUndefined();
    expect(origins.d1).toBe('tracked_story');
  });

  it('only older matches: the ledger grows and nothing counts as new', async () => {
    const { id, topicId } = await followedEarlier('titan inquiry');
    await landSuggestions(['d5'], { pubDate: ago(5 * DAY) }, topicId);
    const before = await story(id);

    await reconcileTrackedStories();

    const after = await story(id);
    expect(after.memberArticleIds).toEqual(expect.arrayContaining(['d5', 'seed']));
    expect(after.unseenCount).toBe(before.unseenCount);
    expect(after.memberSnapshots.map((s) => s.articleId)).toEqual(['seed']);
  });
});

describe('the daily prune', () => {
  beforeEach(() => {
    AppScheduler.dispose();
    setAppState('active');
    useSchedulerStore.setState(useSchedulerStore.getInitialState(), true);
    useNetworkStore.setState({ isConnected: true });
    useDatabaseStore.getState().setReady(true);
  });
  afterEach(() => AppScheduler.dispose());

  it('drops snapshots past the window, keeps the ledger ids, bookmarks and the undated seed, and releases retention', async () => {
    // the older articles joined while still inside the window
    jest.setSystemTime(NOW - 2 * DAY);
    const { id, topicId } = await followTopic('titan inquiry');
    await landSuggestions(['old'], { pubDate: ago(3 * DAY) }, topicId);
    await landSuggestions(['recent'], { pubDate: ago(1 * DAY) }, topicId);
    const [bookmarked] = await landSuggestions(['bookmarked'], { pubDate: ago(3 * DAY) }, topicId);
    await reconcileTrackedStories();
    await saveSuggestion(bookmarked);
    jest.setSystemTime(NOW);
    expect(await snapshotIds(id)).toEqual(['bookmarked', 'old', 'recent', 'seed']);
    expect((await originsById()).old).toBe('tracked_story');

    expect(await AppScheduler.trigger('data-cleanup')).toBe('ran');

    expect(await snapshotIds(id)).toEqual(['bookmarked', 'recent', 'seed']);
    expect((await story(id)).memberArticleIds).toEqual(expect.arrayContaining(['old', 'recent', 'bookmarked', 'seed']));
    const origins = await originsById();
    expect(origins.old).toBeUndefined();
    expect(origins.bookmarked).toBe('suggestion');
    expect(origins.recent).toBe('tracked_story');

    // the suggestion row is still on the device: the next sync does not add it back
    await reconcileTrackedStories();
    expect(await snapshotIds(id)).toEqual(['bookmarked', 'recent', 'seed']);
  });

  it('a paired phone leaves the prune to its pod', async () => {
    jest.setSystemTime(NOW - 2 * DAY);
    const { id, topicId } = await followTopic('titan inquiry');
    await landSuggestions(['old'], { pubDate: ago(3 * DAY) }, topicId);
    await reconcileTrackedStories();
    jest.setSystemTime(NOW);
    testHost.podCommand = jest.fn();

    expect(await pruneAllStoriesByKeep()).toBe(0);

    expect(testHost.podCommand).not.toHaveBeenCalled();
    expect(await snapshotIds(id)).toEqual(['old', 'seed']);
  });
});

describe('changing the setting', () => {
  it('a shorter window drops older articles at once and clamps the new count; a longer one drops nothing', async () => {
    const { id, topicId } = await followTopic('titan inquiry', 'always');
    await landSuggestions(['d10'], { pubDate: ago(10 * DAY) }, topicId);
    await landSuggestions(['d1'], { pubDate: ago(1 * DAY) }, topicId);
    await reconcileTrackedStories();
    expect(await snapshotIds(id)).toEqual(['d1', 'd10', 'seed']);

    expect(await setStoryKeepFor(id, '1w')).toBe(true);
    expect((await story(id)).keepFor).toBe('1w');
    expect(await snapshotIds(id)).toEqual(['d1', 'seed']);
    expect((await originsById()).d10).toBeUndefined();

    expect(await setStoryKeepFor(id, '1m')).toBe(true);
    expect((await story(id)).keepFor).toBe('1m');
    expect(await snapshotIds(id)).toEqual(['d1', 'seed']);
  });

  it('refuses an unknown value', async () => {
    const { id } = await followTopic('titan inquiry');
    expect(await setStoryKeepFor(id, 'forever' as never)).toBe(false);
    expect((await story(id)).keepFor).toBe('2d');
  });
});

describe('check gaps', () => {
  it('records none on the first check or a check within the lookback, and one after a long silence', async () => {
    const { id } = await followTopic('titan inquiry', 'always');
    await stampChecked(id);
    jest.setSystemTime(NOW + HOUR);
    await reconcileTrackedStories();
    expect((await story(id)).checkGaps).toEqual([]);

    const later = NOW + HOUR + 3 * DAY;
    jest.setSystemTime(later);
    await reconcileTrackedStories();

    expect((await story(id)).checkGaps).toEqual([{ fromMs: NOW + HOUR, toMs: later - FOLLOW_LOOKBACK_MS }]);
    expect((await story(id)).lastCheckedAt?.getTime()).toBe(later);
  });
});
