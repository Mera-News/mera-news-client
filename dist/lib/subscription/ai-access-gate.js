"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.__resetMeraAiAccessForTests = __resetMeraAiAccessForTests;
exports.blockMeraAi = blockMeraAi;
exports.meraAiAllowed = meraAiAllowed;
exports.notePlanRefused = notePlanRefused;
exports.notifyMeraAiAccessChange = notifyMeraAiAccessChange;
exports.onMeraAiAccessChange = onMeraAiAccessChange;
exports.planRefusalHeld = planRefusalHeld;
var _platform = require("../platform");
// Mera AI access: one yes/no the host owns and the package reads at call time.
//
// A host with no `meraAiAllowed` member (the self-hosted pod) is always allowed. When the answer is
// no, relevance work stops everywhere: scoring, notes, topic generation, persona geo and hygiene,
// and the chat. Followed stories, headlines, search and the rest of the reader keep working.
//
// The host calls `notifyMeraAiAccessChange()` whenever its answer may have changed. Going from
// no to yes moves the topic signal marker to now, so a long locked stretch never reads as topics
// gone quiet, and tells every subscriber.

const FACADE = 'lib/subscription/ai-access-gate';
let lastKnown = null;
const listeners = new Set();

// A gateway 402 `plan-required` while the host still answers allowed (answer not landed yet, or a
// stale token): hold further job posts briefly instead of re-sending every poll tick. Any host
// notification clears it, since the answer may have just changed.
const PLAN_REFUSAL_HOLD_MS = 60_000;
let planRefusedUntil = 0;
function notePlanRefused() {
  planRefusedUntil = Date.now() + PLAN_REFUSAL_HOLD_MS;
}
function planRefusalHeld() {
  return Date.now() < planRefusedUntil;
}

/** True when this host lets Mera AI run. Absent host member means allowed. */
function meraAiAllowed() {
  const host = (0, _platform.platform)(FACADE);
  const allowed = host.meraAiAllowed ? host.meraAiAllowed() !== false : true;
  // The first read seeds the remembered answer, so the first real flip is seen as one.
  if (lastKnown === null) lastKnown = allowed;
  return allowed;
}

/** Routes a refused entry through the host (a paywall, a locked screen). A no-op without one. */
function blockMeraAi(from) {
  (0, _platform.platform)(FACADE).onMeraAiBlocked?.(from);
}

/** Subscribe to flips of the answer; returns the unsubscribe. */
function onMeraAiAccessChange(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The host's signal that its answer may have changed. Acts only on a real flip. */
function notifyMeraAiAccessChange() {
  planRefusedUntil = 0;
  const was = lastKnown;
  lastKnown = null;
  const allowed = meraAiAllowed();
  lastKnown = allowed;
  if (was === null || was === allowed) return;
  if (allowed) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const {
      advanceTopicSignalSince
    } = require("../database/services/topic-signal-service");
    void advanceTopicSignalSince(Date.now());
    // Topic jobs that waited run now, not at the next idle poll.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../inference/InferenceQueue").inferenceQueue.notify();
    // A fact saved while off has no job yet.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    void require("../chat-tools/tool-handlers").requeueOwedTopicRuns();
    // A version sweep or home change skipped while off runs now, not at the next launch.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    void require("../database/services/topic-regeneration-service").catchUpTopicRegeneration();
  }
  for (const l of [...listeners]) l(allowed);
}
function __resetMeraAiAccessForTests() {
  lastKnown = null;
  planRefusedUntil = 0;
  listeners.clear();
}