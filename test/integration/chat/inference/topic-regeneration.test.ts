// One-time regeneration of fact-made topics after a topic-generation version bump. The sweep queues
// one regenerate-mode topic_gen job per fact owing it; the real handler runs each; an old fact-made
// topic is retired only after that fact's new topics landed; the setting is stamped once every fact
// is done. Only the model, at the gateway edge, is faked.
import database from '@/lib/database';
import { addFact, getFacts, isFactTopicsAuto, patchMetadata, readHomeLine, replaceFact, setFactTopicsAuto } from '@/lib/database/services/fact-service';
import { saveOnboardingCountry } from '@/lib/onboarding-data/answers';
import { notifyMeraAiAccessChange } from '@/lib/subscription/ai-access-gate';
import { isComboPending, runEndOfPassRefresh } from '@/lib/database/services/combo-pass-service';
import { getSetting, setSetting } from '@/lib/database/services/setting-service';
import { recordDecline } from '@/lib/database/services/topic-decline-service';
import { createTopics, getByFact, setWeight } from '@/lib/database/services/topic-service';
import {
  TOPIC_GENERATION_VERSION,
  TOPIC_GENERATION_VERSION_KEY,
  catchUpTopicRegeneration,
  ensureTopicsRegenerated,
  regenerateForHomeChange,
} from '@/lib/database/services/topic-regeneration-service';
import { trackStory } from '@/lib/database/services/tracked-story-service';
import { handleTopicGenJob, type TopicGenPayload } from '@/lib/inference/handlers/topic-gen-handler';
import { ProcessingMode } from '@/lib/generated/graphql-types';
import { AppScheduler } from '@/lib/scheduler/AppScheduler';
import { useForYouStore } from '@/lib/stores/for-you-store';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { gatewayCalls, mockGateway, server } from '@/test/helpers';
import { loadSkill } from '@/lib/mera-harness';
import { testHost } from '@/test/helpers/platform-host';
import { installLlama } from '@/test/integration/chat/_helpers';
import { bareRow, idsInDb } from '@/test/integration/data/services/suggestions/support';
import { exportDevice, importInto } from '@/test/integration/data/backup/support';
import { cleanup, driveDone, driveUntil, enqueueJob, jobRows, prepare } from './kit';

beforeEach(async () => {
  useMeraProtocolStore.getState().setModelState('downloaded');
  installLlama([]);
  await prepare();
});
afterEach(async () => {
  testHost.podCommand = undefined;
  await cleanup();
});

const reply = (text: string) => server.use(...mockGateway(() => text));
const sweep = () => driveDone(ensureTopicsRegenerated());
const version = () => getSetting(TOPIC_GENERATION_VERSION_KEY);
const factVersion = async (id: string) =>
  (await getFacts()).find((f) => f.id === id)?.metadata?.topic_gen_version as unknown;
/** Runs every queued regenerate job through the real handler, in order. */
async function runJobs(): Promise<void> {
  for (const job of await jobRows('topic_gen')) {
    await driveDone(handleTopicGenJob(job.payload as unknown as TopicGenPayload));
  }
}
const state = async (factId: string) =>
  (await getByFact(factId)).map((t) => `${t.text}|${t.provenance}|${t.status}`).sort();

// Not a place fact: the core adds a "<place> news" topic to an empty answer for those, which is not a failure.
async function oldInstallFact(statement = 'Works as a bus driver in Lisbon') {
  const fact = await addFact(statement, undefined, { attribute: 'profession: job role and industry' }, { topicsStatus: 'done' });
  await createTopics([
    { factId: fact.id, text: 'Lisbon rent prices', weight: 1, provenance: 'llm' },
    { factId: fact.id, text: 'Lisbon metro strikes', weight: 1, provenance: 'migration' },
    { factId: fact.id, text: 'Portugal tax changes', weight: 1, provenance: 'combo' },
    { factId: fact.id, text: 'Fado concerts', weight: 1, provenance: 'user' },
  ]);
  return fact;
}

