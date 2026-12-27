"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.MAX_FACT_LENGTH = exports.MAX_FACT_CHOICE_OPTIONS = void 0;
exports.eventWindow = eventWindow;
exports.filterFactChoiceGroups = filterFactChoiceGroups;
exports.filterNewFacts = filterNewFacts;
Object.defineProperty(exports, "isEndDate", {
  enumerable: true,
  get: function () {
    return _writtenDates.isEndDate;
  }
});
exports.isTravelAttribute = void 0;
exports.normalizeFactEntry = normalizeFactEntry;
exports.normalizeStatement = void 0;
exports.shiftDay = shiftDay;
exports.upcomingEndDate = upcomingEndDate;
exports.weekBefore = weekBefore;
exports.withKeptEndDate = withKeptEndDate;
exports.withoutFullStop = withoutFullStop;
var _normalizeKey = require("../../algorithms/normalize-key");
var _writtenDates = require("../../algorithms/written-dates");
var _scoring = require("../article-pipeline/scoring");
// news-harness — pure fact-acceptance rules.
//
// Extracted from lib/chat-tools/tool-handlers.ts::handleSaveExtractedFacts. The
// accept/reject DECISIONS live here as a pure function; the handler keeps the DB
// writes, store notify, and topic-generation trigger and delegates the decisions
// to filterNewFacts.

const MAX_FACT_LENGTH = exports.MAX_FACT_LENGTH = 200;

/**
 * The end day to keep, judged against the reader's local today. A day already past moves to next year
 * (the model writes "until 20 January" in the current year); still past, or not a real day, gives null,
 * since a past end day would remove the fact at the next cleanup.
 */
function upcomingEndDate(value, now) {
  if (!(0, _writtenDates.isEndDate)(value)) return null;
  const today = (0, _scoring.localDay)(now);
  if (value >= today) return value;
  const next = `${Number(value.slice(0, 4)) + 1}${value.slice(4)}`;
  return (0, _writtenDates.isEndDate)(next) && next >= today ? next : null;
}
const SINCE_BEFORE = /\bsince\s+(?:(?:the|early|mid|late)\s+)*$/i;

/** The latest `md` (MM-DD) on or before `end`. */
const onOrBefore = (md, end) => `${Number(end.slice(0, 4)) - (md > end.slice(5) ? 1 : 0)}-${md}`;

/** The year the statement writes its end day in when that is not the year kept. */
function wrongYear(dates, written, kept) {
  if ((0, _writtenDates.isEndDate)(written) && written !== kept) return Number(written.slice(0, 4));
  const ends = dates.filter(d => d.to === kept.slice(5) && d.year !== null);
  return ends.length > 0 && !ends.some(d => d.year === Number(kept.slice(0, 4))) ? ends[0].year : null;
}

/** The statement with its dates in the year of the end day kept, so a moved year never leaves a past
 *  date in the fact's own words. */
function withKeptEndDate(statement, written, kept) {
  if (!kept) return statement;
  const dates = (0, _writtenDates.writtenDates)(statement);
  const wrong = wrongYear(dates, written, kept);
  if (wrong === null) return statement;
  let out = statement;
  for (const d of dates.reverse()) {
    if (d.year !== wrong) continue;
    const text = d.text.replace(String(wrong), onOrBefore(d.to, kept).slice(0, 4));
    out = out.slice(0, d.index) + text + out.slice(d.index + d.text.length);
  }
  return out;
}

/** An event that began longer ago than this is next year's. */
const UNDER_WAY_DAYS = 60;

/** `days` from a calendar day, as YYYY-MM-DD. */
function shiftDay(day, days) {
  const [y, m, d] = day.split('-').map(Number);
  return (0, _scoring.localDay)(new Date(y, m - 1, d + days, 12).getTime());
}

/** A date with no end day to hold it: its own year or this one, or next year once it is well past. */
function comingDay(md, year, now) {
  const today = (0, _scoring.localDay)(now);
  const day = `${year ?? today.slice(0, 4)}-${md}`;
  if (!(0, _writtenDates.isEndDate)(day)) return null;
  return day >= shiftDay(today, -UNDER_WAY_DAYS) ? day : upcomingEndDate(day, now);
}

/** Words of something that comes back every year, or is over. */
const NOT_AHEAD = /\b(?:every|each|annual(?:ly)?|yearly|birthdays?|anniversar(?:y|ies)|born|was|were|had|went|used\s+to)\b/i;

/** The model often leaves the end day out: a range of days, or one day with its year, is an event all the same.
 *  With nothing else to call it one, a year already past is believed. */
function namesEvent(statement, today) {
  const days = (0, _writtenDates.writtenDates)(statement).filter(d => d.hasDay);
  if (NOT_AHEAD.test(statement) || days.length > 0 && days.every(d => d.year !== null && `${d.year}-${d.to}` < today)) return false;
  return days.length > 1 || days.some(d => d.year !== null || d.to !== d.from);
}

