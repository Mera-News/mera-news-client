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

// The first and last word; text written without spaces has its last two characters.
const wordsOf = (label: string): string[] => {
    const words = label.toLowerCase().split(/\s+/);
    if (words.length > 1) return [`^${words[0]}`, `${words[words.length - 1]}$`];
    return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(label) ? [`${label.slice(-2)}$`] : [];
};

/**
 * Drops the prompt's places even when the model gave one a headline number. They are hints 3, 6 and 9
 * (or numbered 0), each a name plus the word for news, so a word two of those share marks a place.
 * shortcut: a lone bare name ("Utrecht") passes; that needs a gazetteer.
 */
function withoutPlaces<S extends { label: string; headline: number }>(stories: readonly S[]): S[] {
    const seen = new Set<string>();
    const shared = new Set<string>();
    stories.forEach((s, i) => {
        if (s.headline !== 0 && ![2, 5, 8].includes(i)) return;
        for (const w of wordsOf(s.label)) (seen.has(w) ? shared : seen).add(w);
    });
    return stories.filter((s) => !wordsOf(s.label).some((w) => shared.has(w)));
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
    const real = withoutPlaces(stories);
    const ranked = (from: number, counts: readonly number[]) =>
        real
            // One row per headline, Mera's first: a second is mostly a place or a restatement.
            .filter((s, i, all) => s.headline > from && s.headline <= from + counts.length && all.findIndex((o) => o.headline === s.headline) === i)
            .sort((a, b) => counts[b.headline - from - 1] - counts[a.headline - from - 1]);
    const here = ranked(0, country);
    const there = ranked(country.length, world);
    return Array.from({ length: Math.max(here.length, there.length) }, (_, i) => [here[i], there[i]])
        .flat()
        .flatMap((s) => (s ? [s.label] : []));
}
