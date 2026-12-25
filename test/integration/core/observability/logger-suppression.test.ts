// The suppression classes logger.captureException applies at the ONE choke point, and the
// cases that must still report. Real network store and real AppState driver; only the host's
// Sentry (an edge) is spied on.

import { LaneExhaustedError, reportLaneExhausted } from '@/lib/llm/router';
import logger, { _resetOncePerLaunchForTests, classifySuppression } from '@/lib/logger';
import {
  _resetNetworkTrackingForTests,
  checkMeraHosts,
  probeInternetReachable,
  recordServerTransportFailure,
  useNetworkStore,
} from '@/lib/stores/network-store';
import { authState, http, HttpResponse, server, setAppState, testHost } from '@/test/helpers';

let mockCaptureException: jest.SpyInstance;
let mockAddBreadcrumb: jest.SpyInstance;
let mockCaptureMessage: jest.SpyInstance;

function setConnected(value: boolean): void {
  useNetworkStore.getState().setIsConnected(value);
}

// The test env serves all three from one origin, so the path tells them apart.
const HOSTS = { graphql: '*/graphql', inference: '*/v1/routing', auth: '*/api/auth/ok' };
type Host = keyof typeof HOSTS;

/** Which hosts answer. The three Mera hosts answer with an error status: any answer is an answer. */
function network(opts: { down?: Host[]; internet?: boolean }): { probes: () => number } {
  let probes = 0;
  const neutral = () => {
    if (opts.internet === false) return HttpResponse.error();
    return new HttpResponse(null, { status: 204 });
  };
  server.use(
    http.get('*/generate_204', neutral),
    http.get('*/hotspot-detect.html', () => HttpResponse.error()),
    ...(Object.keys(HOSTS) as Host[]).map((host) =>
      http.get(HOSTS[host], () => {
        probes += 1;
        return opts.down?.includes(host) ? HttpResponse.error() : new HttpResponse(null, { status: 503 });
      })),
  );
  return { probes: () => probes };
}

/** The hosts a `mera-unreachable` event named, in order. */
const unreachableEvents = () => mockCaptureMessage.mock.calls
  .filter(([message]) => message === 'mera-unreachable')
  .map(([, options]) => options.tags.host);

beforeEach(() => {
  mockCaptureException = jest.spyOn(testHost.sentry, 'captureException').mockReturnValue('event-id');
  mockAddBreadcrumb = jest.spyOn(testHost.sentry, 'addBreadcrumb').mockImplementation(() => {});
  mockCaptureMessage = jest.spyOn(testHost.sentry, 'captureMessage').mockReturnValue('id');
  setConnected(true);
  setAppState('active');
  _resetNetworkTrackingForTests();
  _resetOncePerLaunchForTests();
  network({});
});

afterAll(() => {
  setConnected(true);
  setAppState('active');
});

describe('classifySuppression, the offline class', () => {
  // MERA-APP-77: the Explore headlines fetch, fired on a device that had already told us it
  // had no link. The Apollo error link suppressed its own capture; ArticleService's catch
  // reported the same failure above it.
  it('suppresses a whatwg-fetch network failure when the device is offline', () => {
    setConnected(false);
    const err = new TypeError('Network request failed');

    expect(classifySuppression(err)).toBe('offline');
    logger.captureException(err, { tags: { service: 'article-service' } });

    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(mockAddBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ suppressed: 'offline' }),
      }),
    );
  });

  // MERA-APP-78: the Expo push-token fetch. Not a GraphQL call, so the Apollo link's offline
  // gate could never have covered it; the wrapped message is the only thing identifying it.
  it('suppresses the wrapped Expo push-token failure when offline', () => {
    setConnected(false);
    const err = new Error(
      'Error encountered while fetching Expo token: TypeError: Network request failed.',
    );

    expect(classifySuppression(err)).toBe('offline');
  });

  // The predicate is broad on its own; the conjunction is what makes it safe.
  it('REPORTS a non-network error even while offline', () => {
    setConnected(false);
    expect(classifySuppression(new Error('Cannot read property x of undefined'))).toBeNull();
  });

  it('REPORTS an HTTP answer even while offline, whatever its text says', () => {
    setConnected(false);
    expect(classifySuppression(Object.assign(new Error('504 Gateway Timeout'), { statusCode: 504 }))).toBeNull();
  });
});

