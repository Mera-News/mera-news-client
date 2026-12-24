// feed-entries — pure display-ORDER for the Feed tab (RN-free, unit-tested).
//
// The persisted `feed-order-store.order` is the insert-only source of truth for
// which stories exist and how new arrivals stack. At render the Feed turns that
// into a static prefix plus a re-ranking remainder:
//
//   [ PINNED PREFIX — what the user has already read past, in reading order ]
//   [ tier 0 unseen — priority × freshness; new arrivals land here ]
//   [ tier 1 seen but not opened ]
//   [ tier 2 opened ]
//
// Nothing is ever removed. A read card SINKS to the bottom, it does not
// disappear, so the user can always scroll on to re-read everything. There used
// to be an in-list divider card at each tier boundary (plus a third copy as the
// end-of-list footer) — the user reported its position wasn't reliable, so all
// three were collapsed into ONE card, the end-of-list footer only (see
// AllCaughtUpCard). This module still computes the tiers — they still decide
// ORDER — it just no longer places anything AT a boundary.
//
// The three tiers come from two signals (see `seenTierOf`): the card's own
// LIFECYCLE STATE (`skipped` = dwelt on for DWELL_READ_SECONDS, `viewed` =
// interacted with) and an exact-article OPEN. Deliberately NOT the cluster-wide
// opened set: a `stableClusterId` identifies an ONGOING story, so a brand-new
// article would be pre-sunk merely because the user read a DIFFERENT article in
// the same story up to 30 days ago.
//
// Within tier 0 Low stories come after High and Medium, each group sorts by
// priority × freshness, and a story whose card is still waiting for its note
// sinks to the end of its group; see the freshness and
// pending-note blocks below, the two places this module knowingly departs from
// the shared banding rule.
//
// STABILITY: the screen feeds this a SNAPSHOT of card state (and the clock the
// freshness reads) refreshed at exactly two moments — pull-to-refresh and a
// session resume — so nothing re-ranks under the reader mid-session. Within a
// band the incoming order wins (`idx` is the final tie-break), which is what
// keeps the store's insert-only prepend meaningful: a new arrival lands at the
// TOP of its band, inside the dynamic region.

import {
  countUnviewedBy,
  isViewedArticle,
  relevanceBandRank,
  seenTierOf,
  sortByPriority,
  type PriorityFacts,
  type SeenTier,
} from '@/lib/feed-ordering/priority-order';
import { notePendingMode } from './note-pending-mode';
import { DEFAULT_HARNESS_CONFIG } from '@/lib/news-harness/core/config';
import { ArticleSuggestionStatus } from '@/lib/database/article-suggestion-status';
import { isMutedPublication, rankedRelevance, type RankingContext } from '@/lib/feed-ordering/publication-tags';
import { isReadableArticle } from '@/lib/supported-languages';
import type { CardStateRecord } from '@/lib/stores/feed-order-store';
import type { FeedListItem } from '@/lib/stores/feed-list-selector';
import type { ForYouSuggestion } from '@/lib/stores/for-you-store';
import { applyFeedShow, type FeedShow } from './not-read-tail';

// The banding + ordering RULE lives in lib/feed-ordering/priority-order — the
// Dashboard applies the identical rule to its section content, and encoding it
// twice would guarantee silent divergence. This module is now just the Feed's
// projection onto that rule.
export { relevanceBandRank };

/** A rendered Feed row. Every row is a real story. */
export type FeedEntry = FeedListItem;

/** How many rows are pinned before the user has scrolled at all. Expressed as a
 *  floor on the deepest-seen INDEX, so `+ PIN_SLACK` below yields 6 pinned rows:
 *  three are visible on a phone screen (one whole, two partial) and the rest
 *  are slack. */
export const INITIAL_VISIBLE_FLOOR = 2;

/** Added to the deepest seen index to get the pinned count, so three cards of
 *  slack sit below the reader. New arrivals land past them instead of at the
 *  next swipe. */
