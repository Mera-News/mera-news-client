// Onboarding's data seam against the in-memory database: the answers it writes, the counts and steps it
// reads back, and the card plan a fact page commits through.
import { firstValueFrom } from 'rxjs';

import { searchSourceCountries } from '@/lib/algorithms/country-search';
import { commitFactCard, factCardPlan, readReplaceTarget } from '@/lib/chat-session/cards/fact-card-plan';
import { getFacts } from '@/lib/database/services/fact-service';
import { ownCountry } from '@/lib/news-harness/persona-management/fact-places';
import { runGeoDerivationSweep } from '@/lib/database/services/geo-derivation-service';
import { getSetting, setSetting } from '@/lib/database/services/setting-service';
import { getAll as getAllLocations, getRemovedPlaceKeys } from '@/lib/database/services/location-service';
import { seedOlderPlace } from '@/test/helpers/older-place';
import database from '@/lib/database';
import { useAppLanguageStore } from '@/lib/stores/app-language-store';
import { CANONICAL_LOCATION_KEY } from '@/lib/mera-harness/core/combined-fact';
import {
  confirmOnboardingFact,
  factChoiceFor,
  pickOnboardingFollow,
  saveCountryFact,
  saveOnboardingCountry,
  saveOnboardingFact,
  takeBackOnboardingFact,
} from '@/lib/onboarding-data/answers';
import { __resetOnboardingBackgroundForTests, releaseCountryRow } from '@/lib/onboarding-data/background';
import { isOnboardingDone, ONBOARDING_DONE_SETTING_KEY } from '@/lib/onboarding-data/done';
import { observeOnboardingCounts, readOnboardingStep, writeOnboardingStep } from '@/lib/onboarding-data/progress';
import { resetPickSlots } from '@/lib/onboarding-data/slots';
import { firstUnmetStep, isOnboardingStepId, resolveStep } from '@/lib/onboarding-data/steps';

jest.setTimeout(30_000);

const counts = () => firstValueFrom(observeOnboardingCounts());
const statements = async () => (await getFacts()).map((f) => f.statement).sort();
const slots = async () => JSON.parse((await getSetting('onboarding_pick_slots')) ?? '{}') as Record<string, string>;

beforeEach(() => {
  __resetOnboardingBackgroundForTests();
  resetPickSlots();
});

// A home fact starts the module-wide geo sweep: let it end before the next test's database reset.
afterEach(async () => {
  await runGeoDerivationSweep();
});

