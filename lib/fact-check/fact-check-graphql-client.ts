/**
 * GraphQL access for the article fact check — the SERVER (async) path.
 *
 * ONE operation, matching the SDL this file was built against verbatim:
 *
 *   factCheck(articleId: ID!): FactCheck
 *
 * Unlike the earlier design (a `requestFactCheck` mutation plus a read-only
 * `factCheck` query), this single query is documented to do all three things
 * a caller might need in one round trip:
 *   - a TERMINAL cached row (this article, or one another user already
 *     checked — the server's cache is cross-user) comes back immediately;
 *   - NO row yet ⇒ the server inserts a `pending` row and enqueues the job,
 *     and this call returns a not-yet-confirmed result;
 *   - a row already IN FLIGHT ⇒ same not-yet-confirmed result, no new job.
 *
 * `no-cache`, matching every other live query in this app: the point of
 * calling this more than once is to find out whether the answer changed,
 * which is exactly what an Apollo cache hit would hide.
 *
 * ⚠️ BECAUSE THE FIRST CALL FOR AN ARTICLE STARTS A BILLABLE SERVER JOB,
 * `fetchFactCheck` / `requestFactCheck` must only be reached from an EXPLICIT
 * user action — the fact-check tick, and the chat's "The Article" async pill.
 * They must never be called merely because an article screen mounted. See
 * `use-fact-check.ts`'s own guard: it only polls the server once a LOCAL,
 * non-terminal row already exists, i.e. once something has already asked.
 *
 * A CHECK IS VISIBLE ONLY IF THIS DEVICE ASKED FOR IT (owner decision).
 * Nothing here lands a check another reader asked for, and every re-read goes
 * through the asked list (`fact-check-settled.ts`). Rows already stored on a
 * phone before that decision are left exactly as they are.
 */

import { gql } from '@apollo/client';
import { platform } from '../platform';
import client from '../platform/apollo-client';
import logger from '../logger';
import {
    getFactCheckForClaim,
    upsertFactCheck,
} from '../database/services/fact-check-record-service';
import {
    keepArticleForFactCheck,
    type FactCheckKeepInput,
} from '../database/services/saved-article-suggestion-service';
import { FACT_CHECK_FIELDS, FACT_CHECK_FIELDS_LEGACY, FACT_CHECK_FIELDS_SOURCED } from './fact-check-fields';
import { isTerminalStatus, pollDelayMs } from './fact-check-state';
import type { FactCheckRow } from './fact-check-types';
import {
    forgetFactCheckAsked,
    listAskedFactChecks,
    noteFactCheckStored,
    recordFactCheckAsked,
    type AskedFactCheck,
} from './fact-check-settled';

const GET_FACT_CHECK_SOURCED = gql`
  query GetFactCheckSourced($articleId: ID!) {
    factCheck(articleId: $articleId) {
      ${FACT_CHECK_FIELDS_SOURCED}
    }
  }
`;

const GET_FACT_CHECK = gql`
  query GetFactCheck($articleId: ID!) {
    factCheck(articleId: $articleId) {
      ${FACT_CHECK_FIELDS}
    }
  }
`;

const GET_FACT_CHECK_LEGACY = gql`
  query GetFactCheckLegacy($articleId: ID!) {
    factCheck(articleId: $articleId) {
      ${FACT_CHECK_FIELDS_LEGACY}
    }
  }
`;

/** "Fact check again". The server re-runs a complete/failed row older than a
 *  day and answers it `pending`; sooner, it answers the row unchanged with a
 *  future `recheckAvailableAt`. */
const REQUEST_FACT_CHECK_AGAIN_SOURCED = gql`
  mutation RequestFactCheckAgainSourced($articleId: ID!) {
    requestFactCheck(articleId: $articleId, recheck: true) {
      ${FACT_CHECK_FIELDS_SOURCED}
    }
  }
`;

/** "Fact check again" with the article URL the stored check was served with:
 *  the server keeps a check only until the phone has it, and the article
 *  itself only 48h, so the URL is how it finds the article. Null means checked
 *  within the last 24h; the stored answer stays. */
