// "Trending this year": a country's list of long-running stories. It changes weekly, so it is kept on the
// device and asked at most once a day; an ask that fails counts, and leaves no list until the next day.
import { ArticleService } from '../article-service';
import { getSetting, setSetting } from '../database/services/setting-service';
import { alpha2ToAlpha3 } from '../explore/scopes';
import logger from '../logger';
import { serverLocaleFor } from '../publication-display-service';

export interface TrendingYearStory {
    /** In the reader's language, else English. */
    name: string;
    /** The English text a follow searches for. */
    searchText: string;
}

const KEY = 'trending_this_year';
const ASK_EVERY_MS = 24 * 60 * 60 * 1000;

type Kept = { key: string; at: number; stories: TrendingYearStory[] };

async function kept(): Promise<Kept | null> {
    try {
        return JSON.parse((await getSetting(KEY)) ?? 'null') as Kept | null;
    } catch {
        return null;
    }
}

/** `countryCode` is the reader's alpha-2 country. */
export async function trendingThisYear(countryCode: string, appLanguage: string): Promise<TrendingYearStory[]> {
    const country = alpha2ToAlpha3(countryCode) ?? countryCode;
    const language = serverLocaleFor(appLanguage);
    const key = `${country}:${language}`;
    const last = await kept();
    const age = last ? Date.now() - last.at : -1;
    if (last?.key === key && age >= 0 && age < ASK_EVERY_MS) return last.stories;

    let stories: TrendingYearStory[] = [];
    try {
        stories = await ArticleService.getTrendingThisYear(country, language);
    } catch (error) {
        logger.warn('[trending-year] list not loaded', { error: String(error) });
    }
    await setSetting(KEY, JSON.stringify({ key, at: Date.now(), stories }));
    return stories;
}