export const PIN_SLACK = 4;

/**
 * Extend the PINNED PREFIX — the static region the user has already read past.
 *
 * The rule: pin every story down to the deepest one the user has actually seen,
 * plus three cards of slack (the count is deepest index + PIN_SLACK). Three rows visible ⇒ six pinned ⇒ the seventh
 * card is the first dynamic slot.
 *
 * MONOTONIC: the prefix only ever grows within a session (a shorter `want`
 * returns `prev` by IDENTITY, so React skips the re-render). Scrolling back up
 * never shrinks it, which is what stops the boundary chasing the viewport and
 * turning the whole list static inside one scroll.
 *
 * `deepestSeenId` is an ID, never an index. An index would have to survive a
 * re-sort, which is the exact divergence that killed the previous "deepest
 * row" tracker (see use-visible-index's header). Resolving the id against
 * `sorted` in the same tick it is consumed means no index ever crosses a
 * boundary.
 *
 * An unresolvable id (row dropped by `hydrate` / `removeIds`) falls back to the
 * floor rather than collapsing the pin — combined with the monotonic guard, a
 * dropped row can never shrink the static region.
 */
export function extendPinnedIds(
  prev: readonly string[],
  sorted: readonly FeedListItem[],
  deepestSeenId: string | null,
  /** `arrivalFloor`: the pin never ends above it, so an arrival lands past the screen. */
  minCount = 0,
): string[] {
  const found = deepestSeenId ? sorted.findIndex((it) => it.id === deepestSeenId) : -1;
  const want = Math.max(Math.max(found, INITIAL_VISIBLE_FLOOR) + PIN_SLACK, minCount);
  const n = Math.min(Math.max(want, prev.length), sorted.length);
  if (n <= prev.length) return prev as string[];
  return sorted.slice(0, n).map((it) => it.id);
}

/**
 * The first RENDERED index a new pick may take: past the last row on screen,
 * plus one screen of rows (as many as are on screen now). The 75% anchor alone
 * left short cards (a pending note, no image) one swipe from an arrival, and it
 * never counted not-read rows at all. 0 until the list reports a row on screen:
 * nothing has been seen yet, and the pin keeps its floor (INITIAL_VISIBLE_FLOOR
 * + PIN_SLACK) regardless.
 */
export function arrivalFloor(renderedIds: readonly string[], onScreen: ReadonlySet<string>): number {
  let last = -1;
  let count = 0;
  renderedIds.forEach((id, i) => {
    if (!onScreen.has(id)) return;
    count += 1;
    last = i;
  });
  return count === 0 ? 0 : last + 1 + count;
}

/** The session's pinned prefix, and whether it has stopped admitting picks. */
export interface FeedPin {
  readonly ids: readonly string[];
  /** True once an arrival could only land ABOVE rows the reader has on screen
   *  or just below: picks are scored rows and render before the not-read tail,
   *  so with fewer picks than `arrivalFloor` a new one would push the tail down
   *  under the reader. From then on, until the next session, the Feed shows the
   *  pinned picks only; new ones wait for the reset (pull-to-refresh, a re-tap
   *  at the top, a long background). Appending to the END of the list moves
   *  nothing, so a list with nothing rendered after its picks never closes. */
  readonly closed: boolean;
}

/** `resetSession` sets this. */
export const EMPTY_PIN: FeedPin = { ids: [], closed: false };

/** `extendPinnedIds` plus the close rule. `sorted` is the rendered picks
 *  (`FeedLayout.above`); `renderedAfterPicks` is how many rows render after
 *  them (`FeedLayout.renderedAfterPicks`). Monotonic: a closed pin stays
 *  closed; an unchanged pin returns `prev` by identity. */
export function extendPin(
  prev: FeedPin,
  sorted: readonly FeedListItem[],
  deepestSeenId: string | null,
  floor: number,
  renderedAfterPicks: number,
): FeedPin {
  const ids = extendPinnedIds(prev.ids, sorted, deepestSeenId, floor);
  const closed = prev.closed || (renderedAfterPicks > 0 && floor > sorted.length);
  if (ids === prev.ids && closed === prev.closed) return prev;
  return { ids, closed };
}

