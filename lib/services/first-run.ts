// The first Feed run: until one has finished, the app shows its progress card on an empty Feed.
// A run that ends while more work for that Feed is on its way must not count as the finish.

import { getFacts, PENDING_TOPICS_STALE_MS } from '@/lib/database/services/fact-service';
import { getActiveTopicGenFactIds } from '@/lib/database/services/inference-job-service';
import { getPipeline } from '@/lib/database/services/scoring-pipeline-store';
import { ProcessingMode } from '@/lib/generated/graphql-types';
import logger from '@/lib/logger';
import { useForYouStore } from '@/lib/stores/for-you-store';
import { useMeraProtocolStore } from '@/lib/stores/mera-protocol-store';

/** True while no run has finished and the Feed holds no pick. */
export function firstRunOpen(): boolean {
  const { lastProcessingRunFinishedAt, relevantArticleCount } = useForYouStore.getState();
  return lastProcessingRunFinishedAt === null && relevantArticleCount === 0;
}

/** Work that ends the run itself, later: a live scoring run, or topics whose feed sync is still to come. */
async function moreIsComing(runStartedAt: number): Promise<boolean> {
  if (await getPipeline()) return true;
  const [facts, live] = await Promise.all([getFacts(), getActiveTopicGenFactIds()]);
  const onDevice = useMeraProtocolStore.getState().processingMode === ProcessingMode.OnDevice;
  return facts.some((f) => {
    const stampedAt = Date.parse(f.topicsUpdatedAt ?? '');
    if (f.topicsStatus === 'pending') {
      // The phone's own model may never be ready, so its wait is capped.
      return live.has(f.id) && (!onDevice || Date.now() - stampedAt < PENDING_TOPICS_STALE_MS);
    }
    // Topics that landed after this run read its topic list: they start a sync of their own.
    return f.topicsStatus === 'done' && stampedAt > runStartedAt && !!f.metadata?.topics?.length;
  });
}

/**
 * A run ended: stamp it finished, unless it is a first run with more on its way.
 * `runStartedAt` is when the ending sync began, for the topics it could not have known.
 */
export async function finishProcessingRun(runStartedAt = Infinity): Promise<void> {
  if (firstRunOpen()) {
    try {
      if (await moreIsComing(runStartedAt)) return;
    } catch (err) {
      // Stamp anyway: a card that ends early beats one that never ends.
      logger.captureException(err, { tags: { service: 'first-run', method: 'finishProcessingRun' } });
    }
  }
  useForYouStore.getState().markProcessingRunFinished();
}

/** A fact's topics are being written for a Feed with no pick: an earlier empty run no longer counts. */
export function reopenFirstRun(): void {
  const { lastProcessingRunFinishedAt, relevantArticleCount, clearProcessingRunFinished } = useForYouStore.getState();
  if (lastProcessingRunFinishedAt !== null && relevantArticleCount === 0) clearProcessingRunFinished();
}
