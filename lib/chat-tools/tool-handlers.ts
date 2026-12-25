// Shared Tool Handlers — Used by both on-device LLM and cloud inference chat paths.
// Extracted from on-device-chat-agent.ts so both paths share identical tool execution logic.

import { meraAiAllowed } from '../subscription/ai-access-gate';
import {
  deleteFact,
  getFacts,
  isFactTopicsAuto,
  ORPHANED_TOPICS_ERROR,
  isOwedTopicRun,
  patchMetadata,
} from '../database/services/fact-service';
import { getSetting } from '../database/services/setting-service';
import { AccountService } from '../account-service';
import { useFloatingChatStore } from '../stores/floating-chat-store';
import { useMeraProtocolStore } from '../stores/mera-protocol-store';
import { useUserStore } from '../stores/user-store';
import { ProcessingMode } from '../generated/graphql-types';
import { enqueueJob, getActiveTopicGenFactIds, hasPendingJob } from '../database/services/inference-job-service';
import { inferenceQueue } from '../inference/InferenceQueue';
import { reopenFirstRun } from '../services/first-run';
import logger from '../logger';
import {
  filterFactChoiceGroups,
  normalizeStatement,
  type FactEntry,
} from '@/lib/news-harness/persona-management/fact-rules';
import { factChoiceGroupId } from './fact-choice-resolution';
import {
  TOPICS_REQUEUES, beginTopicGeneration } from '../database/services/topic-generation-status-service';
import { formatMb, getReadingPlans, planRatio } from '../subscription/reading-plans';
import { command } from '../sync/command';
import { platform } from '../platform';

// MAX_FACT_LENGTH's canonical home is the harness fact-rules module; re-exported
// here so existing importers of it from tool-handlers keep working.
export { MAX_FACT_LENGTH } from '@/lib/news-harness/persona-management/fact-rules';

/** How many sections one `explainMera` call may return.
 *
 *  A 3-section answer is already the single largest entry the CLOUD history
 *  budget will carry, so a model asking for all eight is capped rather than
 *  refused: an error there would burn a whole round trip to teach the model
 *  something the first three sections already answer. */
const MAX_EXPLAINER_SECTIONS = 3;

/**
 * `explainMera` — returns Mera's own reference documentation for the model to
 * answer from, so a question about privacy, encryption, the licence or the
 * known gaps is answered from sourced text instead of from memory.
 *
 * Pure read: no database, no network, no side effects. The ~15KB prose module
 * is `require`d LAZILY here (mirroring PersonaUpdateAgent.loadKnownPublicationNames)
 * so it never enters app startup evaluation — it is only ever needed on a turn
 * where the user actually asked.
 *
 * An unknown id returns `{ error, availableTopics }` rather than a partial
 * answer or an empty list: the model can then retry with a real id, which is
 * strictly better than it inventing a guarantee to fill the gap. That is also
 * why a missing/empty `topics` is an error and not a silent default.
 */
export async function handleExplainMera(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { MERA_EXPLAINER_SECTIONS, PLAN_SIZES_TOKEN, PLAN_FREE_KEEPS_TOKEN, PLAN_TRIAL_TOKEN } =
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@/lib/news-harness/prompts/mera-explainer-content') as typeof import('@/lib/news-harness/prompts/mera-explainer-content');
  const availableTopics = Object.keys(MERA_EXPLAINER_SECTIONS);
  const copy = platform('lib/chat-tools/tool-handlers').explainerPlanCopy?.() ?? null;

  const requested = args.topics;
  if (!Array.isArray(requested) || requested.length === 0) {
    return {
      error: 'topics must be a non-empty array of topic ids',
      availableTopics,
    };
  }

  const capped = requested.slice(0, MAX_EXPLAINER_SECTIONS);
  const unknown = capped.filter(
    (t) => typeof t !== 'string' || !availableTopics.includes(t),
  );
  if (unknown.length > 0) {
    return {
      error: `Unknown topic(s): ${unknown.map((t) => String(t)).join(', ')}`,
      availableTopics,
    };
  }

  // De-duplicated, order preserved: a repeated id would otherwise pay for the
  // same section twice out of a budget where these are the largest entries.
  const seen = new Set<string>();
  const sections = (capped as string[])
    .filter((t) => (seen.has(t) ? false : (seen.add(t), true)))
    .map((topic) => ({
      topic,
      // Function replacers: a host sentence holding `$&` or `$1` must not be read as a pattern.
      text: MERA_EXPLAINER_SECTIONS[topic as keyof typeof MERA_EXPLAINER_SECTIONS]
        .replace(PLAN_SIZES_TOKEN, () => planSizesSentence(copy?.planNames))
        .replace(PLAN_FREE_KEEPS_TOKEN, () => oneSentence(copy?.freeKeeps))
        .replace(PLAN_TRIAL_TOKEN, () => oneSentence(copy?.offer)),
    }));

  return { sections };
}