/** What `sortFeedEntries` returns: the rendered story order plus the length of
 *  its pinned prefix. */
export interface SortedFeed {
  rows: FeedEntry[];
  /** How many leading entries of `rows` are the pinned prefix. Deliberately the
   *  count of SURVIVORS, not `pinnedIds.length` — the two diverge whenever
   *  `hydrate`/`removeIds` has dropped a pinned row. One producer, one number. */
  pinnedCount: number;
}

/**
 * True when a laid-out card counts as VIEWED: it carries a lifecycle record
 * (opened, thumbed, saved, handed to Mera, or dwelt on for DWELL_READ_SECONDS),
 * or its exact article was opened on some surface.
 *
 * Exported so `FeedRow`'s read indicator and this sort are decided by ONE
 * predicate — otherwise a card could show the read state while sitting in the
 * unviewed block.
 */
export function isViewedEntry(
  item: FeedListItem,
  cardStates: Record<string, CardStateRecord>,
  openedArticleIds: Set<string>,
): boolean {
  // `item.id` is the feed-order row key (what `cardStates` is stamped under);
  // the opened set is keyed by ARTICLE id. In production they are the same
  // string, but they are different namespaces — pass them separately.
  return isViewedArticle(item.id, item.suggestion.articleId, cardStates, openedArticleIds);
}

/**
 * Which of the three attention tiers a laid-out card is in: 0 unseen, 1 seen but
 * not opened, 2 opened. These tiers still decide RENDER ORDER (unseen first,
 * then seen, then opened) — the Feed no longer renders anything AT the
 * boundary between them, but the boundary itself is still real.
 *
 * Same namespacing caveat as `isViewedEntry`: `item.id` is the feed-order row
 * key, the opened set is keyed by ARTICLE id.
 */
export function seenTierOfEntry(
  item: FeedListItem,
  cardStates: Record<string, CardStateRecord>,
  openedArticleIds: Set<string>,
): SeenTier {
  return seenTierOf(item.id, item.suggestion.articleId, cardStates, openedArticleIds);
}

// ── Freshness × priority (Feed only) ───────────────────────────────────────
//
// Inside the UNSEEN tier a row sorts by its priority times its freshness:
// `rankedRelevance × 2^(−ageHours / FEED_FRESHNESS_HALF_LIFE_HOURS)`. A fresh
// Medium outranks a day-old High, and a story kept past 48h (an unread High,
// up to IMPORTANT_KEEP_MS) sinks to the bottom of the unseen High and Medium
// stories instead of leading them. Every Low sorts after every High and Medium. An Emergency leads at any age. Seen and opened rows keep
// the band-then-incoming order: they are the reader's own history.
//
// Above Low the band no longer decides unseen order, so a "High" chip can render below
// a "Medium" one; every card prints its age (`formatTimeAgo`, off the same
// `firstPubDate` used here), so "High · 1d ago" under "Med · 2h ago" reads as
// intended. This lives in the Feed's projection only: the Dashboard's
// chip-order guarantee is untouched.

/** Hours for an unseen story's sort score to halve. */
export const FEED_FRESHNESS_HALF_LIFE_HOURS = 12;

/**
 * Hours between the story's publication and `nowMs`. Reads `firstPubDate` then
 * `createdAt`, the same fallback chain the card's age label uses, so the sort
 * can never disagree with the age the reader sees.
 *
 * If neither parses, returns NaN and the row does NOT decay. This is the
 * opposite of `feedScore`'s `ageHoursOf`, which treats an unparseable date as
 * infinitely old: there an unknown date must not earn a freshness bonus; here
 * a data defect must not bury a story the reader would otherwise have seen.
 */
