"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.followTextKey = void 0;
exports.lookupFollowCache = lookupFollowCache;
exports.storeFollowCache = storeFollowCache;
// The follow-complete cache (process memory): a typed query's Mera rows are kept so
// continuing a word ("bad" -> "bad bunny") reuses the rows that still match instead of
// asking the model again. Only a genuinely new direction ("badgers") asks. Never
// persisted and never instrumented; a fresh launch starts empty.

const cache = new Map();
const followTextKey = text => text.trim().toLowerCase();

/** Rows whose label still starts with `typed`, from any cached query it continues. */
exports.followTextKey = followTextKey;
function lookupFollowCache(typed) {
  const key = followTextKey(typed);
  if (!key) return null;
  const out = [];
  for (const [cachedKey, rows] of cache) {
    if (!key.startsWith(cachedKey)) continue;
    for (const row of rows) {
      if (!followTextKey(row.label).startsWith(key)) continue;
      if (!out.some(o => o.label === row.label)) out.push(row);
    }
  }
  return out.length ? out : null;
}
function storeFollowCache(typed, rows) {
  const key = followTextKey(typed);
  if (!key || rows.length === 0) return;
  cache.set(key, [...rows]);
}