describe('country', () => {
  it('saves the country as a location row only, and a new country replaces it', async () => {
    await saveOnboardingCountry('nl');
    expect((await counts()).country).toBe('NL');
    expect(await statements()).toEqual([]);

    await saveOnboardingCountry('BE');
    expect((await counts()).country).toBe('BE');
    expect(await statements()).toEqual([]);
  });

  it('a news country is a row of its own role and never a home', async () => {
    await saveOnboardingCountry('NL');
    await saveCountryFact();

    expect(await statements()).toEqual([]);
    expect((await getAllLocations()).map((l) => [l.countryCode, l.role])).toEqual([['NL', 'news']]);
    expect(ownCountry([], await getAllLocations())).toBeNull();
    expect((await counts()).country).toBe('NL');
  });

  it('a news answer never deletes or rewrites a home row an older build wrote', async () => {
    const home = await seedOlderPlace({ countryCode: 'IN', city: null, role: 'place' });
    await saveOnboardingCountry('NL');
    await saveOnboardingCountry('IN');
    await saveOnboardingCountry('BE');

    const rows = (await getAllLocations()).map((l) => [l.countryCode, l.role]).sort();
    expect(rows).toEqual([['BE', 'news'], ['IN', 'place']]);
    expect((await getAllLocations()).map((l) => l.id)).toContain(home.id);
    expect((await counts()).country).toBe('BE');
  });

  it('a home row an older build wrote still writes the home fact, and a new country replaces it', async () => {
    await seedOlderPlace({ countryCode: 'NL', city: null, role: 'place' });
    await saveOnboardingCountry('NL');
    await saveCountryFact();
    expect(await statements()).toEqual(['Lives in the Netherlands']);

    await saveCountryFact('BE', 'NL');
    expect(await statements()).toEqual(['Lives in Belgium']);
  });

  it('an older family or Sources row is never the country: it stays, and the country step and home fact skip it', async () => {
    const family = await seedOlderPlace({ countryCode: 'IN', city: null, role: 'family' });
    expect((await counts()).country).toBeNull();
    await saveCountryFact();
    expect(await statements()).toEqual([]);

    await saveOnboardingCountry('NL');
    await saveOnboardingCountry('BE');

    expect((await counts()).country).toBe('BE');
    expect((await getAllLocations()).map((l) => l.id)).toContain(family.id);
    expect(await getRemovedPlaceKeys()).toEqual(new Set());
  });

  it('picking a country another writer already holds makes that row the country, and a repeat changes nothing', async () => {
    const derived = await seedOlderPlace({ countryCode: 'IN', city: 'Bhopal', provenance: 'llm', role: 'home' });

    await saveOnboardingCountry('IN');
    await saveOnboardingCountry('IN');

    expect((await counts()).country).toBe('IN');
    expect((await getAllLocations()).map((l) => [l.id, l.city, l.provenance])).toEqual([[derived.id, null, 'user']]);
  });

  it('releases an older home row for its city row, never a news country', async () => {
    const { factId } = await saveOnboardingFact('Lives in Amsterdam', { attribute: CANONICAL_LOCATION_KEY, skillId: 'topics/residence' });
    await seedOlderPlace({ countryCode: 'NL', city: 'Amsterdam', role: 'home', sourceFactId: factId });
    await seedOlderPlace({ countryCode: 'NL', city: null, role: 'place' });

    expect(await releaseCountryRow()).toBe(1);
    expect((await counts()).country).toBe('NL');

    await saveOnboardingCountry('BE');
    await seedOlderPlace({ countryCode: 'BE', city: 'Gent', role: 'home', sourceFactId: factId });
    expect(await releaseCountryRow()).toBe(0);
  });

  it('saveCountryFact does nothing with no country on file', async () => {
    await saveCountryFact();
    expect(await statements()).toEqual([]);
  });

  it('keeps a home the reader typed', async () => {
    await saveOnboardingFact('Lives in Amsterdam', { attribute: CANONICAL_LOCATION_KEY, skillId: 'topics/residence' });
    await saveOnboardingCountry('NL');
    await saveCountryFact();
    expect(await statements()).toEqual(['Lives in Amsterdam']);
  });
});

describe('steps', () => {
  it('reads the stored step back and resolves a fact news page with no fact to its ask page', async () => {
    await writeOnboardingStep('fact2News');
    const step = await readOnboardingStep(isOnboardingStepId);
    expect(step).toBe('fact2News');
    expect(resolveStep(step!, await counts())).toBe('fact2');

    await writeOnboardingStep('not-a-step');
    expect(await readOnboardingStep(isOnboardingStepId)).toBeNull();
  });

  it('starts on World with nothing saved, then at the first unmet minimum', async () => {
    expect(firstUnmetStep(await counts())).toBe('world');
    await saveOnboardingCountry('NL');
    expect(firstUnmetStep(await counts())).toBe('followIntro');
  });
});

describe('done', () => {
  it('counts a device with facts and no row as done, and writes the row', async () => {
    expect(await isOnboardingDone()).toBe(false);
    await saveOnboardingFact('Works as a nurse');
    expect(await isOnboardingDone()).toBe(true);
    expect(await getSetting(ONBOARDING_DONE_SETTING_KEY)).toBe('true');
  });

  it('never migrates a flow that was opened', async () => {
    await setSetting(ONBOARDING_DONE_SETTING_KEY, 'false');
    await saveOnboardingFact('Works as a nurse');
    expect(await isOnboardingDone()).toBe(false);
  });
});

describe('follow', () => {
  it('follows the pick and records it as the page slot; another pick replaces it', async () => {
    await pickOnboardingFollow('follow1', { label: 'War in Ukraine', search: 'War in Ukraine' }, undefined);
    expect((await counts()).follows).toBe(1);
    const first = (await slots()).follow1;
    expect(first).toEqual(expect.any(String));

    await pickOnboardingFollow(
      'follow1',
      { label: 'Gaza ceasefire talks', search: 'Gaza ceasefire talks' },
      { label: 'War in Ukraine', search: 'War in Ukraine' },
    );
    expect((await counts()).follows).toBe(1);
    expect((await slots()).follow1).not.toBe(first);
  });

  it('searches without filler words and keeps the words picked as the label', async () => {
    await pickOnboardingFollow('follow1', { label: 'Bhopal water news', search: 'Bhopal water news' }, undefined);
    const [topic] = (await database.get('topics').query().fetch()) as unknown as { text: string }[];
    expect(topic.text).toBe('Bhopal water');
    const [story] = (await database.get('tracked_stories').query().fetch()) as unknown as { llmHeadline: string; topicText: string }[];
    expect(story.llmHeadline).toBe('Bhopal water news');
    // A re-pick of the same row is the same follow.
    await pickOnboardingFollow(
      'follow1',
      { label: 'Bhopal water news', search: 'Bhopal water news' },
      { label: 'Bhopal water news', search: story.topicText },
    );
    expect((await counts()).follows).toBe(1);
  });
});