/** A host text as one sentence led by a space and ended by a full stop; empty when none or a token is left in it. */
function oneSentence(raw: string | undefined): string {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.includes('{{')) return '';
  return ` ${/[.!?]$/.test(text) ? text : `${text}.`}`;
}

/** The plan sizes as the server enforces them, as one sentence for the explainer; empty while unknown. */
function planSizesSentence(names?: { individual?: string; professional?: string }): string {
  const plans = getReadingPlans();
  if (!plans) return '';
  const individual = names?.individual?.trim() || 'the standard plan';
  const professional = names?.professional?.trim() || 'the larger plan';
  const more = planRatio(plans.professional, plans.individual);
  return (
    ` Today the daily cloud reading is ${formatMb(plans.individual)} on ${individual}` +
    ` and ${formatMb(plans.professional)} on ${professional}` +
    (more ? ` (${more} times more than ${individual})` : '') +
    '.'
  );
}

/** Resolves userId from Zustand store (warm) or WatermelonDB (cold). */
async function getStoredUserId(): Promise<string | null> {
  let userId = useUserStore.getState().userId;
  if (!userId) {
    userId = await getSetting('cached_user_id');
  }
  return userId;
}

/**
 * OFFERS extracted facts for the user to confirm. Writes NOTHING.
 *
 * This used to save every fact and fire topic generation before it returned, so
 * the "Topics I'll track" card was an undo, not a confirmation. That is how
 * "I'm interested in sporting football club" became the saved fact "Interested
 * in sporting a football club" — one inserted article decided that `sporting`
 * was a verb, and topic generation then had no entity to anchor to and fell back
 * to the user's city.
 *
 * Now it returns `pendingFacts` and stops. `commitFactChoices` (fact-commit.ts)
 * does the writing, once the user taps a reading on a FactChoiceCard.
 *
 * `factsSaved: 0` in the returned shape is LOAD-BEARING, not decoration.
 * `deriveThreadItems.deriveCard` falls back to reading this tool's INPUT when
 * `savedFacts` is absent, so without an explicit zero every staged turn would
 * render a "Saved to your persona" card listing candidate statements that were
 * never saved — a lie on the exact surface this change exists to make honest.
 */
export async function handleSaveExtractedFacts(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const facts = args.extracted_user_information as FactEntry[] | undefined;

  if (!Array.isArray(facts) || facts.length === 0) {
    return {
      success: true,
      staged: true,
      factsSaved: 0,
      savedFacts: [],
      conflicts: [],
      groupResolutions: {},
      pendingFacts: [],
    };
  }

  // Load existing facts for dedup — local LLMs often re-emit known facts, and a
  // reading that duplicates one is dropped from the CARD rather than offered and
  // then refused after the tap.
  const existingFacts = await getFacts();
  const existingStatements = existingFacts.map((f) => normalizeStatement(f.statement));

  // The accept/reject DECISIONS stay the harness's pure fact-rules; this handler
  // keeps the side effects, which are now logging and nothing else.
  const { groups, rejected } = filterFactChoiceGroups(facts, existingStatements);

  for (const r of rejected) {
    if (r.reason === 'too-long') {
      logger.warn('Rejected fact exceeding max length', {
        length: r.statement.length,
      });
    } else if (r.reason === 'meta') {
      logger.debug('Rejected meta-conversational fact', { length: r.statement.length });
    }
  }

  logger.debug('[saveExtractedFacts] staged', {
    groups: groups.length,
    options: groups.map((g) => g.options.length),
  });

  return {
    success: true,
    staged: true,
    factsSaved: 0,
    savedFacts: [],
    conflicts: [],
    // `groupResolutions` is a SCHEMA MARKER written at staging time, NOT "has
    // anyone committed yet". Its PRESENCE is what tells deriveThreadItems that
    // this blob is group-shaped, so both legacy readers (deriveCard's aggregate
    // fact-card and savedFactsWithIds) can be gated on its absence and a
    // pre-change persisted result keeps rendering exactly as it does today.
    // Writing it empty here rather than on first commit means the marker exists
    // for the whole pending window, including a turn nobody ever answers.
    groupResolutions: {},
    pendingFacts: groups.map((g, index) => ({
      index,
      // Stamped now so identity is decided by the staging side once, rather
      // than recomputed at every render from whatever survived validation.
      groupId: factChoiceGroupId(index, g.options),
      options: g.options,
      questionnaireAttribute: g.questionnaire?.attribute ?? null,
      // On the SPINE, so deriveThreadItems reads one structured field rather
      // than re-parsing the raw tool arguments. Carried only -- whether it is
      // HONOURED is decided at commit time against a confirmed choice.
      ...(g.replaces ? { replaces: g.replaces } : {}),
      ...(g.topicSkillId ? { topicSkillId: g.topicSkillId } : {}),
      ...(g.endsAt ? { endsAt: g.endsAt } : {}),
      ...(g.firstDay ? { firstDay: g.firstDay } : {}),
    })),
  };
}

