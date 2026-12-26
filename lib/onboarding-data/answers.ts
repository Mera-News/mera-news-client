// Every onboarding answer is written through the app's existing writers, the moment it is given:
//   country -> a `locations` home row with no city, and the keyed home fact "Lives in <country>" (the one the
//              home chip writes), so a home typed later is offered as its replacement. A home already
//              on file gets no country fact; the fact pages do not count it (progress.ts).
//   follow  -> a tracked topic plus a `tracked_stories` row (`trackStoryWithProposal`)
//   fact    -> `commitFactChoices`, which also starts topic generation
// Sources and notification hours are written by their own screens (publication preferences,
// `pending-notification-hours.ts`); this module only reads the sources back.
import { firstValueFrom } from 'rxjs';

import { commitFactChoices, type FactChoiceCommit } from '@/lib/chat-tools/fact-commit';
import type { FeedbackSubject } from '@/lib/tracking/feedback-subject';
import { addUserLocation, deleteUserLocation } from '@/lib/database/services/location-persona-actions';
import { deleteFact, getFacts } from '@/lib/database/services/fact-service';
import { getAll as getAllLocations, setPlaceRemoved } from '@/lib/database/services/location-service';
import logger from '@/lib/logger';
import { CANONICAL_LOCATION_KEY } from '@/lib/mera-harness/core/combined-fact';
import { isRelationalStatement } from '@/lib/mera-harness/core/fact-subject';
// Deep import as useHomeCountryChip does: the barrel does not export the loop's home rules.
import { currentHomeFact, isHomeEntry, withExactKey } from '@/lib/mera-harness/core/fact-normalise';
import { normalizeTopicText } from '@/lib/database/services/topic-service';
import { observeActive as observeActiveStories } from '@/lib/database/services/tracked-story-service';
import { makeFollowStorySubject } from '@/lib/news-harness/follow-story';
import { useAppLanguageStore } from '@/lib/stores/app-language-store';
import { deleteTrackedStoryById, trackStoryWithProposal } from '@/lib/tracking/track-actions';

import { kickOnboardingFeedSync } from './background';
import { NEWS_ROLE, isNewsRow, isOwnCountryRow } from '@/lib/algorithms/place-order';
import { countryFactStatement, isCountryRow } from './progress';
import { writeSlot } from './slots';

/**
 * The country the reader wants news from, alpha-2: a location row only, never a home. A change removes
 * the earlier news row. An older build's home row is never removed or rewritten: for the same country
 * it stands for the answer, so no news row is added beside it.
 */
export async function saveOnboardingCountry(alpha2: string): Promise<void> {
    const code = alpha2.trim().toUpperCase();
    const rows = (await getAllLocations()).filter(isCountryRow);
    const here = rows.filter((row) => row.countryCode.toUpperCase() === code);
    for (const row of rows.filter(isNewsRow)) {
        if (here.includes(row)) continue;
        await deleteUserLocation(row);
        // A corrected answer is not a removed place: facts may still bring that country back.
        await setPlaceRemoved(row.countryCode, null, false);
    }
    // `addUserLocation` merges by country, so beside a home row it would turn the home into news.
    if (here.length === 0) await addUserLocation({ countryCode: code, role: NEWS_ROLE });
    // A place alone drives a sync: the country's headlines start downloading and being read now.
    kickOnboardingFeedSync();
}

/** A relative named before the residence verb: "My son lives in Amsterdam" is not the reader's home. */
const RESIDENCE_VERB = /\b(?:live|lives|living|reside|resides|moved|based)\b/i;
function namesSomeoneElse(typed: string): boolean {
    const verb = RESIDENCE_VERB.exec(typed);
    return isRelationalStatement(verb ? typed.slice(0, verb.index) : typed);
}

/**
 * How a reading lands on the fact page's card, by the chat loop's own rules: a home statement carries the
 * home key and replaces the reader's current home (the country step's fact, or one typed earlier).
 * The model may drop the relative from someone else's home ("Lives in Amsterdam" for "My son lives in
 * Amsterdam"), so the typed words and the reading's kind can each veto a home.
 */
export function factChoiceFor(
    statement: string,
    facts: readonly { id: string; statement: string; attribute: string | null }[],
    reading: { typed: string; skillId?: string | null },
): { attribute: string | null; replacesFactId: string | null } {
    const entry = withExactKey({ statement, questionnaire_attribute: '' });
    // Only a reading Mera filed as a home or an origin can be one: a trip came back as "Lives in Lisbon on holiday".
    const notAHome = !!reading.skillId && reading.skillId !== 'topics/residence' && reading.skillId !== 'topics/origin';
    if (!isHomeEntry(entry) || notAHome || namesSomeoneElse(reading.typed)) {
        return { attribute: null, replacesFactId: null };
    }
    const home = currentHomeFact(
        facts.map((f) => ({ id: f.id, statement: f.statement, attribute: f.attribute ?? undefined })),
        statement,
    );
    return { attribute: CANONICAL_LOCATION_KEY, replacesFactId: home?.id ?? null };
}