describe('the sweep', () => {
  it('without Mera AI access it queues nothing and stamps nothing, then regenerates once access begins', async () => {
    await oldInstallFact();
    testHost.meraAiAllowed = () => false;
    try {
      expect(await sweep()).toBe(0);
      expect(await jobRows('topic_gen')).toHaveLength(0);
      expect(await version()).toBeNull();
    } finally {
      delete testHost.meraAiAllowed;
    }
    expect(await sweep()).toBe(1);
  });

  it('a fresh install with no facts is stamped and queues nothing', async () => {
    expect(await sweep()).toBe(0);

    expect(await version()).toBe(String(TOPIC_GENERATION_VERSION));
    expect(await jobRows('topic_gen')).toHaveLength(0);
  });

  it('rewriting every fact\'s topics never opens the first Feed run again, even on an empty Feed', async () => {
    for (const city of ['Lisbon', 'Porto', 'Faro', 'Braga']) await oldInstallFact(`Works as a bus driver in ${city}`);
    const endedAt = Date.now();
    useForYouStore.setState({ lastProcessingRunFinishedAt: endedAt, relevantArticleCount: 0 });
    const trigger = jest.spyOn(AppScheduler, 'trigger').mockImplementation(async () => {
      // The sync that follows each fact ends the run, so a reopened one shows up as a changed stamp.
      if (useForYouStore.getState().lastProcessingRunFinishedAt === null) reopened += 1;
      useForYouStore.setState({ lastProcessingRunFinishedAt: endedAt });
      return 'ran';
    });
    let reopened = 0;
    reply('["Bus lane plans", "Bus driver pay", "Night bus routes", "Bus depot jobs", "Electric bus orders", "Driver shift rules"]');

    expect(await sweep()).toBe(4);
    await runJobs();

    expect(trigger).toHaveBeenCalledTimes(4);
    expect(reopened).toBe(0);
    trigger.mockRestore();
  });

  it('a fact that holds no Mera-made topic is regenerated too', async () => {
    const fact = await addFact('Plays chess');
    await createTopics([{ factId: fact.id, text: 'Chess openings', weight: 1, provenance: 'user' }]);

    expect(await sweep()).toBe(1);

    expect((await jobRows('topic_gen')).map((j) => (j.payload as Record<string, unknown>).factId)).toEqual([fact.id]);
    expect(await version()).toBeNull();
  });

  it('skips a fact whose topics the reader manages, and stamps when only such facts are left', async () => {
    const off = await oldInstallFact();
    await driveDone(setFactTopicsAuto(off.id, false));

    expect(await sweep()).toBe(0);

    expect(await jobRows('topic_gen')).toHaveLength(0);
    expect(await version()).toBe(String(TOPIC_GENERATION_VERSION));
  });

  it('skips a fact whose news is stopped', async () => {
    const fact = await oldInstallFact();
    await driveDone(patchMetadata(fact.id, { news_stopped: true }));

    expect(await sweep()).toBe(0);
    expect(await jobRows('topic_gen')).toHaveLength(0);
  });

  it('an old install queues one regenerate job per fact and stamps nothing yet', async () => {
    const a = await oldInstallFact();
    const b = await oldInstallFact('Works as a tram driver in Rzeszow');

    expect(await sweep()).toBe(2);

    const jobs = await jobRows('topic_gen');
    expect(jobs.map((j) => (j.payload as Record<string, unknown>).factId).sort()).toEqual([a.id, b.id].sort());
    expect(jobs.every((j) => (j.payload as Record<string, unknown>).mode === 'regenerate')).toBe(true);
    expect(await version()).toBeNull();
    // A second sweep while the jobs wait queues no duplicates.
    expect(await sweep()).toBe(0);
  });

  it('does nothing while paired with a pod', async () => {
    await oldInstallFact();
    testHost.podCommand = jest.fn();

    expect(await sweep()).toBe(0);

    expect(await jobRows('topic_gen')).toHaveLength(0);
    expect(await version()).toBeNull();
  });

  it('on-device mode queues nothing and leaves the version unstamped', async () => {
    await oldInstallFact();
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.OnDevice);
    expect(await sweep()).toBe(0);
    expect(await jobRows('topic_gen')).toHaveLength(0);
    expect(await version()).toBeNull();
  });

  it('does nothing once the version is stamped', async () => {
    await oldInstallFact();
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    expect(await sweep()).toBe(0);
    expect(await jobRows('topic_gen')).toHaveLength(0);
  });
});

