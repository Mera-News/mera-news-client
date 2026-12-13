// A followed story's label is stored in English once, so the reader's app language can translate it.
// A label written in another language (a follow made with the app in Hindi) is converted by one
// story_headline job that sees only the label and its search text, then stamped 'en'. The sweep runs
// after hydration (once per install) and on every app-language change.
import { getSetting } from '@/lib/database/services/setting-service';
import { getTrackedStoryById, trackStory } from '@/lib/database/services/tracked-story-service';
import { inferenceQueue } from '@/lib/inference/InferenceQueue';
import { handleStoryHeadlineJob } from '@/lib/inference/handlers/story-headline-handler';
import { useAppLanguageStore } from '@/lib/stores/app-language-store';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';
import { ensureEnglishStoryLabels, trackStoryWithProposal } from '@/lib/tracking/track-actions';
import { makeFollowStorySubject } from '@/lib/news-harness/follow-story';
import type { FeedbackSubject } from '@/lib/tracking/feedback-subject';
import { gatewayCalls, mockGateway, server } from '@/test/helpers';
import { testHost } from '@/test/helpers/platform-host';
import { installLlama, llamaCalls } from '@/test/integration/chat/_helpers';
import { cleanup, driveDone, driveUntil, jobRows, prepare, setMode, untilJob } from './kit';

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

const HINDI = 'रूस-यूक्रेन युद्ध';
const SEARCH = 'russia ukraine war ceasefire talks';

const follow = (llmHeadline: string | null, labelLanguage: string | null, topicText: string | null = SEARCH) =>
  driveDone(
    trackStory({
      articleId: '',
      title: 'Kyiv says talks stalled',
      originSurface: 'feed',
      topicId: topicText ? 'topic-1' : null,
      topicText,
      llmHeadline,
      labelLanguage,
    }),
  );

const row = async (id: string) => {
  const r = await getTrackedStoryById(id);
  return { headline: r?.llmHeadline ?? null, language: r?.labelLanguage ?? null };
};

describe('a label written in another language', () => {
  it('becomes English with an en stamp when the app switches to English', async () => {
    const story = await follow(HINDI, 'hi');
    reply('{"headline":"Russia-Ukraine War"}');

    await driveDone(useAppLanguageStore.getState().setAppLanguage('en'));
    await driveUntil(async () => (await jobRows('story_headline')).length === 1, 'the label job');
    const [job] = await jobRows('story_headline');
    await inferenceQueue.start();
    await untilJob(job.id, ['done']);

    expect(await row(story.id)).toEqual({ headline: 'Russia-Ukraine War', language: 'en' });
    // The call carries the label and its search text, nothing else about the story.
    const [call] = gatewayCalls('chat');
    const user = call.messages[1].content as string;
    expect(user).toContain(HINDI);
    expect(user).toContain(SEARCH);
    expect(user).not.toContain('Kyiv says talks stalled');
  });

  it('a follow made with a non-English label queues its conversion at once', async () => {
    reply('{"headline":"Russia-Ukraine War"}');
    const subject = makeFollowStorySubject() as FeedbackSubject;

    await driveDone(trackStoryWithProposal(subject, { label: HINDI, searchText: SEARCH, labelLanguage: 'hi' }, { syncFeed: false }));

    const jobs = await jobRows('story_headline');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ label: HINDI, searchText: SEARCH, useCloud: true });
  });

  it('an English follow queues nothing', async () => {
    const subject = makeFollowStorySubject() as FeedbackSubject;
    await driveDone(trackStoryWithProposal(subject, { label: 'Russia-Ukraine War', searchText: SEARCH, labelLanguage: 'en' }, { syncFeed: false }));
    expect(await jobRows('story_headline')).toHaveLength(0);
  });
});

describe('the sweep', () => {
  it('leaves en rows and headline-less rows alone, and stamps a headline that is its English search text with no call', async () => {
    const english = await follow('Russia-Ukraine War', 'en');
    const legacy = await follow(null, null, null);
    const rebuilt = await follow(SEARCH, null);

    expect(await driveDone(ensureEnglishStoryLabels())).toBe(0);

    expect(await jobRows('story_headline')).toHaveLength(0);
    expect(gatewayCalls()).toHaveLength(0);
    expect(await row(english.id)).toEqual({ headline: 'Russia-Ukraine War', language: 'en' });
    expect(await row(legacy.id)).toEqual({ headline: null, language: null });
    expect(await row(rebuilt.id)).toEqual({ headline: SEARCH, language: 'en' });
  });

  it('runs once per install unless forced, and never queues a story twice', async () => {
    await follow(HINDI, 'hi');

    expect(await driveDone(ensureEnglishStoryLabels())).toBe(1);
    expect(await getSetting('story_labels_english_swept')).toBeTruthy();
    expect(await driveDone(ensureEnglishStoryLabels())).toBe(0);
    expect(await driveDone(ensureEnglishStoryLabels({ force: true }))).toBe(0); // its job is still pending
    expect(await jobRows('story_headline')).toHaveLength(1);
  });

  it('does nothing on a paired phone, whose stories come from the pod', async () => {
    await follow(HINDI, 'hi');
    testHost.podCommand = jest.fn();
    expect(await driveDone(ensureEnglishStoryLabels({ force: true }))).toBe(0);
    expect(await jobRows('story_headline')).toHaveLength(0);
  });
});

describe('the label job', () => {
  it('on device writes the English label with the built-in model and calls no gateway', async () => {
    const story = await follow(HINDI, 'hi');
    await setMode('on-device');
    installLlama(['{"headline":"Russia-Ukraine War"}']);

    const out = await driveDone(handleStoryHeadlineJob({ trackedStoryId: story.id, label: HINDI, searchText: SEARCH }));

    expect(out).toEqual({ ok: true });
    expect(llamaCalls()).toHaveLength(1);
    expect(gatewayCalls()).toHaveLength(0);
    expect(await row(story.id)).toEqual({ headline: 'Russia-Ukraine War', language: 'en' });
  });

  it('defers when the built-in model is busy, spending no attempt', async () => {
    const story = await follow(HINDI, 'hi');
    await setMode('on-device');
    installLlama({ tokens: [], error: 'ERR_AFM_BUSY' });

    await expect(
      driveDone(handleStoryHeadlineJob({ trackedStoryId: story.id, label: HINDI, searchText: SEARCH })),
    ).rejects.toMatchObject({ code: 'ERR_AFM_BUSY' });
    expect(await row(story.id)).toEqual({ headline: HINDI, language: 'hi' });
  });

  it('keeps the label when the model answers garbage', async () => {
    const story = await follow(HINDI, 'hi');
    reply('sorry');

    const out = await driveDone(handleStoryHeadlineJob({ trackedStoryId: story.id, label: HINDI, searchText: SEARCH, useCloud: true }));

    expect(out).toEqual({ ok: false });
    expect(await row(story.id)).toEqual({ headline: HINDI, language: 'hi' });
  });
});