/**
 * The home fact for a country: added when no home is on file, replaced when it was the earlier country's.
 * With no `alpha2` it reads an older build's home row, and does nothing without one: a news country is
 * not a home.
 */
export async function saveCountryFact(alpha2?: string, previousCode: string | null = null): Promise<void> {
    const code = (alpha2 ?? (await getAllLocations()).find(isOwnCountryRow)?.countryCode ?? '').trim().toUpperCase();
    if (!code) return;
    const statement = countryFactStatement(code);
    if (!statement) return;
    const home = (await getFacts()).find((f) => f.questionnaireAttribute === CANONICAL_LOCATION_KEY);
    if (home?.statement === statement) return;
    // A home the reader gave themselves stays; only the earlier country's own fact is replaced.
    if (home && (!previousCode || home.statement !== countryFactStatement(previousCode))) return;
    await commitFactChoices([
        {
            statement,
            questionnaire: { attribute: CANONICAL_LOCATION_KEY },
            skillId: 'topics/residence',
            ...(home ? { replaces: home.id } : {}),
        },
    ]);
}

/** The active followed story for this search text, if any. Free-text follows have no article to dedupe on. */
async function findFollowed(searchText: string) {
    const key = normalizeTopicText(searchText);
    const stories = await firstValueFrom(observeActiveStories());
    return stories.find((s) => s.topicText != null && normalizeTopicText(s.topicText) === key) ?? null;
}

/** Follow a story from text. A second tap on the same text answers 'already'. */
export async function followOnboardingStory(scope: {
    label: string;
    searchText: string;
}): Promise<'followed' | 'already' | 'skipped'> {
    if (await findFollowed(scope.searchText)) return 'already';
    // trackStoryWithProposal starts the follow's feed sync itself. The label is written in the
    // app language (the follow prompt asks for it), so an English one needs no conversion.
    const labelLanguage = useAppLanguageStore.getState().appLanguage;
    return trackStoryWithProposal(makeFollowStorySubject() as FeedbackSubject, { ...scope, labelLanguage });
}

/** The id of the active followed story for this search text, if any (a page records which it holds). */
export async function followedStoryId(searchText: string): Promise<string | null> {
    return (await findFollowed(searchText))?.id ?? null;
}

/** Undo a follow when its chip is removed: the story row goes and its topic is retired. */
export async function unfollowOnboardingStory(searchText: string): Promise<boolean> {
    const story = await findFollowed(searchText);
    return story ? deleteTrackedStoryById(story.id) : true;
}

/**
 * Save one fact directly: the fact page's card commits a typed fact itself, so this puts back a home the
 * card replaced when the reader goes back. `commitFactChoices` starts the fact's topic generation.
 */
export async function saveOnboardingFact(
    statement: string,
    opts: { skillId?: string; attribute?: string | null } = {},
): Promise<{ factId: string }> {
    const choice: FactChoiceCommit = { statement };
    if (opts.skillId) choice.skillId = opts.skillId;
    if (opts.attribute) choice.questionnaire = { attribute: opts.attribute };
    const { savedFacts } = await commitFactChoices([choice]);
    const saved = savedFacts[0];
    if (!saved) throw new Error('fact not saved');
    return { factId: saved.id };
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * A follow page's pick: follow the story, record it as the page's slot, then remove the story the page held
 * before when the reader picked another (a re-pick keeps it). Throws when the follow was not saved.
 */
export async function pickOnboardingFollow(
    slot: 'follow1' | 'follow2',
    choice: { label: string; search: string },
    previous: { label: string; search: string | null } | undefined,
): Promise<void> {
    const result = await followOnboardingStory({ label: choice.label, searchText: choice.search });
    if (result === 'skipped') throw new Error('follow skipped');
    const id = await followedStoryId(choice.search);
    if (id) await writeSlot(slot, id);
    // An edited later visit: the old story goes now that its replacement exists.
    if (previous && norm(previous.search ?? previous.label) !== norm(choice.search)) {
        await unfollowOnboardingStory(previous.search ?? previous.label).catch((error: unknown) =>
            logger.warn('[onboarding] replaced follow not removed', { error: String(error) }),
        );
    }
}

/** Delete a fact a fact page saved, and put back the home it replaced. Never throws. */
export async function takeBackOnboardingFact(
    id: string,
    home: { statement: string; attribute: string | null } | null,
): Promise<void> {
    try {
        await deleteFact(id);
        if (home) await saveOnboardingFact(home.statement, { attribute: home.attribute, skillId: 'topics/residence' });
    } catch (error) {
        logger.warn('[onboarding] fact not undone', { error: String(error) });
    }
}

/** A fact page's confirmed fact: record it as the page's slot, then remove the fact the page held before. */
export async function confirmOnboardingFact(slot: 'fact1' | 'fact2', factId: string, previousId?: string): Promise<void> {
    await writeSlot(slot, factId);
    // An edited later visit: the old fact goes now that its replacement is confirmed.
    if (previousId && previousId !== factId) {
        await Promise.resolve(deleteFact(previousId)).catch((error: unknown) =>
            logger.warn('[onboarding] replaced fact not removed', { error: String(error) }),
        );
    }
}
