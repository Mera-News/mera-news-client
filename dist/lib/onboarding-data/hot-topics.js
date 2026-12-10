"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.HOT_HEADLINES = void 0;
exports.hotTopicHeadlines = hotTopicHeadlines;
var _newsGroups = require("./news-groups");
// The headlines the hottest-stories ask is built from: a news page's own headline cards, in English
// where the article has an English title.

/** Headlines sent per list, the client's cap. */
const HOT_HEADLINES = exports.HOT_HEADLINES = 12;
function hotTopicHeadlines(groups, kind) {
  const cards = (0, _newsGroups.pageGroup)(groups, kind)?.cards ?? [];
  return cards.flatMap(c => c.kind === 'headline' ? [(0, _newsGroups.titleOf)(c.article)] : []).slice(0, HOT_HEADLINES);
}