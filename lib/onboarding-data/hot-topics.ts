// The headlines the hottest-stories ask is built from: a news page's own headline cards, in English
// where the article has an English title.
import { followSearchText } from '../tracking/follow-search-text';
import { pageGroup, titleOf, type OnboardingNewsGroup } from './news-groups';

/** Headlines sent per list, the client's cap. */
export const HOT_HEADLINES = 12;

/** The headlines sent, each with the number of publications on its story (0 when the server gave none). */
export function hotHeadlines(groups: readonly OnboardingNewsGroup[], kind: 'world' | 'country', max = HOT_HEADLINES): { title: string; publisherCount: number }[] {
    const cards = pageGroup(groups, kind)?.cards ?? [];
    return cards
        .flatMap((c) => {
            const title = c.kind === 'headline' ? titleOf(c.article) : null;
            return c.kind === 'headline' && title ? [{ title, publisherCount: c.publisherCount ?? 0 }] : [];
        })
        .slice(0, max);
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

const storyWords = (text: string): string[] => followSearchText(text).toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

// The same words, or all the longer words of one (two at least) inside the other.
// shortcut: wording only, so a paraphrase shows twice and text without spaces matches only whole.
const sameStory = (a: string, b: string): boolean => {
    const [x, y] = [storyWords(a), storyWords(b)];
    if (x.join(' ') === y.join(' ')) return true;
    const long = (w: string[]) => w.filter((word) => word.length > 2);
    const [few, many] = [long(x), long(y)].sort((p, q) => p.length - q.length);
    return few.length > 1 && few.every((word) => many.includes(word));
};

/** The year's stories that no Trending now row already shows, by the name on screen or the English one. */
export function storiesNotTrending<S extends { name: string; searchText: string }>(
    year: readonly S[],
    trending: readonly string[],
): S[] {
    return year.filter((s) => !trending.some((label) => sameStory(label, s.name) || sameStory(label, s.searchText)));
}
