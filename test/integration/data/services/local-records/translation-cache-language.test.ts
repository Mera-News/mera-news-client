// The store's translation cache against the real in-memory DB: what may enter it, what survives a
// language switch, the one-time wipe of rows written before the source joined the key, the memory cap.
import database from '@/lib/database';
import type TranslationCache from '@/lib/database/models/TranslationCache';
import {
  __translationCacheBufferSizeForTests,
  flushTranslationCacheWrites,
  translationCacheId,
} from '@/lib/database/services/translation-cache-service';
import { getSetting, setSetting } from '@/lib/database/services/setting-service';
import { TRANSLATION_CACHE_MEMORY_CAP, translationCacheKey, useAppLanguageStore } from '@/lib/stores/app-language-store';
import { useStrictClock } from '@/test/helpers';
import { countRows, quietLogger, resetLocalRecordsMemory, restoreFaults, T0 } from './support';

const store = () => useAppLanguageStore.getState();
const rows = () => database.get<TranslationCache>('translation_cache');

beforeEach(() => {
  resetLocalRecordsMemory();
  quietLogger();
  useStrictClock(T0);
  useAppLanguageStore.setState({ ...useAppLanguageStore.getInitialState(), appLanguage: 'pt', cache: new Map(), pending: new Set() }, true);
});
afterEach(() => {
  restoreFaults();
  resetLocalRecordsMemory();
  useAppLanguageStore.setState(useAppLanguageStore.getInitialState(), true);
});

describe('translationCacheKey', () => {
  it('never lets two sources share a key, and reads no source as auto', () => {
    expect(translationCacheKey('Namaste', 'hi')).not.toBe(translationCacheKey('Namaste', 'en'));
    expect(translationCacheKey('Namaste')).toBe(translationCacheKey('Namaste', null));
    expect(translationCacheKey('Namaste', 'auto')).toBe(translationCacheKey('Namaste', undefined));
    expect(translationCacheKey(' Namaste ', 'hi')).toBe(translationCacheKey('Namaste', 'hi'));
  });
});

describe('cacheTranslation: a late result for a language the reader left', () => {
  it('is not cached in memory or on disk, and does not clear the new language pending flag', async () => {
    store().addPending('Namaste');
    store().cacheTranslation('Namaste', 'Ola', { forLanguage: 'hi', source: 'en' });
    store().removePending('Namaste', 'hi');
    await flushTranslationCacheWrites();

    expect(store().cache.size).toBe(0);
    expect(__translationCacheBufferSizeForTests()).toBe(0);
    expect(await countRows('translation_cache')).toBe(0);
    expect(store().pending.has('Namaste')).toBe(true);
  });

  it('clears pending for the current language', () => {
    store().addPending('Namaste');
    store().removePending('Namaste', 'pt');
    expect(store().pending.has('Namaste')).toBe(false);
  });
});

describe('cacheTranslation: an identical result is not a translation', () => {
  it('is kept out of memory and off disk, padding aside', async () => {
    store().addPending('BBC');
    store().cacheTranslation('BBC', ' BBC ', { forLanguage: 'pt', source: 'hi' });
    await flushTranslationCacheWrites();

    expect(store().cache.size).toBe(0);
    expect(await countRows('translation_cache')).toBe(0);
    expect(store().pending.has('BBC')).toBe(false);
  });
});

describe('switching back to a language', () => {
  it('reuses its rows under the same source, and never answers for another source', async () => {
    store().cacheTranslation('Namaste', 'Ola', { forLanguage: 'pt', source: 'hi' });
    await flushTranslationCacheWrites();
    expect(await rows().find(translationCacheId('Namaste', 'pt', 'hi'))).toMatchObject({ translatedText: 'Ola' });

    await store().setAppLanguage('de');
    expect(store().cache.size).toBe(0);
    await store().setAppLanguage('pt');
    await store().hydrateTranslationCache('pt');

    expect(store().cache.get(translationCacheKey('Namaste', 'hi'))).toBe('Ola');
    expect(store().cache.get(translationCacheKey('Namaste', 'en'))).toBeUndefined();
    expect(store().cache.get(translationCacheKey('Namaste'))).toBeUndefined();
  });
});

