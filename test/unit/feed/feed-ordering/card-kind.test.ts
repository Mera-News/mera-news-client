import { kindToShow } from '@/lib/feed-ordering/card-kind';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const H = 60 * 60 * 1000;

it('shows the kinds that are not plain news, whatever their case', () => {
    for (const kind of ['video', 'audio', 'podcast', 'opinion']) expect(kindToShow(kind, ago(H), NOW)).toBe(kind);
    expect(kindToShow('VIDEO', ago(H), NOW)).toBe('video');
});

it('shows nothing for plain news, an unknown or blank kind', () => {
    for (const kind of ['news', 'gallery', '', '  ', null, undefined]) expect(kindToShow(kind, ago(H), NOW)).toBeNull();
});

it('shows live only for under a day, and never on an unreadable date', () => {
    expect(kindToShow('live', ago(24 * H - 60_000), NOW)).toBe('live');
    expect(kindToShow('live', ago(24 * H), NOW)).toBeNull();
    expect(kindToShow('live', 'not a date', NOW)).toBeNull();
    expect(kindToShow('live', null, NOW)).toBeNull();
});