/** Travel is an event by itself; any other fact is one when it carries an end day or its words name one. */
const isTravelAttribute = attribute => /^planned_travel\b/.test(attribute ?? '');

/**
 * The first day of the dated event a fact names, only while it is still ahead, and the end day (`endsAt`, or
 * the one the words give). The year comes from here, never from the model: with an end day, the
 * latest one that keeps the first day before it.
 */
exports.isTravelAttribute = isTravelAttribute;
function eventWindow(statement, fact, now) {
  const today = (0, _scoring.localDay)(now);
  if (!fact.endsAt && !fact.travel && !namesEvent(statement, today)) return {
    firstDay: null,
    endsAt: null
  };
  const dates = (0, _writtenDates.writtenDates)(statement);
  const before = d => statement.slice(0, d.index);
  if (dates.some(d => SINCE_BEFORE.test(before(d)))) return {
    firstDay: null,
    endsAt: fact.endsAt
  };
  const first = dates.find(d => !_writtenDates.ENDS_BEFORE.test(before(d)));
  const last = dates.find(d => d.hasDay && (d === first ? d.to !== d.from : _writtenDates.ENDS_BEFORE.test(before(d))));
  const said = !fact.endsAt && last ? comingDay(last.to, last.year, now) : null;
  const endsAt = fact.endsAt ?? (said && said >= today ? said : null);
  if (!first) return {
    firstDay: null,
    endsAt
  };
  const wrong = endsAt ? wrongYear(dates, endsAt, endsAt) : null;
  const written = first.year !== null && first.year !== wrong ? `${first.year}-${first.from}` : null;
  const day = !endsAt ? comingDay(first.from, first.year, now) : written && written <= endsAt ? written : onOrBefore(first.from, endsAt);
  return {
    firstDay: (0, _writtenDates.isEndDate)(day) && day > today ? day : null,
    endsAt
  };
}

/** Stories start a week before the first day. Null once that day is here: they start now. */
function weekBefore(firstDay, now) {
  const day = shiftDay(firstDay, -7);
  return day > (0, _scoring.localDay)(now) ? day : null;
}

/** A fact entry from the LLM — either a plain string (legacy) or an object with
 *  questionnaire metadata. */

/** `level`/`levelCategory` are DEAD: the legacy level-based questionnaire is
 *  gone, so `normalizeFactEntry` can never populate them again. They stay on
 *  this type because two consumers still READ them off the object —
 *  lib/database/services/fact-service.ts::addFact and
 *  lib/database/models/Fact.ts::createFact — which were deliberately left
 *  untouched so the `facts` table's (now never-written) `questionnaire_level`
 *  columns keep compiling. Remove those two reads first if you delete these. */

function normalizeFactEntry(entry) {
  if (typeof entry === 'string') {
    return {
      statement: entry
    };
  }
  return {
    statement: entry.statement ?? '',
    questionnaire: entry.questionnaire_attribute ? {
      attribute: entry.questionnaire_attribute
    } : undefined,
    alternatives: Array.isArray(entry.alternatives) ? entry.alternatives.filter(a => typeof a === 'string') : undefined,
    // Carried through verbatim. Whether it is HONOURED is decided later, at
    // commit time, against a confirmed choice -- see fact-commit.
    replaces: typeof entry.replaces === 'string' && entry.replaces.trim().length > 0 ? entry.replaces.trim() : undefined,
    topicSkillId: typeof entry.topic_skill_id === 'string' && entry.topic_skill_id.trim().length > 0 ? entry.topic_skill_id.trim() : undefined
  };
}

/** Canonicalizes a statement for duplicate detection (lowercase, single-spaced). */
const normalizeStatement = exports.normalizeStatement = _normalizeKey.normalizeKey;

/** A fact is a line, not a sentence: no closing full stop ("Lives in Volendam."), which its topics would copy.
 *  An ellipsis stays, and a stop that is part of the word ("the U.S.", "B.V."). */
function withoutFullStop(statement) {
  const t = statement.trim();
  return /\.[^\s.]{0,2}\.$/.test(t) ? t : t.replace(/\s*[.。।۔｡]$/u, '') || t;
}

/** Meta-conversational statements the LLM sometimes hallucinates as facts. */
const META_CONVERSATIONAL_PATTERNS = [/^user\s+(is|wants?|asked?|greeted|said|requested)\b/, /\b(setting up|update|updating|set up)\s+(persona|profile|preferences)\b/];
/**
 * Applies the exact accept/reject rules the old handler applied inline, in order:
 *   empty → too-long (>200) → meta-conversational → duplicate (vs existing).
 *
 * `existingStatements` may be raw or already normalized: BOTH sides of the
 * duplicate check run through `normalizeStatement`, so the caller carries no
 * precondition. Duplicate detection is against `existingStatements` only — like
 * the original, facts accepted earlier in the same batch do NOT dedup against
 * each other.
 */
