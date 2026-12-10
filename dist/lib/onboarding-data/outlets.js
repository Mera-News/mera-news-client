"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.OUTLET_CAP = void 0;
exports.orderOutlets = orderOutlets;
exports.seedNames = seedNames;
var _publicationPrefLevel = require("../algorithms/publication-pref-level");
var _geoLanguagePriority = require("../algorithms/geo-language-priority");
// The outlets the "I read" step offers as masthead rows: first the publishers already seen during
// onboarding (headlines, follow and fact rows) that publish in the reader's language, then a fill from
// the home country's publishers, at most 12. Pure: the host fetches the fill and resolves seen names.

const OUTLET_CAP = exports.OUTLET_CAP = 12;

/** A publication name seen on a card, with the country its source publishes from. */

const outletOf = p => ({
  id: p._id,
  name: p.name,
  countryCode: p.country_code
});

/** Publications on the phone's onboarding cards, first-seen order, in the reader's language only. */
function seedNames(groups, languageBase) {
  const seeds = [];
  for (const g of groups) {
    for (const c of g.cards) {
      if (c.kind === 'headline') {
        const source = c.article.publicationSource;
        if (source?.publication_name) seeds.push({
          name: source.publication_name,
          country: source.country_code || null,
          language: c.article.original_language_code ?? null
        });
      } else if (c.suggestion.publication_name) {
        seeds.push({
          name: c.suggestion.publication_name,
          country: c.suggestion.country_code,
          language: c.suggestion.language_code
        });
      }
    }
  }
  return seeds.filter(s => (0, _geoLanguagePriority.baseLang)(s.language) === languageBase).map(({
    name,
    country
  }) => ({
    name,
    country
  }));
}
const publishesIn = (p, languageBase) => !languageBase || p.publicationSources.some(s => (0, _geoLanguagePriority.baseLang)(s.feed_language_code ?? s.detected_language_code) === languageBase || (0, _geoLanguagePriority.baseLang)(s.detected_language_code) === languageBase);

/** (1) the seen publishers that resolve to a known publisher, then (2) the country fill, no duplicates, capped. */
function orderOutlets(names, known, fill, languageBase) {
  const out = [];
  const ids = new Set();
  const keys = new Set();
  const add = o => {
    const key = (0, _publicationPrefLevel.normalizePrefName)(o.name);
    if (ids.has(o.id) || keys.has(key)) return;
    ids.add(o.id);
    keys.add(key);
    out.push(o);
  };
  for (const name of names) {
    const o = known.get((0, _publicationPrefLevel.normalizePrefName)(name));
    if (o) add(o);
  }
  for (const p of fill) if (publishesIn(p, languageBase)) add(outletOf(p));
  return out.slice(0, OUTLET_CAP);
}