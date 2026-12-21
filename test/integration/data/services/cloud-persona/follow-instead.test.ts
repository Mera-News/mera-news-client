// A follow-instead offer queued by an older build: no build makes one any more, but one already
// queued still shows and its accept still runs on the real tracked-story and fact services. In-memory DB.
import type { ArticleWithClusters } from '@/lib/generated/graphql-types';
import database from '@/lib/database';
import { getScoredDonorRows } from '@/lib/database/services/article-suggestion-reads';
import { batchMarkAsScoredByIds } from '@/lib/database/services/article-suggestion-scoring-writes';
import { addFact, getFacts } from '@/lib/database/services/fact-service';
import {
  acceptProposal,
  followInsteadTakesFact,
  getPendingCount,
  getPendingProposals,
  runHygieneSweep,
} from '@/lib/database/services/hygiene-service';
import { getRecent } from '@/lib/database/services/persona-change-log-service';
import { setSetting } from '@/lib/database/services/setting-service';
import * as topicService from '@/lib/database/services/topic-service';
import { findActiveTrackedId, getActiveForTopicReconcile } from '@/lib/database/services/tracked-story-service';
import { makeFollowStorySubject } from '@/lib/news-harness/follow-story';
import { ACTION_NAMES } from '@/lib/news-harness/persona-management/action-names';
import type { HygieneProposal } from '@/lib/news-harness/persona-management/fact-hygiene';
import { RENDER_GATE } from '@/lib/stores/fact-rows-selector';
import { stepDiff } from '@/lib/scheduler/feed-sync/feed-sync-steps';
import * as tracking from '@/lib/tracking/track-actions';
import { advanceUntilDone, mockGateway, server, useFakeClock } from '@/test/helpers';

import { allRows, article, row, seed, toComplete } from '../suggestions/support';
import { followSearchText } from '@/lib/tracking/follow-search-text';
import {
  DAY,
  T0,
  quietLogger,
  resetCloudPersonaMemory,
  sanityModel,
  seedPersona,
  seedTopics,
  spyOnNotifications,
} from './support';

/** An interest the way chat stores it. */
const interest = async (statement: string, topics: string[], attribute = 'topics') => {
  const fact = await addFact(statement, undefined, { attribute });
  const rows = await seedTopics(fact.id, topics);
  return { fact, topics: rows };
};

let serial = 0;
/** `n` stories that matched a topic in the window, each scored `relevance`. */
async function stories(topic: { id: string; text: string }, n: number, relevance = 0.2, over: Partial<ArticleWithClusters> = {}) {
  const ids = Array.from({ length: n }, () => `s${(serial += 1)}`);
  const articles = ids.map((id) => article(id, { story_key: id, title_en: `Unrelated headline ${id}`, ...over } as Partial<ArticleWithClusters>));
  await seed(articles, { topics: Object.fromEntries(ids.map((id) => [id, [{ topicId: topic.id, text: topic.text }]])) as never });
  for (const id of ids) await toComplete(id, relevance);
  return ids;
}

/** The offer exactly as older builds queued it: a flood moves one topic, a no-stake offer takes the fact. */
async function queueOffer(fact: { id: string; statement: string }, topics: { id: string; text: string }[], noStake: boolean) {
  const label = noStake ? fact.statement.split(' ').slice(1).join(' ') : topics[0].text;
  const offer: HygieneProposal = {
    id: noStake ? `follow_instead:fact:${fact.id}` : `follow_instead:topic:${label.toLowerCase()}`,
    kind: 'follow_instead',
    subject: { facts: [fact.statement], topics: [label] },
    targetFactIds: [fact.id],
    targetTopicIds: topics.map((t) => t.id).sort(),
    ops: [
      { type: 'follow_story', label, searchText: label, subject: { ...makeFollowStorySubject(), surface: 'follow-instead' } },
      ...(noStake
        ? [{ type: 'delete_fact' as const, factId: fact.id }]
        : topics.map((t) => ({ type: 'persona_action' as const, action: { action_type: ACTION_NAMES.RETIRE_TOPIC, topicId: t.id } }))),
    ],
    invertible: !noStake,
  };
  await setSetting('hygiene_pending_proposals', JSON.stringify([offer]));
  return offer;
}

let logs: ReturnType<typeof quietLogger>;
let notified: ReturnType<typeof spyOnNotifications>;
let syncNow: jest.SpyInstance;

beforeEach(async () => {
  logs = quietLogger();
  notified = spyOnNotifications();
  resetCloudPersonaMemory();
  useFakeClock(T0);
  server.use(...mockGateway(sanityModel(() => false)));
  syncNow = jest.spyOn(tracking, 'syncFollowedStoryNow').mockResolvedValue();
});
afterEach(() => {
  syncNow.mockRestore();
  notified.restore();
  logs.restore();
});