function filterNewFacts(entries, existingStatements) {
  // Normalized on INSERT as well as on lookup. Keying this set on whatever the
  // caller happened to pass while probing it with a normalized key meant dedup
  // worked ONLY for a caller that had already normalized. The one production
  // caller does (tool-handlers), so the app was correct and the function was
  // silently broken for everyone else: raw "Lives in Rotterdam, Netherlands"
  // against an identical incoming statement was ACCEPTED as new.
  // `normalizeStatement` is idempotent, so an already-normalized caller is
  // unaffected and this changes no shipped behaviour.
  const existing = new Set();
  for (const s of existingStatements) existing.add(normalizeStatement(s));
  const accepted = [];
  const rejected = [];
  for (const factEntry of entries) {
    const {
      statement,
      questionnaire
    } = normalizeFactEntry(factEntry);
    const trimmed = statement.trim();
    if (!trimmed) {
      rejected.push({
        statement: trimmed,
        reason: 'empty'
      });
      continue;
    }
    if (trimmed.length > MAX_FACT_LENGTH) {
      rejected.push({
        statement: trimmed,
        reason: 'too-long'
      });
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (META_CONVERSATIONAL_PATTERNS.some(re => re.test(lower))) {
      rejected.push({
        statement: trimmed,
        reason: 'meta'
      });
      continue;
    }
    if (existing.has(normalizeStatement(trimmed))) {
      rejected.push({
        statement: trimmed,
        reason: 'duplicate'
      });
      continue;
    }
    accepted.push({
      statement: trimmed,
      questionnaire
    });
  }
  return {
    accepted,
    rejected
  };
}

// ---------------------------------------------------------------------------
// Fact CHOICE groups — propose-before-save
// ---------------------------------------------------------------------------

/** How many readings one card may offer. The user asked for as few as possible:
 *  one when the input is unambiguous, never more than this. */
const MAX_FACT_CHOICE_OPTIONS = exports.MAX_FACT_CHOICE_OPTIONS = 4;

/**
 * One fact Mera is OFFERING, with the readings it is offering for it.
 *
 * `options[0]` is the model's preferred reading. A group with one option is the
 * unambiguous case and is still a group — the user still taps, which is what
 * makes the tap mean "save this" rather than "stop showing me this".
 */

/**
 * Turns the tool's `extracted_user_information` array into offerable groups.
 *
 * ONE ARRAY ELEMENT = ONE FACT = ONE GROUP, and its readings live on the
 * element. That is what keeps "several distinct facts in one turn" and "several
 * readings of one fact" from competing: N facts give N independent cards, so
 * nothing has to be squeezed through a single proposal-level flag.
 *
 * Every option runs the SAME accept/reject rules a saved fact used to run
 * (`filterNewFacts`), so a duplicate or over-long reading is dropped from the
 * card rather than offered and then refused after the tap. A group whose every
 * option is rejected yields no group at all — there is nothing to ask about.
 */
function filterFactChoiceGroups(entries, existingStatements) {
  const groups = [];
  const rejected = [];
  for (const entry of entries) {
    const {
      statement,
      questionnaire,
      alternatives,
      replaces,
      topicSkillId
    } = normalizeFactEntry(entry);
    // Preferred reading first, then alternatives, deduped against each other so
    // a model that repeats itself does not render the same row twice.
    const candidates = [statement, ...(alternatives ?? [])];
    const seen = new Set();
    const unique = [];
    for (const c of candidates) {
      const key = normalizeStatement(c ?? '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unique.push(c);
    }
    const {
      accepted,
      rejected: groupRejected
    } = filterNewFacts(unique, existingStatements);
    rejected.push(...groupRejected);
    if (accepted.length === 0) continue;
    const written = typeof entry === 'string' ? undefined : entry.ends_at;
    const now = Date.now();
    const kept = upcomingEndDate(written, now);
    const options = accepted.slice(0, MAX_FACT_CHOICE_OPTIONS).map(a => withKeptEndDate(a.statement, written, kept));
    const {
      firstDay,
      endsAt
    } = eventWindow(options[0], {
      endsAt: kept,
      travel: isTravelAttribute(questionnaire?.attribute)
    }, now);
    groups.push({
      options,
      // The attribute belongs to the FACT, not to a reading of it, so it is
      // taken from the entry rather than from whichever option survived.
      // It must reach `addFact`: resolveUserLocationFact keys on it, and a
      // residence fact that loses it stops anchoring every future topic run.
      questionnaire,
      ...(replaces ? {
        replaces
      } : {}),
      ...(topicSkillId ? {
        topicSkillId
      } : {}),
      ...(endsAt ? {
        endsAt
      } : {}),
      ...(firstDay ? {
        firstDay
      } : {})
    });
  }
  return {
    groups,
    rejected
  };
}