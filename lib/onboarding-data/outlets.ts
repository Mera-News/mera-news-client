// The outlets the "I read" step offers as masthead rows: first the publishers already seen during
// onboarding (headlines, follow and fact rows) that publish in the reader's language, then a fill from
// the home country's publishers, at most 12. Pure: the host fetches the fill and resolves seen names.
import { normalizePrefName } from '@/lib/algorithms/publication-pref-level';
import { baseLang } from '@/lib/algorithms/geo-language-priority';
import type { NewsPublisher } from '@/lib/generated/graphql-types';

import type { OnboardingNewsGroup } from './news-groups';

export const OUTLET_CAP = 12;

export type Outlet = { id: string; name: string; countryCode: string };
/** A publication name seen on a card, with the country its source publishes from. */
export type Seed = { name: string; country: string | null };

const outletOf = (p: { _id: string; name: string; country_code: string }): Outlet => ({
  id: p._id,
  name: p.name,
  countryCode: p.country_code,
});

/** Publications on the phone's onboarding cards, first-seen order, in the reader's language only. */
export function seedNames(groups: readonly OnboardingNewsGroup[], languageBase: string | null): Seed[] {
  const seeds: (Seed & { language: string | null })[] = [];
  for (const g of groups) {
    for (const c of g.cards) {
      if (c.kind === 'headline') {
        const source = c.article.publicationSource;
        if (source?.publication_name)
          seeds.push({ name: source.publication_name, country: source.country_code || null, language: c.article.original_language_code ?? null });
      } else if (c.suggestion.publication_name) {
        seeds.push({ name: c.suggestion.publication_name, country: c.suggestion.country_code, language: c.suggestion.language_code });
      }
    }
  }
  return seeds.filter((s) => baseLang(s.language) === languageBase).map(({ name, country }) => ({ name, country }));
}

const publishesIn = (p: NewsPublisher, languageBase: string | null) =>
  !languageBase ||
  p.publicationSources.some(
    (s) =>
      baseLang(s.feed_language_code ?? s.detected_language_code) === languageBase ||
      baseLang(s.detected_language_code) === languageBase,
  );

/** (1) the seen publishers that resolve to a known publisher, then (2) the country fill, no duplicates, capped. */
export function orderOutlets(
  names: readonly string[],
  known: ReadonlyMap<string, Outlet>,
  fill: readonly NewsPublisher[],
  languageBase: string | null,
): Outlet[] {
  const out: Outlet[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  const add = (o: Outlet) => {
    const key = normalizePrefName(o.name);
    if (ids.has(o.id) || keys.has(key)) return;
    ids.add(o.id);
    keys.add(key);
    out.push(o);
  };
  for (const name of names) {
    const o = known.get(normalizePrefName(name));
    if (o) add(o);
  }
  for (const p of fill) if (publishesIn(p, languageBase)) add(outletOf(p));
  return out.slice(0, OUTLET_CAP);
}
