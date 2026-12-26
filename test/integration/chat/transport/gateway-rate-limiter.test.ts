// gateway-rate-limiter.test.ts — tests for lib/llm/gateway-rate-limiter.ts, on a clock only the test moves.

import {
  acquire,
  pauseFor,
  tryTakeImmediate,
  _resetForTests,
  GATEWAY_BURST,
  GATEWAY_REFILL_MS,
  RESULTS_REFILL_MS,
  INTERACTIVE_MAX_PAUSE_MS,
  INTERACTIVE_RESERVE,
  interactiveWaitMs,
  msUntilNextGrant,
  type GatewayLane,
  type GatewayRoute,
} from '@/lib/llm/gateway-rate-limiter';

const NOW = 1_700_000_000_000;
/** What the module promises per route; the gateway allows 90. */
const PER_MINUTE = 60;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  _resetForTests();
});

afterEach(() => {
  jest.useRealTimers();
});

const pass = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms);

/** Queue `n` callers; the returned array fills with the ms after NOW each was granted at. */
function queue(route: GatewayRoute, lane: GatewayLane, n = 1): number[] {
  const at: number[] = [];
  for (let i = 0; i < n; i++) void acquire(route, lane).then(() => at.push(Date.now() - NOW));
  return at;
}

/** Take everything background may have on `route` right now. */
function drainBackground(route: GatewayRoute): number {
  let n = 0;
  while (tryTakeImmediate(route)) n += 1;
  return n;
}

const mostInAMinute = (times: number[]): number =>
  Math.max(...times.map((s) => times.filter((t) => t >= s && t < s + 60_000).length));

