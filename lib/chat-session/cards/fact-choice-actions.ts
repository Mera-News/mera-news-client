// fact-choice-actions — the SIDE-EFFECT half of per-group fact-choice state.
//
// Sibling of topic-plan-actions.ts, and the same contract: the card requests, a
// single tested module decides and writes. Every write to a fact-choice tool
// result goes through `resolveGroup` below, so the in-memory and durable halves
// can never disagree and no card owns its own merge logic.
//
// THE MERGE MUST READ THE STORE, NEVER A RENDER-TIME CLOSURE. Two fast taps on
// two different cards both resolve into the SAME blob, and a card that merged
// into the `toolCallResults` value it captured at render would write back a blob
// missing whatever the other tap had just committed — silently losing a saved
// fact. The snapshot below is taken with `getState()` immediately before the
// `set`, with no `await` between them, so nothing can interleave: JS is single
// threaded and zustand's `set` is synchronous. Anything async (the actual fact
// commit) happens BEFORE this function is called, never inside the window.

import { patchMessageToolCallResult } from '@/lib/database/services/conversation-service';
import {
  factChoiceGroupId,
  mergeGroupResolution,
  type FactChoiceResolution,
} from '@/lib/chat-tools/fact-choice-resolution';
import logger from '@/lib/logger';
import { commitFactChoices } from '@/lib/chat-tools/fact-commit';
import { getFacts } from '@/lib/database/services/fact-service';
import { eventWindow, filterFactChoiceGroups, weekBefore, type FactEntry } from '@/lib/news-harness/persona-management/fact-rules';
import type { ConversationMessage } from '@/lib/llm/types';
import { savedFactsWithIds } from './derive-fact-cards';
import type { PendingDelete, SaveAsWrittenOffer } from './types';
import { handleDeleteUserFacts } from '@/lib/chat-tools/tool-handlers';
import { useFloatingChatStore } from '@/lib/stores/floating-chat-store';
import { executeProposalActions } from '@/lib/chat-tools/proposal-handlers';
import { makeFollowStorySubject } from '@/lib/news-harness/follow-story';
import { syncFollowedStoryNow } from '@/lib/tracking/track-actions';

/**
 * Apply one group's outcome to the tool result at `resultKey`.
 *
 * `resolution === undefined` removes the entry, which is how Undo returns a
 * dismissed group to pending.
 *
 * The durable half is fire-and-forget on purpose: a missing message row is NOT
 * an error (an assistant message persists only once the turn finalises, so a
 * fast tap can land first) and the chat session (lib/chat-session) merges the store override in
 * at write time to close that race. Failing the tap because the row is not there
 * yet would be a regression against a race the persistence layer already
 * handles.
 */
export function resolveGroup(
  resultKey: string,
  groupId: string,
  resolution: FactChoiceResolution | undefined,
  baseResult: Record<string, unknown>,
): Record<string, unknown> {
  const store = useFloatingChatStore.getState();
  // READ -> MERGE -> WRITE, synchronously. See the module header.
  //
  // `baseResult` is the tool call's OWN staged result, and it is required, not a
  // convenience. The store holds OVERRIDES ONLY: on the first tap of a turn
  // there is no entry at `resultKey` at all, because the staged blob lives on
  // `message.toolCalls[idx].result` and nothing has copied it across. Merging
  // into `undefined` produced a blob whose spine was empty, the deriver applied
  // it as the whole result, found no groups and emitted NO CARDS — every card in
  // the turn vanished on the first tap, with the fact still saved because the
  // commit had already run. Falling back to the staged result is what makes the
  // first merge and every later one identical.
  const current =
    (store.toolCallResults[resultKey] as Record<string, unknown> | undefined) ?? baseResult;
  const next = mergeGroupResolution(current, groupId, resolution);
  storeResult(resultKey, next);
  return next;
}

/** The in-memory override and the durable row, for one tool result. */
function storeResult(resultKey: string, next: Record<string, unknown>): void {
  useFloatingChatStore.getState().setToolCallResult(resultKey, next);
  const [messageId, indexRaw] = resultKey.split('::');
  const index = Number(indexRaw);
  if (messageId && Number.isInteger(index)) {
    void patchMessageToolCallResult(messageId, index, next).catch((err: unknown) => {
      logger.warn('[fact-choice] durable patch failed', { resultKey, error: String(err) });
      return false;
    });
  }
}