const RECHECK_FACT_CHECK_SOURCED = gql`
  mutation RecheckFactCheckSourced($articleId: ID!, $articleUrl: String!, $articleTitle: String) {
    recheckFactCheck(articleId: $articleId, articleUrl: $articleUrl, articleTitle: $articleTitle) {
      ${FACT_CHECK_FIELDS_SOURCED}
    }
  }
`;

const REQUEST_FACT_CHECK_AGAIN = gql`
  mutation RequestFactCheckAgain($articleId: ID!) {
    requestFactCheck(articleId: $articleId, recheck: true) {
      ${FACT_CHECK_FIELDS}
    }
  }
`;

/** GraphQL error codes on a rejection (Apollo 4 `errors`, Apollo 3 `graphQLErrors`). */
function graphQLErrorCodes(err: unknown): string[] {
    if (!err || typeof err !== 'object') return [];
    const list = (err as { errors?: unknown }).errors ?? (err as { graphQLErrors?: unknown }).graphQLErrors;
    if (!Array.isArray(list)) return [];
    return list
        .map((e) => (e as { extensions?: { code?: unknown } })?.extensions?.code)
        .filter((c): c is string => typeof c === 'string');
}

const isValidationFailure = (err: unknown) => graphQLErrorCodes(err).includes('GRAPHQL_VALIDATION_FAILED');
/** The server no longer holds the article (pruned or removed). An answer, not a failure: re-asking
 *  can never succeed, so the ask is dropped and nothing reaches Sentry (MERA-APP-11). */
const isArticleGone = (err: unknown) => graphQLErrorCodes(err).includes('NOT_FOUND');

/** While the reader has Mera AI off no check starts and none is repeated. Reading one that already
 *  runs (`cachedFactCheck`) goes on. Having no plan is not this: fact checks need none. */
const switchedOff = (): boolean => platform('lib/fact-check/fact-check-graphql-client').meraAiSwitchedOff?.() === true;

/** Set once a server rejects `recheckAvailableAt` (deployed before it): the
 *  session then reads with the legacy documents and offers no recheck call. */
let recheckUnsupported = false;
/** Set once a server rejects claim `sources` (deployed before it): the
 *  session then uses today's documents. */
let claimSourcesUnsupported = false;
/** Set once a server rejects `recheckFactCheck` (deployed before it): the
 *  session then rechecks with `requestFactCheck(recheck: true)`. */
let recheckByUrlUnsupported = false;

/** Test seam: forget what an earlier test learned about the server. */
export function resetFactCheckSchemaForTest(): void {
    recheckUnsupported = false;
    claimSourcesUnsupported = false;
    recheckByUrlUnsupported = false;
}

interface FactCheckDocuments {
    readonly sourced: ReturnType<typeof gql>;
    readonly current: ReturnType<typeof gql>;
    readonly legacy: ReturnType<typeof gql>;
}

/** One fact-check read: the sourced document first, then today's, then the
 *  legacy one, each step down after a validation failure and for the rest of
 *  the session. Throws otherwise. */
async function readFactCheck<K extends 'factCheck' | 'cachedFactCheck'>(
    key: K,
    docs: FactCheckDocuments,
    articleId: string,
): Promise<FactCheckRow | null> {
    const tiers: { query: ReturnType<typeof gql>; skip: () => boolean; latch: () => void }[] = [
        { query: docs.sourced, skip: () => claimSourcesUnsupported || recheckUnsupported, latch: () => { claimSourcesUnsupported = true; } },
        { query: docs.current, skip: () => recheckUnsupported, latch: () => { recheckUnsupported = true; } },
    ];
    for (const tier of tiers) {
        if (tier.skip()) continue;
        try {
            // eslint-disable-next-line no-await-in-loop -- each tier only after the one before failed
            const { data } = await client.query<Record<K, FactCheckRow | null>>({
                query: tier.query,
                variables: { articleId },
                fetchPolicy: 'no-cache',
                context: { expectedErrorCodes: ['GRAPHQL_VALIDATION_FAILED', 'NOT_FOUND'] },
            });
            return data?.[key] ?? null;
        } catch (err) {
            if (!isValidationFailure(err)) throw err;
            tier.latch();
        }
    }
    const { data } = await client.query<Record<K, FactCheckRow | null>>({
        query: docs.legacy,
        variables: { articleId },
        fetchPolicy: 'no-cache',
        context: { expectedErrorCodes: ['NOT_FOUND'] },
    });
    return data?.[key] ?? null;
}

