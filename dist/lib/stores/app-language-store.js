"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.TRANSLATION_CACHE_MEMORY_CAP = void 0;
exports.phoneLanguage = phoneLanguage;
Object.defineProperty(exports, "translationCacheKey", {
  enumerable: true,
  get: function () {
    return _translationCacheService.translationCacheKey;
  }
});
exports.useAppLanguageStore = exports.useAppLanguage = void 0;
var _zustand = require("zustand");
var _localization = require("../platform/localization");
var _settingService = require("../database/services/setting-service");
var _translationCacheService = require("../database/services/translation-cache-service");
var _translation = require("../platform/translation");
var _i18n = require("../platform/i18n");
const APP_LANGUAGE_KEY = 'app_language';
/** Device-local flag: the one-time wipe of the cache rows written before the source joined the key. */
const TRANSLATION_CACHE_WIPED_KEY = 'translation_cache_wiped_v2';
/** Most entries the in-memory cache holds; the oldest write is evicted first. */
const TRANSLATION_CACHE_MEMORY_CAP = exports.TRANSLATION_CACHE_MEMORY_CAP = 3000;

/** Write into the cache, newest last, and evict from the front past the cap. */
function setBounded(cache, key, value) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > TRANSLATION_CACHE_MEMORY_CAP) {
    cache.delete(cache.keys().next().value);
  }
}

/** The phone's own language, as an app language code (the first-launch list
 *  marks it "Your phone's language"). */
function phoneLanguage() {
  const locales = (0, _localization.getLocales)();
  const tag = locales[0]?.languageTag ?? 'en';
  return (0, _translationCacheService.normalizeCode)(tag) ?? 'en';
}

/**
 * The default before anyone picks: the phone's language when this phone can
 * translate into it, else English. Defaulting to a language
 * the phone cannot translate made the startup probe block it and put the
 * "unavailable" notice on the very first screen. Lazy require: the
 * translation service imports this store.
 */