/**
 * Apply SEVERAL groups' outcomes in one pass.
 *
 * "Add all" and "Skip all" resolve N groups at once, and doing that as N calls
 * to `resolveGroup` would be N store writes, N re-renders and N durable patches
 * for one user tap. Folding them through `mergeGroupResolution` in a single
 * read-modify-write also means the fully-resolved rewrite fires exactly once,
 * on the final merge, rather than being evaluated against N-1 partial states.
 */
export function resolveGroups(
  resultKey: string,
  entries: { groupId: string; resolution: FactChoiceResolution | undefined }[],
  baseResult: Record<string, unknown>,
): Record<string, unknown> {
  const store = useFloatingChatStore.getState();
  // Same required fallback as resolveGroup: "Add all" is usually the FIRST
  // resolution of the turn, so the store entry is the one that does not exist.
  let next =
    (store.toolCallResults[resultKey] as Record<string, unknown> | undefined) ?? baseResult;
  for (const entry of entries) {
    next = mergeGroupResolution(next, entry.groupId, entry.resolution);
  }
  const settled = next ?? {};
  store.setToolCallResult(resultKey, settled);

  const [messageId, indexRaw] = resultKey.split('::');
  const index = Number(indexRaw);
  if (messageId && Number.isInteger(index)) {
    void patchMessageToolCallResult(messageId, index, settled).catch((err: unknown) => {
      logger.warn('[fact-choice] durable batch patch failed', {
        resultKey,
        error: String(err),
      });
      return false;
    });
  }
  return settled;
}

/**
 * "Follow as a story instead" on a fact card: the statement (English, as every
 * fact statement is) becomes a followed story and the group is resolved as
 * followed, so nothing is saved as a fact. False leaves the card pending.
 */
export async function followFactInstead(card: {
  resultKey: string;
  groupId: string;
  baseResult: Record<string, unknown>;
  options: string[];
  statement: string;
}): Promise<boolean> {
  const label = card.statement.trim();
  if (!label) return false;
  try {
    const r = await executeProposalActions(
      [{ type: 'track_story', label, searchText: label, subject: makeFollowStorySubject(), labelLanguage: 'en' }],
      { confirmedByUser: true, syncFeed: false },
    );
    if (r.applied === 0 || r.errors.length > 0) return false;
    if (r.alreadyFollowed === 0) void syncFollowedStoryNow();
  } catch (err) {
    logger.error('[fact-choice] follow instead failed', err, { resultKey: card.resultKey });
    return false;
  }
  resolveGroup(card.resultKey, card.groupId, { status: 'followed', options: card.options, label }, card.baseResult);
  return true;
}

/** The sentences as written, each with its key and topic guideline. */
export async function commitAsWritten(entries: readonly SaveAsWrittenOffer['entry'][]) {
  const { savedFacts } = await commitFactChoices(
    entries.map((entry) => ({
      statement: entry.statement,
      ...(entry.questionnaire_attribute ? { questionnaire: { attribute: entry.questionnaire_attribute } } : {}),
      ...(entry.topic_skill_id ? { skillId: entry.topic_skill_id } : {}),
    })),
  );
  return savedFacts;
}

/**
 * "Save as I wrote it": commit the user's own sentence, then record
 * the saved fact on the offering call's result so the thread swaps the chip
 * for a Saved card and its topics. It goes through `commitFactChoices`, so topic
 * minting and geo derivation run as for any accepted fact, and the model never
 * sees the tap. Same store-then-durable shape as `resolveGroup`.
 */
export async function commitSaveAsWritten(offer: SaveAsWrittenOffer): Promise<void> {
  const { entry, resultKey, baseResult } = offer;
  try {
    const savedFacts = await commitAsWritten([entry]);
    const store = useFloatingChatStore.getState();
    const current = (store.toolCallResults[resultKey] as Record<string, unknown> | undefined) ?? baseResult;
    const next = { ...current, saveAsWrittenSaved: savedFacts };
    store.setToolCallResult(resultKey, next);
    const [messageId, indexRaw] = resultKey.split('::');
    const index = Number(indexRaw);
    if (messageId && Number.isInteger(index)) {
      void patchMessageToolCallResult(messageId, index, next).catch((err: unknown) => {
        logger.warn('[fact-choice] save-as-written patch failed', { resultKey, error: String(err) });
        return false;
      });
    }
  } catch (err) {
    logger.error('[fact-choice] save as written failed', err, { resultKey });
  }
}

/**
 * The removal card's Remove or Keep (owner-approved). Remove
 * deletes exactly the listed facts through the ordinary handler, with no model
 * turn; either way the outcome is recorded on the call's result, which is what
 * turns the card into "Removed from your persona" or "Nothing was removed."
 */
