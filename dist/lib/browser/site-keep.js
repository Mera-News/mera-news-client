"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.PROTECTION_NAMES = exports.BROWSER_TRANSLATION_MODE_KEY = exports.BROWSER_RESUME_KEY = exports.BROWSER_PROTECTIONS_KEY = exports.BROWSER_KEPT_SITES_KEY = exports.BROWSER_GPC_KEY = exports.BROWSER_COOKIE_SITE_MODES_KEY = exports.BROWSER_COOKIE_MODE_KEY = void 0;
exports.containerFor = containerFor;
exports.parseCookieMode = exports.parseBrowserTranslationMode = void 0;
exports.parseCookieSiteModes = parseCookieSiteModes;
exports.parseGpc = void 0;
exports.parseKeptSites = parseKeptSites;
exports.parseProtections = parseProtections;
exports.parseResume = parseResume;
exports.reconcile = reconcile;
exports.serializeResume = exports.serializeKeptSites = exports.serializeCookieSiteModes = void 0;
exports.settleProvisional = settleProvisional;
var _geoLanguagePriority = require("../algorithms/geo-language-priority");
// Which sites the in-app browser keeps cookies for. A site is kept while any
// publication on it is starred; everything else browses in a throwaway container.
// Pure: the caller loads and saves the settings rows and wipes the containers.

/** Site key to the normalized names of the starred publications served from it. */

const BROWSER_KEPT_SITES_KEY = exports.BROWSER_KEPT_SITES_KEY = 'browser_kept_sites';
const BROWSER_COOKIE_MODE_KEY = exports.BROWSER_COOKIE_MODE_KEY = 'browser_cookie_mode';
const BROWSER_GPC_KEY = exports.BROWSER_GPC_KEY = 'browser_gpc';
const BROWSER_PROTECTIONS_KEY = exports.BROWSER_PROTECTIONS_KEY = 'browser_protections';
const BROWSER_COOKIE_SITE_MODES_KEY = exports.BROWSER_COOKIE_SITE_MODES_KEY = 'browser_cookie_site_modes';
const BROWSER_RESUME_KEY = exports.BROWSER_RESUME_KEY = 'browser_resume';
const BROWSER_TRANSLATION_MODE_KEY = exports.BROWSER_TRANSLATION_MODE_KEY = 'browser_translation_mode';
function containerFor(a) {
  const name = (0, _geoLanguagePriority.normPublicationName)(a.publicationName);
  const known = a.kept[a.siteKey] ?? [];
  const isKept = name !== null && a.starred.has(name) || known.some(n => a.starred.has(n));
  if (isKept) {
    const names = name !== null && !known.includes(name) ? [...known, name] : known;
    return {
      kind: 'kept',
      nextKept: {
        ...a.kept,
        [a.siteKey]: names
      }
    };
  }
  return {
    kind: a.purpose === 'subscribe' ? 'provisional' : 'ephemeral',
    nextKept: a.kept
  };
}

/** Re-decide a provisional site when its tab closes: kept if it got starred meanwhile, else the caller wipes it. */
function settleProvisional(a) {
  return containerFor({
    ...a,
    purpose: 'read'
  });
}

/**
 * Sites to wipe after the starred set changed. An EMPTY starred set wipes every kept
 * site, so a caller must not reconcile before the starred set has loaded.
 */
function reconcile(starred, kept) {
  const wipe = [];
  const nextKept = {};
  for (const [site, names] of Object.entries(kept)) {
    const still = names.filter(n => starred.has(n));
    if (still.length === 0) wipe.push(site);else nextKept[site] = still;
  }
  return {
    wipe,
    nextKept
  };
}
function parseObject(raw) {
  try {
    const v = JSON.parse(raw ?? '');
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function parseKeptSites(raw) {
  const out = {};
  for (const [site, names] of Object.entries(parseObject(raw))) {
    if (!Array.isArray(names)) continue;
    const clean = names.filter(n => typeof n === 'string' && n !== '');
    if (clean.length > 0) out[site] = clean;
  }
  return out;
}
const serializeKeptSites = kept => JSON.stringify(kept);
exports.serializeKeptSites = serializeKeptSites;
const MODES = ['off', 'reject', 'accept'];
const isMode = v => typeof v === 'string' && MODES.includes(v);
const parseCookieMode = raw => isMode(raw) ? raw : 'reject';
exports.parseCookieMode = parseCookieMode;
const parseGpc = raw => raw === 'true';
exports.parseGpc = parseGpc;
const PROTECTION_NAMES = exports.PROTECTION_NAMES = ['permissions', 'motionSensors', 'askBeforeOpen', 'dialogLimit', 'httpsUpgrade'];
/** The stored row lists only the protections turned OFF; a missing or unreadable row leaves every one on. */
function parseProtections(raw) {
  const off = parseObject(raw);
  return Object.fromEntries(PROTECTION_NAMES.map(n => [n, off[n] !== false]));
}
function parseCookieSiteModes(raw) {
  const out = {};
  for (const [site, mode] of Object.entries(parseObject(raw))) if (isMode(mode)) out[site] = mode;
  return out;
}
const serializeCookieSiteModes = m => JSON.stringify(m);
exports.serializeCookieSiteModes = serializeCookieSiteModes;
function parseResume(raw) {
  const o = parseObject(raw);
  if (typeof o.url !== 'string' || typeof o.siteKey !== 'string' || typeof o.at !== 'number') return null;
  const resume = {
    url: o.url,
    siteKey: o.siteKey,
    publicationName: typeof o.publicationName === 'string' ? o.publicationName : null,
    at: o.at
  };
  if (o.purpose === 'read' || o.purpose === 'subscribe') resume.purpose = o.purpose;
  return resume;
}
const serializeResume = r => JSON.stringify(r);

/** 'hybrid': the article's own text goes to Private cloud, the rest of the page to the phone's models. */
exports.serializeResume = serializeResume;
/**
 * Who translates page text. Null when the row was never written: the host decides the starting mode.
 * 'cloud' is what earlier builds stored for the all-cloud mode, and it reads as 'hybrid'.
 */
const parseBrowserTranslationMode = raw => raw === 'device' ? 'device' : raw === 'hybrid' || raw === 'cloud' ? 'hybrid' : null;
exports.parseBrowserTranslationMode = parseBrowserTranslationMode;