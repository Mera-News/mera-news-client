"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.FACT_CHECK_FIELDS_SOURCED = exports.FACT_CHECK_FIELDS_LEGACY = exports.FACT_CHECK_FIELDS = void 0;
/**
 * The GraphQL field lists every fact-check selection uses, and nothing else.
 * `FACT_CHECK_FIELDS_LEGACY` is the same list without `recheckAvailableAt`, for
 * a server that predates it (one document with an unknown field fails whole);
 * the client falls back to it once on GRAPHQL_VALIDATION_FAILED.
 * `FACT_CHECK_FIELDS_SOURCED` adds each claim's `sources`, and is tried before
 * the other two. Three literals on purpose:
 * `check:schema` resolves a plain constant, never a composed one.
 *
 * A LEAF MODULE ON PURPOSE — no imports at all. Both selections in
 * `fact-check-graphql-client.ts` (`factCheck`, the ask, and `cachedFactCheck`,
 * the asked re-read) render through one panel, so they share one field list.
 * `articleById` no longer selects a check: a check is shown only to the device
 * that asked for it.
 *
 * `checkedByStatus` is the field that must never be dropped silently — an empty
 * `checkedBy` means "nobody has published" or "we could not look", and those
 * two must never render the same. See `fact-check-types.ts`.
 */
const FACT_CHECK_FIELDS_LEGACY = exports.FACT_CHECK_FIELDS_LEGACY = `
    _id
    status
    verdict
    summary
    checkedBy {
      organisation
      url
      verdict
      summary
    }
    checkedByStatus
    citations {
      title
      uri
      snippet
    }
    claims {
      claim
      assessment
      note
    }
    completedAt
    createdAt
    articleTitle
    articleUrl
    publicationName
    model
    attempts
`;
const FACT_CHECK_FIELDS = exports.FACT_CHECK_FIELDS = `
    _id
    status
    verdict
    summary
    checkedBy {
      organisation
      url
      verdict
      summary
    }
    checkedByStatus
    citations {
      title
      uri
      snippet
    }
    claims {
      claim
      assessment
      note
    }
    completedAt
    createdAt
    articleTitle
    articleUrl
    publicationName
    model
    attempts
    recheckAvailableAt
`;
const FACT_CHECK_FIELDS_SOURCED = exports.FACT_CHECK_FIELDS_SOURCED = `
    _id
    status
    verdict
    summary
    checkedBy {
      organisation
      url
      verdict
      summary
    }
    checkedByStatus
    citations {
      title
      uri
      snippet
    }
    claims {
      claim
      assessment
      note
      sources
    }
    completedAt
    createdAt
    articleTitle
    articleUrl
    publicationName
    model
    attempts
    recheckAvailableAt
`;