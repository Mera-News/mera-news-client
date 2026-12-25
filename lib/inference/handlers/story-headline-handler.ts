// Handler for story_headline jobs. Two inputs, one English output written to the
// story's `llm_headline` with an 'en' stamp:
//   - `titles`: the titles of a tracked story's member articles, named in one headline.
//   - `label` + `searchText`: a follow label written in another language, put into
//     English so the app can translate it into whatever language the reader picks.
//     Nothing else about the story is sent.
// Cloud path = one E2EE completion; on-device path = one local completion. Mirrors
// the persona-summary handler's shape (input → LLM → strict JSON → write) and reuses
// the queue's retry mechanics. Non-destructive: any transport/parse failure leaves
// the stored title in place. The built-in model's "not now" is rethrown so the
// queue defers the job.

import { setLlmHeadline } from '../../database/services/tracked-story-service';
import { cloudComplete } from '../../llm/cloudComplete';
import { isOnDeviceMode } from '../../llm/on-device-gate';
import { completeLocal } from '../../llm/completeLocal';
import { buildStoryHeadlinePrompt, buildStoryLabelEnglishPrompt } from '../../news-harness/story-headline/prompt';
import { isOnDeviceDeferrable } from '../job-defer';
import { parseStoryHeadlineOutput } from '../../news-harness/story-headline/parser';
import logger from '../../logger';

export interface StoryHeadlinePayload {
  /** The tracked_stories row to write the headline back to. */
  trackedStoryId: string;
  /** Member-article titles the headline is derived from. */
  titles?: string[];
  /** A follow label to put into English (with `searchText`), instead of `titles`. */
  label?: string;
  /** The follow's English search text, sent beside `label`. */
  searchText?: string;
  /** Cloud vs on-device transport (defaults to on-device). */
  useCloud?: boolean;
}

export interface StoryHeadlineResult {
  ok: boolean;
}

/**
 * Stable dedupe key so a later enqueue can avoid stacking duplicate
 * headline jobs for the same story: `story_headline:<trackedStoryId>`.
 */
export function storyHeadlineDedupeKey(trackedStoryId: string): string {
  return `story_headline:${trackedStoryId}`;
}

export async function handleStoryHeadlineJob(
  payload: StoryHeadlinePayload,
): Promise<StoryHeadlineResult> {
  const trackedStoryId = payload.trackedStoryId;
  const titles = Array.isArray(payload.titles) ? payload.titles : [];
  const label = typeof payload.label === 'string' ? payload.label.trim() : '';

  if (!trackedStoryId || (titles.length === 0 && !label)) {
    logger.warn('[story-headline] invalid payload — skipping', {
      trackedStoryId,
      titleCount: titles.length,
    });
    return { ok: false };
  }

  const { system, user } = label
    ? buildStoryLabelEnglishPrompt(label, payload.searchText ?? '')
    : buildStoryHeadlinePrompt(titles);

  let raw = '';
  try {
    // A job queued in cloud mode runs locally if the mode has since changed.
    if (payload.useCloud && !(await isOnDeviceMode())) {
      raw = await cloudComplete(
        {
          systemPrompt: system,
          prompt: user,
          maxTokens: 128,
          temperature: 0.3,
        },
        { meraLane: 'story_headline' },
      );
    } else {
      raw = await completeLocal({
        systemPrompt: system,
        prompt: user,
        maxTokens: 128,
        temperature: 0.3,
        responseFormat: 'json',
        enableThinking: false,
      });
    }
  } catch (err) {
    // The built-in model said "not now" (busy, unavailable): the queue defers the job.
    if (isOnDeviceDeferrable(err)) throw err;
    // Transport failure — keep the fallback title (no write).
    logger.warn('[story-headline] completion failed', { error: String(err) });
    return { ok: false };
  }

  let headline: string;
  try {
    headline = parseStoryHeadlineOutput(raw);
  } catch (err) {
    // Model produced non-JSON garbage — keep the fallback title.
    logger.warn('[story-headline] parse failed', { error: err instanceof Error ? err.name : typeof err });
    return { ok: false };
  }

  await setLlmHeadline(trackedStoryId, headline, 'en');
  logger.debug('[story-headline] wrote headline', { trackedStoryId });
  return { ok: true };
}