describe('the one-time wipe of old-format rows', () => {
  const seedOld = (id: string) =>
    database.write(() =>
      rows().create((r) => {
        (r._raw as { id: string }).id = id;
        r.sourceHash = 'abc';
        r.targetLang = 'pt';
        r.sourceText = 'Namaste';
        r.translatedText = 'Namaste';
        r.createdAt = new Date(T0);
        r.lastUsedAt = new Date(T0);
      }),
    );

  it('drops every row once, never loads one, and does not run again', async () => {
    await setSetting('app_language', 'pt');
    await seedOld('abc:pt');
    await store().hydrateFromDb();

    expect(await countRows('translation_cache')).toBe(0);
    expect(store().cache.size).toBe(0);
    expect(await getSetting('translation_cache_wiped_v2')).toBeTruthy();

    store().cacheTranslation('Namaste', 'Ola', { forLanguage: 'pt', source: 'hi' });
    await flushTranslationCacheWrites();
    await store().hydrateFromDb();

    expect(await countRows('translation_cache')).toBe(1);
    expect(store().cache.get(translationCacheKey('Namaste', 'hi'))).toBe('Ola');
  });
});

describe('the memory cap', () => {
  it('evicts the oldest entry past the cap and keeps the newest', () => {
    const over = TRANSLATION_CACHE_MEMORY_CAP + 5;
    for (let i = 0; i < over; i++) store().cacheTranslation(`t${i}`, `x${i}`, { forLanguage: 'pt', source: 'hi' });

    const { cache } = store();
    expect(cache.size).toBe(TRANSLATION_CACHE_MEMORY_CAP);
    expect(cache.has(translationCacheKey('t0', 'hi'))).toBe(false);
    expect(cache.has(translationCacheKey('t4', 'hi'))).toBe(false);
    expect(cache.get(translationCacheKey('t5', 'hi'))).toBe('x5');
    expect(cache.get(translationCacheKey(`t${over - 1}`, 'hi'))).toBe(`x${over - 1}`);
  });

  it('keeps the most recently used disk rows when hydrated rows meet new writes', async () => {
    for (let i = 0; i < 10; i++) {
      store().cacheTranslation(`d${i}`, `x${i}`, { forLanguage: 'pt', source: 'hi' });
      await flushTranslationCacheWrites();
      await jest.advanceTimersByTimeAsync(10);
    }
    useAppLanguageStore.setState({ cache: new Map() });
    await store().hydrateTranslationCache('pt');
    expect(store().cache.size).toBe(10);

    for (let i = 0; i < TRANSLATION_CACHE_MEMORY_CAP - 5; i++) store().cacheTranslation(`n${i}`, `y${i}`, { forLanguage: 'pt', source: 'hi' });

    const { cache } = store();
    expect(cache.size).toBe(TRANSLATION_CACHE_MEMORY_CAP);
    expect(cache.has(translationCacheKey('d9', 'hi'))).toBe(true);
    expect(cache.has(translationCacheKey('d0', 'hi'))).toBe(false);
  });
});

describe('the app language', () => {
  it('keeps a language beyond the first twenty across a relaunch', async () => {
    await store().setAppLanguage('bn');
    expect(store().appLanguage).toBe('bn');
    expect(await getSetting('app_language')).toBe('bn');
    useAppLanguageStore.setState({ appLanguage: 'en' });
    await store().hydrateFromDb();
    expect(store().appLanguage).toBe('bn');
  });

  it('stores a regional or old code as the language it names', async () => {
    await store().setAppLanguage('nb-NO');
    expect(store().appLanguage).toBe('no');
    await setSetting('app_language', 'fil-PH');
    await store().hydrateFromDb();
    expect(store().appLanguage).toBe('tl');
    expect(await getSetting('app_language')).toBe('tl');
  });
});
