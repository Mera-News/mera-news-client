import { create } from 'zustand';
import { getLocales } from '@/lib/platform/localization';
import { getSetting, setSetting } from '@/lib/database/services/setting-service';
import {
    loadTranslationCache,
    normalizeCode,
    rememberTranslation,
    sweepTranslationCache,
    translationCacheKey,
    wipeTranslationCache,
} from '@/lib/database/services/translation-cache-service';
import { clearTranslationFailuresFor, setLateTranslationSink } from '@/lib/platform/translation';
import { bumpTranslationEpoch } from '@/lib/platform/translation';
import { applyLanguage } from '@/lib/platform/i18n';

const APP_LANGUAGE_KEY = 'app_language';
/** Device-local flag: the one-time wipe of the cache rows written before the source joined the key. */
const TRANSLATION_CACHE_WIPED_KEY = 'translation_cache_wiped_v2';

export { translationCacheKey };

/** Most entries the in-memory cache holds; the oldest write is evicted first. */
export const TRANSLATION_CACHE_MEMORY_CAP = 3000;

/** Write into the cache, newest last, and evict from the front past the cap. */
function setBounded(cache: Map<string, string>, key: string, value: string): void {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > TRANSLATION_CACHE_MEMORY_CAP) {
        cache.delete(cache.keys().next().value as string);
    }
}

/** The phone's own language, as an app language code (the first-launch list
 *  marks it "Your phone's language"). */
export function phoneLanguage(): string {
    const locales = getLocales();
    const tag = locales[0]?.languageTag ?? 'en';
    return normalizeCode(tag) ?? 'en';
}

/**
 * The default before anyone picks: the phone's language when this phone can
 * translate into it, else English. Defaulting to a language
 * the phone cannot translate made the startup probe block it and put the
 * "unavailable" notice on the very first screen. Lazy require: the
 * translation service imports this store.
 */
function resolveDeviceLocale(): string {
    const code = phoneLanguage();
    if (code === 'en') return code;
    const { canTranslateIntoLanguage } = require('@/lib/platform/translation') as typeof import('@/lib/platform/translation');
    return canTranslateIntoLanguage(code) ? code : 'en';
}

interface AppLanguageState {
    appLanguage: string;

    // Reactive translation cache — keyed by English source text.
    // Cache is flushed whenever appLanguage changes, so no need to key by target
    // IN MEMORY. The persisted mirror (`translation_cache`, schema v49) IS keyed
    // by (source hash, target lang), and a language switch reloads this Map from
    // it rather than leaving it empty — see hydrateTranslationCache.
    //
    // WHY in-place mutation + cacheVersion: the cache is mutated in place (NOT
    // cloned) on every translation completion, and `cacheVersion` is bumped so
    // zustand notifies subscribers. Consumers MUST subscribe per-key
    // (`useAppLanguageStore((s) => s.cache.get(myText))`) — the per-key selector
    // + Object.is means only the node whose key just landed re-renders, instead
    // of every mounted TranslatableDynamic re-rendering on every translation
    // anywhere. CONTRACT: never snapshot the Map for diffing (e.g.
    // `const prev = s.cache; ...later... prev !== s.cache`) — the reference is
    // stable across cache writes, so a snapshot would never register a change.
    // Read via `.get(key)`; treat the Map as append-only until a full
    // invalidation (setAppLanguage / clearCache) replaces the reference.
    cache: Map<string, string>;
    pending: Set<string>;
    // Monotonic counter bumped on every in-place cache/pending mutation so
    // zustand re-runs selectors (the Map/Set references stay stable).
    cacheVersion: number;

    setAppLanguage: (lang: string) => Promise<void>;
    /**
     * Keep a finished translation. A no-op unless `forLanguage` is the current app language (a late
     * answer for a language the reader left), and an output equal to its input is never stored: the
     * translator echoed it, so it is not a translation. `source` is the language the call declared;
     * the key carries it.
     */
    cacheTranslation: (
        original: string,
        translated: string,
        opts: { forLanguage: string; source?: string | null },
    ) => void;
    addPending: (text: string) => void;
    /** A no-op unless `forLanguage` is the current app language. */
    removePending: (text: string, forLanguage: string) => void;
    clearCache: () => void;
    /**
     * Load the persisted translations for `lang` (default: the current app
     * language) off disk and into the in-memory cache. No-op for English.
     */
    hydrateTranslationCache: (lang?: string) => Promise<void>;
    hydrateFromDb: () => Promise<void>;
}

