// gateway-rate-limiter — module-level gate in front of EVERY inference-gateway
// HTTP call: chat, single + batch completions, async job submits, /results
// polls, web search and attestation fetches. The gateway throttles per USER
// (JWT sub) and per route handler, so the device is the unit of enforcement and
// anything that skips this gate, a retry included, spends that user's budget
// unmetered.
//
// ONE ALLOWANCE PER ROUTE. Each is a token bucket: GATEWAY_BURST requests may
// leave at once, then one more every GATEWAY_REFILL_MS. Over any 60 seconds that
// is at most 10 + 50 = 60 requests, whatever the mix; the gateway allows 90.
// Polls refill slower (RESULTS_REFILL_MS). A bucket rather than a "60 in the
// last minute" count because a count that runs out stops the route for the rest
// of the minute, while an empty bucket never makes its next caller wait longer
// than one refill.
//
// TWO LANES per route.
//   interactive — a person is waiting (chat turns, the prewarm, web search
//                 inside a chat tool, the user-initiated attestation verify tap)
//   background  — everything else (scoring submits, /results polls, batch topic
//                 generation)
// Interactive callers are granted ahead of every queued background caller, and
// background leaves INTERACTIVE_RESERVE of the bucket for them, so a turn that
// arrives right after a background burst still goes at once.
//
// `acquire()` queues (FIFO within a lane, interactive lane first) and takes an
// optional AbortSignal so an abandoned caller is spliced out instead of holding
// its position and burning a grant nobody uses. `tryTakeImmediate()` is the
// non-blocking sibling the scoring pipeline uses to decide whether it can admit
// another batch right now. `pauseFor()` lets a 429 hold every route: the edge in
// front of the gateway also counts all of them together.

/** One name per gateway throttle counter. The two exceptions share a name, which
 *  only makes them stricter: 'turns' is the GET and the DELETE of a chat turn,
 *  'attestation' the key report and the compose file. */
export type GatewayRoute =
  | 'submit'
  | 'results'
  | 'chat'
  | 'batch'
  | 'turns'
  | 'attestation'
  | 'web-search'
  | 'routing';

export type GatewayLane = 'interactive' | 'background';

/** Requests one route may send at once. */
export const GATEWAY_BURST = 10;

/** One request comes back to a route's allowance this often. GATEWAY_BURST plus a
 *  minute of these is 60, which has to stay under the gateway's THROTTLE_LIMIT. */
export const GATEWAY_REFILL_MS = 1200;

/** The same for 'results', the one route a device can keep full for minutes: 10 + 33
 *  a minute, so two devices scoring on one account stay under the limit together. */
export const RESULTS_REFILL_MS = 1800;

const refillMs = (route: GatewayRoute): number =>
  route === 'results' ? RESULTS_REFILL_MS : GATEWAY_REFILL_MS;

/** What background work leaves of a burst for a person's requests: more than a
 *  usual chat turn sends. */
export const INTERACTIVE_RESERVE = 4;

/** Routes no person waits on, where background may use the whole burst. */
const BACKGROUND_ONLY: ReadonlySet<GatewayRoute> = new Set(['submit', 'results', 'batch', 'routing']);

/** The longest a `pauseFor()` may hold the INTERACTIVE lane.
 *
 *  A 429 raised by a background batch would otherwise freeze chat for the whole
 *  Retry-After — up to 60s of a composer that looks alive, accepts nothing and
 *  offers no way out. The device still backs off; the lane a person is watching
 *  just stops obeying the long tail of it. Background honours the pause in
 *  full. */
export const INTERACTIVE_MAX_PAUSE_MS = 2000;

// Active pause (from pauseFor), in full for background; the interactive lane caps
// its share, counted from `pauseSetAt`.
let pauseSetAt = 0;
let pauseMs = 0;

interface Waiter {
  lane: GatewayLane;
  resolve: () => void;
  reject: (err: Error) => void;
  /** Detach the abort listener. Runs on grant and on abort. */
  cleanup: () => void;
}

interface RouteState {
  /** Epoch ms at which the bucket is full again: every grant moves it one refill
   *  further out. */
  fullAt: number;
  /** In arrival order. The dispatcher picks the first interactive one, or the
   *  first background one when no interactive caller is waiting. */
  waiters: Waiter[];
  timer: ReturnType<typeof setTimeout> | null;
}

const routes = new Map<GatewayRoute, RouteState>();

function stateOf(route: GatewayRoute): RouteState {
  let state = routes.get(route);
  if (!state) routes.set(route, (state = { fullAt: 0, waiters: [], timer: null }));
  return state;
}

/** Epoch ms from which `lane` may take one more request on `route`, once `ahead`
 *  others have gone first.
 *
 *  A wall clock set back leaves `fullAt` and the pause in the future, for as long
 *  as the clock moved. Neither can be further out than an empty bucket or the
 *  pause's own length, so both are pulled back to that.
 *  shortcut: a clock set FORWARD mid-run refills early, and a second burst can earn
 *  a 429, which pauses; switch when there is a monotonic clock that counts sleep. */
function eligibleAt(route: GatewayRoute, lane: GatewayLane, now: number, ahead = 0): number {
  const state = stateOf(route);
  state.fullAt = Math.min(Math.max(state.fullAt, now), now + GATEWAY_BURST * refillMs(route));
  pauseSetAt = Math.min(pauseSetAt, now);

  const interactive = lane === 'interactive';
  const usable =
    GATEWAY_BURST - (interactive || BACKGROUND_ONLY.has(route) ? 0 : INTERACTIVE_RESERVE);
  return Math.max(
    state.fullAt + (ahead + 1 - usable) * refillMs(route),
    pauseSetAt + (interactive ? Math.min(pauseMs, INTERACTIVE_MAX_PAUSE_MS) : pauseMs),
  );
}

