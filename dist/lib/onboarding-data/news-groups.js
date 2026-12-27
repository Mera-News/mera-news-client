"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.NOTHING_YET_MAX_MS = exports.GROUP_CARD_CAP = exports.FOLLOW_HOLD_MS = void 0;
exports.buildOnboardingNewsGroups = buildOnboardingNewsGroups;
exports.pageGroup = pageGroup;
exports.titleOf = void 0;
exports.withShown = withShown;
// The onboarding news area, derived: one group per saved answer, from data the app already holds.
// Pure (no React, no I/O): the hook feeds it headline pages, the feed's stored rows and the answers,
// and re-runs it as they change. Nothing here is stored, so a resume rebuilds the same groups.
//
// Groups come newest answer first, world last, at most GROUP_CARD_CAP cards each.
// Each news page shows one of them, picked by `pageGroup`. A fact page draws the Feed's fact screen
// (FactFeedScreen); its group here only says whether news is on the phone yet, and seeds the outlets.

const GROUP_CARD_CAP = exports.GROUP_CARD_CAP = 20;
/**
 * A follow or fact group with no rows keeps looking until a feed sync that started after its answer was
 * ready has finished (that sync asked the server and found nothing), and at most this long after the
 * answer, then says "nothing yet". A fixed 30 s once fired before the first sync had even finished.
 */
const NOTHING_YET_MAX_MS = exports.NOTHING_YET_MAX_MS = 120_000;
/**
 * A new follow's articles land in batches, and those already on the phone join last, so its cards wait for
 * the follow's own search to finish and come in as one final list. Past this long after the follow, what has
 * been found shows at once.
 */
const FOLLOW_HOLD_MS = exports.FOLLOW_HOLD_MS = 8_000;
/** A fact's news is the feed's own window. */
const FACT_WINDOW_MS = 48 * 60 * 60 * 1000;

/** The rows each followed story has already shown, by story id, in the order they were drawn. */

