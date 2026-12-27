"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.trendingThisYear = trendingThisYear;
var _articleService = require("../article-service");
var _settingService = require("../database/services/setting-service");
var _scopes = require("../explore/scopes");
var _logger = _interopRequireDefault(require("../logger"));
var _publicationDisplayService = require("../publication-display-service");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// "Trending this year": a country's list of long-running stories. It changes weekly, so it is kept on the
// device and asked at most once a day; an ask that fails counts, and leaves no list until the next day.

const KEY = 'trending_this_year';
const ASK_EVERY_MS = 24 * 60 * 60 * 1000;
async function kept() {
  try {
    return JSON.parse((await (0, _settingService.getSetting)(KEY)) ?? 'null');
  } catch {
    return null;
  }
}

/** `countryCode` is the reader's alpha-2 country. */
async function trendingThisYear(countryCode, appLanguage) {
  const country = (0, _scopes.alpha2ToAlpha3)(countryCode) ?? countryCode;
  const language = (0, _publicationDisplayService.serverLocaleFor)(appLanguage);
  const key = `${country}:${language}`;
  const last = await kept();
  const age = last ? Date.now() - last.at : -1;
  if (last?.key === key && age >= 0 && age < ASK_EVERY_MS) return last.stories;
  let stories = [];
  try {
    stories = await _articleService.ArticleService.getTrendingThisYear(country, language);
  } catch (error) {
    _logger.default.warn('[trending-year] list not loaded', {
      error: String(error)
    });
  }
  await (0, _settingService.setSetting)(KEY, JSON.stringify({
    key,
    at: Date.now(),
    stories
  }));
  return stories;
}