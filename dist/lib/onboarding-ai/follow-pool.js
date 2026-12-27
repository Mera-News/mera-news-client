"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.followPool = followPool;
exports.resetFollowPool = resetFollowPool;
var _articleService = require("../article-service");
var _featureGates = require("../config/feature-gates");
var _browsePlaces = require("../explore/browse-places");
var _scopes = require("../explore/scopes");
var _onDeviceGate = require("../llm/on-device-gate");
var _followIdeas = require("./follow-ideas");
// The headlines typed suggestions are held to: the country's, the world's and the reader's added towns',
// fetched in one go when a follow blank opens, and those of the world's long-running stories. The requests
// are the same whatever is typed, and what is typed is matched here, on the phone.

/** The most the server keeps for one country or the world. */
const HEADLINES_PER_LIST = 200;
const TOWN_HEADLINES = 50;
const POOL_HOURS = 48;
/** The server rebuilds its lists every hour or so. */
const POOL_AGE_MS = 30 * 60 * 1000;

/** `lacks`: a list did not come. `again`: it was asked for a second time while the reader typed. */
const pools = new Map();

/** The title in the reader's language where the story has it, else the English one, never a third language. */
const poolHeadline = language => a => {
  const en = a.title_en_internal_only || a.original_language_code === 'en' && a.title || '';
  return {
    title: a.original_language_code === language.split('-')[0] && a.title || en,
    en
  };
};
async function towns(language) {
  if (!_featureGates.PLACE_TABS_ENABLED) return [];
  const pages = await Promise.all((await (0, _browsePlaces.getBrowsePlaces)()).filter(place => !(0, _browsePlaces.isRegion)(place)).map(place => _articleService.ArticleService.getArticlesForPlace(place, {
    first: TOWN_HEADLINES,
    bestEffort: true
  }).then(p => p.articles, () => [])));
  return pages.flat().map(poolHeadline(language));
}

/** The world's long-running stories come last, so the headlines before them keep their numbers, and the reader's own titles, when they arrive. */
const withWorld = async (headlines, language) => {
  const pool = await headlines;
  const seen = new Set();
  return pool && [...pool, ...(0, _followIdeas.worldHeadlines)(language)].filter(h => !seen.has(h.en) && seen.add(h.en));
};

/**
 * The pool in hand, or a new one: whatever arrived, null when nothing did. One that lacks a list is fetched
 * anew when a field opens, but only once while the reader is `typing`, never at every pause.
 */
function followPool(countryCode, language, typing = false) {
  // Once a day for the process, whoever asks. The phone's own model would be busy naming them while the reader types.
  if (!typing) void (0, _onDeviceGate.isOnDeviceMode)().then(device => void (device || (0, _followIdeas.warmWorldStories)(language)));
  const key = `${countryCode}|${language}`;
  const known = pools.get(key);
  const fresh = !!known && Date.now() - known.at < POOL_AGE_MS;
  if (fresh && (!known.lacks || typing && known.again)) return withWorld(known.headlines, language);
  const list = code => _articleService.ArticleService.getHeadlineTitles(code, {
    first: HEADLINES_PER_LIST,
    windowHours: POOL_HOURS,
    language
  }).catch(() => null);
  const headlines = Promise.all([list((0, _scopes.alpha2ToAlpha3)(countryCode) ?? countryCode), list(null), towns(language).catch(() => [])]).then(([here, world, near]) => {
    pool.lacks = !here || !world;
    const all = [...near, ...[...(here ?? []), ...(world ?? [])].map(poolHeadline(language))].filter(h => h.en);
    return all.length > 0 ? all : null;
  });
  const pool = {
    at: Date.now(),
    lacks: false,
    again: typing && fresh,
    headlines
  };
  pools.set(key, pool);
  return withWorld(headlines, language);
}

/** Tests: forget the headlines. */
function resetFollowPool() {
  pools.clear();
}