const isTerminal = s => s.status === 'excluded' || s.status === 'already_read';
const publishedMs = s => Date.parse(s.firstPubDate || s.createdAt) || 0;
const newestFirst = (a, b) => publishedMs(b) - publishedMs(a);
const toRow = suggestion => ({
  kind: 'row',
  key: `row:${suggestion._id}`,
  suggestion
});
/** One card per story: the Feed shows a story once, so the preview must too. */
const storyGroupKey = s => {
  if (s.storyKey) return s.storyKey;
  const scid = s.clusters?.find(c => c.stableClusterId)?.stableClusterId;
  return scid ?? `article:${s._id}`;
};
/** Drop a suggestion whose story is already represented (first wins, so sort before calling), never one in `keep`. */
function onePerStory(rows, keep) {
  const seen = new Set();
  const out = [];
  for (const s of rows) {
    const key = storyGroupKey(s);
    if (seen.has(key) && !keep?.has(s._id)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
/** No rows yet: looking until a sync that started once the answer was ready has finished, or the cap passes. */
const noRowsStatus = (readyAt, createdAt, syncedFrom, now) => {
  const searched = readyAt !== null && syncedFrom !== null && syncedFrom >= readyAt;
  return searched || now - createdAt >= NOTHING_YET_MAX_MS ? 'empty' : 'loading';
};
function headlineGroup(key, page, createdAt, subject) {
  const cards = page.articles.slice(0, GROUP_CARD_CAP).map(article => ({
    kind: 'headline',
    key: `headline:${article._id}`,
    article
  }));
  const status = page.status === 'ready' && cards.length === 0 ? 'empty' : page.status;
  return {
    key,
    kind: key,
    status,
    cards,
    createdAt,
    ...(subject ? {
      subject
    } : {})
  };
}
function followGroup(story, rows, now, syncedFrom, shown = []) {
  const members = new Set(story.memberIds);
  const place = new Map(shown.map((id, i) => [id, i]));
  const placeOf = s => place.get(s._id) ?? place.size;
  // A row already on the phone when the story was followed never stores its new topic id, but the
  // follow's own sync grows the story's member ids from the server's answer: match either.
  const matches = s => members.has(s.articleId) || story.topicId != null && s.matchedTopics.some(m => m.topicId === story.topicId);
  const found = onePerStory(rows.filter(s => place.has(s._id) ? s.status !== 'excluded' : !isTerminal(s) && matches(s)).sort((a, b) => placeOf(a) - placeOf(b) || newestFirst(a, b)), place).slice(0, GROUP_CARD_CAP).map(toRow);
  // Searched only once that sync's reconcile has grown the story: member ids land after the sync ends, so a
  // finished sync alone read empty and then flipped to the cards.
  const checked = syncedFrom !== null && story.checkedAt != null && story.checkedAt >= syncedFrom ? syncedFrom : null;
  const searched = checked !== null && checked >= story.createdAt;
  const held = shown.length === 0 && !searched && now - story.createdAt < FOLLOW_HOLD_MS;
  const cards = held ? [] : found;
  return {
    key: `follow:${story.id}`,
    kind: 'follow',
    storyId: story.id,
    subject: story.label,
    // A follow's topic exists the moment it is saved.
    status: cards.length ? 'ready' : noRowsStatus(story.createdAt, story.createdAt, checked, now),
    cards,
    createdAt: story.createdAt
  };
}
function factGroup(fact, rows, now, syncedFrom) {
  const cards = onePerStory(rows.filter(s => !isTerminal(s) && (s.factIds ?? []).includes(fact.id) && now - publishedMs(s) <= FACT_WINDOW_MS).sort(newestFirst)).slice(0, GROUP_CARD_CAP).map(toRow);
  const status = cards.length ? 'ready' : noRowsStatus(fact.topicsReadyAt, fact.createdAt, syncedFrom, now);
  return {
    key: `fact:${fact.id}`,
    kind: 'fact',
    factId: fact.id,
    subject: fact.statement,
    status,
    cards,
    createdAt: fact.createdAt
  };
}
function buildOnboardingNewsGroups(input) {
  const groups = [...input.stories.map(s => followGroup(s, input.suggestions, input.now, input.syncedFrom, input.shown?.get(s.id))), ...input.facts.map(f => factGroup(f, input.suggestions, input.now, input.syncedFrom))];
  if (input.country) groups.push(headlineGroup('country', input.country, input.country.createdAt, input.country.subject));
  groups.sort((a, b) => b.createdAt - a.createdAt);
  groups.push(headlineGroup('world', input.world, 0));
  return groups;
}

/** `shown` brought up to what the follow groups now draw; the same map when that is already what it says. */
function withShown(shown, groups) {
  let next = shown;
  for (const {
    storyId,
    cards
  } of groups) {
    if (!storyId || cards.length === 0) continue;
    const ids = cards.flatMap(c => c.kind === 'row' ? [c.suggestion._id] : []);
    if (ids.join() !== shown.get(storyId)?.join()) next = new Map(next).set(storyId, ids);
  }
  return next;
}

/** The group a news page shows: world or country by kind; follow or fact the nth oldest (1 or 2). */
/** The English headline of a world or country article, else its own title. */
const titleOf = a => a.title_en_internal_only || a.title_en || a.title;
exports.titleOf = titleOf;
function pageGroup(groups, kind, nth = 1, /** The saved pick this page holds (its slot), when known: a replaced pick keeps its page. */
id) {
  const ofKind = groups.filter(g => g.kind === kind);
  if (kind === 'world' || kind === 'country') return ofKind[0];
  const held = id ? ofKind.find(g => g.kind === 'follow' ? g.storyId === id : g.key === `fact:${id}`) : undefined;
  return held ?? [...ofKind].sort((a, b) => a.createdAt - b.createdAt)[nth - 1];
}