export const useAppLanguageStore = create<AppLanguageState>((set, get) => ({
    appLanguage: 'en',
    cache: new Map(),
    pending: new Set(),
    cacheVersion: 0,

    setAppLanguage: async (lang) => {
        const normalized = normalizeCode(lang) ?? 'en';
        // Full invalidation: replace the Map/Set references (a language switch
        // means every cached translation is now stale).
        set({ appLanguage: normalized, cache: new Map(), pending: new Set() });
        // Retire every native call queued for the language being left. They
        // cannot be cancelled once dispatched (the completion handler in
        // TranslatableDynamic discards those), but the queued ones are pure
        // waste and they sit in front of the re-translation of the screen the
        // user is looking at. The availability probe is epoch-exempt, so the
        // one call that verifies the NEW language is untouched.
        bumpTranslationEpoch(`language:${normalized}`);
        // …then refill from disk for the language being ADOPTED. This is what
        // makes switching back to a language you have used before instant
        // instead of a full re-translation of every headline on screen, one
        // serial native call at a time. Fire-and-forget: the UI language change
        // must not wait on SQLite, and an empty cache is merely slow.
        void get()
            .hydrateTranslationCache(normalized)
            .catch(() => {
                // never block a language change on the cache
            });
        // Picking a language is a deliberate user action — give the new one a
        // clean slate. Scoped to the language being ADOPTED, not the whole
        // map: the language being left keeps its breaker state, so a failed
        // switch that reverts here lands the user back exactly where they
        // were, rather than silently re-arming a language already known to be
        // broken.
        clearTranslationFailuresFor(normalized);
        applyLanguage(normalized);
        await setSetting(APP_LANGUAGE_KEY, normalized);

        // Followed-story labels are shown through translation from English, so any label not
        // yet in English is converted now. Fire-and-forget, never blocks the change.
        try {
            const { ensureEnglishStoryLabels } =
                require('@/lib/tracking/track-actions') as typeof import('@/lib/tracking/track-actions');
            void ensureEnglishStoryLabels({ force: true });
        } catch {
            // never block a language change on the sweep
        }

        // One-way sync: push the picked UI language into the persona's
        // language_codes as the primary code (preserving any others). Dynamic
        // require avoids a static store→services import cycle; fire-and-forget
        // + internal error-swallowing so the sync never blocks the UI change.
        try {
            const { syncAppLanguageToPersona } = require('@/lib/language-sync');
            void syncAppLanguageToPersona(normalized);
        } catch {
            // never block the local UI language change on the sync path
        }
    },

    cacheTranslation: (original, translated, opts) => {
        // Mutate the existing Map/Set in place — no new references — then bump
        // cacheVersion so zustand notifies. Exactly one bump per call.
        const { cache, pending, appLanguage } = get();
        if (normalizeCode(opts.forLanguage) !== appLanguage) return;
        pending.delete(original);
        if (translated.trim() === original.trim()) {
            set({ cacheVersion: get().cacheVersion + 1 });
            return;
        }
        const key = translationCacheKey(original, opts.source);
        setBounded(cache, key, translated);
        set({ cacheVersion: get().cacheVersion + 1 });
        // Persist. Buffered + debounced inside the service, so a fast scroll
        // that completes dozens of translations still costs ONE SQLite
        // transaction. This is the single funnel every completed translation
        // passes through, which is why it is the only place that writes.
        try {
            rememberTranslation(original.trim(), appLanguage, translated, opts.source);
        } catch {
            // a cache write must never break the render path that produced it
        }
    },

    addPending: (text) => {
        get().pending.add(text);
        set({ cacheVersion: get().cacheVersion + 1 });
    },

    removePending: (text, forLanguage) => {
        if (normalizeCode(forLanguage) !== get().appLanguage) return;
        get().pending.delete(text);
        set({ cacheVersion: get().cacheVersion + 1 });
    },

    // Full invalidation: replace the Map/Set references.
    clearCache: () => set({ cache: new Map(), pending: new Set() }),

    hydrateTranslationCache: async (lang) => {
        const target = lang ?? get().appLanguage;
        if (!target || target === 'en') return;
        const loaded = await loadTranslationCache(target);
        if (loaded.size === 0) return;
        // Only apply if the user has not switched languages underneath us —
        // otherwise a slow load for the language they just left would repopulate
        // the cache with translations into the wrong language, and every keyed
        // read would silently hit them.
        if (get().appLanguage !== target) return;
        // Replace the reference (a bulk load is a full invalidation, not an
        // append), and carry over anything translated while the load was in
        // flight — those are newer than what came off disk.
        const merged = new Map<string, string>();
        // loaded is most recent first; insert it last so the oldest rows are the ones evicted
        for (const [key, value] of [...loaded].reverse()) setBounded(merged, key, value);
        for (const [key, value] of get().cache) setBounded(merged, key, value);
        set({ cache: merged, cacheVersion: get().cacheVersion + 1 });
    },

    hydrateFromDb: async () => {
        const stored = await getSetting(APP_LANGUAGE_KEY);
        const normalized = normalizeCode(stored) ?? resolveDeviceLocale();
        set({ appLanguage: normalized });
        // Persist normalized value back if we migrated a legacy code
        if (stored && stored !== normalized) {
            await setSetting(APP_LANGUAGE_KEY, normalized);
        }

        // Rows written before the source joined the key may hold a result the translator echoed
        // unchanged under a wrong source. Drop them all once; everything re-translates.
        if (!(await getSetting(TRANSLATION_CACHE_WIPED_KEY)) && (await wipeTranslationCache())) {
            await setSetting(TRANSLATION_CACHE_WIPED_KEY, '1');
        }

        // Load the persisted translations for this language BEFORE returning.
        // TranslatableDynamic reads the cache synchronously during render, so a
        // node that renders ahead of the hydrate still fires a native call —
        // awaiting here is what turns the second launch into zero native calls.
        // It is one indexed query and it does not gate first paint (the feed
        // hydrate runs ahead of every other store).
        await get().hydrateTranslationCache(normalized);

        // Bounded, once per launch, after the useful work: every headline ×
        // every language ever seen is a leak, not a cache. Fire-and-forget.
        void sweepTranslationCache().catch(() => {
            // sweeping is best-effort housekeeping
        });

        // NO native call here. Re-verifying the saved language is deliberately
        // NOT done during boot hydration — see the once-per-launch probe in
        // components/custom/TranslationUnavailablePrompt.tsx, which waits for
        // the app to be mounted and idle first, because that call can present
        // Apple's system sheet.
    },
}));

// A translation that outlived its timeout still lands in the cache, unless the reader switched language since.
setLateTranslationSink((text, target, translated, source) => {
    useAppLanguageStore.getState().cacheTranslation(text, translated, { forLanguage: target, source });
});

export const useAppLanguage = () => useAppLanguageStore((s) => s.appLanguage);
