/**
 * Classifies an error as a benign, recoverable network/abort failure — the kind
 * that is expected on flaky mobile connections and resolves itself on the next
 * trigger or app-foreground. These should be logged at most as `warning`, never
 * as `error`, so Sentry isn't flooded with noise we can't act on.
 *
 * Matches the production strings observed in Sentry, e.g.
 *   - "Unknown error: The request timed out."
 *   - "Unknown error: The network connection was lost."
 *   - AbortError ("Aborted") from a fetch/timeout abort.
 */
export function isTransientNetworkError(err: unknown): boolean {
  // AbortError (request cancelled / timed out via AbortController).
  if (err instanceof Error && err.name === 'AbortError') return true;

  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (!msg) return false;

  return (
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('network connection was lost') ||
    msg.includes('the network connection') ||
    msg.includes('connection was lost') ||
    msg.includes('network request failed') ||
    msg.includes('aborted') ||
    msg.includes('offline') ||
    msg.includes('econnreset') ||
    msg.includes('econnaborted') ||
    msg.includes('enotfound') ||
    // expo/fetch prefixes every native transport failure with this; an HTTP status never carries it.
    msg.includes('fetch failed') ||
    msg.includes('hostname could not be found') ||
    msg.includes('could not connect to the server') ||
    msg.includes('failed to connect to') ||
    msg.includes('ssl error has occurred') ||
    msg.includes('unable to resolve host') ||
    // expo-updates' wordings for a download cut short.
    msg.includes('failed to load all assets') ||
    msg.includes('error performing request')
  );
}

/** The HTTP status an error carries, wherever its source puts it; null when no answer came. */
export function httpStatusOf(err: unknown): number | null {
  const e = err as {
    statusCode?: unknown;
    response?: { status?: unknown };
    networkError?: { statusCode?: unknown };
  } | null | undefined;
  const status = e?.statusCode ?? e?.response?.status ?? e?.networkError?.statusCode;
  // better-auth reports "no answer" as status 0.
  return typeof status === 'number' && status >= 100 ? status : null;
}

/**
 * iOS's whole text for a response cut short while its body is read: expo/fetch passes it on with
 * no type, code or prefix.
 * shortcut: English only (iOS localizes it); in another language the error is still reported.
 */
const IOS_BODY_FAILURE = /^(the request timed out|the network connection was lost)\.?$/i;

/**
 * A request that got no answer, told by how fetch marks it and never by a word in a message: an
 * error that only mentions a timeout or an abort is false here. `isTransientNetworkError` above is
 * the loose test, for deciding on a retry.
 */
export function isTransportFailure(err: unknown): boolean {
  if (!(err instanceof Error) || httpStatusOf(err) !== null) return false;
  if ((err as { code?: unknown }).code === 'ERR_NOTIFICATIONS_NETWORK_ERROR') return true;
  // React Native's fetch, then Node's.
  if (err instanceof TypeError && /^(network request (failed|timed out)|fetch failed)$/i.test(err.message)) return true;
  // expo/fetch gives its error class no name and no code, only this prefix, in every language. A
  // text that ends in a status was built from an answer.
  if (err.message.startsWith('fetch failed: ')) return !/: [45]\d\d$/.test(err.message);
  return IOS_BODY_FAILURE.test(err.message);
}