export async function confirmPendingDelete(pending: PendingDelete, choice: 'remove' | 'keep'): Promise<void> {
  const { resultKey, baseResult, factIds } = pending;
  try {
    let outcome: Record<string, unknown> = { deleteOutcome: 'kept' };
    if (choice === 'remove') {
      const out = await handleDeleteUserFacts({ fact_ids: factIds });
      outcome = {
        deleteOutcome: 'removed',
        deletedStatements: Array.isArray(out.deletedStatements) ? out.deletedStatements : [],
        deletedCount: typeof out.deletedCount === 'number' ? out.deletedCount : 0,
      };
    }
    const store = useFloatingChatStore.getState();
    const current = (store.toolCallResults[resultKey] as Record<string, unknown> | undefined) ?? baseResult;
    const next = { ...current, ...outcome };
    store.setToolCallResult(resultKey, next);
    const [messageId, indexRaw] = resultKey.split('::');
    const index = Number(indexRaw);
    if (messageId && Number.isInteger(index)) {
      void patchMessageToolCallResult(messageId, index, next).catch((err: unknown) => {
        logger.warn('[fact-choice] delete outcome patch failed', { resultKey, error: String(err) });
        return false;
      });
    }
  } catch (err) {
    logger.error('[fact-choice] removal failed', err, { resultKey });
  }
}

/**
 * Stores the reader's own trip with no tap, or rewords the one stored as `tripId`, keeping its id. The result
 * is the ordinary saved shape, so the thread draws the Saved card and its topics. When a card in this thread
 * already shows the fact, THAT card takes the new words and `result` is null: one trip, one Saved card.
 */
export async function saveTrip(
  entry: Record<string, unknown>,
  tripId: string | null,
  messages: readonly ConversationMessage[],
): Promise<{ id: string; result: Record<string, unknown> | null } | null> {
  const others = (await getFacts()).filter((f) => f.id !== tripId).map((f) => f.statement);
  const [group] = filterFactChoiceGroups([entry as FactEntry], others).groups;
  if (!group) return null;
  // An end day before the trip begins is a misreading, and would remove the fact before the trip: the words decide.
  const written = eventWindow(group.options[0], { endsAt: null, travel: true }, Date.now());
  const endsAt = group.endsAt && written.firstDay && group.endsAt < written.firstDay ? written.endsAt : group.endsAt;
  const commit = commitFactChoices([{
    statement: group.options[0],
    questionnaire: group.questionnaire,
    ...(group.topicSkillId ? { skillId: group.topicSkillId } : {}),
    ...(endsAt ? { endsAt } : {}),
    // The card's own default for a dated event: its stories start a week before.
    ...(group.firstDay ? { startsAt: weekBefore(group.firstDay, Date.now()) } : {}),
    ...(tripId ? { replaces: tripId, inPlace: true } : {}),
  }]);
  const { savedFacts, conflicts } = await commit.catch((err: unknown) => {
    logger.error('[fact-choice] trip not stored', err, { tripId });
    return { savedFacts: [], conflicts: [] };
  });
  const fact = savedFacts[0];
  if (!fact) return null;
  const groupId = factChoiceGroupId(0, group.options);
  const result = mergeGroupResolution(
    {
      pendingFacts: [{
        index: 0, groupId, options: group.options, questionnaireAttribute: group.questionnaire?.attribute ?? null,
        ...(group.topicSkillId ? { topicSkillId: group.topicSkillId } : {}),
      }],
    },
    groupId,
    { status: 'saved', statements: [fact.statement], savedFacts, conflicts },
  );
  const shownAt = tripId ? cardOf(tripId, messages) : null;
  if (!shownAt) return { id: fact.id, result };
  storeResult(shownAt, result);
  return { id: fact.id, result: null };
}

/** The key of the save call whose card shows this fact, or null. */
function cardOf(factId: string, messages: readonly ConversationMessage[]): string | null {
  const overrides = useFloatingChatStore.getState().toolCallResults;
  for (const m of messages) {
    const at = (m.toolCalls ?? []).findIndex((tc, i) => tc.name === 'saveExtractedFacts'
      && savedFactsWithIds((overrides[`${m.id}::${i}`] ?? tc.result ?? {}) as Record<string, unknown>).some((f) => f.id === factId));
    if (at >= 0) return `${m.id}::${at}`;
  }
  return null;
}
