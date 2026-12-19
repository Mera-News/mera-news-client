"use strict";

var _aiAccessGate = require("../../subscription/ai-access-gate");
var _auth = require("../../platform/auth");
var _hygieneService = require("../../database/services/hygiene-service");
var _AppScheduler = require("../AppScheduler");
var _backgroundIdle = require("../background-idle");
// Weekly persona fact-hygiene sweep. Fires at most once per
// 7 days; the service-level guards inside runHygieneSweep (KV cooldown stamp +
// min-facts + min-persona-age) make every early/ineligible run a couple of
// cheap reads, so the recurring schedule is just the vehicle. When the sweep
// produces cleanups it stores them and fires ONE `hygiene` notification whose
// `review-hygiene` chip opens the dedicated review sheet.

/**
 * Is there a session credential on this device right now?
 *
 * `authClient.getCookie()` is the same LOCAL keychain read the Apollo auth link
 * uses on every request — synchronous, no network, no billing. Deliberately not
 * `getJwtToken()`, which is a network round trip and would put an auth call on
 * the front of a weekly background sweep.
 *
 * Throws on a locked keychain (pre-first-unlock on a background wake), which is
 * read as "no credential" — the right answer for a sweep, which can simply run
 * later.
 */
function hasLocalCredential() {
  try {
    const cookie = _auth.authClient.getCookie();
    return typeof cookie === 'string' && cookie.length > 0;
  } catch {
    return false;
  }
}
const WEEKLY_MS = 7 * 24 * 60 * 60 * 1000;
_AppScheduler.AppScheduler.register({
  name: 'persona-hygiene',
  displayName: 'Persona Hygiene Sweep',
  frequency: WEEKLY_MS,
  triggers: [],
  // db-ready + authenticated + idle: a low-priority sweep that defers to the feed sync /
  // inference queue and re-checks on the next tick when the app is busy. `authenticated` keeps
  // a signed-out device from being handed a no-op job (and a scheduler_jobs row) on every tick.
  conditions: [{
    type: 'db-ready'
  }, {
    type: 'authenticated'
  }, {
    type: 'custom',
    check: _backgroundIdle.backgroundWorkIsIdle
  }],
  // 90s, raised from 30s for the LLM topic-sanity audit (SANITY_RACE_MS is
  // 60s and sits inside this). Safe despite maxAttempts: the audit is wrapped in
  // a race that NEVER rejects, so a slow audit resolves to "no sanity proposals"
  // and the handler completes — the retry path is never entered, and a second
  // billed call can't happen.
  timeout: 90_000,
  maxAttempts: 2,
  exclusive: true,
  handler: async (_input, ctx) => {
    if (!(0, _aiAccessGate.meraAiAllowed)()) {
      ctx.log('hygiene sweep skipped, no Mera AI access');
      return;
    }
    // No credential, no sweep. The audit inside runHygieneSweep is a BILLED
    // cloud batch that cannot succeed without one, and failing it costs the
    // user a week: the cooldown stamp would arm off a run that did nothing.
    //
    // markNoOp so `lastRun` is NOT stamped either — the weekly frequency gate
    // must not be armed by a run that accomplished nothing, so the next tick
    // retries as soon as a credential exists. Nothing is billed on this path,
    // so retrying freely is safe.
    //
    // This is the cheap gate; topic-sanity-service additionally returns
    // `skipped` for a credential that disappears MID-RUN, which the sweep
    // handles by withholding its cooldown stamp while still letting the
    // scheduler stamp lastRun.
    if (!hasLocalCredential()) {
      ctx.log('hygiene sweep skipped — no local session credential');
      ctx.markNoOp();
      return;
    }
    const result = await (0, _hygieneService.runHygieneSweep)();
    if (result.sanitySkipped) {
      ctx.log('sanity audit skipped — no E2EE credential, or on-device mode; cooldown not stamped');
    }
    if (!result.ran) {
      ctx.log(`hygiene sweep skipped — ${result.reason ?? 'not-eligible'}`);
    } else {
      ctx.log(`hygiene sweep complete — ${result.proposalCount} proposal(s)`);
    }
  }
});