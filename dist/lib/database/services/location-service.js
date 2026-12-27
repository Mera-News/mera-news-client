"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.deleteLocation = deleteLocation;
exports.getAll = getAll;
exports.getRemovedPlaceKeys = getRemovedPlaceKeys;
exports.observeAll = observeAll;
exports.readOwnCountry = readOwnCountry;
exports.setPlaceRemoved = setPlaceRemoved;
exports.setRole = void 0;
exports.upsertLocation = upsertLocation;
var _watermelondb = require("@nozbe/watermelondb");
var _index = _interopRequireDefault(require("../index"));
var _command = require("../../sync/command");
var _geoDerivation = require("../../news-harness/persona-management/geo-derivation");
var _settingService = require("./setting-service");
var _placeOrder = require("../../algorithms/place-order");
var _factPlaces = require("../../news-harness/persona-management/fact-places");
function _interopRequireDefault(e) { return e && e.__esModule ? e : { default: e }; }
// Location Service — WatermelonDB adapter for persona-v3 `locations`.
//
// Thin RN-coupled surface. Locations never leave the device (privacy-lean
// retrieval) — the scoring engine reads them for geo matching.

const locationsCollection = _index.default.get('locations');
/**
 * Creates a country row, or refreshes the row that already holds the country
 * (a city-less row first, else an older city row). New rows store no city or
 * region and the neutral role. A derived upsert never links a reader's own row
 * to a fact: Clear profile deletes linked rows. A reader's add turns the row it
 * lands on into their own country row (provenance user, no city or region). Returns the created-or-updated record.
 */
async function upsertLocation(input) {
  const candidates = await locationsCollection.query(_watermelondb.Q.where('country_code', input.countryCode), _watermelondb.Q.sortBy('created_at', _watermelondb.Q.asc)).fetch();
  const byUser = input.provenance === 'user';
  const existing = (byUser ? candidates.find(_placeOrder.isOwnCountryRow) : undefined) ?? candidates.find(l => !l.city) ?? candidates[0];
  return _index.default.write(async () => {
    const now = new Date();
    if (existing) {
      const keepUserRow = existing.provenance === 'user' && !byUser;
      await existing.update(l => {
        if (input.validUntil !== undefined) l.validUntil = input.validUntil ?? null;
        if (input.sourceFactId !== undefined && !keepUserRow) l.sourceFactId = input.sourceFactId ?? null;
        if (byUser) {
          // The reader gave this country: the row becomes their own country row.
          l.provenance = 'user';
          l.role = input.role ?? _placeOrder.PLACE_ROLE;
          l.city = null;
          l.region = null;
        }
        l.updatedAt = now;
      });
      return existing;
    }
    return locationsCollection.create(l => {
      l.city = null;
      l.region = null;
      l.countryCode = input.countryCode;
      l.role = input.role ?? _placeOrder.PLACE_ROLE;
      l.weight = _placeOrder.PLACE_WEIGHT; // a required column nothing reads
      l.validUntil = input.validUntil ?? null;
      l.pinnedForWeather = input.pinnedForWeather ?? false;
      l.provenance = input.provenance ?? 'user';
      l.sourceFactId = input.sourceFactId ?? null;
      l.createdAt = now;
      l.updatedAt = now;
    });
  });
}
const REMOVED_PLACES_KEY = 'removed_places';

/** Places the reader removed (`placeKey`s). The sweep never derives them again. */
async function getRemovedPlaceKeys() {
  try {
    const parsed = JSON.parse((await (0, _settingService.getSetting)(REMOVED_PLACES_KEY)) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter(k => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Remember (`removed`) a place by city and country, or forget every key of its country. */
async function setPlaceRemoved(countryCode, city, removed) {
  const keys = await getRemovedPlaceKeys();
  const key = (0, _geoDerivation.placeKey)(countryCode, city);
  if (removed) {
    if (keys.has(key)) return;
    keys.add(key);
  } else {
    // Older builds also stored city keys ("GB|london"); each one blocks the country.
    const country = (0, _geoDerivation.placeKey)(countryCode, null);
    const gone = [...keys].filter(k => k.startsWith(country));
    if (gone.length === 0) return;
    for (const k of gone) keys.delete(k);
  }
  await (0, _settingService.setSetting)(REMOVED_PLACES_KEY, JSON.stringify([...keys]));
}

/** All locations in the order they were added. */
async function getAll() {
  return locationsCollection.query(_watermelondb.Q.sortBy('created_at', _watermelondb.Q.asc)).fetch();
}

/** Reactive query of all locations, in the `getAll` order. */
function observeAll() {
  return locationsCollection.query(_watermelondb.Q.sortBy('created_at', _watermelondb.Q.asc)).observeWithColumns(['city', 'region', 'country_code', 'valid_until', 'source_fact_id', 'provenance']);
}

/** The reader's own country (alpha-2) from their facts and places, or null (`ownCountry`). */
async function readOwnCountry() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const {
    getFacts
  } = require("./fact-service");
  const [facts, rows] = await Promise.all([getFacts(), getAll()]);
  return (0, _factPlaces.ownCountry)(facts, rows);
}

/** Places carry no role. Kept registered because older builds still send it;
 *  it changes nothing. */
async function setRoleLocal(_locationId, _role) {}
const setRole = exports.setRole = (0, _command.command)('setRole', setRoleLocal);
async function deleteLocation(locationId) {
  const record = await locationsCollection.find(locationId);
  await _index.default.write(async () => {
    await record.destroyPermanently();
  });
}