function ageHoursOf(item: FeedListItem, nowMs: number): number {
  const raw = item.suggestion.firstPubDate || item.suggestion.createdAt;
  const t = raw ? Date.parse(raw) : NaN;
  if (!Number.isFinite(t)) return Number.NaN;
  return Math.max(0, nowMs - t) / 3_600_000;
}

/** A row's relevance band with the publication tags. */
function baseBand(item: FeedListItem, ctx: RankingContext | null): number {
  // The publication tags weigh the SORT only (publication-tags.ts).
  return relevanceBandRank(rankedRelevance(item.suggestion.relevance ?? 0, item.suggestion, ctx));
}

/** Priority × freshness: the score an unseen row sorts by, higher first. */
export function freshnessScore(item: FeedListItem, nowMs: number, ctx: RankingContext | null = null): number {
  const priority = rankedRelevance(item.suggestion.relevance ?? 0, item.suggestion, ctx);
  const age = ageHoursOf(item, nowMs);
  return Number.isFinite(age) ? priority * Math.pow(2, -age / FEED_FRESHNESS_HALF_LIFE_HOURS) : priority;
}

// ── Pending-note sink (Feed only) ──────────────────────────────────────────
//
// The Feed shows scored rows whose note is still being written. An UNSEEN card
// with no note sorts below the noted cards of its own group (High and Medium,
// or Low), so it stays above the seen tiers and never drops a High under a Low. Once the note lands the list re-sorts and the card rises,
// below the pinned prefix like any other move. Tier 0 only.

/** Unseen sort groups: an Emergency first, then High and Medium (noted, then
 *  waiting), then Low (noted, then waiting). */
const EMERGENCY_GROUP = 0;
const SCORED_GROUP = 1;
const PENDING_GROUP = 2;
const LOW_GROUP = 3;
const PENDING_LOW_GROUP = 4;

/**
 * True when a row's note is pending (`reason_pending` with no note), whether
 * it shows the writing state or the held line: the card's own rule,
 * `notePendingMode` (cards/note-pending-mode.ts), so the sort and the card
 * cannot disagree.
 */
export function isAwaitingNote(s: Pick<ForYouSuggestion, 'status' | 'reason'>): boolean {
  return notePendingMode(s, false) !== undefined;
}

/** The article a row's card shows. */
type ShownArticle = (it: FeedListItem) => ForYouSuggestion;

/** By default, the row's own representative. The screen passes the article the
 *  card actually SHOWS instead, frozen for the session. */
const representative: ShownArticle = (it) => it.suggestion;

/** Low or below by the card's chip, so publication tags never lift a Low over a Medium. */
export function isLowStory(s: Pick<ForYouSuggestion, 'relevance'>): boolean {
  return relevanceBandRank(s.relevance ?? 0) > relevanceBandRank(DEFAULT_HARNESS_CONFIG.articlePipeline.mediumPriorityCutoff);
}

/** Project a Feed row onto the shared ordering facts. */
function feedPriorityFacts(
  item: FeedListItem,
  cardStates: Record<string, CardStateRecord>,
  openedArticleIds: Set<string>,
  nowMs: number,
  shown: ShownArticle,
  ctx: RankingContext | null = null,
): PriorityFacts {
  const tier = seenTierOfEntry(item, cardStates, openedArticleIds);
  const band = baseBand(item, ctx);
  const facts = { relevance: item.suggestion.relevance ?? 0, viewed: tier > 0, tier };
  if (tier !== 0) return { ...facts, band };
  const low = isLowStory(shown(item));
  const score = freshnessScore(item, nowMs, ctx);
  if (isAwaitingNote(shown(item))) return { ...facts, band: low ? PENDING_LOW_GROUP : PENDING_GROUP, score };
  if (low) return { ...facts, band: LOW_GROUP, score };
  if (band === 0) return { ...facts, band: EMERGENCY_GROUP };
  return { ...facts, band: SCORED_GROUP, score };
}

