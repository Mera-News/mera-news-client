// Which content kind a card names, pure. Plain news names none.

export type ShownKind = 'video' | 'audio' | 'podcast' | 'live' | 'opinion';

const SHOWN: readonly ShownKind[] = ['video', 'audio', 'podcast', 'live', 'opinion'];
const LIVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The kind to name for an article, or null. A live story stops being live a day after it was published. */
export function kindToShow(
    kind: string | null | undefined,
    pubDateIso: string | null | undefined,
    nowMs: number,
): ShownKind | null {
    const k = (kind ?? '').trim().toLowerCase() as ShownKind;
    if (!SHOWN.includes(k)) return null;
    if (k !== 'live') return k;
    const published = Date.parse(pubDateIso ?? '');
    return Number.isFinite(published) && nowMs - published < LIVE_MAX_AGE_MS ? k : null;
}