/**
 * Retain the checked article like a saved one, so the check stays openable
 * after the 48h feed prune (`keepArticleForFactCheck` is the single retention
 * write; it swallows its own failures). The screens pass a full article or
 * suggestion snapshot through `keep`; every other caller (the chat pill, the
 * reconcile sweep, the poll loop) degrades to what the server row itself
 * carries — title, url, publication — which `keepArticleForFactCheck` will
 * never let overwrite a richer snapshot already captured.
 */
async function keepCheckedArticle(
    articleId: string,
    keep: FactCheckKeepInput | undefined,
    row: FactCheckRow | null,
    articleTitle?: string | null,
): Promise<void> {
    try {
        await keepArticleForFactCheck(
            keep ?? {
                articleId,
                title: row?.articleTitle ?? articleTitle ?? null,
                articleUrl: row?.articleUrl ?? null,
                publicationName: row?.publicationName ?? null,
            },
        );
    } catch {
        // `keepArticleForFactCheck` swallows and logs its own failures; this
        // catch only defends the contract — a failed keep must never turn a
        // successful ask into a degraded outcome.
    }
}

/**
 * THE ONE STORE for a server check, and so the one place a check that has just
 * settled is noticed. Reads the local row's status first, writes, then hands
 * both to `noteFactCheckStored`, which notifies only for a check this device
 * asked for that went from waiting to settled. The ask, the panel poll and
 * the asked re-read all come through here, so the same change seen by two of them
 * still notifies once (the ask is consumed by the first).
 */
async function storeServerFactCheck(
    articleId: string,
    row: FactCheckRow,
    articleTitle?: string | null,
): Promise<void> {
    const previous = await getFactCheckForClaim(articleId);
    await upsertFactCheck({
        articleId,
        factCheckId: String(row._id ?? ''),
        articleTitle: row.articleTitle ?? articleTitle ?? null,
        status: row.status,
        verdict: row.verdict ?? null,
        payload: row,
    });
    await noteFactCheckStored(articleId, previous?.status ?? null, row);
}

/** One read of `factCheck(articleId)`. `terminal` is derived from `row.status`
 *  via `isTerminalStatus` — the same predicate the render layer uses — so a
 *  caller never has to duplicate that judgement. `row` is null both when the
 *  server has nothing yet (a brand-new `pending` insert may not even echo back
 *  a full row, depending on the resolver) and on a request that failed; the
 *  request failure meaning is only ever visible above this function as a
 *  thrown error, this type only describes a SUCCESSFUL response. */
export interface FactCheckQueryOutcome {
    readonly terminal: boolean;
    readonly row: FactCheckRow | null;
}

/**
 * Raw network call. Throws on transport/GraphQL failure — callers decide how
 * to degrade (the poll loop below treats a throw as "still not confirmed",
 * matching a `queued` response rather than surfacing a network blip as if the
 * check had failed).
 */
export async function fetchFactCheck(articleId: string): Promise<FactCheckQueryOutcome> {
    const row = await readFactCheck('factCheck', {
        sourced: GET_FACT_CHECK_SOURCED, current: GET_FACT_CHECK, legacy: GET_FACT_CHECK_LEGACY,
    }, articleId);
    return { terminal: !!row && isTerminalStatus(row.status), row };
}

/**
 * `fetchFactCheck` PLUS the write into the on-device `fact_checks`
 * table (v52, `claimKey` omitted — the table's "legacy whole-article" slot,
 * which is exactly what a server (whole-article) check is). This is the ONE
 * function that should ever be used to ASK the server for a check, whether
 * that ask is the first one (kicking the job off) or a later poll:
 *
 *   - the chat's async pill (Q1's tool handler) calls this once to lodge the
 *     request and get back an immediate answer if one is already cached;
 *   - `useFactCheck`'s poll loop calls this repeatedly (bounded — see
 *     `pollDelayMs`/`POLL_CEILING_MS`) to advance a `pending` row to a
 *     terminal one.
 *
 * Idempotent from the caller's point of view either way: a terminal row comes
 * back unchanged on every later call, and a non-terminal one just keeps
 * reporting "not yet".
 *
 * Never throws — a network/GraphQL failure degrades to "not yet confirmed"
 * (nothing written, `terminal: false`) rather than propagating, because every
 * caller's honest response to a failed poll attempt is "try again later", not
 * a crash.
 */