/**
 * Order the feed: a STATIC PINNED PREFIX (everything the user has already read
 * past this session, in the exact order they read it), then the DYNAMIC region:
 * unseen by priority × freshness, then seen, then opened. Ties keep the
 * incoming `data` order, i.e. the store's insert-only order, so nothing
 * shuffles between refreshes.
 *
 * The pinned prefix is what makes the store's `unshift` safe: a brand-new item
 * is never in `pinnedIds`, so it lands in the dynamic region and can only render
 * at an index >= `pinnedCount`. Nothing is ever inserted above the reader.
 *
 * `pinnedIds` ORDER drives the output: the rows are looked up by id rather than
 * filtered out of `data`, because filtering would silently re-derive the order
 * from `data` and lose the reading order, which is the entire point.
 *
 * `shown` is the article a row's card shows: it decides whether the row is Low
 * and whether it still waits for its note. It defaults to the row's
 * representative; FeedScreen passes the session-frozen article
 * (`displayedSuggestionOf`).
 *
 * Pure and total: returns NEW arrays, never mutates `data`, and returns an empty
 * result for an empty feed so the screen's empty-state chain renders. Omitting
 * `pinnedIds` reproduces the pre-pin ordering exactly.
 */
export function sortFeedEntries(
  data: FeedListItem[],
  cardStates: Record<string, CardStateRecord>,
  openedArticleIds: Set<string>,
  pinnedIds: readonly string[] = [],
  nowMs: number = Date.now(),
  shown: ShownArticle = representative,
  /** The session's ranking context: publication tags weigh the sort, and a
   *  muted publication's rows leave the list (pinned ones included). */
  ctx: RankingContext | null = null,
  /** `FeedPin.closed`: render the pinned rows only; arrivals wait for the next session. */
  closed = false,
): SortedFeed {
  if (ctx?.publicationMultipliers) {
    data = data.filter((it) => !isMutedPublication(it.suggestion.publication_name, ctx));
  }
  if (data.length === 0) return { rows: [], pinnedCount: 0 };
  const facts = (it: FeedListItem) => feedPriorityFacts(it, cardStates, openedArticleIds, nowMs, shown, ctx);
  if (pinnedIds.length === 0) {
    return closed ? { rows: [], pinnedCount: 0 } : { rows: sortByPriority(data, facts), pinnedCount: 0 };
  }
  const byId = new Map(data.map((it) => [it.id, it]));
  const pinned: FeedListItem[] = [];
  const pinnedSet = new Set<string>();
  for (const id of pinnedIds) {
    const it = byId.get(id);
    if (!it) continue; // dropped by hydrate / removeIds — skip, don't shift the rest
    pinned.push(it);
    pinnedSet.add(id);
  }
  if (closed) return { rows: pinned, pinnedCount: pinned.length };
  const rest = data.filter((it) => !pinnedSet.has(it.id));
  return { rows: [...pinned, ...sortByPriority(rest, facts)], pinnedCount: pinned.length };
}

// ── Layout ──────────────────────────────────────────────────────────────────
//
// One list: every pick in sort order, Low included, then the not-read tail.
// A closed pin renders the pinned picks only and counts the rest as held.

export interface FeedLayoutInput {
  /** The order store's rows (scored stories). */
  data: FeedListItem[];
  cardStates: Record<string, CardStateRecord>;
  openedArticleIds: Set<string>;
  nowMs: number;
  /** The article each card shows (see `sortFeedEntries`). */
  shown?: ShownArticle;
  ctx?: RankingContext | null;
  pin: FeedPin;
  /** The not-read tail (`foldNotReadTail`). */
  tail: readonly FeedListItem[];
  show: FeedShow;
  discarded?: readonly FeedListItem[];
}

export interface FeedLayout {
  /** What the list renders, every row a story: FlatList data, viewability,
   *  the minimap, the new-below scan. */
  rows: FeedListItem[];
  /** Leading scored rows of `rows`: the not-read divider index and the minimap's
   *  mapped count. */
  picks: number;
  /** Rendered picks: `extendPin`'s `sorted`. */
  above: FeedListItem[];
  /** Picks the closed pin holds back this session ("Mera picked new stories"). */
  heldCount: number;
  /** `extendPin`'s `renderedAfterPicks`. */
  renderedAfterPicks: number;
}

