import type { TFunction } from 'i18next';
import { chippableTopicPath, effectivePick, topicKeyLabel, topicLabel, topicSlug, visibleTopics } from '@/lib/explore/topic-filter';

const tp = (id: string, path: string, label = id) => ({ id, path, label, level: 1 });

it('slugs a path', () => {
    expect(topicSlug('/Arts & Entertainment')).toBe('arts_entertainment');
    expect(topicSlug('/Science')).toBe('science');
});

it('label falls back to the server label when no key exists', () => {
    const missing = ((key: string) => key) as unknown as TFunction;
    expect(topicLabel(missing, tp('a', '/Odd Topic', 'Odd'))).toBe('Odd');
    expect(topicLabel((() => 'Politik') as unknown as TFunction, tp('a', '/Politics'))).toBe('Politik');
});

it('visibleTopics drops excluded and zero counts and sorts by count', () => {
    const topics = [tp('a', '/A'), tp('b', '/B'), tp('r', '/Reference'), tp('z', '/Z')];
    const facets = [
        { topicId: 'a', count: 2 },
        { topicId: 'b', count: 9 },
        { topicId: 'r', count: 50 },
        { topicId: 'z', count: 0 },
    ];
    expect(visibleTopics(topics, facets).map((x) => x.topic.id)).toEqual(['b', 'a']);
});

it('effectivePick keeps a pick only with a positive count', () => {
    expect(effectivePick('a', [{ topicId: 'a', count: 1 }])).toBe('a');
    expect(effectivePick('a', [{ topicId: 'a', count: 0 }])).toBeNull();
    expect(effectivePick('a', [])).toBeNull();
    expect(effectivePick(null, [{ topicId: 'a', count: 1 }])).toBeNull();
});

describe('topicKeyLabel: a topic label only from the app, never the server', () => {
    const labels: Record<string, string> = {
        'explore.topic.arts_entertainment': 'Arts & Entertainment',
        'explore.topic.news': 'General news',
        'explore.topic.finance': 'Finance',
    };
    const t = ((key: string) => labels[key] ?? key) as unknown as TFunction;

    it('gives the app label for a chippable path, whatever its case', () => {
        expect(topicKeyLabel(t, '/Arts & Entertainment')).toBe('Arts & Entertainment');
        expect(topicKeyLabel(t, '/FINANCE')).toBe('Finance');
    });

    it('gives null for general news, a never-label path, an unknown key and no path', () => {
        expect(topicKeyLabel(t, '/News')).toBeNull();
        expect(topicKeyLabel(t, '/Reference')).toBeNull();
        expect(topicKeyLabel(t, '/Odd Topic')).toBeNull();
        expect(topicKeyLabel(t, null)).toBeNull();
        expect(chippableTopicPath(null)).toBe(false);
        expect(chippableTopicPath('/Science')).toBe(true);
    });
});
