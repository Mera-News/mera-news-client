// feed-algo — the reader's Feed choices, stored as one JSON settings row.
// Pure: callers read the row and hand the raw string to `parseFeedAlgo`.

/** Settings-KV key the reader's choices live under. Device-local, not synced. */
export const FEED_ALGO_SETTING_KEY = 'feed_algo';

export interface FeedAlgoPrefs {
  /** New stories join the Feed while the reader is on it, below what is on
   *  screen. Off: they wait behind the new-stories pill until the next session. */
  autoInsert: boolean;
}

export const FEED_ALGO_DEFAULTS: FeedAlgoPrefs = {
  autoInsert: true,
};

/** Parse the stored row. A missing or invalid field takes its default, and a
 *  field an older build wrote that no longer exists is ignored; never throws. */
export function parseFeedAlgo(raw: string | null | undefined): FeedAlgoPrefs {
  let o: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) o = parsed as Record<string, unknown>;
  } catch {
    // malformed row: all defaults
  }
  return {
    autoInsert: typeof o.autoInsert === 'boolean' ? o.autoInsert : FEED_ALGO_DEFAULTS.autoInsert,
  };
}