describe('Mera manages topics', () => {
  it('is on for a fact never written, off once turned off', async () => {
    const fact = await oldInstallFact();
    expect(isFactTopicsAuto(fact)).toBe(true);

    await driveDone(setFactTopicsAuto(fact.id, false));

    const now = (await getFacts()).find((f) => f.id === fact.id)!;
    expect(now.metadata?.topics_auto).toBe(false);
    expect(isFactTopicsAuto(now)).toBe(false);
  });

  it('turned back on clears the key and queues one regeneration for that fact only', async () => {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const fact = await oldInstallFact();
    const other = await oldInstallFact('Works as a tram driver in Rzeszow');
    await driveDone(setFactTopicsAuto(fact.id, false));

    await driveDone(setFactTopicsAuto(fact.id, true));

    const now = (await getFacts()).find((f) => f.id === fact.id)!;
    expect(now.metadata).not.toHaveProperty('topics_auto');
    const jobs = await jobRows('topic_gen');
    expect(jobs.map((j) => j.payload as Record<string, unknown>)).toEqual([
      expect.objectContaining({ factId: fact.id, mode: 'regenerate' }),
    ]);
    expect(other.id).toBeTruthy();
    // Turning on a fact that was already on queues nothing more.
    await driveDone(setFactTopicsAuto(other.id, true));
    expect(await jobRows('topic_gen')).toHaveLength(1);
  });

  it('turned back on while a first-run job waits for the fact still queues the regeneration', async () => {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const fact = await oldInstallFact();
    await driveDone(setFactTopicsAuto(fact.id, false));
    await enqueueJob('topic_gen', { factId: fact.id, factStatement: fact.statement, useCloud: true });

    await driveDone(setFactTopicsAuto(fact.id, true));

    expect((await jobRows('topic_gen')).map((j) => (j.payload as Record<string, unknown>).mode)).toContain('regenerate');
  });

  it('turned back on without Mera AI access, the next sweep regenerates that fact', async () => {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const fact = await oldInstallFact();
    await oldInstallFact('Works as a tram driver in Rzeszow');
    await driveDone(setFactTopicsAuto(fact.id, false));
    testHost.meraAiAllowed = () => false;
    try {
      await driveDone(setFactTopicsAuto(fact.id, true));
      expect(await jobRows('topic_gen')).toHaveLength(0);
    } finally {
      delete testHost.meraAiAllowed;
    }

    expect(await sweep()).toBe(1);

    expect((await jobRows('topic_gen')).map((j) => j.payload as Record<string, unknown>)).toEqual([
      expect.objectContaining({ factId: fact.id, mode: 'regenerate' }),
    ]);
  });

  it('turned back on in on-device mode, the sweep regenerates that fact once back on cloud', async () => {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const fact = await oldInstallFact();
    await driveDone(setFactTopicsAuto(fact.id, false));
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.OnDevice);
    await driveDone(setFactTopicsAuto(fact.id, true));
    expect(await sweep()).toBe(0);
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.Cloud);

    expect(await sweep()).toBe(1);
  });

  it('a one-fact regeneration rebuilds combination topics after it lands', async () => {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const fact = await oldInstallFact();
    await driveDone(setFactTopicsAuto(fact.id, false));
    await driveDone(setFactTopicsAuto(fact.id, true));
    reply('["Portugal cost of living", "Portugal housing costs", "Portugal energy prices", "Lisbon transport disruption", "Portugal data breaches", "Portugal interest rates"]');

    await runJobs();

    expect(await factVersion(fact.id)).toBe(TOPIC_GENERATION_VERSION);
    expect((await isComboPending()) || (await jobRows('topic_combo')).length > 0).toBe(true);
  });

  it('after a restore that resets the version, the sweep still skips a fact turned off', async () => {
    const off = await oldInstallFact();
    const on = await oldInstallFact('Works as a tram driver in Rzeszow');
    await driveDone(setFactTopicsAuto(off.id, false));
    const { blob } = await driveDone(exportDevice());
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));

    await driveDone(importInto(blob));
    expect(await version()).toBe('1');

    expect(await sweep()).toBe(1);
    expect((await jobRows('topic_gen')).map((j) => (j.payload as Record<string, unknown>).factId)).toEqual([on.id]);
  });

  it('Suggest more on a fact turned off still runs, mints Mera-made topics, and a later regeneration replaces them', async () => {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const fact = await oldInstallFact();
    await driveDone(setFactTopicsAuto(fact.id, false));
    reply('["Lisbon tram fares"]');
    await driveDone(handleTopicGenJob({ factId: fact.id, factStatement: fact.statement, useCloud: true, mode: 'append' }));
    expect(await state(fact.id)).toContain('Lisbon tram fares|llm|active');

    await driveDone(setFactTopicsAuto(fact.id, true));
    reply('["Portugal cost of living", "Portugal housing costs", "Portugal energy prices", "Lisbon transport disruption", "Portugal data breaches", "Portugal interest rates"]');
    await runJobs();

    expect(await state(fact.id)).toContain('Lisbon tram fares|llm|retired');
    expect(await state(fact.id)).toContain('Fado concerts|user|active');
  });

  it('a regenerate job for a fact turned off after it was queued writes nothing', async () => {
    const fact = await oldInstallFact();
    await sweep();
    await driveDone(setFactTopicsAuto(fact.id, false));
    const before = await state(fact.id);
    reply('["Portugal cost of living", "Portugal housing costs", "Portugal energy prices", "Lisbon transport disruption", "Portugal data breaches", "Portugal interest rates"]');

    await runJobs();

    expect(await state(fact.id)).toEqual(before);
    expect(await factVersion(fact.id)).toBeUndefined();
    expect(await version()).toBe(String(TOPIC_GENERATION_VERSION));
  });
});

