// A fact must never wait on a topic run that nobody queued: saved while Mera AI read as off (a trial
// just starting), or settled as failed by the orphan sweep for that reason, it gets its job again.
import { addFact, getFacts, rescueStalePendingTopicFacts } from '@/lib/database/services/fact-service';
import { TOPIC_GENERATION_VERSION, TOPIC_GENERATION_VERSION_KEY } from '@/lib/database/services/topic-regeneration-service';
import { createTopics } from '@/lib/database/services/topic-service';
import { setSetting } from '@/lib/database/services/setting-service';
import { failTopicGeneration } from '@/lib/database/services/topic-generation-status-service';
import { inferenceQueue } from '@/lib/inference/InferenceQueue';
import { meraAiAllowed, notifyMeraAiAccessChange } from '@/lib/subscription/ai-access-gate';
import { testHost } from '@/test/helpers';
import { cleanup, driveDone, driveUntil, jobRows, prepare } from '@/test/integration/chat/inference/kit';

const NOW_OFF = () => false;
const owes = (statement: string) => addFact(statement, undefined, undefined, { topicsStatus: 'pending' });
const jobsFor = async () => (await jobRows('topic_gen')).map((j) => (j.payload as { factId: string }).factId);
const stored = async (id: string) => (await getFacts()).find((f) => f.id === id)!;
/** Longer than the orphan sweep's floor. */
const tenMinutesLater = () => jest.setSystemTime(Date.now() + 11 * 60_000);

beforeEach(async () => {
  await prepare();
  // As on any install that has started once: the version sweep has nothing left to do.
  await driveDone(setSetting(TOPIC_GENERATION_VERSION_KEY, String(TOPIC_GENERATION_VERSION)));
});
afterEach(async () => {
  delete testHost.meraAiAllowed;
  await cleanup();
});

it('saved while Mera AI is off: its job is queued when access begins', async () => {
  testHost.meraAiAllowed = NOW_OFF;
  meraAiAllowed();
  const fact = await driveDone(owes('Lives in the Netherlands'));

  testHost.meraAiAllowed = () => true;
  notifyMeraAiAccessChange();

  await driveUntil(async () => (await jobsFor()).includes(fact.id), 'job queued');
});

it('the orphan sweep leaves it waiting while Mera AI is off', async () => {
  testHost.meraAiAllowed = NOW_OFF;
  const fact = await driveDone(owes('Lives in the Netherlands'));
  tenMinutesLater();

  await driveDone(rescueStalePendingTopicFacts());

  expect((await stored(fact.id)).topicsStatus).toBe('pending');
});

it('at launch: a waiting fact with no job gets one instead of being called failed', async () => {
  const fact = await driveDone(owes('Lives in the Netherlands'));
  tenMinutesLater();

  await driveDone(inferenceQueue.start()!);

  expect(await jobsFor()).toContain(fact.id);
  expect((await stored(fact.id)).metadata?.topicGenError).toBeUndefined();
});

it('a fact the orphan sweep already failed gets one more run; a real failure and a fact with topics do not', async () => {
  const swept = await driveDone(owes('Lives in the Netherlands'));
  const real = await driveDone(owes('Works as a nurse'));
  const kept = await driveDone(owes('Plays chess'));
  await driveDone(failTopicGeneration(swept.id, 'Topic generation failed — please delete and retry.'));
  await driveDone(failTopicGeneration(real.id, 'the model refused'));
  await driveDone(createTopics([{ factId: kept.id, text: 'Chess openings', weight: 1, provenance: 'llm' }]));

  testHost.meraAiAllowed = NOW_OFF;
  notifyMeraAiAccessChange();
  testHost.meraAiAllowed = () => true;
  notifyMeraAiAccessChange();

  await driveUntil(async () => (await jobsFor()).includes(swept.id), 'job queued');
  expect(await jobsFor()).toEqual([swept.id]);
  expect((await stored(swept.id)).topicsStatus).toBe('pending');
});
