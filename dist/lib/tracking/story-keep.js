"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.STORY_KEEP_FOR_VALUES = exports.MAX_CHECK_GAPS = exports.FOLLOW_LOOKBACK_MS = exports.DEFAULT_KEEP_FOR = void 0;
exports.gapsAfterCheck = gapsAfterCheck;
exports.keepCutoffMs = exports.isStoryKeepFor = void 0;
exports.planStoryPrune = planStoryPrune;
exports.sanitizeGaps = exports.readKeepFor = void 0;
// How long a followed story keeps its articles, and the stretches the device could not check it.
// Pure: no database, no platform.

const STORY_KEEP_FOR_VALUES = exports.STORY_KEEP_FOR_VALUES = ['2d', '1w', '1m', 'always'];

/** What a new follow keeps when the reader picks nothing. */
const DEFAULT_KEEP_FOR = exports.DEFAULT_KEEP_FOR = '2d';
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = {
  '2d': 2 * DAY_MS,
  '1w': 7 * DAY_MS,
  '1m': 30 * DAY_MS
};

/** How far back the server answers EVERY kind of followed-story match. Vector matches on a followed
 *  topic reach further back (the server's story keep), but place-name and other matches still end
 *  at 48h, so a device silent for longer than this may have missed some: the gap uses 48h on purpose. */
const FOLLOW_LOOKBACK_MS = exports.FOLLOW_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** Most gaps a story remembers, newest kept. */
const MAX_CHECK_GAPS = exports.MAX_CHECK_GAPS = 20;
const isStoryKeepFor = raw => STORY_KEEP_FOR_VALUES.includes(raw);

/** The stored column read as a setting. NULL (every follow made before the setting existed, an old
 *  backup) and any unknown value read as 'always', so nothing a reader already has is pruned. */
exports.isStoryKeepFor = isStoryKeepFor;
const readKeepFor = raw => isStoryKeepFor(raw) ? raw : 'always';

/** Articles published before this are dropped; null keeps everything. */
exports.readKeepFor = readKeepFor;
const keepCutoffMs = (keepFor, now) => keepFor === 'always' ? null : now - KEEP_MS[keepFor];

/** Coerce the persisted gap JSON column into a clean array. */
exports.keepCutoffMs = keepCutoffMs;
const sanitizeGaps = raw => Array.isArray(raw) ? raw.filter(g => !!g && Number.isFinite(g.fromMs) && Number.isFinite(g.toMs)) : [];

/** The gaps after a check at `now`, given the previous check. A first check (no previous) records
 *  nothing; a check within the lookback of the previous one leaves the list as it was. */
exports.sanitizeGaps = sanitizeGaps;
function gapsAfterCheck(gaps, prevMs, now) {
  const toMs = now - FOLLOW_LOOKBACK_MS;
  if (prevMs == null || !(prevMs < toMs)) return gaps;
  return [...gaps, {
    fromMs: prevMs,
    toMs
  }].slice(-MAX_CHECK_GAPS);
}
/**
 * Drop snapshots published before `cutoffMs`, except an unknown date (0, the follow's seed) and the
 * `exemptIds` (the reader's bookmarks). The member id ledger is not touched here: the caller keeps
 * it, so the reconcile never adds a pruned article back. After a removal the unseen count is clamped
 * to what is kept (a story pruned to empty shows no "new" badge). Also
 * drops gaps that ended before the cutoff. Null when nothing changes.
 */
function planStoryPrune(row, cutoffMs, exemptIds) {
  const removedIds = [];
  const snapshots = row.snapshots.filter(s => {
    const keep = !s.pubDateMs || s.pubDateMs >= cutoffMs || exemptIds.has(s.articleId);
    if (!keep) removedIds.push(s.articleId);
    return keep;
  });
  const gaps = row.gaps.filter(g => g.toMs >= cutoffMs);
  if (removedIds.length === 0 && gaps.length === row.gaps.length) return null;
  const unseenCount = removedIds.length > 0 ? Math.min(row.unseenCount, snapshots.length) : row.unseenCount;
  return {
    snapshots,
    unseenCount,
    gaps,
    removedIds
  };
}