describe('the guideline a regenerate run uses', () => {
  const systemPrompt = () => gatewayCalls('chat').find((c) => c.messages[1]?.content.includes('Generate'))?.messages[0].content;

  it('is the one stored at commit, not the generic one an attribute-less fact maps to', async () => {
    const fact = await addFact('Cycles to work', { topic_skill: ['topics/interest'] }, undefined, { topicsStatus: 'done' });
    await createTopics([{ factId: fact.id, text: 'Cycling news', weight: 1, provenance: 'llm' }]);
    await sweep();
    reply('[]');
    await runJobs();
    expect(systemPrompt()).toBe(loadSkill('topics/interest'));
  });

  it('falls back to the attribute for a fact saved before the skill was stored', async () => {
    await oldInstallFact();
    await sweep();
    reply('[]');
    await runJobs();
    expect(systemPrompt()).toBe(loadSkill('topics/profession'));
  });
});

describe('a home change', () => {
  const userMessages = () => gatewayCalls('chat').map((c) => c.messages[1]?.content ?? '').filter((m) => m.includes('Generate'));
  const TOPICS = '["Lisbon cycle lanes", "Lisbon bike theft", "Lisbon road works", "Lisbon transit strikes", "Portugal cycling rules", "Portugal fuel prices"]';
  /** A stamped install: the version is done and every fact made its topics with the old home. */
  async function stampedInstall() {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const home = await addFact('Lives in Alfama, Lisbon, Portugal', undefined, { attribute: 'location: neighborhood/area, city, and country' }, { topicsStatus: 'done' });
    const commute = await addFact('Cycles to work', { topic_skill: ['topics/interest'], topic_home: ['Alfama, Lisbon, Portugal'] }, undefined, { topicsStatus: 'done' });
    await createTopics([
      { factId: home.id, text: 'Lisbon news', weight: 1, provenance: 'llm' },
      { factId: commute.id, text: 'Cycling news', weight: 1, provenance: 'llm' },
    ]);
    return { home, commute };
  }
  const moveTo = async (oldId: string, statement: string) => {
    await driveDone(replaceFact(oldId, { statement, questionnaire: { attribute: 'location: neighborhood/area, city, and country' } }));
  };

  it('a version-2 device regenerates every fact once, with the Home line and the stored skill', async () => {
    const home = await addFact('Lives in Alfama, Lisbon, Portugal', undefined, { attribute: 'location: neighborhood/area, city, and country' }, { topicsStatus: 'done' });
    const commute = await addFact('Cycles to work', { topic_skill: ['topics/interest'] }, undefined, { topicsStatus: 'done' });
    await createTopics([
      { factId: home.id, text: 'Lisbon news', weight: 1, provenance: 'llm' },
      { factId: commute.id, text: 'Cycling news', weight: 1, provenance: 'llm' },
    ]);
    expect(TOPIC_GENERATION_VERSION).toBe(5);
    expect(await sweep()).toBe(2);
    reply(TOPICS);
    await runJobs();
    expect(userMessages().filter((m) => m.includes('Home: Alfama, Lisbon, Portugal'))).toHaveLength(1);
    expect((await getFacts()).find((f) => f.id === commute.id)?.metadata?.topic_home).toEqual(['Alfama, Lisbon, Portugal']);
    expect(await version()).toBe(String(TOPIC_GENERATION_VERSION));
  });

  it('editing the residence fact queues the other facts once, and the same home again queues nothing', async () => {
    const { home, commute } = await stampedInstall();
    await moveTo(home.id, 'Lives in Graca, Lisbon, Portugal');
    const regenJobs = async () => (await jobRows('topic_gen')).filter((j) => (j.payload as Record<string, unknown>).mode === 'regenerate');
    await driveUntil(async () => (await regenJobs()).length > 0, 'home-change regenerate queued');
    const regen = await regenJobs();
    expect(regen.map((j) => (j.payload as Record<string, unknown>).factId)).toEqual([commute.id]);

    reply(TOPICS);
    await runJobs();
    expect(userMessages().some((m) => m.includes('Home: Graca, Lisbon, Portugal'))).toBe(true);
    expect((await getFacts()).find((f) => f.id === commute.id)?.metadata?.topic_home).toEqual(['Graca, Lisbon, Portugal']);
    expect(await state(commute.id)).toContain('Cycling news|llm|retired');

    await driveDone(
      database.write(async () => {
        for (const job of await database.get('inference_jobs').query().fetch()) await job.destroyPermanently();
      }),
    );
    expect(await driveDone(regenerateForHomeChange())).toBe(0);
  });

  it('on-device mode queues nothing for a home change', async () => {
    const { home } = await stampedInstall();
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.OnDevice);
    await moveTo(home.id, 'Lives in Graca, Lisbon, Portugal');
    expect(await driveDone(regenerateForHomeChange())).toBe(0);
    expect((await jobRows('topic_gen')).filter((j) => (j.payload as Record<string, unknown>).mode === 'regenerate')).toHaveLength(0);
  });
});