const accept = (id: string) => advanceUntilDone(acceptProposal(id));

/** The four-fact account, one fact standing in for each. */
async function fourFacts() {
  const out = [];
  for (const [statement, text] of [
    ['Follows technology news', 'artificial intelligence'],
    ['Follows world politics news', 'united nations'],
    ['Follows climate news', 'climate policy'],
    ['Follows football', 'premier league'],
  ]) {
    const seeded = await interest(statement, [text]);
    await stories(seeded.topics[0], 21, RENDER_GATE - 0.02);
    out.push(seeded);
  }
  await queueOffer(out[3].fact, out[3].topics, true);
  return out;
}

/** One flooded topic on a non-interest fact, three quiet topics that do reach the Feed. */
async function flooded() {
  const pop = await interest('Works at a record label', ['katseye', 'streaming royalties'], 'employer');
  await stories(pop.topics[0], 40);
  await stories(pop.topics[1], 3, 0.8);
  for (const text of ['cricket', 'harbour']) {
    const other = await interest(`Works on ${text}`, [text], 'profession');
    await stories(other.topics[0], 3, 0.8);
  }
  await queueOffer(pop.fact, [pop.topics[0]], false);
  return pop;
}

describe('the weekly sweep leaves a queued offer alone', () => {
  it('a full sweep keeps it first', async () => {
    await fourFacts();
    const [offer] = await getPendingProposals();
    await seedPersona(10);

    await advanceUntilDone(runHygieneSweep({ now: T0, force: true }));

    expect((await getPendingProposals())[0].id).toBe(offer.id);
  });

  it('a sweep that bailed on the size gate keeps it too', async () => {
    await fourFacts();
    const [offer] = await getPendingProposals();

    await advanceUntilDone(runHygieneSweep({ now: T0, force: true }));

    expect((await getPendingProposals()).map((p) => p.id)).toEqual([offer.id]);
  });
});

