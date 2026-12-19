// Topic jobs wait while Mera AI access is off, spend no attempt, and run once access begins. A new
// topic job is not made while it is off. The flip moves the topic signal marker to now.
import { enqueueJob as enqueueService } from '@/lib/database/services/inference-job-service';
import { getSetting } from '@/lib/database/services/setting-service';
import { TOPIC_SIGNAL_SINCE_KEY } from '@/lib/database/services/topic-signal-service';
import { inferenceQueue, __setJobHandlerForTests } from '@/lib/inference/InferenceQueue';
import {
  __resetMeraAiAccessForTests,
  notifyMeraAiAccessChange,
} from '@/lib/subscription/ai-access-gate';
import { testHost } from '@/test/helpers';
import { cleanup, driveDone, enqueueJob, jobRow, jobRows, prepare, startIdle, turns, untilJob } from './kit';

let allowed = true;

beforeEach(async () => {
  await prepare();
  allowed = true;
  __resetMeraAiAccessForTests();
  testHost.meraAiAllowed = () => allowed;
});
afterEach(async () => {
  delete testHost.meraAiAllowed;
  __resetMeraAiAccessForTests();
  await cleanup();
});

const quick = () => jest.fn(async (..._args: unknown[]) => ({ ran: true }));

describe('Mera AI access and the queue', () => {
  it('keeps a topic job pending with no attempt spent while off, and runs it after the flip', async () => {
    const topics = quick();
    __setJobHandlerForTests('topic_gen', topics);
    const id = await enqueueJob('topic_gen', { factId: 'f1', factStatement: 'Plays chess' });
    allowed = false;

    await startIdle();
    await turns(30);
    expect(topics).not.toHaveBeenCalled();
    const waiting = await jobRow(id);
    expect(waiting?.status).toBe('pending');
    expect(waiting?.attempts).toBe(0);

    allowed = true;
    notifyMeraAiAccessChange();
    await untilJob(id, ['done']);
    expect(topics).toHaveBeenCalledTimes(1);
  });

  it('makes no topic job while off', async () => {
    allowed = false;
    expect(await driveDone(enqueueService('topic_gen', { factId: 'f1', factStatement: 'Plays chess' }))).toBe('');
    expect(await jobRows('topic_gen')).toEqual([]);
  });

  it('other job types keep running while off', async () => {
    const headline = quick();
    __setJobHandlerForTests('story_headline', headline);
    allowed = false;
    const id = await enqueueJob('story_headline', {});
    await startIdle();
    await untilJob(id, ['done']);
    expect(headline).toHaveBeenCalledTimes(1);
    expect(inferenceQueue.getState()).toBe('running');
  });
});

describe('the flip', () => {
  it('moves the topic signal marker to now when access begins, and not when it ends', async () => {
    allowed = false;
    notifyMeraAiAccessChange();
    expect(await getSetting(TOPIC_SIGNAL_SINCE_KEY)).toBeNull();

    allowed = true;
    notifyMeraAiAccessChange();
    await turns(20);
    const marker = Number(await getSetting(TOPIC_SIGNAL_SINCE_KEY));
    expect(marker).toBeGreaterThan(0);

    allowed = false;
    notifyMeraAiAccessChange();
    await turns(20);
    expect(Number(await getSetting(TOPIC_SIGNAL_SINCE_KEY))).toBe(marker);
  });

  it('a host with no gate member is always allowed and never flips', async () => {
    delete testHost.meraAiAllowed;
    const topics = quick();
    __setJobHandlerForTests('topic_gen', topics);
    const id = await enqueueJob('topic_gen', { factId: 'f1', factStatement: 'Plays chess' });
    await startIdle();
    await untilJob(id, ['done']);
    expect(topics).toHaveBeenCalledTimes(1);
    notifyMeraAiAccessChange();
    expect(await getSetting(TOPIC_SIGNAL_SINCE_KEY)).toBeNull();
  });
});
