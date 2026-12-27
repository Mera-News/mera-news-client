"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.__resetOnboardingBackgroundForTests = __resetOnboardingBackgroundForTests;
exports.kickOnboardingFeedSync = kickOnboardingFeedSync;
exports.releaseCountryRow = releaseCountryRow;
exports.startOnboardingBackgroundWork = startOnboardingBackgroundWork;
var _factService = require("../database/services/fact-service");
var _locationPersonaActions = require("../database/services/location-persona-actions");
var _locationService = require("../database/services/location-service");
var _logger = _interopRequireDefault(require("../logger"));
var _combinedFact = require("../mera-harness/core/combined-fact");
var _AppScheduler = require("../scheduler/AppScheduler");
var _networkStore = require("../stores/network-store");
var _userStore = require("../stores/user-store");
var _placeOrder = require("../algorithms/place-order");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// Work onboarding starts behind the screens so the Feed is ready on landing.
//
// Feed-sync throws "UserPersona not found" until the persona is in the user store, and the new flow has
// no chat to load it, so Meet Mera loads it here: once, again whenever the network comes back while it
// is missing, and again on the next sync kick. A sync asked for before the persona arrives is owed and
// runs as soon as it lands. Follows and facts start their own syncs (trackStoryWithProposal, the topic
// job); the country step asks here.

let ownerId = null;
let loading = null;
let syncOwed = false;
let stopWatchingNetwork = null;
const hasPersona = () => !!_userStore.useUserStore.getState().userPersona?._id;
function runFeedSync() {
  syncOwed = false;
  void _AppScheduler.AppScheduler.trigger('feed-sync', undefined, {
    bypassDebounce: true
  }).catch(error => _logger.default.warn('[onboarding] feed sync not started', {
    error: String(error)
  }));
}
function loadPersona() {
  if (loading || !ownerId || hasPersona()) return loading ?? Promise.resolve();
  const userId = ownerId;
  loading = (async () => {
    try {
      // Never throws: a failure answers null.
      await _userStore.useUserStore.getState().fetchUserPersona(userId);
    } finally {
      loading = null;
    }
    if (!hasPersona()) {
      watchNetwork();
      return;
    }
    stopWatchingNetwork?.();
    stopWatchingNetwork = null;
    if (syncOwed) runFeedSync();
  })();
  return loading;
}
function watchNetwork() {
  if (stopWatchingNetwork) return;
  stopWatchingNetwork = _networkStore.useNetworkStore.subscribe((state, prev) => {
    if (state.isConnected && !prev.isConnected) void loadPersona();
  });
}

/** Meet Mera, and every resume past it. Idempotent; never throws, never blocks the screen. */
function startOnboardingBackgroundWork(userId) {
  ownerId = userId;
  void loadPersona();
  // A resume after the place fact's sweep finished, when the app was killed before the release ran.
  void releaseCountryRow().catch(error => _logger.default.warn('[onboarding] country row not released', {
    error: String(error)
  }));
}

/** Ask for a feed sync now, or as soon as the persona is loaded. */
function kickOnboardingFeedSync() {
  if (hasPersona()) {
    runFeedSync();
    return;
  }
  syncOwed = true;
  void loadPersona();
}

/**
 * Remove the country step's row once the residence fact has its own home row in the same country.
 * A different country keeps both rows. Returns how many rows went.
 */
async function releaseCountryRow() {
  const placeFactIds = new Set((await (0, _factService.getFacts)()).filter(f => f.questionnaireAttribute === _combinedFact.CANONICAL_LOCATION_KEY).map(f => f.id));
  if (placeFactIds.size === 0) return 0;
  const locations = await (0, _locationService.getAll)();
  const placed = new Set(locations.filter(l => !!l.city && l.sourceFactId != null && placeFactIds.has(l.sourceFactId)).map(l => l.countryCode.toUpperCase()));
  const stale = locations.filter(l => (0, _placeOrder.isOwnCountryRow)(l) && placed.has(l.countryCode.toUpperCase()));
  for (const row of stale) await (0, _locationPersonaActions.deleteUserLocation)(row);
  return stale.length;
}

/** Test seam: forget the module state between files. */
function __resetOnboardingBackgroundForTests() {
  stopWatchingNetwork?.();
  stopWatchingNetwork = null;
  ownerId = null;
  loading = null;
  syncOwed = false;
}