export async function requestFactCheck(
    articleId: string,
    articleTitle?: string | null,
    keep?: FactCheckKeepInput,
    /** True only from a user's own tap (the tick, the chat pill). The panel
     *  poll passes nothing, so a poll can never make a check "asked". */
    explicit = false,
): Promise<FactCheckQueryOutcome> {
    if (switchedOff()) return { terminal: false, row: null };
    try {
        // THE ASK is recorded before the network call, so an answer that lands
        // while this is in flight is not missed: the first call for an article
        // with no local row, or an explicit tap on one whose local row has not
        // settled (an older row nobody on this device asked for). A tap on a
        // settled row records nothing: there is nothing left to wait for.
        const local = await getFactCheckForClaim(articleId);
        if (local === null || (explicit && !isTerminalStatus(local.status))) {
            await recordFactCheckAsked({
                articleId,
                suggestionId: keep && 'suggestion' in keep ? keep.suggestion._id : null,
                title: articleTitle ?? null,
            }, Date.now(), explicit);
            ensureAskedFactCheckPoller();
        }
        const outcome = await fetchFactCheck(articleId);
        if (outcome.row) {
            await storeServerFactCheck(articleId, outcome.row, articleTitle);
        } else {
            // Defensive: the SDL documents an insert-and-enqueue on first ask,
            // but a resolver could legitimately answer "lodged" without
            // echoing a full row back on the very first round trip. Record
            // SOMETHING non-terminal locally so the reader sees "processing"
            // rather than "absent" — a request that has no local trace at all
            // is indistinguishable from one that was never made.
            await upsertFactCheck({
                articleId,
                factCheckId: '',
                articleTitle: articleTitle ?? null,
                status: 'pending',
                payload: null,
            });
        }
        await keepCheckedArticle(articleId, keep, outcome.row, articleTitle);
        return outcome;
    } catch (err) {
        if (isArticleGone(err)) {
            await forgetFactCheckAsked(articleId);
            return { terminal: true, row: null };
        }
        logger.captureException(err, {
            tags: { service: 'fact-check-graphql-client', method: 'requestFactCheck' },
        });
        return { terminal: false, row: null };
    }
}

const GET_CACHED_FACT_CHECK_SOURCED = gql`
  query GetCachedFactCheckSourced($articleId: ID!) {
    cachedFactCheck(articleId: $articleId) {
      ${FACT_CHECK_FIELDS_SOURCED}
    }
  }
`;

const GET_CACHED_FACT_CHECK = gql`
  query GetCachedFactCheck($articleId: ID!) {
    cachedFactCheck(articleId: $articleId) {
      ${FACT_CHECK_FIELDS}
    }
  }
`;

const GET_CACHED_FACT_CHECK_LEGACY = gql`
  query GetCachedFactCheckLegacy($articleId: ID!) {
    cachedFactCheck(articleId: $articleId) {
      ${FACT_CHECK_FIELDS_LEGACY}
    }
  }
`;

/**
 * "Fact check again" on the article panel, the reader's own tap. Records the
 * ask first (so the panel polls and the reader is told when it settles), then
 * stores whatever the server answers through the one store. A pending answer
 * still carries the PREVIOUS verdict fields: every renderer keys on status.
 *
 * Never throws. `gone`: the server no longer holds the article, so it can never
 * be checked again (the panel says so). `not-asked`: a server without the option
 * (validation failure) or a failed request.
 */
