"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.ONBOARDING_STEPS = exports.MIN_FOLLOWS = exports.MIN_FACTS = exports.MESSAGE_STEPS = exports.DOT_COUNT = void 0;
exports.dotNumber = dotNumber;
exports.firstUnmetStep = firstUnmetStep;
exports.isMessageStep = isMessageStep;
exports.isOnboardingStepId = isOnboardingStepId;
exports.nextStep = nextStep;
exports.previousStep = previousStep;
exports.resolveStep = resolveStep;
exports.skipStep = skipStep;
// The onboarding pages and what a reader needs before the news page after an ask is allowed to show
// (owner, v3): country, one follow and one fact are required; the second follow and fact are
// optional, and only follow2, fact2 and Sources have Skip. Pure: the saved counts come from
// lib/onboarding-data/progress.ts, which also owns the `onboarding_step` row.

const ONBOARDING_STEPS = exports.ONBOARDING_STEPS = ['world', 'country', 'followIntro', 'follow1', 'follow2', 'factsIntro', 'fact1', 'fact1News', 'fact2', 'fact2News', 'recap', 'sources', 'notifications'];
/** Screens with one message and a button, not counted in the dots. */
const MESSAGE_STEPS = exports.MESSAGE_STEPS = ['followIntro', 'factsIntro', 'recap'];
const MIN_FOLLOWS = exports.MIN_FOLLOWS = 1;
const MIN_FACTS = exports.MIN_FACTS = 1;

/** The 7 dots: each ask page and the news page after it share one. */
const DOT = {
  world: 1,
  country: 2,
  follow1: 3,
  follow2: 4,
  fact1: 5,
  fact1News: 5,
  fact2: 6,
  fact2News: 6,
  sources: 7,
  notifications: 7
};
const DOT_COUNT = exports.DOT_COUNT = 7;
function isMessageStep(step) {
  return MESSAGE_STEPS.includes(step);
}

/** 1 to 7 on a page with dots, null on a message screen. */
function dotNumber(step) {
  return DOT[step] ?? null;
}

/** A fact news page whose answer is missing reads as its ask page; every other page is itself. */
function resolveStep(step, counts) {
  switch (step) {
    case 'fact1News':
      return counts.facts >= 1 ? step : 'fact1';
    case 'fact2News':
      return counts.facts >= 2 ? step : 'fact2';
    default:
      return step;
  }
}
function nextStep(step) {
  return ONBOARDING_STEPS[ONBOARDING_STEPS.indexOf(step) + 1] ?? null;
}

/** Where Skip leads: an ask page skips its own answer; a fact news page skips to the next page. */
function skipStep(step) {
  switch (step) {
    case 'country':
      return 'followIntro';
    case 'follow1':
      return 'follow2';
    case 'follow2':
      return 'factsIntro';
    case 'fact1':
      return 'fact2';
    case 'fact2':
      return 'recap';
    case 'sources':
      return 'notifications';
    default:
      return nextStep(step);
  }
}

/** The page Back goes to: the list order, skipping a fact news page whose answer is gone; null at the first page. */
function previousStep(step, counts) {
  const i = ONBOARDING_STEPS.indexOf(step);
  return i > 0 ? resolveStep(ONBOARDING_STEPS[i - 1], counts) : null;
}

/** Where a reader with no usable stored step starts: the world news when nothing is saved (Meet Mera is the sign-in screen now), else the first unmet minimum. */
function firstUnmetStep(counts) {
  if (!counts.country && counts.follows === 0 && counts.facts === 0 && counts.sources === 0) return 'world';
  if (!counts.country) return 'country';
  if (counts.follows < MIN_FOLLOWS) return 'followIntro';
  return counts.facts < MIN_FACTS ? 'factsIntro' : 'sources';
}
function isOnboardingStepId(value) {
  return typeof value === 'string' && ONBOARDING_STEPS.includes(value);
}