function resolveDeviceLocale() {
  const code = phoneLanguage();
  if (code === 'en') return code;
  const {
    canTranslateIntoLanguage
  } = require("../platform/translation");
  return canTranslateIntoLanguage(code) ? code : 'en';
}
const useAppLanguageStore = exports.useAppLanguageStore = (0, _zustand.create)((set, get) => ({
  appLanguage: 'en',
  cache: new Map(),
  pending: new Set(),
  cacheVersion: 0,
  setAppLanguage: async lang => {
    const normalized = (0, _translationCacheService.normalizeCode)(lang) ?? 'en';
    // Full invalidation: replace the Map/Set references (a language switch
    // means every cached translation is now stale).
    set({
      appLanguage: normalized,
      cache: new Map(),
      pending: new Set()
    });
    // Retire every native call queued for the language being left. They
    // cannot be cancelled once dispatched (the completion handler in
    // TranslatableDynamic discards those), but the queued ones are pure
    // waste and they sit in front of the re-translation of the screen the
    // user is looking at. The availability probe is epoch-exempt, so the
    // one call that verifies the NEW language is untouched.
    (0, _translation.bumpTranslationEpoch)(`language:${normalized}`);
    // …then refill from disk for the language being ADOPTED. This is what
    // makes switching back to a language you have used before instant
    // instead of a full re-translation of every headline on screen, one
    // serial native call at a time. Fire-and-forget: the UI language change
    // must not wait on SQLite, and an empty cache is merely slow.
    void get().hydrateTranslationCache(normalized).catch(() => {
      // never block a language change on the cache
    });
    // Picking a language is a deliberate user action — give the new one a
    // clean slate. Scoped to the language being ADOPTED, not the whole
    // map: the language being left keeps its breaker state, so a failed
    // switch that reverts here lands the user back exactly where they
    // were, rather than silently re-arming a language already known to be
    // broken.
    (0, _translation.clearTranslationFailuresFor)(normalized);
    (0, _i18n.applyLanguage)(normalized);
    await (0, _settingService.setSetting)(APP_LANGUAGE_KEY, normalized);

    // Followed-story labels are shown through translation from English, so any label not
    // yet in English is converted now. Fire-and-forget, never blocks the change.
    try {
      const {
        ensureEnglishStoryLabels
      } = require("../tracking/track-actions");
      void ensureEnglishStoryLabels({
        force: true
      });
    } catch {
      // never block a language change on the sweep
    }

    // One-way sync: push the picked UI language into the persona's
    // language_codes as the primary code (preserving any others). Dynamic
    // require avoids a static store→services import cycle; fire-and-forget
    // + internal error-swallowing so the sync never blocks the UI change.
    try {
      const {
        syncAppLanguageToPersona
      } = require("../language-sync");
      void syncAppLanguageToPersona(normalized);
    } catch {
      // never block the local UI language change on the sync path
    }
  },
  cacheTranslation: (original, translated, opts) => {
    // Mutate the existing Map/Set in place — no new references — then bump
    // cacheVersion so zustand notifies. Exactly one bump per call.
    const {
      cache,
      pending,
      appLanguage
    } = get();
    if ((0, _translationCacheService.normalizeCode)(opts.forLanguage) !== appLanguage) return;
    pending.delete(original);
    if (translated.trim() === original.trim()) {
      set({
        cacheVersion: get().cacheVersion + 1
      });
      return;
    }
    const key = (0, _translationCacheService.translationCacheKey)(original, opts.source);
    setBounded(cache, key, translated);
    set({
      cacheVersion: get().cacheVersion + 1
    });
    // Persist. Buffered + debounced inside the service, so a fast scroll
    // that completes dozens of translations still costs ONE SQLite
    // transaction. This is the single funnel every completed translation
    // passes through, which is why it is the only place that writes.
    try {
      (0, _translationCacheService.rememberTranslation)(original.trim(), appLanguage, translated, opts.source);
    } catch {
      // a cache write must never break the render path that produced it
    }
  },
  addPending: text => {
    get().pending.add(text);
    set({
      cacheVersion: get().cacheVersion + 1
    });
  },
  removePending: (text, forLanguage) => {
    if ((0, _translationCacheService.normalizeCode)(forLanguage) !== get().appLanguage) return;
    get().pending.delete(text);
    set({
      cacheVersion: get().cacheVersion + 1
    });
  },
  // Full invalidation: replace the Map/Set references.
  clearCache: () => set({
    cache: new Map(),
    pending: new Set()
  }),
  hydrateTranslationCache: async lang => {
    const target = lang ?? get().appLanguage;
    if (!target || target === 'en') return;
    const loaded = await (0, _translationCacheService.loadTranslationCache)(target);
    if (loaded.size === 0) return;
    // Only apply if the user has not switched languages underneath us —
    // otherwise a slow load for the language they just left would repopulate
    // the cache with translations into the wrong language, and every keyed
    // read would silently hit them.
    if (get().appLanguage !== target) return;
    // Replace the reference (a bulk load is a full invalidation, not an
    // append), and carry over anything translated while the load was in
    // flight — those are newer than what came off disk.
    const merged = new Map();
    // loaded is most recent first; insert it last so the oldest rows are the ones evicted
    for (const [key, value] of [...loaded].reverse()) setBounded(merged, key, value);
    for (const [key, value] of get().cache) setBounded(merged, key, value);
    set({
      cache: merged,
      cacheVersion: get().cacheVersion + 1
    });
  },
  hydrateFromDb: async () => {
    const stored = await (0, _settingService.getSetting)(APP_LANGUAGE_KEY);
    const normalized = (0, _translationCacheService.normalizeCode)(stored) ?? resolveDeviceLocale();
    set({
      appLanguage: normalized
    });
    // Persist normalized value back if we migrated a legacy code
    if (stored && stored !== normalized) {
      await (0, _settingService.setSetting)(APP_LANGUAGE_KEY, normalized);
    }

    // Rows written before the source joined the key may hold a result the translator echoed
    // unchanged under a wrong source. Drop them all once; everything re-translates.
    if (!(await (0, _settingService.getSetting)(TRANSLATION_CACHE_WIPED_KEY)) && (await (0, _translationCacheService.wipeTranslationCache)())) {
      await (0, _settingService.setSetting)(TRANSLATION_CACHE_WIPED_KEY, '1');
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
    void (0, _translationCacheService.sweepTranslationCache)().catch(() => {
      // sweeping is best-effort housekeeping
    });

    // NO native call here. Re-verifying the saved language is deliberately
    // NOT done during boot hydration — see the once-per-launch probe in
    // components/custom/TranslationUnavailablePrompt.tsx, which waits for
    // the app to be mounted and idle first, because that call can present
    // Apple's system sheet.
  }
}));

// A translation that outlived its timeout still lands in the cache, unless the reader switched language since.
(0, _translation.setLateTranslationSink)((text, target, translated, source) => {
  useAppLanguageStore.getState().cacheTranslation(text, translated, {
    forLanguage: target,
    source
  });
});
const useAppLanguage = () => useAppLanguageStore(s => s.appLanguage);
exports.useAppLanguage = useAppLanguage;