/**
 * Facts with an enqueue in flight right now. `hasPendingJob` reads the table
 * asynchronously, so two same-tick callers (a double-tapped Retry) would both
 * see "no job" and enqueue two. Synchronous claim, released once the enqueue
 * settles; after that the job row itself is the dedupe.
 */
const enqueuingTopicGen = new Set<string>();

export interface TopicGenEntry {
  id: string;
  statement: string;
  /** The topic guideline the CHAT TURN chose for this fact, e.g.
   *  `topics/residence`. Absent: the handler derives one from the fact's
   *  attribute at run time, falling back to `topics/generic`. */
  skillId?: string;
}

export function triggerTopicGeneration(
  savedFactEntries: TopicGenEntry[],
): void {
  void startTopicGeneration(savedFactEntries);
}

/** False for a fact whose topics the reader manages. A fact not found (or a failed read) counts as on. */
async function topicsAutoFor(factId: string): Promise<boolean> {
  const fact = (await getFacts().catch(() => [])).find((f) => f.id === factId);
  return !fact || isFactTopicsAuto(fact);
}

/**
 * ONE QUEUED JOB PER FACT, cloud or on-device. Every run is ISOLATED:
 * the handler sees this fact alone, and combination topics come only from the
 * deferred pass. The cloud path used to make one inline batch call carrying the
 * other facts and a location line from another fact; that is retired. A queued
 * job survives an app kill and `InferenceQueue.start()` recovers it.
 *
 * Resolves once the jobs are enqueued, not when generation is done: the cards
 * observe `topics_status`. Never rejects.
 */
export async function startTopicGeneration(
  savedFactEntries: TopicGenEntry[],
  /** The reader asked (Retry): runs even on a fact whose topics the reader manages. */
  opts: { asked?: boolean } = {},
): Promise<void> {
  if (savedFactEntries.length === 0) return;
  if (!meraAiAllowed()) return;
  const useCloud =
    useMeraProtocolStore.getState().processingMode === ProcessingMode.Cloud;

  await Promise.all(
    savedFactEntries.map(async (entry) => {
      if (enqueuingTopicGen.has(entry.id)) return;
      enqueuingTopicGen.add(entry.id);
      try {
        const [pending, auto] = await Promise.all([
          hasPendingJob('topic_gen', 'factId', entry.id),
          opts.asked ? true : topicsAutoFor(entry.id),
        ]);
        if (pending || !auto) return;
        await enqueueJob('topic_gen', {
          factId: entry.id,
          factStatement: entry.statement,
          useCloud,
          ...(entry.skillId ? { skillId: entry.skillId } : {}),
          // Deliberately NO excludeTopics: the handler reads the live lists at
          // RUN time. A snapshot here is durable and stale by the time it runs.
        });
        reopenFirstRun();
        inferenceQueue.notify();
      } catch (err: unknown) {
        logger.warn('Failed to enqueue topic gen', { factId: entry.id, error: String(err) });
      } finally {
        enqueuingTopicGen.delete(entry.id);
      }
    }),
  );
}

/**
 * No fact waits on a run nobody queued: one saved while Mera AI read as off, whose job was lost, or
 * that the orphan sweep gave up on for that reason, gets its job again. Run at launch, on every
 * foreground and when access begins. Never rejects.
 */