describe('accept', () => {
  it('a flood follows first, retires the one topic undoably, syncs last and settles', async () => {
    const pop = await flooded();
    const [offer] = await getPendingProposals();
    const retire = jest.spyOn(topicService, 'retire');

    const res = await accept(offer.id);

    expect(res).toMatchObject({ applied: true, ok: true });
    expect(await findActiveTrackedId({ stableClusterId: null, articleId: '', searchText: 'katseye' })).not.toBeNull();
    expect((await getActiveForTopicReconcile()).map((s) => s.topicId)).toHaveLength(1);
    expect((await topicService.getByFact(pop.fact.id)).find((t) => t.text === 'katseye')?.status).toBe('retired');
    expect((await getFacts()).map((f) => f.id)).toContain(pop.fact.id);
    const log = await getRecent(5);
    expect(log[0]).toMatchObject({ actionType: 'retire_topic', source: 'digest' });
    expect(await getPendingProposals()).toEqual([]);
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(syncNow.mock.invocationCallOrder[0]).toBeGreaterThan(retire.mock.invocationCallOrder[0]);
    retire.mockRestore();
  });

  it('a failed follow removes nothing and keeps the proposal', async () => {
    const pop = await flooded();
    const [offer] = await getPendingProposals();
    const mint = jest.spyOn(topicService, 'createTopics').mockRejectedValueOnce(new Error('no write'));

    const res = await accept(offer.id);
    mint.mockRestore();

    expect(res).toMatchObject({ applied: false, ok: false });
    expect((await topicService.getByFact(pop.fact.id)).every((t) => t.status === 'active')).toBe(true);
    expect((await getPendingProposals()).map((p) => p.id)).toEqual([offer.id]);
    expect(await getActiveForTopicReconcile()).toEqual([]);
    expect(syncNow).not.toHaveBeenCalled();
  });

  it('a follow that throws removes nothing and keeps the proposal', async () => {
    const pop = await flooded();
    const [offer] = await getPendingProposals();
    const follow = jest.spyOn(tracking, 'trackStoryWithProposal').mockRejectedValueOnce(new Error('no write'));

    const res = await accept(offer.id);
    follow.mockRestore();

    expect(res).toMatchObject({ applied: false, ok: false });
    expect((await topicService.getByFact(pop.fact.id)).every((t) => t.status === 'active')).toBe(true);
    expect(await getPendingCount()).toBe(1);
  });

  it('a retire that fails keeps the proposal, and a second tap finishes without a second story', async () => {
    const pop = await flooded();
    const [offer] = await getPendingProposals();
    const retire = jest.spyOn(topicService, 'retire').mockRejectedValueOnce(new Error('no write'));

    expect(await accept(offer.id)).toMatchObject({ applied: false, ok: false });
    expect(await getPendingCount()).toBe(1);
    retire.mockRestore();

    expect(await accept(offer.id)).toMatchObject({ applied: true, ok: true });
    expect(await getActiveForTopicReconcile()).toHaveLength(1);
    expect((await topicService.getByFact(pop.fact.id)).find((t) => t.text === 'katseye')?.status).toBe('retired');
  });

  it('a topic the reader removed after the sweep still lets the follow land', async () => {
    const pop = await flooded();
    const [offer] = await getPendingProposals();
    await database.write(async () => {
      await (await database.get('topics').find(pop.topics[0].id)).destroyPermanently();
    });

    expect(await accept(offer.id)).toMatchObject({ applied: true, ok: true });

    expect(await getActiveForTopicReconcile()).toHaveLength(1);
    expect(await getPendingProposals()).toEqual([]);
  });

  it('the fact\'s last active topic takes the fact: the dialog can say so, and there is no retire row to undo', async () => {
    const pop = await flooded();
    const [offer] = await getPendingProposals();
    expect(await followInsteadTakesFact(offer)).toBe(false);
    await topicService.retire(pop.topics[1].id);
    expect(await followInsteadTakesFact(offer)).toBe(true);

    expect(await accept(offer.id)).toMatchObject({ applied: true, ok: true });

    expect((await getFacts()).map((f) => f.id)).not.toContain(pop.fact.id);
    const log = await getRecent(5);
    expect(log.map((l) => l.actionType)).not.toContain('retire_topic');
    expect(log[0]).toMatchObject({ actionType: 'hygiene_delete_fact', source: 'digest' });
  });

  it('a no-stake offer takes the fact and all its topics, and leaves the followed topic retrieving', async () => {
    const seeded = await fourFacts();
    const [offer] = await getPendingProposals();
    const fact = seeded.find((s) => s.fact.id === offer.targetFactIds[0])!;
    expect(await followInsteadTakesFact(offer)).toBe(true);

    expect(await accept(offer.id)).toMatchObject({ applied: true, ok: true });

    expect((await getFacts()).map((f) => f.id)).not.toContain(fact.fact.id);
    expect(await topicService.getByFact(fact.fact.id)).toEqual([]);
    // The followed topic searches without filler words ("world politics news" as "world politics").
    expect((await topicService.getActive()).find((t) => t.provenance === 'tracked')?.text).toBe(
      followSearchText(fact.fact.statement.replace('Follows ', '')),
    );
    expect(syncNow).toHaveBeenCalledTimes(1);
  });
});

describe('the two open questions', () => {
  it('purged article ids come back on the next sync, free, through the followed topic alone', async () => {
    const seeded = await fourFacts();
    const [offer] = await getPendingProposals();
    const fact = seeded.find((s) => s.fact.id === offer.targetFactIds[0])!;
    const ids = (await allRows()).filter((r) => r.matchedTopicsJson?.includes(fact.topics[0].id)).map((r) => r.id);
    await accept(offer.id);
    expect((await allRows()).map((r) => r.id)).toEqual(expect.not.arrayContaining(ids));

    const ctx = { signal: new AbortController().signal, log: () => {} } as never;
    const diff = await stepDiff(
      {
        serverArticleIds: ids,
        articleToTopicTexts: new Map(ids.map((id) => [id, ['football']])),
        freeTopicTexts: new Set(['football']),
      },
      ctx,
    );

    expect([...diff.storyIds!].sort()).toEqual([...ids].sort());
    expect(diff.personaIds).toEqual([]);
  });

  it('a retired topic purges nothing: its rows stay, so no id comes back through the diff', async () => {
    const pop = await flooded();
    const [offer] = await getPendingProposals();
    const before = (await allRows()).length;
    expect(pop.topics).toHaveLength(2);

    await accept(offer.id);

    expect((await allRows()).length).toBe(before);
  });

  it('a relevance-0 row a followed story brought in is no donor, so it cannot spread to a sibling', async () => {
    const { topics } = await interest('Follows football', ['premier league']);
    const [followedOnly] = await stories(topics[0], 1);
    await database.write(async () => {
      const r = await row(followedOnly);
      await r.update((x) => {
        x.status = 'unscored';
        x.scoredAt = null;
        x.relevance = 0;
      });
    });
    await batchMarkAsScoredByIds([followedOnly]);

    expect((await row(followedOnly)).status).toBe('complete');
    expect((await getScoredDonorRows(T0 - 2 * DAY)).map((d) => d.id)).not.toContain(followedOnly);
  });
});
