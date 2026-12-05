// The reason-prompt edit, as a reversible delta, so the archive tests can
// still prove "shipped = archive + named changes, and nothing else".
//
// The edit replaced the low-score example that used the rubric label
// "foreign-domestic" (the model copied it into a reader's note) and added one
// paragraph telling the model never to name the rules. `undoUx1ReasonLabelRule`
// takes both back out; applied to the shipped prompt it must yield the text the
// archived arms were built from.

import { RULE_NAME_BAN } from '@/lib/news-harness/prompts/prompts';

export const UX1_NEW_EXAMPLE =
    "\"Bulgaria's digital-ID policy is a Bulgarian domestic matter; no tie to your country.\"";
export const UX1_OLD_EXAMPLE =
    "\"Bulgaria's digital-ID policy is foreign-domestic; no tie to your country.\"";
export const UX1_LABEL_RULE = `\n\n${RULE_NAME_BAN}`;

export function undoUx1ReasonLabelRule(prompt: string): string {
    return prompt.replace(UX1_LABEL_RULE, '').replace(UX1_NEW_EXAMPLE, UX1_OLD_EXAMPLE);
}

/** The note line for a `named` row (a no-stake match on something the reader
 *  named, scored 0.40 to 0.55), added to the shipped reason tone table only. */
export const NAMED_NOTE_LINE =
    ' If the article only matches something they named and changes nothing for them, state that plain link, with no effect and no denial: "Fitness apps leaked users\' home locations, a location-privacy story you follow."';

export function undoNamedNoteLine(prompt: string): string {
    return prompt.replace(NAMED_NOTE_LINE, '');
}

/** The headline reason prompt got the same ban as its own block (K-3),
 *  between its task and its rules. This takes it back out, so the archive
 *  arms still compare against the text they were built from. */
export function undoUx1HeadlineRuleBan(prompt: string): string {
    return prompt.replace(`\n\n${RULE_NAME_BAN}`, '');
}
