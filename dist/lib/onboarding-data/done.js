"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.ONBOARDING_DONE_SETTING_KEY = void 0;
exports.isOnboardingDone = isOnboardingDone;
exports.markOnboardingDone = markOnboardingDone;
exports.markOnboardingStarted = markOnboardingStarted;
var _factService = require("../database/services/fact-service");
var _settingService = require("../database/services/setting-service");
// The ONE onboarding gate: a settings row, `onboarding_done`, written when the
// wizard finishes. It replaced "zero facts re-enters the wizard": an older
// build let a reader finish with no facts, and that finish stays done, and with
// chat before notifications a user who left after adding facts would never be
// asked about notifications.
//
// Migration, so nobody already through the old wizard sees it again: a device
// with NO row but with facts counts as done, and the row is written then. The
// wizard writes 'false' when it opens (markOnboardingStarted), because step 1
// now saves a fact in one tap: without the marker, a reader who left on the
// sources or notifications step would relaunch with a fact and skip both for good.
//
// Read it only where `hasAnyFacts()` used to be read: AFTER the identity gate's
// wipe succeeded. The row lives in `settings`, which the account-switch wipe
// resets, so a new account starts without it; a failed wipe must never reach
// this read.

const ONBOARDING_DONE_SETTING_KEY = exports.ONBOARDING_DONE_SETTING_KEY = 'onboarding_done';
async function isOnboardingDone() {
  const row = await (0, _settingService.getSetting)(ONBOARDING_DONE_SETTING_KEY);
  if (row === 'true') return true;
  if (row !== null || !(await (0, _factService.hasAnyFacts)())) return false;
  await markOnboardingDone();
  return true;
}
async function markOnboardingDone() {
  await (0, _settingService.setSetting)(ONBOARDING_DONE_SETTING_KEY, 'true');
}

/** The wizard is open: an interrupted run goes back to it, whatever facts it saved. Never overwrites a done row. */
async function markOnboardingStarted() {
  if ((await (0, _settingService.getSetting)(ONBOARDING_DONE_SETTING_KEY)) === null) await (0, _settingService.setSetting)(ONBOARDING_DONE_SETTING_KEY, 'false');
}