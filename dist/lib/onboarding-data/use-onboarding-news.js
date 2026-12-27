"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.useOnboardingNews = useOnboardingNews;
var _react = require("react");
var _rxjs = require("rxjs");
var _factService = require("../database/services/fact-service");
var _locationService = require("../database/services/location-service");
var _trackedStoryService = require("../database/services/tracked-story-service");
var _schedulerStore = require("../scheduler/scheduler-store");
var _forYouStore = require("../stores/for-you-store");
var _prompts = require("../onboarding-ai/prompts");
var _newsFetch = require("./news-fetch");
var _newsGroups = require("./news-groups");
var _progress = require("./progress");
// The onboarding news area: the saved answers, the Feed's own rows and the two headline pages, joined
// and handed to the pure builder (news-groups.ts). Nothing is stored: a resume rebuilds the same groups.
//
// The clock lives here because the builder is pure: while a group is loading, the builder re-runs
// about once a second so its "nothing yet" cap moves without timers in the builder.

const TICK_MS = 1_000;
const FEED_SYNC = 'feed-sync';
const NONE_SHOWN = new Map();
const NO_ANSWERS = {
  country: null,
  facts: [],
  stories: [],
  at: 0
};
function countryOf(locations) {
  const row = locations.find(_progress.isCountryRow);
  return row ? {
    code: row.countryCode.toUpperCase(),
    createdAt: row.createdAt.getTime()
  } : null;
}
function useAnswers() {
  const [answers, setAnswers] = (0, _react.useState)(NO_ANSWERS);
  (0, _react.useEffect)(() => {
    const sub = (0, _rxjs.combineLatest)([(0, _locationService.observeAll)(), (0, _factService.observeFacts)(), (0, _trackedStoryService.observeActive)(['last_checked_at'])]).subscribe(([locations, facts, stories]) => {
      const country = countryOf(locations);
      setAnswers({
        country,
        // The country step's fact is the country group already.
        facts: facts.filter(f => !(0, _progress.isCountryStepFact)(f, country?.code ?? null)).map(f => ({
          id: f.id,
          statement: f.statement,
          createdAt: Date.parse(f.createdAt),
          topicsReadyAt: topicsReadyAt(f)
        })),
        stories: stories.map(s => ({
          id: s.id,
          label: s.llmHeadline || s.topicText || s.fallbackTitle,
          topicId: s.topicId,
          memberIds: s.memberArticleIds ?? [],
          createdAt: s.createdAt.getTime(),
          checkedAt: s.lastCheckedAt?.getTime() ?? null
        })),
        at: Date.now()
      });
    });
    return () => sub.unsubscribe();
  }, []);
  return answers;
}

/** When a fact's topics landed: what a sync searches with. A failed run counts as landed, with nothing to find. */
function topicsReadyAt(f) {
  if (f.topicsStatus === 'done') return Date.parse(f.topicsUpdatedAt ?? f.createdAt);
  if (f.topicsStatus === 'error') return Date.parse(f.createdAt);
  return null;
}

/**
 * When the newest feed sync seen to finish here had started, or null until one finishes. Derived during
 * render from the scheduler store: the start is noted while the task runs, and taken once `lastRun`
 * moves (a finished run that did something). A run that finished before mount never counts.
 */
function useSyncedFrom() {
  const runningSince = (0, _schedulerStore.useSchedulerStore)(st => st.taskStartedAt[FEED_SYNC] ?? null);
  const lastRun = (0, _schedulerStore.useSchedulerStore)(st => st.taskLastRun[FEED_SYNC] ?? null);
  const [seen, setSeen] = (0, _react.useState)(() => ({
    start: runningSince,
    lastRun,
    syncedFrom: null
  }));
  if (runningSince !== null && runningSince !== seen.start) setSeen({
    ...seen,
    start: runningSince
  });else if (lastRun !== seen.lastRun) setSeen({
    start: seen.start,
    lastRun,
    syncedFrom: seen.start
  });
  return seen.syncedFrom;
}

/** Whether the builder must re-run as time passes. */
const isMoving = groups => groups.some(g => g.status === 'loading');
function useOnboardingNews() {
  const answers = useAnswers();
  const suggestions = (0, _forYouStore.useForYouStore)(s => s.suggestions);
  // shortcut: the preview list and hot topics fetch the same first page twice; share it if onboarding load time matters
  const world = (0, _newsFetch.useHeadlineGroup)(null, true, _prompts.MAX_HINT_HEADLINES);
  const country = (0, _newsFetch.useHeadlineGroup)(answers.country?.code ?? null, answers.country !== null, _prompts.MAX_TODAY_HEADLINES);
  const [clock, setClock] = (0, _react.useState)(() => Date.now());
  const syncedFrom = useSyncedFrom();
  const [shown, setShown] = (0, _react.useState)(NONE_SHOWN);
  // An answer saved since the last tick must not read as being in the future.
  const now = Math.max(clock, answers.at);
  const groups = (0, _react.useMemo)(() => (0, _newsGroups.buildOnboardingNewsGroups)({
    world: {
      status: world.status,
      articles: world.articles
    },
    country: answers.country ? {
      status: country.status,
      articles: country.articles,
      createdAt: answers.country.createdAt,
      subject: answers.country.code
    } : null,
    suggestions,
    facts: answers.facts,
    stories: answers.stories,
    now,
    syncedFrom,
    shown
  }), [world.status, world.articles, country.status, country.articles, answers, suggestions, now, syncedFrom, shown]);
  // Taken during render, as useSyncedFrom does: the rebuild it causes draws the same rows, so it settles at once.
  const nowShown = (0, _newsGroups.withShown)(shown, groups);
  if (nowShown !== shown) setShown(nowShown);
  const moving = isMoving(groups);
  (0, _react.useEffect)(() => {
    if (!moving) return;
    const id = setInterval(() => setClock(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [moving]);
  const shownHeadlineTitles = (0, _react.useMemo)(() => kind => groups.filter(g => kind ? g.kind === kind : g.kind === 'world' || g.kind === 'country').flatMap(g => g.cards.flatMap(c => c.kind === 'headline' ? [(0, _newsGroups.titleOf)(c.article)] : [])).filter(t => !!t), [groups]);
  return {
    groups,
    anyLoading: moving,
    shownHeadlineTitles
  };
}