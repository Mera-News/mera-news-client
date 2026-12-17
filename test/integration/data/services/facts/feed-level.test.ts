// A fact's feed level: written as one metadata key through the registered patchMetadata command.
// Real services on the in-memory DB.
import database from '@/lib/database';
import type FactModel from '@/lib/database/models/Fact';
import {
  appendFactMetadataTopics,
  factFeedLevel,
  markTopicsReviewed,
  patchMetadata,
  removeFactMetadataTopics,
  setFactFeedLevel,
} from '@/lib/database/services/fact-service';
import { addFact } from '@/lib/database/services/fact-service';
import { getRecent } from '@/lib/database/services/persona-change-log-service';
import { testHost } from '@/test/helpers';
import { freezeClock } from '../suggestions/support';

beforeEach(() => freezeClock());

const metaOf = async (id: string) => ((await database.get<FactModel>('facts').find(id)).metadata ?? {}) as Record<string, unknown>;

describe('setFactFeedLevel', () => {
  it('sets the key for medium and high, removes it for low, and keeps the other keys', async () => {
    const fact = await addFact('Follows chess');
    await patchMetadata(fact.id, { topics: ['chess news'], news_stopped: true });

    await setFactFeedLevel(fact.id, 'high');
    expect(await metaOf(fact.id)).toMatchObject({ feed_level: 'high', topics: ['chess news'], news_stopped: true });

    await setFactFeedLevel(fact.id, 'medium');
    expect((await metaOf(fact.id)).feed_level).toBe('medium');

    await setFactFeedLevel(fact.id, 'low');
    const meta = await metaOf(fact.id);
    expect(meta).not.toHaveProperty('feed_level');
    expect(meta).toMatchObject({ topics: ['chess news'], news_stopped: true });
    expect(factFeedLevel(meta as never)).toBe('low');
  });

  it('writes no change-log row', async () => {
    const fact = await addFact('Follows chess');
    const before = (await getRecent(50)).length;
    await setFactFeedLevel(fact.id, 'high');
    expect((await getRecent(50)).length).toBe(before);
  });

  it('with a host sink sends patchMetadata and writes nothing locally', async () => {
    const fact = await addFact('Follows chess');
    const sent: { name: string; args: unknown[] }[] = [];
    testHost.podCommand = async (c) => {
      sent.push(c);
      return {};
    };

    await setFactFeedLevel(fact.id, 'high');

    expect(sent.map((s) => ({ name: s.name, args: s.args }))).toEqual([
      { name: 'patchMetadata', args: [fact.id, { feed_level: 'high' }] },
    ]);
    expect(await metaOf(fact.id)).not.toHaveProperty('feed_level');
  });

  it('with a host sink sends args that survive JSON when setting back to low', async () => {
    const fact = await addFact('Follows chess');
    const sent: { name: string; args: unknown[] }[] = [];
    testHost.podCommand = async (c) => {
      sent.push(c);
      return {};
    };

    await setFactFeedLevel(fact.id, 'low');

    expect(sent[0].args).toStrictEqual(JSON.parse(JSON.stringify(sent[0].args)));
    expect(sent[0].args[1]).toHaveProperty('feed_level');
  });

  it('keeps feed_level when topics and the reviewed stamp are written after it', async () => {
    const fact = await addFact('Follows chess');
    await setFactFeedLevel(fact.id, 'high');
    await appendFactMetadataTopics(fact.id, ['chess news']);
    await markTopicsReviewed(fact.id);
    await removeFactMetadataTopics(fact.id, ['chess news']);
    expect(await metaOf(fact.id)).toMatchObject({ feed_level: 'high' });
  });
});