// A request that never got an answer says nothing about the app: it becomes a breadcrumb, and
// the host check decides whether Mera itself is down.
describe('classifySuppression, the transport class', () => {
  const coded = (message: string, code: string) => Object.assign(new Error(message), { code });

  it.each([
    ['React Native fetch', new TypeError('Network request failed')],
    ['React Native fetch, timed out', new TypeError('Network request timed out')],
    ['expo/fetch on iOS', new Error('fetch failed: The network connection was lost.')],
    ['expo/fetch in another language', new Error('fetch failed: \u8bf7\u6c42\u8d85\u65f6\u3002')],
    ['expo/fetch on Android', new Error('fetch failed: java.net.ConnectException: Failed to connect to inference.example/203.0.113.7:443')],
    ['a body read cut short on iOS', new Error('The request timed out.')],
    ['the Expo push service', coded('Error encountered while fetching Expo token: Error: x.', 'ERR_NOTIFICATIONS_NETWORK_ERROR')],
  ])('%s becomes a breadcrumb, also when the caller set a level', async (_, err) => {
    logger.captureException(err, { level: 'fatal' });
    await checkMeraHosts();

    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(mockAddBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ suppressed: 'transport' }) }),
    );
  });

  it.each([
    ['a plain error that mentions a timeout', new Error('quick fact check timed out after 30000ms')],
    ['a plain error that mentions an abort', new Error('transaction aborted: index is corrupt')],
    ['a plain error that mentions offline', new Error('offline model file is missing')],
    ['a plain error with the fetch wording', new Error('Network request failed')],
    ['a type error in our own code', new TypeError('Cannot read property timeout of undefined')],
    ['an HTTP 500', Object.assign(new Error('fetch failed: 500'), { statusCode: 500 })],
    ['an HTTP status on the response', Object.assign(new Error('fetch failed: x'), { response: { status: 502 } })],
    ['an HTTP status under networkError', Object.assign(new Error('fetch failed: x'), { networkError: { statusCode: 503 } })],
    ['a lane with no model left', new LaneExhaustedError('scoring')],
  ])('REPORTS %s', (_, err) => {
    expect(classifySuppression(err)).toBeNull();
    logger.captureException(err);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
  });

  it.each(['active', 'background'] as const)('REPORTS an exhausted lane while the app is %s', (state) => {
    setAppState(state);
    reportLaneExhausted('scoring', null, 'attestation');
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(LaneExhaustedError),
      expect.objectContaining({ level: 'error', fingerprint: ['lane-exhausted', 'scoring'] }),
    );
  });

  it('keeps the banner: two failures with no answer send no event and mark the server unreachable', async () => {
    network({ internet: false });
    for (let i = 0; i < 2; i += 1) {
      // What the Apollo error link does with a failure, in its order.
      recordServerTransportFailure();
      logger.captureException(new TypeError('Network request failed'), { tags: { source: 'apollo-error-link' } });
    }
    await checkMeraHosts();

    expect(useNetworkStore.getState().serverReachable).toBe(false);
    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(mockCaptureMessage).not.toHaveBeenCalled();
  });
});

