"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.setLocationWeightLogged = exports.deleteUserLocation = exports.addUserLocation = void 0;
var locationService = _interopRequireWildcard(require("./location-service"));
var _personaActionExecutor = require("./persona-action-executor");
var changeLogService = _interopRequireWildcard(require("./persona-change-log-service"));
var _actionNames = require("../../news-harness/persona-management/action-names");
var _command = require("../../sync/command");
var cache;
function _interopRequireWildcard(e, t) { if (!t && e && e.__esModule) return e; var r, c, a = Object.defineProperty, n = { __proto__: null, default: e }; if (Object(e) !== e) return n; if (cache || "function" != typeof WeakMap || (cache = new WeakMap()), cache) { if (cache.has(e)) return cache.get(e); cache.set(e, n); } for (c in e) "default" !== c && {}.hasOwnProperty.call(e, c) && ((r = a && Object.getOwnPropertyDescriptor(e, c)) && (r.get || r.set) ? a(n, c, r) : n[c] = e[c]); return n; }
// Location persona actions — the change-logged surface the
// app uses for add / delete.
//
// `location-service` is the raw WatermelonDB adapter (no change-log). This file
// composes it with the persona change-log so every user-driven location change
// is auditable:
//   • add           → `upsertLocation` + an `add_location` audit row
//     (NOT invertible yet)
//   • delete        → `deleteLocation` + a `delete_location` audit row
//     (NOT invertible — destroyPermanently, nothing to restore)

/** Human label for change-log summaries (English only — summaries are stored raw). */
function labelFor(city, countryCode) {
  const c = (city ?? '').trim();
  return c ? `${c}, ${countryCode.toUpperCase()}` : countryCode.toUpperCase();
}
/**
 * Add (or dedupe-update) a reader's country, change-logged. Dedupe mirrors
 * `upsertLocation` (any row of the country). On a match the row is refreshed in
 * place, unlogged; on a fresh insert an `add_location` audit row is appended.
 */
async function addUserLocationLocal(input) {
  const all = await locationService.getAll();
  const existing = all.find(l => l.countryCode === input.countryCode);
  if (existing) {
    // A hand-add over a derived row makes the place the reader's: dropping the
    // link keeps it through Clear profile.
    const location = await locationService.upsertLocation({
      ...input,
      provenance: 'user',
      sourceFactId: input.sourceFactId ?? null
    });
    return {
      location,
      updated: true
    };
  }
  await locationService.setPlaceRemoved(input.countryCode, null, false);
  const location = await locationService.upsertLocation({
    ...input,
    provenance: 'user'
  });
  await changeLogService.append({
    actionType: _actionNames.ACTION_NAMES.ADD_LOCATION,
    action: {
      targetId: location.id,
      city: null,
      countryCode: input.countryCode
    },
    source: 'user',
    summary: `Added location: ${labelFor(null, input.countryCode)}`
  });
  return {
    location,
    updated: false
  };
}
const addUserLocation = exports.addUserLocation = (0, _command.command)('addUserLocation', addUserLocationLocal, {
  returns: {
    table: 'locations',
    path: 'location'
  }
});

/** Delete a user location, appending an audit-only (non-invertible) change-log row. */
async function deleteUserLocationLocal(location) {
  await locationService.deleteLocation(location.id);
  // Keyed by the country: the sweep derives countries only.
  await locationService.setPlaceRemoved(location.countryCode, null, true);
  await changeLogService.append({
    actionType: _actionNames.ACTION_NAMES.DELETE_LOCATION,
    action: {
      targetId: location.id,
      city: location.city,
      countryCode: location.countryCode
    },
    source: 'user',
    summary: `Removed location: ${labelFor(location.city, location.countryCode)}`
  });
}
const deleteUserLocation = exports.deleteUserLocation = (0, _command.command)('deleteUserLocation', deleteUserLocationLocal);

/** Places carry no weight. Kept registered because older builds still send it;
 *  the action it runs is not applied. */
async function setLocationWeightLoggedLocal(locationId, weight) {
  await (0, _personaActionExecutor.applyPersonaAction)({
    action_type: _actionNames.ACTION_NAMES.SET_LOCATION_WEIGHT,
    locationId,
    weight
  }, 'slider');
}
const setLocationWeightLogged = exports.setLocationWeightLogged = (0, _command.command)('setLocationWeightLogged', setLocationWeightLoggedLocal);