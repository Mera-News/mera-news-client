"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.addBrowsePlace = addBrowsePlace;
exports.explorePlaceId = explorePlaceId;
exports.getBrowsePlaces = getBrowsePlaces;
exports.isCountryItself = isCountryItself;
exports.regionOf = exports.isRegion = void 0;
exports.removeBrowsePlace = removeBrowsePlace;
var _i18nIsoCountries = _interopRequireDefault(require("i18n-iso-countries"));
var _en = _interopRequireDefault(require("i18n-iso-countries/langs/en.json"));
var _settingService = require("../database/services/setting-service");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// The towns and regions the reader added to Explore: one JSON settings row, the same store as the browse
// countries. A region is an entry without a town. Adding one creates no Location and no scoring signal.
//
// Either is only ever sent in the request for its own list. Never log it or put it in a report.

_i18nIsoCountries.default.registerLocale(_en.default);
const BROWSE_PLACES_KEY = 'explore_browse_places';
const PLAIN = {
  ø: 'o',
  Ø: 'O',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  ı: 'i',
  ß: 's'
};

/** Accents off, lower case, every other sign a space, single spaces. The news server folds the same way. */
const foldPlaceName = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/[øØłŁđĐıß]/g, c => PLAIN[c]).toLowerCase().replace(/[^\p{L}\p{N}\u0900-\u0963\u0966-\u109f]+/gu, ' ').trim();

/** Names a place tab on this phone. Never sent. */
function explorePlaceId(p) {
  return `place:${p.countryCode}|${foldPlaceName(p.region ?? '')}|${foldPlaceName(p.normalized)}`;
}
const isRegion = p => !p.city;

/** The region a town lies in, as a place of its own; null where the place list names none. */
exports.isRegion = isRegion;
const regionOf = p => p.region ? {
  countryCode: p.countryCode,
  region: p.region,
  city: '',
  normalized: ''
} : null;

/** A town whose name is its country's (Luxembourg, Singapore): the word nearly always means the country. */
exports.regionOf = regionOf;
function isCountryItself(p) {
  const names = _i18nIsoCountries.default.getName(p.countryCode, 'en', {
    select: 'all'
  }) ?? [];
  return names.some(name => foldPlaceName(name) === foldPlaceName(p.normalized));
}

/** Valid entries only, the first of each id, order kept. */
function cleaned(entries) {
  const byId = new Map();
  const text = v => typeof v === 'string' ? v.trim() : '';
  for (const entry of entries) {
    const raw = entry ?? {};
    const place = {
      countryCode: text(raw.countryCode).toUpperCase(),
      region: text(raw.region) || null,
      city: text(raw.city),
      normalized: text(raw.normalized)
    };
    if (!place.countryCode || !place.city !== !place.normalized || !(place.city || place.region)) continue;
    const id = explorePlaceId(place);
    if (!byId.has(id)) byId.set(id, place);
  }
  return [...byId.values()];
}

/** A missing or broken row reads as no places. */
async function getBrowsePlaces() {
  const raw = await (0, _settingService.getSetting)(BROWSE_PLACES_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? cleaned(parsed) : [];
  } catch {
    return [];
  }
}
async function save(places) {
  await (0, _settingService.setSetting)(BROWSE_PLACES_KEY, JSON.stringify(places));
  return places;
}
async function addBrowsePlace(place) {
  return save(cleaned([...(await getBrowsePlaces()), place]));
}
async function removeBrowsePlace(id) {
  return save((await getBrowsePlaces()).filter(p => explorePlaceId(p) !== id));
}