describe('the Home line', () => {
  it('names the residence fact\'s own country, not the onboarding one, and leaves a commute out', async () => {
    await saveOnboardingCountry('NL');
    const berlin = await addFact('Lives in Berlin', { places: ['DE'] });
    await addFact('Travels to Utrecht every day for work', { topic_skill: ['topics/residence'] });
    const other = await addFact('Plays chess');
    expect(berlin.id).toBeTruthy();
    expect(await readHomeLine(other.id)).toBe('Berlin, Germany');
  });

  it('adds the onboarding country to a residence fact with no places yet', async () => {
    await saveOnboardingCountry('NL');
    await addFact('Lives in Nieuw-West, Amsterdam');
    const other = await addFact('Plays chess');
    expect(await readHomeLine(other.id)).toBe('Nieuw-West, Amsterdam, Netherlands');
  });
});

describe('a home change the write skipped', () => {
  const TOPICS = '["Lisbon cycle lanes", "Lisbon bike theft", "Lisbon road works", "Lisbon transit strikes", "Portugal cycling rules", "Portugal fuel prices"]';
  const regenFor = async () =>
    (await jobRows('topic_gen'))
      .filter((j) => (j.payload as Record<string, unknown>).mode === 'regenerate')
      .map((j) => (j.payload as Record<string, unknown>).factId);
  async function stampedInstall() {
    await setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION));
    const home = await addFact('Lives in Alfama, Lisbon, Portugal', undefined, undefined, { topicsStatus: 'done' });
    const commute = await addFact('Cycles to work', { topic_skill: ['topics/interest'], topic_home: ['Alfama, Lisbon, Portugal'] }, undefined, { topicsStatus: 'done' });
    await createTopics([
      { factId: home.id, text: 'Lisbon news', weight: 1, provenance: 'llm' },
      { factId: commute.id, text: 'Cycling news', weight: 1, provenance: 'llm' },
    ]);
    return { home, commute };
  }

  it('is queued on the next start once the phone is back on cloud', async () => {
    const { home, commute } = await stampedInstall();
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.OnDevice);
    await driveDone(replaceFact(home.id, { statement: 'Lives in Graca, Lisbon, Portugal' }));
    expect(await driveDone(regenerateForHomeChange())).toBe(0);
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.Cloud);
    await driveDone(catchUpTopicRegeneration());
    expect(await regenFor()).toEqual([commute.id]);
  });

  it('is queued when Mera AI access begins', async () => {
    const { home, commute } = await stampedInstall();
    let allowed = false;
    testHost.meraAiAllowed = () => allowed;
    try {
      notifyMeraAiAccessChange();
      await driveDone(replaceFact(home.id, { statement: 'Lives in Graca, Lisbon, Portugal' }));
      expect(await regenFor()).toEqual([]);
      allowed = true;
      notifyMeraAiAccessChange();
      await driveUntil(async () => (await regenFor()).length > 0, 'home change queued on the access flip');
      expect(await regenFor()).toEqual([commute.id]);
    } finally {
      delete testHost.meraAiAllowed;
      notifyMeraAiAccessChange();
    }
  });

  it('two home writes in a row queue each fact once', async () => {
    const { commute } = await stampedInstall();
    await driveDone(patchMetadata(commute.id, { topic_home: ['Somewhere else'] }));
    await driveDone(Promise.all([regenerateForHomeChange(), regenerateForHomeChange()]));
    expect(await regenFor()).toEqual([commute.id]);
  });

  it('a Suggest more run keeps the old stamp, so the mismatch is still seen', async () => {
    const { home, commute } = await stampedInstall();
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.OnDevice);
    await driveDone(replaceFact(home.id, { statement: 'Lives in Graca, Lisbon, Portugal' }));
    useMeraProtocolStore.getState().setProcessingMode(ProcessingMode.Cloud);
    reply(TOPICS);
    await driveDone(handleTopicGenJob({ factId: commute.id, factStatement: 'Cycles to work', useCloud: true, mode: 'append' }));
    expect((await getFacts()).find((f) => f.id === commute.id)?.metadata?.topic_home).toEqual(['Alfama, Lisbon, Portugal']);
  });
});

