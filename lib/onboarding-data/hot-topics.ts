// The headlines the hottest-stories ask is built from: a news page's own headline cards, in English
// where the article has an English title.
import { pageGroup, titleOf, type OnboardingNewsGroup } from './news-groups';

/** Headlines sent per list, the client's cap. */
export const HOT_HEADLINES = 12;

export function hotTopicHeadlines(groups: readonly OnboardingNewsGroup[], kind: 'world' | 'country'): string[] {
    const cards = pageGroup(groups, kind)?.cards ?? [];
    return cards.flatMap((c) => (c.kind === 'headline' ? [titleOf(c.article)] : [])).slice(0, HOT_HEADLINES);
}