export async function requeueOwedTopicRuns(): Promise<void> {
  // A paired phone's facts and jobs are the pod's.
  if (!meraAiAllowed() || platform('lib/chat-tools/tool-handlers').podCommand) return;
  try {
    const live = await getActiveTopicGenFactIds();
    const owed = (await getFacts()).filter(
      (f) =>
        !live.has(f.id) &&
        isOwedTopicRun(f.metadata) &&
        (f.topicsStatus === 'pending' ||
          (f.topicsStatus === 'error' && f.metadata?.topicGenError?.[0] === ORPHANED_TOPICS_ERROR)),
    ).slice(0, 3);
    // Counted before the run: one that takes the app down is still counted.
    for (const f of owed) {
      const runs = Number((f.metadata as Record<string, unknown> | undefined)?.[TOPICS_REQUEUES] ?? 0);
      await patchMetadata(f.id, { [TOPICS_REQUEUES]: runs + 1 } as unknown as Record<string, string[]>);
    }
    const failed = owed.filter((f) => f.topicsStatus === 'error');
    for (const f of failed) await clearTopicGenError(f.id);
    await beginTopicGeneration(failed.map((f) => f.id));
    await startTopicGeneration(owed.map(({ id, statement }) => ({ id, statement })));
  } catch (err: unknown) {
    logger.warn('[topicGen] owed runs not queued', { error: String(err) });
  }
}

/** Read one fact's current metadata (empty object if it can't be read). */
async function readFactMetadata(factId: string): Promise<Record<string, string[]>> {
  const facts = await getFacts();
  return facts.find((f) => f.id === factId)?.metadata ?? {};
}

/** Drops the stored `topicGenError` so the fact leaves the failed state. */
async function clearTopicGenError(factId: string): Promise<void> {
  const metadata = await readFactMetadata(factId);
  if (!metadata.topicGenError) return;
  await patchMetadata(factId, { topicGenError: undefined });
  useFloatingChatStore.getState().notifyFactMutation();
}

/**
 * User-initiated retry of topic generation for ONE fact. Clears the recorded
 * error, re-stamps 'pending', then enqueues through `startTopicGeneration`,
 * whose synchronous claim makes a double tap one job. Never rejects.
 */
async function retryTopicGenerationLocal(
  factId: string,
  factStatement: string,
  skillId?: string,
): Promise<void> {
  try {
    await clearTopicGenError(factId);
    await patchMetadata(factId, { [TOPICS_REQUEUES]: undefined });
    // Back to 'pending' for the duration of the run. Clearing the marker alone
    // left the column on 'error', so the card and the profile row kept reading
    // failed while the retry was actually in flight.
    await beginTopicGeneration([factId]);
  } catch (err: unknown) {
    logger.warn('[topicGen] Failed to clear topicGenError before retry', {
      factId,
      error: String(err),
    });
  }
  await startTopicGeneration([{ id: factId, statement: factStatement, skillId }], { asked: true });
}

export const retryTopicGeneration = command('retryTopicGeneration', retryTopicGenerationLocal);

/** Updates user language config immediately on the server (settings, not PII). */
export async function handleUpdateUserConfig(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const languageCodes = args.language_codes as string[] | undefined;

  if (!Array.isArray(languageCodes)) {
    return { success: true, message: 'No config fields provided' };
  }

  const config = { language_codes: languageCodes };

  // Immediate fire-and-forget server update
  const userId = await getStoredUserId();
  if (userId) {
    AccountService.updateUserConfig(userId, config)
      .catch(err => logger.warn('[updateUserConfig] Server update failed', { error: String(err) }));
  } else {
    logger.warn('[updateUserConfig] No userId available — skipping server update');
  }

  return {
    success: true,
    language_codes: config.language_codes,
  };
}

/**
 * Deletes facts from local DB by their local IDs.
 * Supports fallback matching by statement text — the small on-device LLM
 * sometimes provides the fact text instead of the UUID from [brackets].
 */
