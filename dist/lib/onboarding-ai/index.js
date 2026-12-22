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

/** The hottest stories to follow, from today's headlines: the country's, then the world's. */
async function suggestFollowHints(input, opts) {
  const ask = () => (0, _run.runTask)({
    task: 'follow-hints',
    country: input.country.name,
    headlines: input.headlines,
    world: input.world
  }, opts);
  const value = await ask();
  if (value === null) return null;
  let out = hints(value, _prompts.MAX_TODAY_TOPICS);
  // The same levers as completeFollow: one more ask when nothing came back in the reader's script,
  // then only the hints in that script (an English hint under a Hindi page reads as a mistake).
  if (!isNonLatin(opts.language)) return out;
  if (out.length > 0 && out.every(allLatin)) {
    const again = await ask();
    if (again !== null) out = hints(again, _prompts.MAX_TODAY_TOPICS);
  }
  const inScript = out.filter(h => !allLatin(h));
  return inScript.length > 0 ? inScript : out;
}

/** App languages written in a script other than Latin. */
const NON_LATIN = new Set(['ar', 'zh', 'hi', 'ja', 'ko', 'ru', 'th', 'uk']);
const isNonLatin = language => NON_LATIN.has(language.split('-')[0]);
const allLatin = s => [...s].every(ch => !/\p{L}/u.test(ch) || /\p{Script=Latin}/u.test(ch));

// The typed text is not taken: a model row equal to it replaces the reader's own row.
function followRows(value, picked) {
  const taken = new Set(picked.map(norm));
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

/** Story options for what the reader has typed: the typed text first, unless Mera has a row for the same words. */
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
  let rows = followRows(value, input.picked);
  // The model fails the language a whole answer at a time (a story known by an English name came back
  // all English on 1 to 3 of 15 Hindi calls even with the rule last), so one more ask is the lever.
  const nonLatin = isNonLatin(opts.language);
  if (nonLatin && rows.length > 0 && rows.every(r => allLatin(r.label))) {
    const again = await ask();
    if (again !== null) rows = followRows(again, input.picked);
  }
  // A mixed answer (seen on device, through the router) keeps only its rows in the reader's script.
  const inScript = nonLatin ? rows.filter(r => !allLatin(r.label)) : rows;
  const mera = inScript.length > 0 ? inScript : rows;
  // Mera's row for the same words wins; otherwise the reader's own words lead.
  if (mera.some(r => norm(r.label) === norm(typed))) return mera;
  return [{
    label: typed,
    search: typed,
    own: true
  }, ...mera];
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
const HOME_KIND_WORDS = new Set(['home', 'location', 'residency']);

/** What the reader typed after "I", as up to three readings per fact (a text can hold several facts):
 *  shown text, English statement, topic skill. The first fact's readings come first. */
function readAsk(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const question = text(raw.question);
  const list = raw.options;
  const options = [...new Set((Array.isArray(list) ? list : []).map(text).filter(Boolean))].slice(0, 3);
  return question && options.length >= 1 ? {
    question,
    options
  } : null;
}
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
  const parts = new Map();
  for (const r of records(value, 'versions')) {
    // A profile line starts with a capital whatever the model wrote; prompt wording alone did not hold it.
    const raw = text(r.statement);
    const statement = raw.charAt(0).toUpperCase() + raw.slice(1);
    const key = norm(statement);
    if (!statement || seen.has(key)) continue;
    // `fact` counts from 1; anything else is the first fact.
    const n = Number(r.fact);
    const part = Number.isInteger(n) && n >= 1 && n <= _prompts.MAX_FACT_VERSIONS ? n - 1 : 0;
    const versions = parts.get(part) ?? [];
    if (versions.length === _prompts.MAX_FACT_VERSIONS) continue;
    seen.add(key);
    // The cloud reply is read loose on the kind; a home written another way must not lose the home key.
    const said = String(r.kind ?? '').trim().toLowerCase();
    const named = HOME_KIND_WORDS.has(said) ? 'residence' : said;
    const kind = _prompts.FACT_KINDS.includes(named) ? named : 'generic';
    versions.push({
      display: text(r.display) || statement,
      statement,
      skillId: `topics/${kind}`,
      ...(part > 0 ? {
        part
      } : {})
    });
    parts.set(part, versions);
  }
  // Renumbered in order, so a reply that skipped a number still leads with its first fact.
  const out = [...parts.keys()].sort((a, b) => a - b).flatMap((k, i) => parts.get(k).map(v => {
    const {
      part: _part,
      ...rest
    } = v;
    return i > 0 ? {
      ...rest,
      part: i
    } : rest;
  }));
  const ask = readAsk(value?.ask);
  if (ask && out.length > 0) out[0] = {
    ...out[0],
    ask
  };
  return out;
}