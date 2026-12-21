import { hydrateAllStores } from '@/lib/database/hydrate-stores';
import logger from '@/lib/logger';
import { initRestartContext } from '@/lib/app-restart';
import { AppScheduler } from '@/lib/scheduler/AppScheduler';

/**
 * Boots the client: restart context, scheduler, store hydration, then the scheduler's
 * hydrated kick. Returns the stop function. The host marks itself initialised before calling.
 *
 * `afterHydrate` runs synchronously right before `AppScheduler.onStoresHydrated()`, in the same
 * callback, and is never awaited: host work it starts (model purge, push-token registration) is
 * fire-and-forget, so the kick never waits on it. A synchronous throw skips the kick and is
 * captured like any other bootstrap failure.
 */
export function startClient({ afterHydrate }: { afterHydrate?: () => void } = {}): () => void {
  // `cancelled` because `AppScheduler.init()` sits behind an await: a stop in that window must
  // not let init() re-arm its listeners afterwards.
  let cancelled = false;
  void (async () => {
    await initRestartContext();
    if (cancelled) return;

    void AppScheduler.init();

    hydrateAllStores()
      .then(() => {
        afterHydrate?.();

        AppScheduler.onStoresHydrated();

        // Once per install: followed-story labels into English (call-time require keeps the
        // tracking graph out of this module's imports).
        const { ensureEnglishStoryLabels } =
          require('@/lib/tracking/track-actions') as typeof import('@/lib/tracking/track-actions');
        void ensureEnglishStoryLabels();

        // Once per topic-generation version: fact-made topics are rebuilt after an update that changed
        // how they are made (skipped on a paired phone). Facts saved before links existed are sent for
        // linking first, so the rebuild reads their links.
        const { ensureTopicsRegenerated } =
          require('@/lib/database/services/topic-regeneration-service') as typeof import('@/lib/database/services/topic-regeneration-service');
        const { ensureFactLinksBackfilled } =
          require('@/lib/inference/handlers/fact-link-handler') as typeof import('@/lib/inference/handlers/fact-link-handler');
        void ensureFactLinksBackfilled().then(() => ensureTopicsRegenerated());
      })
      .catch((error) =>
        logger.captureException(error, {
          tags: { component: 'RootLayout', method: 'bootstrap' },
        }),
      );
  })();

  return () => { cancelled = true; AppScheduler.dispose(); };
}