describe('follow label language', () => {
  it('stamps the follow with the app language', async () => {
    useAppLanguageStore.setState({ appLanguage: 'de' });
    try {
      await pickOnboardingFollow('follow1', { label: 'Krieg in der Ukraine', search: 'War in Ukraine' }, undefined);
    } finally {
      useAppLanguageStore.setState({ appLanguage: 'en' });
    }
    const rows = await database.get('tracked_stories').query().fetch();
    expect(rows.map((r) => (r as unknown as { labelLanguage: string | null }).labelLanguage)).toEqual(['de']);
  });
});

describe('fact card', () => {
  it('reads a home as a replace of the country fact, and taking it back restores the country fact', async () => {
    await saveOnboardingCountry('NL');
    await saveCountryFact('NL');
    const facts = (await getFacts()).map((f) => ({ id: f.id, statement: f.statement, attribute: f.questionnaireAttribute ?? null }));
    const countryFact = facts[0];

    const choice = factChoiceFor('Lives in Amsterdam', facts, { typed: 'I live in Amsterdam', skillId: 'topics/residence' });
    expect(choice).toEqual({ attribute: CANONICAL_LOCATION_KEY, replacesFactId: countryFact.id });
    // Someone else's home is never the reader's.
    expect(factChoiceFor('Lives in Amsterdam', facts, { typed: 'My son lives in Amsterdam' }).replacesFactId).toBeNull();

    const replaces = await readReplaceTarget(countryFact.id);
    expect(replaces).toEqual({ statement: 'Lives in the Netherlands', topicCount: expect.any(Number), attribute: CANONICAL_LOCATION_KEY });
    const plan = factCardPlan({
      role: { landing: true, skillId: 'topics/residence', asTyped: false },
      hostAttribute: choice.attribute,
      topicSkillId: null,
      replacesFactId: choice.replacesFactId,
      replaces,
    });
    expect(plan).toMatchObject({ isReplace: true, acceptBlocked: false, canKeepBoth: false, keepBothOffered: true });

    const { resolution } = await commitFactCard({
      statement: 'Lives in Amsterdam',
      questionnaireAttribute: plan.questionnaireAttribute,
      replacesFactId: choice.replacesFactId,
      isReplace: plan.isReplace,
      skillId: plan.skillId,
      mode: 'replace-or-add',
      replaces,
    });
    expect(resolution).toMatchObject({ outcome: 'replaced', statement: 'Lives in Amsterdam' });
    expect(await statements()).toEqual(['Lives in Amsterdam']);

    if (resolution.outcome !== 'replaced') throw new Error('not a replace');
    await takeBackOnboardingFact(resolution.factId!, resolution.replaced);
    expect(await statements()).toEqual(['Lives in the Netherlands']);
  });

  it('a plain row on a home card adds without replacing', () => {
    const plan = factCardPlan({
      role: { landing: false, skillId: null, asTyped: true },
      hostAttribute: CANONICAL_LOCATION_KEY,
      topicSkillId: null,
      replacesFactId: 'f1',
      replaces: null,
    });
    expect(plan).toEqual({
      questionnaireAttribute: null,
      skillId: null,
      isReplace: false,
      acceptBlocked: false,
      canKeepBoth: false,
      keepBothOffered: false,
    });
  });

  it('confirming a fact records its slot and removes the fact the page held before', async () => {
    const { factId: old } = await saveOnboardingFact('Works as a nurse');
    const { factId } = await saveOnboardingFact('Works as a midwife');
    await confirmOnboardingFact('fact1', factId, old);
    expect((await slots()).fact1).toBe(factId);
    expect(await statements()).toEqual(['Works as a midwife']);
  });
});

describe('country search', () => {
  it('finds the Netherlands from the start of its English name', () => {
    expect(searchSourceCountries('neth', 'en').map((h) => h.alpha2)).toContain('NL');
  });
});
