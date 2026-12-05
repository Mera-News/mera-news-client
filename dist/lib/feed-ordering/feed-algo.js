"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.FEED_ALGO_SETTING_KEY = exports.FEED_ALGO_DEFAULTS = void 0;
exports.parseFeedAlgo = parseFeedAlgo;
// feed-algo — the reader's Feed choices, stored as one JSON settings row.
// Pure: callers read the row and hand the raw string to `parseFeedAlgo`.

/** Settings-KV key the reader's choices live under. Device-local, not synced. */
const FEED_ALGO_SETTING_KEY = exports.FEED_ALGO_SETTING_KEY = 'feed_algo';
const FEED_ALGO_DEFAULTS = exports.FEED_ALGO_DEFAULTS = {
  autoInsert: true
};

/** Parse the stored row. A missing or invalid field takes its default, and a
 *  field an older build wrote that no longer exists is ignored; never throws. */
function parseFeedAlgo(raw) {
  let o = {};
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) o = parsed;
  } catch {
    // malformed row: all defaults
  }
  return {
    autoInsert: typeof o.autoInsert === 'boolean' ? o.autoInsert : FEED_ALGO_DEFAULTS.autoInsert
  };
}