/** Spend one request. Only after `eligibleAt` said yes at the same `now`. */
function markGranted(route: GatewayRoute): void {
  stateOf(route).fullAt += refillMs(route);
}

/** Head of the queue under the priority rule: interactive first, FIFO within
 *  a lane. */
function nextWaiter(state: RouteState): Waiter | undefined {
  return state.waiters.find((w) => w.lane === 'interactive') ?? state.waiters[0];
}

/**
 * Arm the route's timer for its next waiter; the timer grants whatever is due.
 *
 * Re-entrant by design: every enqueue, abort and pause calls it, so a newly
 * arrived interactive waiter can pre-empt a timer that was armed for a
 * background one.
 */
function schedule(route: GatewayRoute): void {
  const state = stateOf(route);
  if (state.timer !== null) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  const waiter = nextWaiter(state);
  if (!waiter) return;

  // ALWAYS through a timer, even at 0ms. Callers (and the existing specs) rely
  // on a grant never resolving synchronously inside acquire().
  const now = Date.now();
  state.timer = setTimeout(() => {
    state.timer = null;
    // Re-read the head and the clock for every grant: an interactive waiter may
    // have arrived, the pause may have moved, the app may have been suspended.
    for (let due = nextWaiter(state); due; due = nextWaiter(state)) {
      const at = Date.now();
      if (at < eligibleAt(route, due.lane, at)) break;
      state.waiters = state.waiters.filter((w) => w !== due);
      markGranted(route);
      due.cleanup();
      due.resolve();
    }
    schedule(route);
  }, Math.max(0, eligibleAt(route, waiter.lane, now) - now));
}

/**
 * Resolves once it is this caller's turn and `route` has a request free.
 *
 * `lane` defaults to 'background'. Pass an AbortSignal for any caller
 * that can give up waiting (a deadline, a cancelled chat turn, a losing hedge
 * leg): an abandoned waiter is spliced out of the queue instead of holding its
 * position ahead of background callers and consuming a grant nobody uses.
 */
export function acquire(
  route: GatewayRoute,
  lane: GatewayLane = 'background',
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortError());
  }

  const state = stateOf(route);
  return new Promise<void>((resolve, reject) => {
    const waiter: Waiter = {
      lane,
      resolve,
      reject,
      cleanup: () => {
        if (onAbort) signal?.removeEventListener('abort', onAbort);
      },
    };

    const onAbort = signal
      ? () => {
          state.waiters = state.waiters.filter((w) => w !== waiter);
          waiter.cleanup();
          reject(abortError());
          // The head may have been this waiter; re-arm for whoever is next.
          schedule(route);
        }
      : undefined;
    if (onAbort) signal?.addEventListener('abort', onAbort);

    state.waiters.push(waiter);
    schedule(route);
  });
}

/** The rejection an abandoned waiter gets. `name: 'AbortError'` so the shared
 *  `isAbortLike` classifier reads it as a cancellation, never as evidence
 *  about a model. */
function abortError(): Error {
  const err = new Error('gateway-rate-limiter: caller abandoned its wait');
  err.name = 'AbortError';
  return err;
}

/**
 * Non-blocking check: if a request is free right now for `lane`, take it and
 * return true; otherwise return false without affecting the queue or state used
 * by `acquire()`'s waiters. Used by the scoring orchestrator to decide whether
 * to admit another batch without blocking.
 */
export function tryTakeImmediate(
  route: GatewayRoute,
  lane: GatewayLane = 'background',
): boolean {
  const now = Date.now();
  if (now < eligibleAt(route, lane, now)) return false;
  markGranted(route);
  return true;
}

/**
 * Milliseconds until `route`'s next BACKGROUND grant (0 when one is available
 * right now). READ-ONLY — does not take the grant and does not touch the queue.
 * For a caller that picks or schedules work by what the gate will let through.
 */
export function msUntilNextGrant(route: GatewayRoute): number {
  const now = Date.now();
  return Math.max(0, eligibleAt(route, 'background', now) - now);
}

/**
 * How long an interactive caller acquiring RIGHT NOW would wait, in ms.
 *
 * A pure peek: it takes no slot, queues no waiter and mutates nothing. It
 * exists so the chat wait line can say "lining up your request" only when the
 * lane genuinely has to queue, instead of showing a queue phase on every send.
 *
 * Counts the interactive waiters already queued, which no eligibility read alone
 * would see. It is still a LOWER BOUND: a grant taken between this call and the
 * real `acquire` pushes it out again. Erring short is the right direction, since
 * the phase's duration comes from when the next phase arrives, never from this
 * number.
 */
export function interactiveWaitMs(route: GatewayRoute): number {
  const now = Date.now();
  const ahead = stateOf(route).waiters.filter((w) => w.lane === 'interactive').length;
  return Math.max(0, eligibleAt(route, 'interactive', now, ahead) - now);
}

/**
 * Holds every route for `ms` — used on HTTP 429 to back off. Repeated calls
 * don't stack: the pause is the max of the current value and `now + ms`.
 * Background honours it in full; the interactive lane honours at most
 * INTERACTIVE_MAX_PAUSE_MS of it.
 */
export function pauseFor(ms: number): void {
  const now = Date.now();
  if (now + ms > pauseSetAt + pauseMs) {
    pauseSetAt = now;
    pauseMs = ms;
  }
  // A pause can only push grants later, but a dispatcher may hold a timer
  // armed for the old, earlier time.
  for (const route of routes.keys()) schedule(route);
}

/** Test-only: reset all module state between tests. */
export function _resetForTests(): void {
  pauseSetAt = 0;
  pauseMs = 0;
  for (const state of routes.values()) if (state.timer !== null) clearTimeout(state.timer);
  routes.clear();
}