describe('the mera-unreachable event', () => {
  const failOnce = async () => {
    logger.captureException(new TypeError('Network request failed'));
    await checkMeraHosts();
  };

  it.each(['graphql', 'inference', 'auth'] as const)('names %s when only that host does not answer', async (host) => {
    network({ down: [host] });
    await failOnce();

    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledWith('mera-unreachable', expect.objectContaining({
      level: 'error',
      tags: { host },
      fingerprint: ['mera-unreachable', host],
    }));
  });

  it('sends one event for each host that is down', async () => {
    network({ down: ['graphql', 'inference', 'auth'] });
    await failOnce();
    expect(unreachableEvents().sort()).toEqual(['auth', 'graphql', 'inference']);
  });

  it('names a host once per launch', async () => {
    jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'queueMicrotask', 'nextTick'] });
    network({ down: ['graphql'] });
    await failOnce();
    jest.setSystemTime(Date.now() + 3_600_000);
    await failOnce();
    expect(unreachableEvents()).toEqual(['graphql']);
  });

  it('asks the neutral hosts past the phone cache, so a stored answer cannot pass offline', async () => {
    const asked: (string | null)[] = [];
    const neutral = ({ request }: { request: Request }) => {
      asked.push(request.headers.get('cache-control'));
      return HttpResponse.error();
    };
    server.use(http.get('*/generate_204', neutral), http.get('*/hotspot-detect.html', neutral));

    await probeInternetReachable();

    // https, then the http fallback, for both hosts.
    expect(asked).toEqual(['no-cache', 'no-cache', 'no-cache', 'no-cache']);
  });

  it('says nothing when the internet does not answer either', async () => {
    network({ down: ['graphql', 'inference', 'auth'], internet: false });
    await failOnce();
    expect(unreachableEvents()).toEqual([]);
  });

  it('says nothing when every host answers, even with an error status', async () => {
    const { probes } = network({});
    await failOnce();
    expect(probes()).toBe(3);
    expect(unreachableEvents()).toEqual([]);
  });

  it('checks once for a burst of failures, and not in the background', async () => {
    const { probes } = network({});
    setAppState('background');
    logger.captureException(new TypeError('Network request failed'));
    expect(probes()).toBe(0);

    setAppState('active');
    for (let i = 0; i < 5; i += 1) logger.captureException(new TypeError('Network request failed'));
    await checkMeraHosts();
    logger.captureException(new TypeError('Network request failed'));
    await checkMeraHosts();
    expect(probes()).toBe(3);
  });

  it('never changes what the banner reads', async () => {
    recordServerTransportFailure();
    recordServerTransportFailure();
    useNetworkStore.getState().setInternetReachable(false);
    await failOnce();
    expect(useNetworkStore.getState()).toMatchObject({ serverReachable: false, internetReachable: false });

    useNetworkStore.setState({ serverReachable: true, internetReachable: true });
    _resetNetworkTrackingForTests();
    network({ down: ['graphql', 'inference', 'auth'] });
    recordServerTransportFailure();
    await failOnce();
    expect(useNetworkStore.getState()).toMatchObject({ serverReachable: true, internetReachable: true });
    // The count is where it was: one more failure is the second.
    recordServerTransportFailure();
    expect(useNetworkStore.getState().serverReachable).toBe(false);
  });
});

describe('classifySuppression, once per launch', () => {
  // The gateway no longer refuses a plan, so one of these means a bad deploy.
  it('REPORTS a 402 plan-required once', () => {
    const err = () => Object.assign(
      new Error('E2EE batch failed: 402 payment required \u2014 {"code":"plan-required"}'), { statusCode: 402 });
    logger.captureException(err());
    logger.captureException(err());
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
  });

  it('REPORTS any other 402 every time', () => {
    const err = () => Object.assign(new Error('402 payment required'), { statusCode: 402 });
    logger.captureException(err());
    logger.captureException(err());
    expect(mockCaptureException).toHaveBeenCalledTimes(2);
  });
});

