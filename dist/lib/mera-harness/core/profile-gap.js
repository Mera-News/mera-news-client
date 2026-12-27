"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.nextProfileSubject = nextProfileSubject;
exports.profileSetupNote = profileSetupNote;
var _combinedFact = require("./combined-fact");
var _factSubject = require("./fact-subject");
var _livesIn = require("../../algorithms/lives-in");
// mera-harness/core: the next subject a profile setup turn asks about. PURE, RN-free.
//
// Computed from Known Facts rather than left to the model: asked to pick the
// missing subject itself, it asked for a home or a job already on file.

const WORK_KEYS = new Set(['profession', 'company', 'seniority', 'sub_industry', 'fields_studied', 'professional_licenses', 'work']);
const FAMILY_KEYS = new Set(['partner', 'children', 'parents_location', 'parents_health_topics', 'family_locations', 'family']);
const ORIGIN_KEYS = new Set(['background', 'nationality', 'passport_countries', 'origin']);
function subjectOf(fact) {
  const key = (0, _factSubject.attributeKey)(fact.attribute);
  const statement = (fact.statement ?? '').trim();
  if ((0, _factSubject.isLocationKey)(fact.attribute) || _livesIn.LIVES_IN.test(statement) && !(0, _factSubject.isRelationalStatement)(statement)) return 'home';
  if (WORK_KEYS.has(key) || /^(works|studies|retired|self-employed)\b/i.test(statement)) return 'work';
  if (ORIGIN_KEYS.has(key) || (0, _combinedFact.isOriginStatement)(statement) || (0, _combinedFact.isExpatStatement)(statement)) return 'origin';
  if (FAMILY_KEYS.has(key) || (0, _factSubject.isRelationalStatement)(statement)) return 'family';
  return null;
}

/** The order a setup asks in: what moves the feed most comes first. */
const ORDER = ['home', 'work', 'family', 'origin'];

/** The first subject in ORDER that no fact covers; 'interest' once all four are on file. */
function nextProfileSubject(facts) {
  const have = new Set(facts.map(subjectOf));
  return ORDER.find(s => !have.has(s)) ?? 'interest';
}
const ASK = {
  home: 'where they live',
  work: 'what they do for work',
  family: 'their family: a partner, children or parents',
  origin: 'where they are originally from',
  interest: 'a sport, team or hobby they follow'
};

/** The note on a profile setup leg. */
function profileSetupNote(facts) {
  return `Ask them about: ${ASK[nextProfileSubject(facts)]}.`;
}