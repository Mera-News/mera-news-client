"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.cleanFact = cleanFact;
Object.defineProperty(exports, "cleanModelText", {
  enumerable: true,
  get: function () {
    return _clean.cleanModelText;
  }
});
exports.completeFollow = completeFollow;
exports.suggestFactHints = suggestFactHints;
exports.suggestFollowHints = suggestFollowHints;
exports.suggestPlaces = suggestPlaces;
var _prose = require("../mera-harness/core/prose");
var _placeService = require("../place-service");
var _clean = require("./clean");
var _prompts = require("./prompts");
var _run = require("./run");
// The onboarding model tasks. React-free. Each takes the reader's language and a stop signal and
// returns null when skipped or unreachable, so a screen falls back to what it has.

/** `name` is English, for prompts; `code` is ISO alpha-2, for place lookups. */

const norm = _prose.comparableStatement;
const records = (value, key) => {
  const list = value?.[key];
  return Array.isArray(list) ? list.filter(r => !!r && typeof r === 'object') : [];
};
const text = v => typeof v === 'string' ? (0, _clean.cleanModelText)(v) : '';
function hints(value, max) {
  const list = value?.hints;
  const seen = new Set();
  const out = [];
  for (const h of Array.isArray(list) ? list : []) {
    const t = text(h);
    if (t && !seen.has(norm(t))) {
      seen.add(norm(t));
      out.push(t);
    }
  }
  return out.slice(0, max);
}

/** Topics worth following, from the headlines the reader is looking at. */
async function suggestFollowHints(input, opts) {
  const value = await (0, _run.runTask)({
    task: 'follow-hints',
    country: input.country.name,
    headlines: input.headlines
  }, opts);
  return value === null ? null : hints(value, _prompts.MAX_TODAY_TOPICS);
}

/** App languages written in a script other than Latin. */
const NON_LATIN = new Set(['ar', 'zh', 'hi', 'ja', 'ko', 'ru', 'th', 'uk']);
const allLatin = s => [...s].every(ch => !/\p{L}/u.test(ch) || /\p{Script=Latin}/u.test(ch));
function followRows(value, typed, picked) {
  const taken = new Set([typed, ...picked].map(norm));
  const rows = [];
  for (const r of records(value, 'options')) {
    const label = text(r.label);
    // A dated search stops matching when the year turns; the prompt's rule alone did not hold it.
    const search = text(text(r.search).replace(/\b(19|20)\d{2}\b/g, ''));
    if (!label || !search || taken.has(norm(label)) || taken.has(norm(search))) continue;
    taken.add(norm(label));
    rows.push({
      label,
      search
    });
    if (rows.length === _prompts.MAX_FOLLOW_OPTIONS) break;
  }
  return rows;
}

/** Story options for what the reader has typed. The typed text is always the first row. */
async function completeFollow(input, opts) {
  const typed = input.typed.trim();
  if (!typed) return null;
  const today = new Date().toISOString().slice(0, 10);
  const ask = () => (0, _run.runTask)({
    task: 'follow-complete',
    country: input.country.name,
    typed,
    picked: input.picked,
    today
  }, opts);
  const value = await ask();
  if (value === null) return null;
  let rows = followRows(value, typed, input.picked);
  // The model fails the language a whole answer at a time (a story known by an English name came back
  // all English on 1 to 3 of 15 Hindi calls even with the rule last), so one more ask is the lever.
  const nonLatin = NON_LATIN.has(opts.language.split('-')[0]);
  if (nonLatin && rows.length > 0 && rows.every(r => allLatin(r.label))) {
    const again = await ask();
    if (again !== null) rows = followRows(again, typed, input.picked);
  }
  // A mixed answer (seen on device, through the router) keeps only its rows in the reader's script.
  const inScript = nonLatin ? rows.filter(r => !allLatin(r.label)) : rows;
  return [{
    label: typed,
    search: typed,
    own: true
  }, ...(inScript.length > 0 ? inScript : rows)];
}

/** Endings for "I ...", in the reader's language. */
async function suggestFactHints(input, opts) {
  const value = await (0, _run.runTask)({
    task: 'fact-hints',
    country: input.country.name,
    place: input.place
  }, opts);
  return value === null ? null : hints(value, _prompts.MAX_HINTS);
}

/** Places the place search does not know, each tied to a city the place service resolves; others are dropped. */
async function suggestPlaces(input, opts) {
  const typed = input.typed.trim();
  if (!typed) return null;
  const value = await (0, _run.runTask)({
    task: 'places',
    country: input.country.name,
    typed
  }, opts);
  if (value === null) return null;
  const rows = records(value, 'places').map(r => ({
    name: text(r.name),
    kind: text(r.kind),
    city: text(r.city)
  })).filter(r => r.name && r.city).slice(0, _prompts.MAX_PLACES);
  const resolved = new Map();
  for (const {
    city
  } of rows) {
    if (resolved.has(norm(city))) continue;
    resolved.set(norm(city), (0, _placeService.lookupPlace)(city, input.country.code).then(res => res.status === 'resolved' ? res.places.find(p => norm(p.locality) === norm(city)) ?? res.places[0] ?? null : null, () => null));
  }
  const out = [];
  for (const r of rows) {
    const city = await resolved.get(norm(r.city));
    if (city) out.push({
      name: r.name,
      kind: r.kind,
      city
    });
  }
  return out;
}

/** What the reader typed after "I", as up to three readings: shown text, English statement, topic skill. */
async function cleanFact(input, opts) {
  const typed = input.typed.trim();
  if (!typed) return null;
  const value = await (0, _run.runTask)({
    task: 'clean-fact',
    country: input.country.name,
    typed,
    place: input.place
  }, opts);
  if (value === null) return null;
  const seen = new Set();
  const out = [];
  for (const r of records(value, 'versions')) {
    // A profile line starts with a capital whatever the model wrote; prompt wording alone did not hold it.
    const raw = text(r.statement);
    const statement = raw.charAt(0).toUpperCase() + raw.slice(1);
    const key = norm(statement);
    if (!statement || seen.has(key)) continue;
    seen.add(key);
    const kind = _prompts.FACT_KINDS.includes(r.kind) ? r.kind : 'generic';
    out.push({
      display: text(r.display) || statement,
      statement,
      skillId: `topics/${kind}`
    });
    if (out.length === _prompts.MAX_FACT_VERSIONS) break;
  }
  return out;
}