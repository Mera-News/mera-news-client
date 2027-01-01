// How long a followed story keeps its articles, and the stretches the device could not check it.
// Pure: no database, no platform.

import type { TrackedStoryMemberSnapshot } from '../algorithms/tracked-story-snapshots';

export type StoryKeepFor = '2d' | '1w' | '1m' | 'always';

export const STORY_KEEP_FOR_VALUES: readonly StoryKeepFor[] = ['2d', '1w', '1m', 'always'];

/** What a new follow keeps when the reader picks nothing. */
export const DEFAULT_KEEP_FOR: StoryKeepFor = '2d';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS: Record<Exclude<StoryKeepFor, 'always'>, number> = { '2d': 2 * DAY_MS, '1w': 7 * DAY_MS, '1m': 30 * DAY_MS };

/** How far back the server answers EVERY kind of followed-story match. Vector matches on a followed
 *  topic reach further back (the server's story keep), but place-name and other matches still end
 *  at 48h, so a device silent for longer than this may have missed some: the gap uses 48h on purpose. */
export const FOLLOW_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** Most gaps a story remembers, newest kept. */
export const MAX_CHECK_GAPS = 20;

export interface StoryCheckGap {
  fromMs: number;
  toMs: number;
}

export const isStoryKeepFor = (raw: unknown): raw is StoryKeepFor =>
  STORY_KEEP_FOR_VALUES.includes(raw as StoryKeepFor);

/** The stored column read as a setting. NULL (every follow made before the setting existed, an old
 *  backup) and any unknown value read as 'always', so nothing a reader already has is pruned. */
export const readKeepFor = (raw: string | null | undefined): StoryKeepFor => (isStoryKeepFor(raw) ? raw : 'always');

/** Articles published before this are dropped; null keeps everything. */
export const keepCutoffMs = (keepFor: StoryKeepFor, now: number): number | null =>
  keepFor === 'always' ? null : now - KEEP_MS[keepFor];

/** The cutoff a story is kept by. None during its first window after the follow: the news it was
 *  followed with stays that long, however old it is.
 *  shortcut: a shorter pick does not end that window for an older article first matched after the pick;
 *  ending it needs the time of the pick stored on the story. */
export const storyCutoffMs = (keepFor: StoryKeepFor, followedAtMs: number, now: number): number | null => {
  const cutoff = keepCutoffMs(keepFor, now);
  return cutoff != null && followedAtMs > cutoff ? null : cutoff;
};

/** Coerce the persisted gap JSON column into a clean array. */
export const sanitizeGaps = (raw: unknown): StoryCheckGap[] =>
  Array.isArray(raw)
    ? raw.filter(
        (g): g is StoryCheckGap =>
          !!g && Number.isFinite((g as StoryCheckGap).fromMs) && Number.isFinite((g as StoryCheckGap).toMs),
      )
    : [];

/** The gaps after a check at `now`, given the previous check. A first check (no previous) records
 *  nothing; a check within the lookback of the previous one leaves the list as it was. */
export function gapsAfterCheck(gaps: StoryCheckGap[], prevMs: number | null, now: number): StoryCheckGap[] {
  const toMs = now - FOLLOW_LOOKBACK_MS;
  if (prevMs == null || !(prevMs < toMs)) return gaps;
  return [...gaps, { fromMs: prevMs, toMs }].slice(-MAX_CHECK_GAPS);
}

export interface StoryPrune {
  snapshots: TrackedStoryMemberSnapshot[];
  unseenCount: number;
  gaps: StoryCheckGap[];
  removedIds: string[];
}

/**
 * Drop snapshots published before `cutoffMs`, except an unknown date (0, the follow's seed) and the
 * `exemptIds` (the reader's bookmarks). The member id ledger is not touched here: the caller keeps
 * it, so the reconcile never adds a pruned article back. After a removal the unseen count is clamped
 * to what is kept (a story pruned to empty shows no "new" badge). Also
 * drops gaps that ended before the cutoff. Null when nothing changes.
 */
export function planStoryPrune(
  row: { snapshots: TrackedStoryMemberSnapshot[]; unseenCount: number; gaps: StoryCheckGap[] },
  cutoffMs: number,
  exemptIds: ReadonlySet<string>,
): StoryPrune | null {
  const removedIds: string[] = [];
  const snapshots = row.snapshots.filter((s) => {
    const keep = !s.pubDateMs || s.pubDateMs >= cutoffMs || exemptIds.has(s.articleId);
    if (!keep) removedIds.push(s.articleId);
    return keep;
  });
  const gaps = row.gaps.filter((g) => g.toMs >= cutoffMs);
  if (removedIds.length === 0 && gaps.length === row.gaps.length) return null;
  const unseenCount = removedIds.length > 0 ? Math.min(row.unseenCount, snapshots.length) : row.unseenCount;
  return { snapshots, unseenCount, gaps, removedIds };
}
