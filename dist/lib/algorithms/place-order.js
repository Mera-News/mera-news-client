"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.PLACE_WEIGHT = exports.PLACE_ROLE = exports.NEWS_ROLE = void 0;
exports.isNewsRow = isNewsRow;
exports.isOwnCountryRow = isOwnCountryRow;
/**
 * Places carry no weight. Every writer stores this constant in the required
 * `locations.weight` column, and every score that a place weight used to scale
 * uses it, so a row at the old default scores as it did.
 */
const PLACE_WEIGHT = exports.PLACE_WEIGHT = 0.5;

/** The role every new place row stores. The column stays required; nothing reads it. */
const PLACE_ROLE = exports.PLACE_ROLE = 'place';

/** A country the reader asked for news from. It says nothing about where they live. */
const NEWS_ROLE = exports.NEWS_ROLE = 'news';

/**
 * A row that stands for the reader's own country: no city, typed by the reader,
 * and not a row an older build labelled family, work, travel or interest (the
 * old Places screen and the Sources "+" stored those as the reader's too).
 * The role is read here only to leave those older rows out.
 */
function isOwnCountryRow(l) {
  return !l.city && l.provenance === 'user' && (l.role == null || l.role === PLACE_ROLE || l.role === 'home');
}

/** The city-less row the reader typed to get a country's news. */
function isNewsRow(l) {
  return !l.city && l.provenance === 'user' && l.role === NEWS_ROLE;
}