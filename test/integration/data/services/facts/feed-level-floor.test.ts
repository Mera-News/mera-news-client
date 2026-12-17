// loadSuggestions and the single-row reads put a fact's feed level on each linked row as a floor.
// Real services on the in-memory DB.
import { setFactFeedLevel } from '@/lib/database/services/fact-service';
import { loadSuggestions, getSuggestionByServerId } from '@/lib/database/services/article-suggestion-reads';
import { article, bareLink, freezeClock, interest, matched, seed, toComplete } from '../suggestions/support';

beforeEach(() => freezeClock());

describe('loadSuggestions factLevelFloor', () => {
  async function twoFacts() {
    const x = await interest('I follow chess', ['chess news']);
    const y = await interest('I follow golf', ['golf news']);
    return { x, y, mx: matched(x.topics[0]), my: matched(y.topics[0]) };
  }
  const floors = async () => Object.fromEntries((await loadSuggestions()).map((s) => [s._id, s.factLevelFloor ?? 0]));

  it('takes the most permissive linked fact, and the floor of the one fact otherwise', async () => {
    const { x, mx, my } = await twoFacts();
    await seed([article('both'), article('onlyX')], { topics: { both: [mx, my], onlyX: [mx] } });
    await toComplete('both', 0.7);
    await toComplete('onlyX', 0.7);
    await setFactFeedLevel(x.fact.id, 'high');

    expect(await floors()).toEqual({ both: 0, onlyX: 0.8 });
  });

  it('gives a story sibling of a permissive row the minimum of the story', async () => {
    const { x, y, mx, my } = await twoFacts();
    await seed(
      [article('a', { story_key: 'K' } as never), article('b', { story_key: 'K' } as never), article('c', { story_key: 'Z' } as never)],
      { topics: { a: [mx], b: [my], c: [mx] } },
    );
    for (const id of ['a', 'b', 'c']) await toComplete(id, 0.7);
    await setFactFeedLevel(x.fact.id, 'high');
    expect(y.fact.id).toBeDefined();

    expect(await floors()).toEqual({ a: 0, b: 0, c: 0.8 });
  });

  it('ignores a factless story sibling, which names no fact the reader set to Low', async () => {
    const { x, mx } = await twoFacts();
    await seed([article('linked', { story_key: 'S' } as never), article('headline', { story_key: 'S' } as never)], {
      topics: { linked: [mx] },
    });
    await toComplete('linked', 0.7);
    await toComplete('headline', 0.3);
    await setFactFeedLevel(x.fact.id, 'high');

    expect(await floors()).toEqual({ linked: 0.8, headline: 0 });
  });

  it('reads 0 for a row with no facts and for a link to a fact that is gone', async () => {
    await seed([article('free'), article('gone')]);
    await toComplete('free', 0.7);
    await toComplete('gone', 0.7);
    await bareLink('gone', 'missing-fact');

    expect(await floors()).toEqual({ free: 0, gone: 0 });
  });

  it('applies the floor to a single-row read', async () => {
    const { x, mx } = await twoFacts();
    await seed([article('one')], { topics: { one: [mx] } });
    await toComplete('one', 0.7);
    await setFactFeedLevel(x.fact.id, 'medium');

    expect((await getSuggestionByServerId('one'))?.factLevelFloor).toBe(0.6);
  });
});