export async function requestFactCheckAgain(
    articleId: string,
    articleTitle?: string | null,
): Promise<'asked' | 'gone' | 'not-asked'> {
    if (recheckUnsupported || switchedOff()) return 'not-asked';
    try {
        await recordFactCheckAsked({ articleId, suggestionId: null, title: articleTitle ?? null }, Date.now(), true);
        const byUrl = await recheckByUrl(articleId, articleTitle);
        if (byUrl !== undefined) {
            if (byUrl === null) {
                // Checked recently: nothing started, so nothing to wait for.
                await forgetFactCheckAsked(articleId);
                return 'not-asked';
            }
            await storeServerFactCheck(articleId, byUrl, articleTitle);
            if (!isTerminalStatus(byUrl.status)) ensureAskedFactCheckPoller();
            return 'asked';
        }
        const send = (mutation: ReturnType<typeof gql>) => client.mutate<{ requestFactCheck: FactCheckRow | null }>({
            mutation,
            variables: { articleId },
            context: { expectedErrorCodes: ['GRAPHQL_VALIDATION_FAILED', 'NOT_FOUND'] },
        });
        let answer: Awaited<ReturnType<typeof send>> | null = null;
        if (!claimSourcesUnsupported) {
            try {
                answer = await send(REQUEST_FACT_CHECK_AGAIN_SOURCED);
            } catch (err) {
                if (!isValidationFailure(err)) throw err;
                claimSourcesUnsupported = true;
            }
        }
        answer ??= await send(REQUEST_FACT_CHECK_AGAIN);
        const row = answer.data?.requestFactCheck ?? null;
        if (row) await storeServerFactCheck(articleId, row, articleTitle);
        if (row && !isTerminalStatus(row.status)) ensureAskedFactCheckPoller();
        return row ? 'asked' : 'not-asked';
    } catch (err) {
        if (isArticleGone(err)) {
            await forgetFactCheckAsked(articleId);
            return 'gone';
        }
        if (isValidationFailure(err)) {
            recheckUnsupported = true;
        } else {
            logger.captureException(err, {
                tags: { service: 'fact-check-graphql-client', method: 'requestFactCheckAgain' },
            });
        }
        return 'not-asked';
    }
}

/** `recheckFactCheck` with the stored check's URL. Undefined when it was not
 *  sent (no stored URL, or a server without it, which latches the session);
 *  otherwise the server's answer. Throws like the other sends. */
async function recheckByUrl(
    articleId: string,
    articleTitle?: string | null,
): Promise<FactCheckRow | null | undefined> {
    if (recheckByUrlUnsupported || claimSourcesUnsupported) return undefined;
    const stored = await getFactCheckForClaim(articleId);
    const articleUrl = (stored?.payload as FactCheckRow | null)?.articleUrl;
    if (!articleUrl) return undefined;
    try {
        const { data } = await client.mutate<{ recheckFactCheck: FactCheckRow | null }>({
            mutation: RECHECK_FACT_CHECK_SOURCED,
            variables: { articleId, articleUrl, articleTitle: articleTitle ?? stored?.articleTitle ?? null },
            context: { expectedErrorCodes: ['GRAPHQL_VALIDATION_FAILED', 'NOT_FOUND'] },
        });
        return data?.recheckFactCheck ?? null;
    } catch (err) {
        if (!isValidationFailure(err)) throw err;
        recheckByUrlUnsupported = true;
        return undefined;
    }
}

/** One read-only re-read through `cachedFactCheck`, stored through the one
 *  store. Never throws; returns the settled-or-not state it saw, `missing`
 *  when the server has no row, or null when the read failed. */
async function rereadFactCheck(
    articleId: string,
    articleTitle?: string | null,
): Promise<{ terminal: boolean } | 'missing' | null> {
    try {
        const row = await readFactCheck('cachedFactCheck', {
            sourced: GET_CACHED_FACT_CHECK_SOURCED, current: GET_CACHED_FACT_CHECK, legacy: GET_CACHED_FACT_CHECK_LEGACY,
        }, articleId);
        if (!row) return 'missing';
        await storeServerFactCheck(articleId, row, articleTitle);
        return { terminal: isTerminalStatus(row.status) };
    } catch (err) {
        if (isArticleGone(err)) {
            await forgetFactCheckAsked(articleId);
            return { terminal: true };
        }
        logger.captureException(err, {
            tags: { service: 'fact-check-graphql-client', method: 'rereadFactCheck' },
        });
        return null;
    }
}

/** Bound on one re-read pass, carried over from `RECONCILE_CAP`. */
const ASKED_REREAD_CAP = 20;

