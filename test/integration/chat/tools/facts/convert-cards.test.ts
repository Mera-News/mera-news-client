// A fact card offers "Follow as a story instead" and a follow card offers "Add as a fact instead":
// one tap converts, and nothing is saved twice.
import database from '@/lib/database';
import type TrackedStory from '@/lib/database/models/TrackedStory';
import { getFacts } from '@/lib/database/services/fact-service';
import { factChoiceGroupId, readGroupResolutions } from '@/lib/chat-tools/fact-choice-resolution';
import { followFactInstead } from '@/lib/chat-session/cards/fact-choice-actions';
import { addTrackAsFact } from '@/lib/chat-session/cards/track-card-actions';
import { emitFactChoiceGroups } from '@/lib/chat-session/cards/derive-fact-cards';
import { runGeoDerivationSweep } from '@/lib/database/services/geo-derivation-service';
import { useFloatingChatStore } from '@/lib/stores/floating-chat-store';
import type { ChatThreadItem } from '@/lib/chat-session/cards/types';
import '@/test/helpers';
import { resetChatModules, setProcessingMode } from '@/test/integration/chat/_helpers';

jest.setTimeout(30_000);

const stories = () => database.get<TrackedStory>('tracked_stories').query().fetch();

beforeEach(async () => {
  resetChatModules();
  await setProcessingMode('cloud');
  const { AppScheduler } = require('@/lib/scheduler/AppScheduler');
  jest.spyOn(AppScheduler, 'trigger').mockResolvedValue('started');
});
afterEach(async () => {
  jest.restoreAllMocks();
  await runGeoDerivationSweep();
});

describe('Follow as a story instead', () => {
  const options = ['Wants storm warnings for Lyon'];
  const groupId = factChoiceGroupId(0, options);
  const baseResult = {
    success: true,
    staged: true,
    pendingFacts: [{ index: 0, groupId, options, questionnaireAttribute: 'topics: general interests' }],
    groupResolutions: {},
  };

  it('follows the statement, saves no fact and draws a followed card in place of the fact card', async () => {
    const ok = await followFactInstead({ resultKey: 'm1::0', groupId, baseResult, options, statement: options[0] });

    expect(ok).toBe(true);
    const [story] = await stories();
    expect(story.llmHeadline).toBe('Wants storm warnings for Lyon');
    expect(story.labelLanguage).toBe('en');
    expect(await getFacts()).toHaveLength(0);

    const result = useFloatingChatStore.getState().toolCallResults['m1::0'];
    expect(readGroupResolutions(result)?.[groupId]).toEqual({ status: 'followed', options, label: options[0] });

    const cards: ChatThreadItem[] = [];
    emitFactChoiceGroups(cards, 'm1', 0, result, readGroupResolutions(result)!, false);
    expect(cards).toEqual([expect.objectContaining({ kind: 'fact-card', action: 'followed', statements: [options[0]] })]);
  });
});

describe('Add as a fact instead', () => {
  it('saves the first option as one fact, keeps nothing followed and settles the card as added', async () => {
    const { decideProposeTrack } = require('@/lib/news-harness/article-feedback/agent-core');
    const { makeFollowStorySubject } = require('@/lib/news-harness/follow-story');
    const staged = decideProposeTrack(
      { options: [{ label: 'Tour de France', search: 'Tour de France' }, { label: 'Pro Cycling', search: 'professional road cycling' }] },
      makeFollowStorySubject(),
      'en',
    );
    const proposal = staged.sideEffects.proposal;

    const ok = await addTrackAsFact({ resultKey: 'm2::0', baseResult: staged.result }, proposal);

    expect(ok).toBe(true);
    expect((await getFacts()).map((f) => f.statement)).toEqual(['Tour de France']);
    expect(await stories()).toHaveLength(0);
    const result = useFloatingChatStore.getState().toolCallResults['m2::0'];
    expect(result.profileStep).toBe('added');
    expect(result.profileSaved).toEqual([expect.objectContaining({ statement: 'Tour de France' })]);
  });
});
