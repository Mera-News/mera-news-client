// The headlines the hottest-stories ask is built from: a news page's own headline cards, in English
// where the article has an English title.
import { pageGroup, titleOf, type OnboardingNewsGroup } from './news-groups';

/** Headlines sent per list, the client's cap. */
export const HOT_HEADLINES = 12;

/** The headlines sent, each with the number of publications on its story (0 when the server gave none). */
export function hotHeadlines(groups: readonly OnboardingNewsGroup[], kind: 'world' | 'country'): { title: string; publisherCount: number }[] {
    const cards = pageGroup(groups, kind)?.cards ?? [];
    return cards
        .flatMap((c) => {
            const title = c.kind === 'headline' ? titleOf(c.article) : null;
            return c.kind === 'headline' && title ? [{ title, publisherCount: c.publisherCount ?? 0 }] : [];
        })
        .slice(0, HOT_HEADLINES);
}

export function hotTopicHeadlines(groups: readonly OnboardingNewsGroup[], kind: 'world' | 'country'): string[] {
    return hotHeadlines(groups, kind).map((h) => h.title);
}

/**
 * The stories built on a real headline (`headline` as `suggestHotStories` numbers them), the most
 * covered first, the country's and the world's in turn so neither is buried. `country` and `world` are
 * the publication counts of the headlines sent, in order.
 */
export function trendingStories(
    stories: readonly { label: string; headline: number }[],
    country: readonly number[],
    world: readonly number[],
): string[] {
    const ranked = (from: number, counts: readonly number[]) =>
        stories
            .filter((s) => s.headline > from && s.headline <= from + counts.length)
            .sort((a, b) => counts[b.headline - from - 1] - counts[a.headline - from - 1]);
    const here = ranked(0, country);
    const there = ranked(country.length, world);
    return Array.from({ length: Math.max(here.length, there.length) }, (_, i) => [here[i], there[i]])
        .flat()
        .flatMap((s) => (s ? [s.label] : []));
}