export async function handleDeleteUserFacts(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const factIds = args.fact_ids as string[] | undefined;

  if (!Array.isArray(factIds) || factIds.length === 0) {
    return { error: 'fact_ids must be a non-empty array' };
  }

  // Resolve all facts to delete (by ID, attribute key, or statement text)
  const allFacts = await getFacts();
  const factsByIdMap = new Map(allFacts.map(f => [f.id, f]));

  /**
   * ALL facts sharing a key, not the last one to claim it.
   *
   * This used to be `new Map(allFacts.map(...))`, which is LAST-WINS, and the
   * attribute lookup ran BEFORE the id lookup. A persona holding two
   * location-ish facts therefore had one of them silently unreachable, and a
   * delete naming that attribute removed whichever sat last in `getFacts()`
   * order -- newest-first, so the OLDEST match. That is how "Expat from India
   * living in Nieuw-West, Amsterdam" vanished while the user was replacing
   * their residence: the origin fact was the oldest location-ish match and
   * absorbed a delete aimed at the residence.
   */
  const groupBy = (key: (f: (typeof allFacts)[number]) => string | null) => {
    const m = new Map<string, typeof allFacts>();
    for (const f of allFacts) {
      const k = key(f);
      if (!k) continue;
      const bucket = m.get(k);
      if (bucket) bucket.push(f);
      else m.set(k, [f]);
    }
    return m;
  };
  const byAttr = groupBy((f) => f.questionnaireAttribute?.toLowerCase().trim() ?? null);
  const byText = groupBy((f) => f.statement.toLowerCase().trim());

  const factsToDelete: typeof allFacts = [];
  const seenIds = new Set<string>();
  const ambiguous: { input: string; candidates: { id: string; statement: string }[] }[] = [];

  for (const rawId of factIds) {
    const trimmed = rawId.trim().replace(/^\[|\]$/g, '');

    // ID FIRST. An id names exactly one fact; an attribute or a statement may
    // name several, and resolving those before the unambiguous handle is what
    // let a precise request be answered imprecisely.
    const byId = factsByIdMap.get(trimmed);
    const matches = byId
      ? [byId]
      : byAttr.get(trimmed.toLowerCase()) ?? byText.get(trimmed.toLowerCase()) ?? [];

    if (matches.length === 0) {
      // Lengths only: a warning is a Sentry breadcrumb in production.
      logger.warn('[deleteUserFacts] Fact not found', { inputLength: trimmed.length });
      continue;
    }
    if (matches.length > 1) {
      // REFUSED, not guessed. Deleting a fact is irreversible and cascades to
      // its topics, so an ambiguous handle is answered with the candidates and
      // their ids rather than with a coin flip.
      ambiguous.push({
        input: trimmed,
        candidates: matches.map((f) => ({ id: f.id, statement: f.statement })),
      });
      logger.warn('[deleteUserFacts] ambiguous handle, refusing', {
        inputLength: trimmed.length,
        count: matches.length,
      });
      continue;
    }
    const fact = matches[0];
    if (!seenIds.has(fact.id)) {
      seenIds.add(fact.id);
      factsToDelete.push(fact);
    }
  }

  if (ambiguous.length > 0 && factsToDelete.length === 0) {
    return {
      error: 'ambiguous fact reference, pass an exact fact id',
      ambiguous,
      deletedCount: 0,
      deletedStatements: [],
    };
  }

  if (factsToDelete.length === 0) {
    return { success: true, deletedCount: 0, deletedStatements: [] };
  }

  // Snapshot statements before deletion so fact cards can render what was removed.
  const deletedStatements = factsToDelete.map((fact) => fact.statement);

  let deletedCount = 0;
  for (const fact of factsToDelete) {
    await deleteFact(fact.id);
    deletedCount++;
  }
  useFloatingChatStore.getState().notifyFactMutation();

  return { success: true, deletedCount, deletedStatements };
}

/**
 * Issues a server-authoritative LLM warning. The server increments
 * llmWarningCount and blocks the user at count >= 3. On success we sync the
 * returned persona into the user store + WatermelonDB so the local cache (and
 * the config-panel banner) stay authoritative across restarts.
 *
 * Fails OPEN: a network hiccup returns blocked:false so a transient error never
 * wrongly locks a user out of the chat.
 */
export async function handleIssueWarning(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const reason = (args.reason as string) ?? 'No reason provided';
  const userId = await getStoredUserId();

  if (!userId) {
    // Never the reason: the model writes it from the person's chat.
    logger.warn('[issueWarning] No userId available — failing open');
    return {
      blocked: false,
      warningCount: 0,
      message: `Warning issued: ${reason}`,
    };
  }

  try {
    const persona = await AccountService.issueLlmWarning(userId, reason);

    // Sync the authoritative persona into the reactive store (config-panel
    // banner updates live) and persist to WatermelonDB (survives restart).
    useUserStore.getState().setUserPersona(persona);

    logger.warn('[issueWarning] Warning issued', {
      warningCount: persona.llmWarningCount,
      blocked: persona.blockedByLlm,
    });

    if (persona.blockedByLlm) {
      return {
        blocked: true,
        warningCount: persona.llmWarningCount,
        // The model reads `message` (English); the banner reads `blockedReason`,
        // the server's own text, and falls back to its translated key when empty.
        message:
          persona.blockedByLlmReason ??
          'User has been blocked due to repeated warnings.',
        blockedReason: persona.blockedByLlmReason ?? '',
      };
    }

    return {
      blocked: false,
      warningCount: persona.llmWarningCount,
      message: `Warning ${persona.llmWarningCount}/3 issued: ${reason}`,
    };
  } catch (error) {
    // Fail open — never block a user because of a transient network error.
    logger.captureException(error, {
      tags: { service: 'tool-handlers', method: 'handleIssueWarning' },
      extra: { userId },
    });
    return {
      blocked: false,
      warningCount: 0,
      message: `Warning issued: ${reason}`,
    };
  }
}
