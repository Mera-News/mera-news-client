// A followed story records the language its label is written in, taken from the app language at
// track time, so the app translates the label from the right source after a language switch.
import database from '@/lib/database';
import type TrackedStory from '@/lib/database/models/TrackedStory';
import { setLlmHeadline, trackStory } from '@/lib/database/services/tracked-story-service';
import { executeProposalActions } from '@/lib/chat-tools/proposal-handlers';
import '@/test/helpers';
import { resetChatModules } from '@/test/integration/chat/_helpers';

jest.setTimeout(30_000);

const follow = (articleId: string, label: string, labelLanguage: string | null = null) => ({
  type: 'track_story' as const,
  label,
  searchText: label.toLowerCase(),
  labelLanguage,
  subject: { origin: 'suggestion' as const, surface: 'detail', articleId, title: 'Title', publicationName: 'The Hindu' },
});
const rows = () => database.get<TrackedStory>('tracked_stories').query().fetch();

beforeEach(() => {
  resetChatModules();
  const { AppScheduler } = require('@/lib/scheduler/AppScheduler');
  jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('started');
});
afterEach(() => jest.restoreAllMocks());

describe('tracked_stories.label_language', () => {
  it('is the language captured when the card was staged, not the one at confirm time', async () => {
    const { useAppLanguageStore } = require('@/lib/stores/app-language-store');
    useAppLanguageStore.setState({ appLanguage: 'pt' });

    await executeProposalActions([follow('a-1', 'दिल्ली चुनाव', 'hi')]);

    const [story] = await rows();
    expect(story.llmHeadline).toBe('दिल्ली चुनाव');
    expect(story.labelLanguage).toBe('hi');
  });

  it('is null for a label of unknown language, so the app detects it', async () => {
    await executeProposalActions([follow('a-5', 'cricket')]);
    expect((await rows())[0].labelLanguage).toBeNull();
  });

  it('is en when the label was empty and the English search text stands in', async () => {
    await executeProposalActions([{ ...follow('a-6', ''), searchText: 'follow delhi elections', labelLanguage: 'hi' }]);
    const [story] = await rows();
    expect(story.llmHeadline).toBe('follow delhi elections');
    expect(story.labelLanguage).toBe('en');
  });

  it('stages the app language on the card and rebuilds it on resume', () => {
    const { decideProposeTrack } = require('@/lib/news-harness/article-feedback/agent-core');
    const { deriveTrackProposal } = require('@/lib/chat-session/cards/derive-proposals');
    const subject = { origin: 'suggestion', surface: 'detail', articleId: 'a-7', title: 'T', publicationName: null };
    const out = decideProposeTrack({ options: [{ label: 'दिल्ली', search: 'delhi' }] }, subject, 'hi');
    expect(out.sideEffects.proposal.actions[0].labelLanguage).toBe('hi');
    const derived = deriveTrackProposal({ id: 't', name: 'proposeTrack', status: 'done', input: {}, result: out.result });
    expect(derived.actions[0].labelLanguage).toBe('hi');
  });

  it('stays null for a row written without one, and with no headline', async () => {
    await trackStory({ articleId: 'a-2', title: 'Old', originSurface: 'detail', llmHeadline: 'Label' });
    await trackStory({ articleId: 'a-3', title: 'Bare', originSurface: 'detail', labelLanguage: 'hi' });

    const stories = await rows();
    expect(stories.map((s) => s.labelLanguage)).toEqual([null, null]);
  });

  it('follows a rewritten headline: the English headline job says en', async () => {
    const story = await trackStory({ articleId: 'a-4', title: 'T', originSurface: 'detail', llmHeadline: 'दिल्ली', labelLanguage: 'hi' });
    await setLlmHeadline(story.id, 'Delhi election', 'en');

    const [row] = await rows();
    expect(row.labelLanguage).toBe('en');
  });
});