describe('classifySuppression, our own request timeout', () => {
  // The host decides what its own request timeout looks like; this one marks it with a flag.
  beforeEach(() => {
    testHost.isRequestTimeoutError = (error) => (error as { isRequestTimeout?: boolean })?.isRequestTimeout === true;
  });

  function timeoutError(): Error {
    // The shape lib/apollo-fetch.ts throws on its own 30s abort.
    return Object.assign(new Error('Request timed out after 30000ms'), {
      isRequestTimeout: true as const,
      elapsedMs: 31597,
    });
  }

  // MERA-APP-79. The scheduler tick had no AppState gate, so feed-sync issued
  // GetRecentArticleCount while the app was backgrounded.
  it('suppresses our own 30s abort when the app is not foreground', () => {
    setAppState('background');
    expect(classifySuppression(timeoutError())).toBe('backgrounded-timeout');
  });

  // Every query timing out while the hosts answer is an outage the host check cannot see.
  it('REPORTS the same timeout in the foreground, once per launch', () => {
    logger.captureException(timeoutError(), { tags: { source: 'apollo-error-link' } });
    logger.captureException(timeoutError(), { tags: { service: 'article-service' } });
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
  });

  // Apollo aborts on unsubscribe with the same "no statusCode" shape. That is a cancellation,
  // and it must not be read as our timeout.
  it('does not treat a bare AbortError as a backgrounded timeout', () => {
    setAppState('background');
    const err = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(classifySuppression(err)).toBe('cancelled');
  });
});

describe('classifySuppression, the native fetch cancel', () => {
  // MERA-APP-9D. expo/fetch throws a plain Error, not an AbortError, when iOS cancels the
  // socket of a call held across a background suspension.
  it.each([
    'fetch failed: Fetch request has been canceled',
    'fetch failed: cancelled',
    // A body read has no prefix.
    'Fetch request has been canceled',
    // An account switch resets the database under a read that was still queued.
    'Reader/writer has been aborted because the database was reset',
  ])(
    'suppresses "%s"',
    (message) => {
      logger.captureException(new Error(message), {
        tags: { service: 'topic-sanity-service', method: 'runSanityAudit' },
      });
      expect(mockCaptureException).not.toHaveBeenCalled();
    },
  );

  it('REPORTS a fetch failure that only mentions a cancel', () => {
    const err = new Error('fetch failed: upstream cancelled the job: 500');
    expect(classifySuppression(err)).toBeNull();
  });
});

describe('classifySuppression, the no-credential class', () => {
  // Duck-typed on the name so logger never imports lib/e2ee.
  it('suppresses an error named NoCredentialError', () => {
    const err = Object.assign(new Error('no device keypair'), {
      name: 'NoCredentialError',
    });
    expect(classifySuppression(err)).toBe('no-credential');
  });

  // The load-bearing half: a missing local keypair says nothing about the session, so feeding
  // the auth breaker here would trip it and pause feed-sync over a local key.
  it('does NOT feed the auth breaker', () => {
    const before = authState.failures;

    logger.captureException(
      Object.assign(new Error('no device keypair'), { name: 'NoCredentialError' }),
    );

    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(authState.failures).toBe(before);
  });
});

describe('captureMessage fingerprint default', () => {
  it('defaults the fingerprint to the message for a direct call', () => {
    logger.captureMessage('Auth circuit breaker tripped');
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      'Auth circuit breaker tripped',
      expect.objectContaining({ fingerprint: ['Auth circuit breaker tripped'] }),
    );
  });

  it('keeps an explicit fingerprint', () => {
    logger.captureMessage('msg', { fingerprint: ['pinned'] });
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      'msg',
      expect.objectContaining({ fingerprint: ['pinned'] }),
    );
  });

  // logger.error's messages are routinely interpolated, so that path keeps the stack-based
  // grouping it has always had.
  it('does NOT fingerprint a message routed through logger.error', () => {
    logger.error('failed for user 12345');
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      'failed for user 12345',
      expect.objectContaining({ fingerprint: undefined }),
    );
  });
});

describe('captureException, the level', () => {
  it('sends a failure that may be the network at warning level', () => {
    logger.captureException(new Error('quick fact check timed out after 30000ms'));
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'warning' }),
    );
  });

  it('keeps a level the caller set', () => {
    logger.captureException(new Error('quick fact check timed out after 30000ms'), { level: 'fatal' });
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'fatal' }),
    );
  });

  it('keeps a non-network error at error level', () => {
    logger.captureException(new Error('Cannot read property x of undefined'));
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'error' }),
    );
  });
});
