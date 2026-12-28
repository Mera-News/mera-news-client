import { normPublicationName } from '@/lib/algorithms/geo-language-priority';
import { FORBIDDEN_SETTING_KEYS } from '@/lib/backup/allowlist';
import { PAIRING_KEEP_SETTING_KEYS } from '@/lib/sync/tables';
import {
  BROWSER_COOKIE_MODE_KEY, BROWSER_GPC_KEY, BROWSER_PROTECTIONS_KEY, BROWSER_COOKIE_SITE_MODES_KEY, BROWSER_KEPT_SITES_KEY, BROWSER_RESUME_KEY, BROWSER_TRANSLATION_MODE_KEY,
  containerFor, parseBrowserTranslationMode, parseCookieMode, parseGpc, parseProtections, parseCookieSiteModes, parseKeptSites, parseResume, reconcile, settleProvisional,
} from '@/lib/browser/site-keep';

const star = (...n: string[]) => new Set(n);

describe('site keep rule', () => {
  it('keeps a starred publication and records its name on the site', () => {
    const r = containerFor({ siteKey: 'nyt.com', publicationName: 'The  New York Times', starred: star('the new york times'), kept: {} });
    expect(r).toEqual({ kind: 'kept', nextKept: { 'nyt.com': ['the new york times'] } });
  });

  it('browses an unstarred read in an ephemeral container and records nothing', () => {
    const r = containerFor({ siteKey: 'a.com', publicationName: 'A', starred: star(), kept: {} });
    expect(r).toEqual({ kind: 'ephemeral', nextKept: {} });
  });

  it('matches names the way preferredPublications is built', () => {
    expect(normPublicationName(' BBC   News ')).toBe('bbc news');
    const r = containerFor({ siteKey: 'bbc.com', publicationName: ' BBC   News ', starred: star('bbc news'), kept: {} });
    expect(r.kind).toBe('kept');
  });

  it('keeps a second publication on a site already kept, even when only the site is known', () => {
    const r = containerFor({ siteKey: 'x.com', publicationName: 'Other', starred: star('one'), kept: { 'x.com': ['one'] } });
    expect(r.kind).toBe('kept');
    expect(r.nextKept['x.com']).toEqual(['one', 'other']);
  });

  it('subscribe on an unstarred site is provisional, then settles kept or ephemeral', () => {
    const a = { siteKey: 's.com', publicationName: 'S', kept: {} as Record<string, string[]> };
    expect(containerFor({ ...a, starred: star(), purpose: 'subscribe' })).toEqual({ kind: 'provisional', nextKept: {} });
    expect(settleProvisional({ ...a, starred: star('s') })).toEqual({ kind: 'kept', nextKept: { 's.com': ['s'] } });
    expect(settleProvisional({ ...a, starred: star() }).kind).toBe('ephemeral');
  });

  it('subscribe on a starred publication is kept at once', () => {
    expect(containerFor({ siteKey: 's.com', publicationName: 'S', starred: star('s'), kept: {}, purpose: 'subscribe' }).kind).toBe('kept');
  });

  describe('reconcile', () => {
    it('wipes a site when its publication is un-starred', () => {
      expect(reconcile(star(), { 'a.com': ['a'] })).toEqual({ wipe: ['a.com'], nextKept: {} });
    });

    it('keeps a shared site while one of its two names is starred and drops the other name', () => {
      expect(reconcile(star('b'), { 'a.com': ['a', 'b'], 'c.com': ['c'] })).toEqual({
        wipe: ['c.com'],
        nextKept: { 'a.com': ['b'] },
      });
    });

    it('an empty starred set wipes every kept site, so callers must not reconcile before it loads', () => {
      expect(reconcile(star(), { 'a.com': ['a'], 'b.com': ['b'] }).wipe).toEqual(['a.com', 'b.com']);
    });

    it('changes nothing when everything is still starred', () => {
      const kept = { 'a.com': ['a'] };
      expect(reconcile(star('a'), kept)).toEqual({ wipe: [], nextKept: kept });
    });
  });

  describe('settings parsing', () => {
    it('turns garbage into empty values', () => {
      for (const raw of [null, undefined, '', 'nope', '[]', '3', '{"a":5}', '{"a":[1,null]}']) {
        expect(parseKeptSites(raw)).toEqual({});
        expect(parseCookieSiteModes(raw)).toEqual({});
        const allOn = { permissions: true, motionSensors: true, askBeforeOpen: true, dialogLimit: true, httpsUpgrade: true };
      for (const raw of [null, undefined, '', 'x', '[]', '{"permissions":"no"}']) expect(parseProtections(raw)).toEqual(allOn);
      expect(parseProtections('{"askBeforeOpen":false,"httpsUpgrade":false,"other":false}')).toEqual({ ...allOn, askBeforeOpen: false, httpsUpgrade: false });
      expect(parseResume(raw)).toBeNull();
      }
      expect(parseCookieMode('maybe')).toBe('reject');
      expect(parseCookieMode(null)).toBe('reject');
    });

    it('reads good values and drops bad entries', () => {
      expect(parseKeptSites('{"a.com":["a",3],"b.com":[]}')).toEqual({ 'a.com': ['a'] });
      expect(parseCookieSiteModes('{"a.com":"accept","b.com":"x"}')).toEqual({ 'a.com': 'accept' });
      expect(parseCookieMode('off')).toBe('off');
      expect(parseGpc('true')).toBe(true);
      for (const raw of ['false', '1', '', null, undefined]) expect(parseGpc(raw)).toBe(false);
      expect(parseResume('{"url":"u","siteKey":"s","at":1}')).toEqual({ url: 'u', siteKey: 's', publicationName: null, at: 1 });
    });

    it('carries a known purpose in the resume record and drops an unknown one', () => {
      expect(parseResume('{"url":"u","siteKey":"s","at":1,"purpose":"subscribe"}')).toEqual({ url: 'u', siteKey: 's', publicationName: null, at: 1, purpose: 'subscribe' });
      expect(parseResume('{"url":"u","siteKey":"s","at":1,"purpose":"read"}')?.purpose).toBe('read');
      expect(parseResume('{"url":"u","siteKey":"s","at":1,"purpose":"other"}')).toEqual({ url: 'u', siteKey: 's', publicationName: null, at: 1 });
    });
  });

  it('reads the translation mode, an earlier all-cloud row as hybrid, null when never set or unreadable', () => {
    expect(parseBrowserTranslationMode('device')).toBe('device');
    expect(parseBrowserTranslationMode('hybrid')).toBe('hybrid');
    expect(parseBrowserTranslationMode('cloud')).toBe('hybrid');
    for (const raw of [null, undefined, '', 'Cloud', 'Hybrid', 'on', 1]) expect(parseBrowserTranslationMode(raw)).toBeNull();
  });

  it('keeps the browser\'s settings, the app\'s cloud-default marker and its visit list off backups', () => {
    for (const k of [BROWSER_KEPT_SITES_KEY, BROWSER_COOKIE_MODE_KEY, BROWSER_GPC_KEY, BROWSER_PROTECTIONS_KEY, BROWSER_COOKIE_SITE_MODES_KEY, BROWSER_RESUME_KEY, BROWSER_TRANSLATION_MODE_KEY, 'browser_translation_default_v2', 'browser_site_visits']) {
      expect(FORBIDDEN_SETTING_KEYS[k]).toBeTruthy();
      // A pairing wipe keeps them, so it never re-runs the cloud default on a reader who chose the phone.
      expect(PAIRING_KEEP_SETTING_KEYS).toContain(k);
    }
  });
});