describe('a regenerate run', () => {
  it('keeps scored feed rows of the retired texts through the end-of-pass prune', async () => {
    const fact = await oldInstallFact();
    await bareRow('old-row', { matchedTopicTextsJson: JSON.stringify(['Lisbon metro strikes']), status: 'complete', relevance: 80 });
    await sweep();
    reply('["Portugal cost of living", "Portugal housing costs", "Portugal energy prices", "Lisbon transport disruption", "Portugal data breaches", "Portugal interest rates"]');
    await runJobs();
    expect(await state(fact.id)).toContain('Lisbon metro strikes|migration|retired');

    await driveDone(runEndOfPassRefresh());

    expect(await idsInDb()).toContain('old-row');
  });

  it('gives up on a fact after three empty answers: keeps its old topics, stamps it, and finishes', async () => {
    const fact = await oldInstallFact();
    const before = await state(fact.id);
    reply('[]');
    for (let i = 0; i < 3; i++) {
      await sweep();
      await runJobs();
      await driveDone(
        database.write(async () => {
          for (const job of await database.get('inference_jobs').query().fetch()) await job.destroyPermanently();
        }),
      );
    }
    expect(await state(fact.id)).toEqual(before);
    expect(await factVersion(fact.id)).toBe(TOPIC_GENERATION_VERSION);
    expect(await version()).toBe(String(TOPIC_GENERATION_VERSION));
    expect(await sweep()).toBe(0);
  });

  it('keeps every old topic when the answer is thinner than half the kind\'s floor', async () => {
    const fact = await oldInstallFact();
    const before = await state(fact.id);
    await sweep();
    reply('["Portugal cost of living", "Portugal energy prices"]');
    await runJobs();
    expect(await state(fact.id)).toEqual(before);
    expect(await version()).toBeNull();
  });

  it('mints the new topics, retires the old fact-made ones, keeps the reader\'s own and declines, then stamps', async () => {
    const fact = await oldInstallFact();
    await recordDecline('Lisbon football', null);
    await sweep();
    reply('["Portugal cost of living", "Lisbon rent prices", "Lisbon football", "Portugal energy prices", "Lisbon transport disruption", "Portugal data breaches", "Portugal interest rates"]');

    await runJobs();

    expect(await state(fact.id)).toEqual([
      'Fado concerts|user|active',
      'Lisbon metro strikes|migration|retired',
      'Lisbon rent prices|llm|active',
      'Lisbon transport disruption|llm|active',
      'Portugal cost of living|llm|active',
      'Portugal data breaches|llm|active',
      'Portugal energy prices|llm|active',
      'Portugal interest rates|llm|active',
      'Portugal tax changes|combo|active', // the combo pass owns this one
    ]);
    expect(await factVersion(fact.id)).toBe(TOPIC_GENERATION_VERSION);
    expect(await version()).toBe(String(TOPIC_GENERATION_VERSION));
    expect((await jobRows('topic_combo')).length > 0 || (await isComboPending())).toBe(true);
  });

  it('keeps every old topic and stamps nothing when the model throws or answers empty, and the next sweep retries', async () => {
    const fact = await oldInstallFact();
    const before = await state(fact.id);
    await sweep();

    server.use(...mockGateway(() => { throw new Error('boom'); }));
    await runJobs();
    expect(await state(fact.id)).toEqual(before);
    expect(await factVersion(fact.id)).toBeUndefined();
    expect(await version()).toBeNull();

    reply('[]');
    await runJobs();
    expect(await state(fact.id)).toEqual(before);
    expect(await version()).toBeNull();

    // The queue drops a finished job; the next launch queues the fact again.
    await driveDone(
      database.write(async () => {
        for (const job of await database.get('inference_jobs').query().fetch()) await job.destroyPermanently();
      }),
    );
    expect(await sweep()).toBe(1);
  });

  it('rotates only the facts that succeeded, and stamps once the other one does', async () => {
    const a = await oldInstallFact();
    const b = await oldInstallFact('Works as a tram driver in Rzeszow');
    await sweep();
    const jobs = await jobRows('topic_gen');
    const jobA = jobs.find((j) => (j.payload as Record<string, unknown>).factId === a.id)!;
    const jobB = jobs.find((j) => (j.payload as Record<string, unknown>).factId === b.id)!;

    reply('["Portugal cost of living", "Portugal housing costs", "Portugal energy prices", "Lisbon transport disruption", "Portugal data breaches", "Portugal interest rates"]');
    await driveDone(handleTopicGenJob(jobA.payload as unknown as TopicGenPayload));
    reply('[]');
    await driveDone(handleTopicGenJob(jobB.payload as unknown as TopicGenPayload));

    expect(await state(a.id)).toContain('Lisbon rent prices|llm|retired');
    expect(await state(b.id)).toContain('Lisbon rent prices|llm|active');
    expect(await version()).toBeNull();

    reply('["Poland energy prices", "Poland tax changes", "Rzeszow transport disruption", "Poland interest rates", "Poland data breaches"]');
    await driveDone(handleTopicGenJob(jobB.payload as unknown as TopicGenPayload));
    expect(await state(b.id)).toContain('Lisbon rent prices|llm|retired');
    expect(await version()).toBe(String(TOPIC_GENERATION_VERSION));
  });

  it('never retires a topic a followed story points at, a suppressed row or a negative-weight row', async () => {
    const fact = await oldInstallFact();
    const [followed, , negative] = await createTopics([
      { factId: fact.id, text: 'Lisbon followed story', weight: 1, provenance: 'llm' },
      { factId: fact.id, text: 'Lisbon suppressed', weight: 1, provenance: 'llm', status: 'suppressed' },
      { factId: fact.id, text: 'Lisbon muted', weight: 1, provenance: 'llm' },
    ]);
    await setWeight(negative.id, -0.5);
    await driveDone(
      trackStory({ articleId: '', title: 'Lisbon followed story', originSurface: 'feed', topicId: followed.id, topicText: followed.text }),
    );
    await sweep();
    reply('["Portugal cost of living", "Portugal housing costs", "Portugal energy prices", "Lisbon transport disruption", "Portugal data breaches", "Portugal interest rates"]');

    await runJobs();

    const rows = await state(fact.id);
    expect(rows).toContain('Lisbon followed story|llm|active');
    expect(rows).toContain('Lisbon suppressed|llm|suppressed');
    expect(rows).toContain('Lisbon muted|llm|active');
    expect(rows).toContain('Lisbon rent prices|llm|retired');
  });
});
