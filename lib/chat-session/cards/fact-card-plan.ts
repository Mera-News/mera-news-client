// The fact choice card's decisions without its UI: what a tapped row would save, whether it replaces a
// fact, and the commit itself. A card host (the chat panel, onboarding, a web page) draws the card and
// calls these. Nothing is written until `commitFactCard`.
import { commitFactChoices, type FactCommitResult } from '@/lib/chat-tools/fact-commit';
import { getFacts } from '@/lib/database/services/fact-service';
import { getByFact } from '@/lib/database/services/topic-service';
import { attributeKey, isLocationKey, mayReplaceKey } from '@/lib/mera-harness';

/** What a tap decided, for a host outside a chat message (onboarding). */
export type FactChoiceResolution =
  | { outcome: 'added' | 'kept-both'; factId: string | null; statement: string }
  | {
      outcome: 'replaced';
      factId: string | null;
      statement: string;
      replaced: { statement: string; attribute: string | null };
    }
  | { outcome: 'skipped' }
  /** The commit threw; the card stays as it was, so a tap can try again. */
  | { outcome: 'failed' };

/** The fact a replace would destroy, as the card names it. */
export type ReplaceTarget = { statement: string; topicCount: number; attribute: string | null };

/** One row's landing (onboarding): see `optionRoles` on the card. */
export type FactOptionRole = { landing: boolean; skillId: string | null; asTyped: boolean };

/**
 * Would keeping both facts leave the persona contradicting itself? Two home
 * facts do (two current homes); two facts under the very same attribute do.
 * The key PREFIX alone is too coarse here: "background: country of origin"
 * and "background: origin and current residence" share it and can both be
 * true, which is exactly the Keep both case.
 */
export function contradicts(a: string | null, b: string | null): boolean {
  if (isLocationKey(a) && isLocationKey(b)) return true;
  const norm = (x: string | null) => (x ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return norm(a) === norm(b);
}

/**
 * What a replacement would destroy, or null when the fact is already gone (nothing would be destroyed
 * and `commitFactChoices` degrades the replace to a plain add). Throws when the read fails: a card must
 * then keep its accept blocked rather than fall back to a plain add.
 */
export async function readReplaceTarget(factId: string): Promise<ReplaceTarget | null> {
  const [facts, topics] = await Promise.all([getFacts(), getByFact(factId)]);
  const target = facts.find((f) => f.id === factId);
  if (!target) return null;
  return {
    statement: target.statement,
    topicCount: topics.filter((t) => t.status === 'active').length,
    attribute: target.questionnaireAttribute ?? null,
  };
}

export interface FactCardPlan {
  questionnaireAttribute: string | null;
  skillId: string | null;
  isReplace: boolean;
  acceptBlocked: boolean;
  canKeepBoth: boolean;
  keepBothOffered: boolean;
}

/**
 * The card's state for the selected row. `replaces` is null while the target is being read, and stays
 * null when the read failed.
 */
export function factCardPlan(input: {
  role: FactOptionRole | undefined;
  hostAttribute: string | null;
  topicSkillId: string | null;
  replacesFactId: string | null;
  replaces: ReplaceTarget | null;
}): FactCardPlan {
  const { role, hostAttribute, topicSkillId, replacesFactId, replaces } = input;
  const plainPicked = role !== undefined && !role.landing;
  const questionnaireAttribute = plainPicked ? null : hostAttribute;
  const skillId = role ? role.skillId : topicSkillId;
  // A HOME FACT IS ONLY REPLACED BY A HOME FACT, on every engine. Once the target is read and the rule
  // refuses, the card is an ordinary add.
  const replaceRefused = replaces !== null && !mayReplaceKey(questionnaireAttribute, replaces.attribute);
  const isReplace = replacesFactId !== null && !replaceRefused && !plainPicked;
  // No accept until the card can say what disappears.
  const acceptBlocked = isReplace && replaces === null;
  // Both keys KNOWN and different: only then can both facts be true at once. It picks the wording.
  const canKeepBoth =
    isReplace &&
    replaces !== null &&
    attributeKey(replaces.attribute) !== '' &&
    attributeKey(questionnaireAttribute) !== '' &&
    !contradicts(replaces.attribute, questionnaireAttribute);
  // Keep both is always offered on a replace card, once the card can name the fact it would keep.
  const keepBothOffered = isReplace && replaces !== null;
  return { questionnaireAttribute, skillId, isReplace, acceptBlocked, canKeepBoth, keepBothOffered };
}

/**
 * Save the tapped reading. A replace is ONE transaction in fact-commit, never delete-then-add; Keep both
 * is a plain add that leaves the old fact and its topics. `conflicts` leaves out the fact Keep both kept,
 * since Keep both already answered that conflict.
 */
export async function commitFactCard(input: {
  statement: string;
  questionnaireAttribute: string | null;
  replacesFactId: string | null;
  isReplace: boolean;
  skillId: string | null;
  mode: 'replace-or-add' | 'keep-both';
  replaces: ReplaceTarget | null;
}): Promise<FactCommitResult & { resolution: FactChoiceResolution }> {
  const { statement, questionnaireAttribute, replacesFactId, isReplace, skillId, mode, replaces } = input;
  const { savedFacts, conflicts } = await commitFactChoices([
    {
      statement,
      // Passed through so `resolveUserLocationFact` keeps recognising a residence fact.
      questionnaire: questionnaireAttribute ? { attribute: questionnaireAttribute } : undefined,
      ...(replacesFactId && isReplace && mode === 'replace-or-add' ? { replaces: replacesFactId } : {}),
      // The route the chat turn already chose, so topic generation runs this fact's own guideline.
      ...(skillId ? { skillId } : {}),
    },
  ]);
  const shown =
    mode === 'keep-both' && replacesFactId ? conflicts.filter((c) => c.existingFactId !== replacesFactId) : conflicts;
  const factId = savedFacts[0]?.id ?? null;
  const resolution: FactChoiceResolution =
    mode === 'keep-both'
      ? { outcome: 'kept-both', factId, statement }
      : replacesFactId && isReplace && replaces
        ? { outcome: 'replaced', factId, statement, replaced: { statement: replaces.statement, attribute: replaces.attribute } }
        : { outcome: 'added', factId, statement };
  return { savedFacts, conflicts: shown, resolution };
}
