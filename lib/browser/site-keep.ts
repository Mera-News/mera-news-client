// Which sites the in-app browser keeps cookies for. A site is kept while any
// publication on it is starred; everything else browses in a throwaway container.
// Pure: the caller loads and saves the settings rows and wipes the containers.

import { normPublicationName } from '@/lib/algorithms/geo-language-priority';

/** Site key to the normalized names of the starred publications served from it. */
export type KeptSites = Record<string, string[]>;
export type CookieMode = 'off' | 'reject' | 'accept';
export type KeepKind = 'kept' | 'provisional' | 'ephemeral';

export const BROWSER_KEPT_SITES_KEY = 'browser_kept_sites';
export const BROWSER_COOKIE_MODE_KEY = 'browser_cookie_mode';
export const BROWSER_GPC_KEY = 'browser_gpc';
export const BROWSER_PROTECTIONS_KEY = 'browser_protections';
export const BROWSER_COOKIE_SITE_MODES_KEY = 'browser_cookie_site_modes';
export const BROWSER_RESUME_KEY = 'browser_resume';
export const BROWSER_TRANSLATION_MODE_KEY = 'browser_translation_mode';

export interface KeepArgs {
  siteKey: string;
  publicationName?: string | null;
  /** Normalized preferredPublications. */
  starred: ReadonlySet<string>;
  kept: KeptSites;
  purpose?: 'read' | 'subscribe';
}

export function containerFor(a: KeepArgs): { kind: KeepKind; nextKept: KeptSites } {
  const name = normPublicationName(a.publicationName);
  const known = a.kept[a.siteKey] ?? [];
  const isKept = (name !== null && a.starred.has(name)) || known.some((n) => a.starred.has(n));
  if (isKept) {
    const names = name !== null && !known.includes(name) ? [...known, name] : known;
    return { kind: 'kept', nextKept: { ...a.kept, [a.siteKey]: names } };
  }
  return { kind: a.purpose === 'subscribe' ? 'provisional' : 'ephemeral', nextKept: a.kept };
}

/** Re-decide a provisional site when its tab closes: kept if it got starred meanwhile, else the caller wipes it. */
export function settleProvisional(a: Omit<KeepArgs, 'purpose'>): { kind: 'kept' | 'ephemeral'; nextKept: KeptSites } {
  return containerFor({ ...a, purpose: 'read' }) as { kind: 'kept' | 'ephemeral'; nextKept: KeptSites };
}

/**
 * Sites to wipe after the starred set changed. An EMPTY starred set wipes every kept
 * site, so a caller must not reconcile before the starred set has loaded.
 */
export function reconcile(starred: ReadonlySet<string>, kept: KeptSites): { wipe: string[]; nextKept: KeptSites } {
  const wipe: string[] = [];
  const nextKept: KeptSites = {};
  for (const [site, names] of Object.entries(kept)) {
    const still = names.filter((n) => starred.has(n));
    if (still.length === 0) wipe.push(site);
    else nextKept[site] = still;
  }
  return { wipe, nextKept };
}

function parseObject(raw: string | null | undefined): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(raw ?? '');
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function parseKeptSites(raw: string | null | undefined): KeptSites {
  const out: KeptSites = {};
  for (const [site, names] of Object.entries(parseObject(raw))) {
    if (!Array.isArray(names)) continue;
    const clean = names.filter((n): n is string => typeof n === 'string' && n !== '');
    if (clean.length > 0) out[site] = clean;
  }
  return out;
}

export const serializeKeptSites = (kept: KeptSites): string => JSON.stringify(kept);

const MODES: readonly string[] = ['off', 'reject', 'accept'];
const isMode = (v: unknown): v is CookieMode => typeof v === 'string' && MODES.includes(v);

export const parseCookieMode = (raw: string | null | undefined): CookieMode => (isMode(raw) ? raw : 'reject');

export const parseGpc = (raw: string | null | undefined): boolean => raw === 'true';

export const PROTECTION_NAMES = ['permissions', 'motionSensors', 'askBeforeOpen', 'dialogLimit', 'httpsUpgrade'] as const;
export type ProtectionName = (typeof PROTECTION_NAMES)[number];
export type Protections = Record<ProtectionName, boolean>;

/** The stored row lists only the protections turned OFF; a missing or unreadable row leaves every one on. */
export function parseProtections(raw: string | null | undefined): Protections {
  const off = parseObject(raw);
  return Object.fromEntries(PROTECTION_NAMES.map((n) => [n, off[n] !== false])) as Protections;
}

export function parseCookieSiteModes(raw: string | null | undefined): Record<string, CookieMode> {
  const out: Record<string, CookieMode> = {};
  for (const [site, mode] of Object.entries(parseObject(raw))) if (isMode(mode)) out[site] = mode;
  return out;
}

export const serializeCookieSiteModes = (m: Record<string, CookieMode>): string => JSON.stringify(m);

export interface BrowserResume { url: string; siteKey: string; publicationName: string | null; at: number; purpose?: KeepArgs['purpose'] }

export function parseResume(raw: string | null | undefined): BrowserResume | null {
  const o = parseObject(raw);
  if (typeof o.url !== 'string' || typeof o.siteKey !== 'string' || typeof o.at !== 'number') return null;
  const resume: BrowserResume = { url: o.url, siteKey: o.siteKey, publicationName: typeof o.publicationName === 'string' ? o.publicationName : null, at: o.at };
  if (o.purpose === 'read' || o.purpose === 'subscribe') resume.purpose = o.purpose;
  return resume;
}

export const serializeResume = (r: BrowserResume): string => JSON.stringify(r);

/** 'hybrid': the article's own text goes to Private cloud, the rest of the page to the phone's models. */
export type BrowserTranslationMode = 'device' | 'hybrid';

/**
 * Who translates page text. Null when the row was never written: the host decides the starting mode.
 * 'cloud' is what earlier builds stored for the all-cloud mode, and it reads as 'hybrid'.
 */
export const parseBrowserTranslationMode = (raw: unknown): BrowserTranslationMode | null =>
  raw === 'device' ? 'device' : raw === 'hybrid' || raw === 'cloud' ? 'hybrid' : null;