/** Lay the Feed out: sort (`sortFeedEntries`), apply the closed pin and the
 *  Show filter. Pure. */
export function layoutFeed(input: FeedLayoutInput): FeedLayout {
  const { cardStates, openedArticleIds, nowMs, pin, show } = input;
  const ctx = input.ctx ?? null;
  // Before the sort, so counts and pins never see a story the reader cannot read.
  const lang = ctx?.appLanguageBase ?? null;
  const readable = (it: FeedListItem) => lang === null || isReadableArticle(it.suggestion, lang);
  const data = input.data.filter(readable);
  const tail = input.tail.filter(readable);
  // Unclosed so every row comes back: the closed pin is applied here.
  const { rows: sorted } = sortFeedEntries(data, cardStates, openedArticleIds, pin.ids, nowMs, input.shown, ctx);
  const pinned = new Set(pin.ids);
  const above = pin.closed ? sorted.filter((it) => pinned.has(it.id)) : sorted;
  const heldCount = sorted.length - above.length;
  if (show !== 'all' && show !== 'picks') {
    const { rows } = applyFeedShow(above, tail, show, input.discarded);
    return { rows, picks: 0, above, heldCount, renderedAfterPicks: 0 };
  }
  const tailShown = show === 'all' ? tail : [];
  return {
    rows: [...above, ...tailShown],
    picks: above.length,
    above,
    heldCount,
    renderedAfterPicks: tailShown.length,
  };
}

/** How many rows at the head of a sorted list are unviewed. The boundary is no
 *  longer rendered, but the funnel diagnostic still reports the split. */
export function countUnviewed(
  data: FeedListItem[],
  cardStates: Record<string, CardStateRecord>,
  openedArticleIds: Set<string>,
): number {
  // Freshness never changes the TIER, so the clock is irrelevant to this
  // count: pass a fixed value rather than letting it drift.
  return countUnviewedBy(data, (it) =>
    feedPriorityFacts(it, cardStates, openedArticleIds, 0, representative),
  );
}

// ── "New" cards (FinalFeed #10-12: the halo, the bottom glow, the minimap) ──
//
// A card is NEW when it arrived on this phone after the reader last left the
// Feed list and they have not seen it yet. `lastLeftAt` is memory only: stamped
// when the list stops being active, and at a cold launch derived from the
// newest seen-mark, since seen-marks are only ever written while the list is
// active. No stored value. A visit that marked nothing seen leaves it at the
// visit before; a phone with no seen-marks at all starts at `now`, so a first
// launch glows nothing.

/** When this row reached the phone: scored (it can render from then), else
 *  created. NaN when neither parses, which never counts as new. A row Mera has
 *  not read is NaN too: "new" means a new pick, so a download alone lights no
 *  halo, no minimap mark and no "New stories below"; once Mera reads it, its
 *  `scoredAt` decides. */
export function arrivedAtOf(
  s: Pick<ForYouSuggestion, 'scoredAt' | 'createdAt'> & Partial<Pick<ForYouSuggestion, 'status'>>,
): number {
  if (s.status === ArticleSuggestionStatus.Unscored) return Number.NaN;
  return s.scoredAt ?? Date.parse(s.createdAt);
}

/** The cold-launch `lastLeftAt`: the newest seen-mark, or `now` without one. */
export function deriveLastLeftAt(cardStates: Record<string, CardStateRecord>, now: number): number {
  let newest = -Infinity;
  for (const id in cardStates) newest = Math.max(newest, cardStates[id].at);
  return newest === -Infinity ? now : newest;
}

export function isNewCard(arrivedAt: number, seen: boolean, lastLeftAt: number): boolean {
  return !seen && arrivedAt > lastLeftAt;
}
