"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.HEADLINES_PER_GROUP = void 0;
exports.useHeadlineGroup = useHeadlineGroup;
var _react = require("react");
var _articleService = require("../article-service");
var _scopes = require("../explore/scopes");
var _logger = _interopRequireDefault(require("../logger"));
var _appLanguageStore = require("../stores/app-language-store");
var _networkStore = require("../stores/network-store");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// The onboarding headline groups (World, and the reader's country): the top five stories of the
// edition, in the reader's language. No sign-in is needed and nothing is stored, so a resumed flow
// just fetches again. The follow, fact and sources groups read the Feed's own rows instead and never
// come through here (never `getArticlesForStories`: that is feed-sync's quota partition).

const HEADLINES_PER_GROUP = exports.HEADLINES_PER_GROUP = 5;
/** The server keys countries by alpha-3 (as World does); the saved answer is alpha-2. */
const serverCountry = code => code && code.length === 2 ? (0, _scopes.alpha2ToAlpha3)(code) ?? code : code;

/**
 * `countryCode` null is World. `retry()` refetches; a connection that returns refetches by itself.
 * `enabled` false sends nothing (the country group before step 1 is answered) and reads as loading.
 */
function useHeadlineGroup(countryCode, enabled = true, first = HEADLINES_PER_GROUP) {
  const isConnected = (0, _networkStore.useIsConnected)();
  const language = (0, _appLanguageStore.useAppLanguage)();
  const country = serverCountry(countryCode);
  const key = `${country ?? 'GLOBAL'}:${language}`;
  const [settled, setSettled] = (0, _react.useState)(null);
  const [attempt, setAttempt] = (0, _react.useState)(0);
  // The key that already answered with headlines, so a reconnect does not refetch a good page.
  const doneKey = (0, _react.useRef)(null);
  (0, _react.useEffect)(() => {
    if (!enabled || !isConnected || doneKey.current === key) return;
    let live = true;
    _articleService.ArticleService.getWorldHeadlines(country, {
      first,
      language,
      counted: true
    }).then(page => {
      if (!live) return;
      const articles = page.headlines.map(h => h.article).slice(0, first);
      doneKey.current = key;
      const publisherCounts = Object.fromEntries(page.headlines.map(h => [h.article._id, h.publisherCount ?? 0]));
      setSettled({
        key,
        status: articles.length ? 'ready' : 'empty',
        articles,
        publisherCounts
      });
    }).catch(error => {
      if (!live) return;
      _logger.default.warn('[onboarding] headlines not loaded', {
        error: String(error)
      });
      setSettled({
        key,
        status: 'error',
        articles: []
      });
    });
    return () => {
      live = false;
    };
  }, [key, country, language, isConnected, attempt, enabled, first]);
  const retry = (0, _react.useCallback)(() => {
    doneKey.current = null;
    setSettled(null);
    setAttempt(n => n + 1);
  }, []);
  const mine = settled?.key === key ? settled : null;
  if (mine && mine.status !== 'error') return {
    status: mine.status,
    articles: mine.articles,
    publisherCounts: mine.publisherCounts,
    retry
  };
  // Nothing usable for this key: say why. A failure that landed while offline reads as offline.
  if (!isConnected) return {
    status: 'offline',
    articles: [],
    retry
  };
  return {
    status: mine ? 'error' : 'loading',
    articles: [],
    retry
  };
}