describe('one allowance per route', () => {
  it('lets a burst go at once, then one more per refill, in arrival order', async () => {
    const order: number[] = [];
    const at: number[] = [];
    for (let i = 0; i < GATEWAY_BURST + 2; i++) {
      void acquire('submit').then(() => {
        order.push(i);
        at.push(Date.now() - NOW);
      });
    }

    await pass(0);
    expect(at).toEqual(Array(GATEWAY_BURST).fill(0));
    await pass(GATEWAY_REFILL_MS - 1);
    expect(at).toHaveLength(GATEWAY_BURST);
    await pass(1);
    expect(at.at(-1)).toBe(GATEWAY_REFILL_MS);
    await pass(GATEWAY_REFILL_MS);
    expect(at.at(-1)).toBe(2 * GATEWAY_REFILL_MS);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('never grants synchronously inside acquire', () => {
    const at = queue('submit', 'background');
    expect(at).toEqual([]);
    expect(jest.getTimerCount()).toBe(1);
  });

  it('a used-up route leaves the others alone', async () => {
    drainBackground('submit');
    expect(tryTakeImmediate('submit')).toBe(false);
    for (const route of ['results', 'chat', 'batch', 'turns', 'attestation', 'web-search', 'routing'] as const) {
      expect(tryTakeImmediate(route)).toBe(true);
    }
  });

  it('an idle minute saves up one burst, not a minute of requests', async () => {
    drainBackground('results');
    await pass(10 * 60_000);
    expect(drainBackground('results')).toBe(GATEWAY_BURST);
  });

  it('no mix of callers passes 60 in any rolling minute', async () => {
    // Repeatable pseudo-random load, far over the allowance: bursts, idle gaps, both lanes, both entry points.
    let seed = 7;
    const rand = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const granted: Record<string, number[]> = { chat: [], submit: [] };
    for (let s = 0; s < 600; s++) {
      for (const route of ['chat', 'submit'] as const) {
        const busy = Math.floor(s / 60) % 3 !== 2;
        for (let i = busy ? Math.floor(rand() * 5) : 0; i > 0; i--) {
          const lane = rand() < 0.4 ? 'interactive' : 'background';
          if (rand() < 0.5) void acquire(route, lane).then(() => granted[route].push(Date.now()));
          else if (tryTakeImmediate(route, lane)) granted[route].push(Date.now());
        }
      }
      await pass(1_000);
    }
    for (const times of Object.values(granted)) {
      expect(times.length).toBeGreaterThan(300);
      expect(mostInAMinute(times)).toBeLessThanOrEqual(PER_MINUTE);
    }
  });

  it('polls of two devices on one account fit the 90 a minute the gateway allows, however many are due', async () => {
    const at = queue('results', 'background', 200);
    await pass(5 * 60_000);
    expect(2 * mostInAMinute(at)).toBeLessThan(90);
  });

  it('a long queue never stalls: after the burst, one grant every refill to the end', async () => {
    const at = queue('submit', 'background', 200);
    await pass(200 * GATEWAY_REFILL_MS);
    expect(at).toHaveLength(200);
    expect(at.slice(GATEWAY_BURST - 1).every((t, i) => t === i * GATEWAY_REFILL_MS)).toBe(true);
  });
});

describe('lanes', () => {
  it('a chat turn right after a background burst goes at once', async () => {
    const background = queue('chat', 'background', 30);
    await pass(0);
    expect(background).toHaveLength(GATEWAY_BURST - INTERACTIVE_RESERVE);

    // The three model calls of a usual turn, whatever the reserve is set to.
    const turn = queue('chat', 'interactive', 3);
    await pass(0);
    expect(turn).toHaveLength(3);
  });

  it('a queued interactive caller goes ahead of queued background ones, and waits one refill at most', async () => {
    queue('chat', 'interactive', GATEWAY_BURST);
    const background = queue('chat', 'background', 5);
    await pass(100);
    const turn = queue('chat', 'interactive');
    await pass(GATEWAY_REFILL_MS);
    expect(turn).toEqual([GATEWAY_REFILL_MS]);
    expect(background).toEqual([]);
  });

  it('background uses the whole burst on a route no person waits on', () => {
    expect(drainBackground('submit')).toBe(GATEWAY_BURST);
    expect(drainBackground('results')).toBe(GATEWAY_BURST);
    expect(drainBackground('chat')).toBe(GATEWAY_BURST - INTERACTIVE_RESERVE);
  });
});

describe('pauseFor', () => {
  it('holds background in full on every route and the interactive lane for 2 s at most', async () => {
    pauseFor(60_000);
    const chat = queue('chat', 'interactive');
    const polls = queue('results', 'background');
    const submits = queue('submit', 'background');

    await pass(INTERACTIVE_MAX_PAUSE_MS);
    expect(chat).toEqual([INTERACTIVE_MAX_PAUSE_MS]);
    await pass(60_000 - INTERACTIVE_MAX_PAUSE_MS - 1);
    expect([polls, submits]).toEqual([[], []]);
    await pass(1);
    expect([polls, submits]).toEqual([[60_000], [60_000]]);
  });

  it('honours a pause shorter than the interactive cap in full', async () => {
    pauseFor(500);
    const chat = queue('chat', 'interactive');
    await pass(1_000);
    expect(chat).toEqual([500]);
  });

  it('moves callers that were already queued', async () => {
    drainBackground('results');
    const polls = queue('results', 'background');
    await pass(100);
    pauseFor(10_000);
    await pass(20_000);
    expect(polls).toEqual([10_100]);
  });

  it('takes the longest of repeated pauses, never the sum', async () => {
    pauseFor(5_000);
    pauseFor(3_000);
    expect(msUntilNextGrant('submit')).toBe(5_000);
    pauseFor(8_000);
    expect(msUntilNextGrant('submit')).toBe(8_000);
    await pass(8_000);
    expect(tryTakeImmediate('submit')).toBe(true);
  });
});

describe('abort', () => {
  it('an abandoned caller rejects with AbortError, burns no grant and holds nobody up', async () => {
    queue('chat', 'interactive', GATEWAY_BURST);
    await pass(0);

    const controller = new AbortController();
    const rejected = jest.fn();
    acquire('chat', 'interactive', controller.signal).catch((err: Error) => rejected(err.name));
    const next = queue('chat', 'interactive');

    controller.abort();
    await pass(GATEWAY_REFILL_MS);
    expect(rejected).toHaveBeenCalledWith('AbortError');
    expect(next).toEqual([GATEWAY_REFILL_MS]);
  });

  it('rejects at once when the signal is already aborted', async () => {
    await expect(acquire('chat', 'interactive', AbortSignal.abort())).rejects.toThrow();
  });
});

describe('a clock that jumps', () => {
  it('set back an hour: waits one refill, not an hour', async () => {
    drainBackground('results');
    jest.setSystemTime(NOW - 3_600_000);
    expect(msUntilNextGrant('results')).toBeLessThanOrEqual(RESULTS_REFILL_MS);
    await pass(RESULTS_REFILL_MS);
    expect(tryTakeImmediate('results')).toBe(true);
  });

  it('set back an hour under a pause: the pause lasts its own length', async () => {
    pauseFor(30_000);
    jest.setSystemTime(NOW - 3_600_000);
    expect(msUntilNextGrant('submit')).toBe(30_000);
    expect(interactiveWaitMs('chat')).toBe(INTERACTIVE_MAX_PAUSE_MS);
  });

  it('an app suspended with callers queued wakes to one burst, then the refill', async () => {
    const at = queue('submit', 'background', 40);
    await pass(0);
    jest.setSystemTime(NOW + 3_600_000);
    await pass(GATEWAY_REFILL_MS);
    expect(at).toHaveLength(2 * GATEWAY_BURST);
    await pass(GATEWAY_REFILL_MS);
    expect(at).toHaveLength(2 * GATEWAY_BURST + 1);
  });

  it('a timer that fires early re-checks and re-arms instead of granting early', async () => {
    drainBackground('submit');
    const at = queue('submit', 'background');
    const realNow = Date.now.bind(Date);
    const early = jest.spyOn(Date, 'now').mockImplementationOnce(() => realNow() - 1);
    try {
      await pass(GATEWAY_REFILL_MS);
      expect(at).toEqual([]);
      await pass(1);
      expect(at).toEqual([GATEWAY_REFILL_MS + 1]);
    } finally {
      early.mockRestore();
    }
  });
});

describe('peeks', () => {
  it('msUntilNextGrant reads the background lane and takes nothing', () => {
    expect(msUntilNextGrant('chat')).toBe(0);
    expect(drainBackground('chat')).toBe(GATEWAY_BURST - INTERACTIVE_RESERVE);
    expect(msUntilNextGrant('chat')).toBe(GATEWAY_REFILL_MS);
  });

  it('interactiveWaitMs counts the interactive callers queued ahead, not background ones, and caps a pause', async () => {
    expect(interactiveWaitMs('chat')).toBe(0);
    queue('chat', 'interactive', GATEWAY_BURST - 1);
    expect(interactiveWaitMs('chat')).toBe(0);
    queue('chat', 'interactive', 2);
    queue('chat', 'background', 5);
    expect(interactiveWaitMs('chat')).toBe(2 * GATEWAY_REFILL_MS);
    _resetForTests();
    pauseFor(60_000);
    expect(interactiveWaitMs('chat')).toBe(INTERACTIVE_MAX_PAUSE_MS);
  });

  it('_resetForTests clears the pause and the armed timers', () => {
    queue('chat', 'background');
    queue('submit', 'background');
    pauseFor(50_000);
    expect(jest.getTimerCount()).toBe(2);
    _resetForTests();
    expect(jest.getTimerCount()).toBe(0);
    expect(tryTakeImmediate('chat')).toBe(true);
  });
});
