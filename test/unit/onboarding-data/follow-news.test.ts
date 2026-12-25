// The articles of a new follow: held until its search is done, then fixed in place, later finds below.
import { buildOnboardingNewsGroups, FOLLOW_HOLD_MS, withShown, type NewsGroupInput, type ShownFollows } from '@/lib/onboarding-data/news-groups';
import type { ForYouSuggestion } from '@/lib/stores/for-you-store';

const FOLLOWED = Date.parse('2026-11-30T12:00:00Z');
const row = (id: string, ageH: number, over: Partial<ForYouSuggestion> = {}) =>
    ({
        _id: id,
        articleId: id,
        status: 'complete',
        clusters: [],
        createdAt: new Date(FOLLOWED - ageH * 3_600_000).toISOString(),
        matchedTopics: [{ topicId: 't', text: 'x' }],
        factIds: [],
        ...over,
    }) as unknown as ForYouSuggestion;

/** One page over time: each call is a rebuild, and returns the ids it draws. */
function page() {
    let shown: ShownFollows = new Map();
    return (suggestions: ForYouSuggestion[], over: { afterMs?: number; searched?: boolean } = {}) => {
        const { afterMs = 1_000, searched = false } = over;
        const input: NewsGroupInput = {
            world: { status: 'loading', articles: [] },
            country: null,
            suggestions,
            facts: [],
            stories: [{ id: 's', label: 'S', topicId: 't', memberIds: [], createdAt: FOLLOWED, checkedAt: searched ? FOLLOWED + 500 : null }],
            now: FOLLOWED + afterMs,
            syncedFrom: searched ? FOLLOWED + 100 : null,
            shown,
        };
        const groups = buildOnboardingNewsGroups(input);
        shown = withShown(shown, groups);
        // Drawing again from what was just shown changes nothing, so the hook settles.
        expect(withShown(shown, buildOnboardingNewsGroups({ ...input, shown }))).toBe(shown);
        return { status: groups[0].status, ids: groups[0].cards.map((c) => (c.kind === 'row' ? c.suggestion._id : '')) };
    };
}

it('waits for the search to finish, then shows the final list', () => {
    const draw = page();
    expect(draw([row('a', 5)])).toEqual({ status: 'loading', ids: [] });
    expect(draw([row('a', 5), row('b', 1)], { searched: true })).toEqual({ status: 'ready', ids: ['b', 'a'] });
});

it('a slow search shows what it has, and later finds go below', () => {
    const draw = page();
    const first = [row('a', 5), row('b', 6, { storyKey: 'k' })];
    expect(draw(first, { afterMs: FOLLOW_HOLD_MS - 1 }).ids).toEqual([]);
    expect(draw(first, { afterMs: FOLLOW_HOLD_MS }).ids).toEqual(['a', 'b']);
    // Newer articles, one of them another copy of a story already on screen.
    const later = [...first, row('c', 2), row('d', 1), row('b2', 1, { storyKey: 'k' })];
    expect(draw(later, { afterMs: 20_000, searched: true }).ids).toEqual(['a', 'b', 'd', 'c']);
});

it('an article keeps its place once read, and leaves only when it is excluded', () => {
    const draw = page();
    draw([row('a', 1), row('b', 2)], { searched: true });
    expect(draw([row('a', 1, { status: 'already_read' }), row('b', 2)], { searched: true }).ids).toEqual(['a', 'b']);
    expect(draw([row('a', 1, { status: 'excluded' }), row('b', 2)], { searched: true }).ids).toEqual(['b']);
});
