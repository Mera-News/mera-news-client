"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.loadSectionSnapshots = loadSectionSnapshots;
var _topicService = require("../database/services/topic-service");
var _factService = require("../database/services/fact-service");
var _factExpiry = require("../database/services/fact-expiry");
var _locationService = require("../database/services/location-service");
var _factPlaces = require("../news-harness/persona-management/fact-places");
// section-snapshots — the small RN-coupled loader that reads the persona-v3
// tables (topics / facts / locations) into the plain Map snapshots the pure
// fact-ownership cores consume (`resolveOwnership` in feed-select/ownership,
// the fact-rows feed selector, and the per-fact scoring batcher).
//
// Moved here when the old `feed-sections-selector` was deleted;
// this is the one piece that genuinely needed a home (it touches the DB, so it
// can't live in a pure selector module).

/**
 * Read the persona-v3 tables into the plain Map snapshots the ownership cores
 * consume. Small tables (topics/facts/locations) — one shot per rebuild.
 */
async function loadSectionSnapshots() {
  const [topicRows, factRows, locationRows, topicCount, own, waiting] = await Promise.all([(0, _topicService.getActiveTopicSnapshots)(), (0, _factService.getFactSectionSnapshots)(), (0, _locationService.getAll)(), (0, _topicService.countAllTopics)(), (0, _locationService.readOwnCountry)(), (0, _factExpiry.waitingFactIds)()]);
  const topics = new Map();
  for (const t of topicRows) {
    topics.set(t.id, {
      factId: t.factId,
      weight: t.weight,
      highPriority: t.highPriority,
      status: 'active'
    });
  }
  const facts = new Map();
  const factStatements = new Map();
  for (const f of factRows) {
    facts.set(f.id, {
      weight: f.weight,
      createdAtMs: f.createdAtMs,
      // Display title = generated section_title when present, else the statement.
      statement: f.sectionTitle ?? f.statement,
      ...(waiting.has(f.id) ? {
        waiting: true
      } : {})
    });
    factStatements.set(f.id, f.statement);
  }
  const locations = new Map();
  // The reader's place order: their own country first, then as added.
  for (const l of (0, _factPlaces.ownCountryFirst)(locationRows, own)) {
    locations.set(l.id, {
      city: l.city,
      region: l.region,
      countryCode: l.countryCode,
      country: null
    });
  }
  return {
    topics,
    facts,
    locations,
    factStatements,
    hasTopics: topicCount > 0
  };
}