/**
 * Re-reads the checks THIS DEVICE asked for that have not settled, and lets the
 * one store notify for any that have. The foreground task (the data layer's
 * `fact-check-reconcile`) calls it on every return to the app, which, since a
 * return reloads JS, is also how the work survives a reload. The asked list is
 * the filter: a row this device did not ask for (one stored before the
 * community lookup was removed) is never re-read, here or anywhere.
 *
 * Read-only (`cachedFactCheck`), bounded, never throws. Returns how many asks
 * are still waiting.
 */
export async function reconcileAskedFactChecks(): Promise<number> {
    let waiting = 0;
    try {
        const asked = await listAskedFactChecks();
        for (const ask of asked.slice(0, ASKED_REREAD_CAP)) {
            // eslint-disable-next-line no-await-in-loop -- bounded, and each
            // store must land before the next read decides anything.
            const seen = await rereadFactCheck(ask.articleId, ask.title);
            if (seen === 'missing') {
                // eslint-disable-next-line no-await-in-loop -- as above
                if (await reaskMissingFactCheck(ask)) waiting++;
            } else if (!seen || !seen.terminal) waiting++;
        }
    } catch (err) {
        logger.captureException(err, {
            tags: { service: 'fact-check-graphql-client', method: 'reconcileAskedFactChecks' },
        });
    }
    return waiting;
}

/**
 * The server holds no row for a check this phone asked for and has not seen settle: another phone
 * read it first and the server deleted it after delivery. Asks once more through the billed
 * `factCheck` (within the server's daily cap); a second miss, or a miss on that ask, forgets the ask
 * so it is not re-read on every return. Returns whether it is still waiting. Never throws.
 */
async function reaskMissingFactCheck(ask: AskedFactCheck): Promise<boolean> {
    try {
        const local = await getFactCheckForClaim(ask.articleId);
        // No local row (nothing to settle) or already settled: as before, nothing to ask.
        if (!local) return true;
        if (isTerminalStatus(local.status)) return false;
        if (ask.reasked) {
            await forgetFactCheckAsked(ask.articleId);
            return false;
        }
        if (switchedOff()) return true;
        await recordFactCheckAsked(
            { articleId: ask.articleId, suggestionId: ask.suggestionId, title: ask.title, reasked: true },
            ask.askedAt,
        );
        const outcome = await fetchFactCheck(ask.articleId);
        if (!outcome.row) {
            await forgetFactCheckAsked(ask.articleId);
            return false;
        }
        await storeServerFactCheck(ask.articleId, outcome.row, ask.title);
        return !outcome.terminal;
    } catch (err) {
        if (isArticleGone(err)) {
            await forgetFactCheckAsked(ask.articleId);
            return false;
        }
        logger.captureException(err, {
            tags: { service: 'fact-check-graphql-client', method: 'reaskMissingFactCheck' },
        });
        return true;
    }
}

/** How long the in-session poller re-reads, on `pollDelayMs`'s cadence; past
 *  the ceiling the foreground task takes over. */
export const ASKED_POLL_CEILING_MS = 10 * 60_000;

let pollerTimer: ReturnType<typeof setTimeout> | null = null;
let pollerRunning = false;

/**
 * Keeps re-reading asked checks while this JS context lives, so a result that
 * lands after the reader left the article still reaches them in-session. One
 * poller at a time; it stops once nothing is waiting or the ceiling passes.
 * iOS suspends timers in the background and every return reloads JS, so the
 * foreground task is what covers a result that settled while the app was away.
 */
export function ensureAskedFactCheckPoller(now: () => number = Date.now): void {
    if (pollerRunning) return;
    pollerRunning = true;
    const startedAt = now();
    const schedule = () => {
        pollerTimer = setTimeout(() => { void tick(); }, pollDelayMs(now() - startedAt));
    };
    const tick = async () => {
        pollerTimer = null;
        if (!pollerRunning) return;
        const waiting = await reconcileAskedFactChecks();
        if (pollerRunning && waiting > 0 && now() - startedAt < ASKED_POLL_CEILING_MS) {
            schedule();
        } else {
            pollerRunning = false;
        }
    };
    schedule();
}

/** Test seam: stop a poller an earlier test left running. */
export function stopAskedFactCheckPollerForTest(): void {
    pollerRunning = false;
    if (pollerTimer !== null) clearTimeout(pollerTimer);
    pollerTimer = null;
}
