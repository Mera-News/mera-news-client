// news-harness — story-headline prompt builder (PURE, RN-free).

import { asUntrusted } from '../prompts/untrusted-text';
import { MAX_HEADLINE_WORDS, MAX_LABEL_CHARS, MAX_LABEL_WORDS, MAX_TITLE_CHARS, MAX_TITLES } from './config';
import type { StoryHeadlinePrompt } from './types';

/** System prompt: name the overall story in ONE plain-language headline, strict
 *  JSON. Kept terse to protect the token budget. English-canonical (rendered
 *  via TranslatableDynamic downstream). */
const STORY_HEADLINE_SYSTEM_PROMPT =
  `You name an ongoing news story with ONE short headline.
You are given a numbered list of article titles that all cover the same developing story. Write a single headline that captures the overall story they share.

Rules:
- ONE headline, ${MAX_HEADLINE_WORDS} words or fewer.
- Plain, neutral language a general reader understands. No clickbait, no ALL CAPS, no trailing punctuation gimmicks.
- Describe the shared story, not any single article.
- Do not invent details that are not supported by the titles.

Output ONLY a JSON object, nothing else:
{"headline": "Floods displace thousands across northern India"}`;

/**
 * Build the {system, user} pair for one story-headline generation call. Titles
 * are de-blanked, capped, sanitized, and truncated before numbering.
 */
export function buildStoryHeadlinePrompt(titles: string[]): StoryHeadlinePrompt {
  const lines = (titles ?? [])
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .slice(0, MAX_TITLES)
    .map((t, i) => `${i + 1}. ${asUntrusted(t, MAX_TITLE_CHARS)}`);
  const user = `Article titles for this story:\n${lines.join('\n')}\n\nWrite the one-line headline now as a JSON object.`;
  return { system: STORY_HEADLINE_SYSTEM_PROMPT, user };
}

/** System prompt: the English name of a followed story whose label was written in
 *  another language. Stored English-canonical, translated on display. */
const STORY_LABEL_ENGLISH_SYSTEM_PROMPT =
  `You write the English name of a news story a reader follows.
You are given the story's name as the reader saw it, possibly in another language, and the English search used to find its news. Write that same name in English.

Rules:
- ${MAX_LABEL_WORDS} words or fewer, Title Case.
- Keep the meaning. Spell names the usual English way. Add nothing the name does not say.
- If the name is already English, return it unchanged.

Output ONLY a JSON object, nothing else:
{"headline": "Assam Floods"}`;

/**
 * Build the {system, user} pair that turns a follow's label into English. Only
 * the label and its search text are sent.
 */
export function buildStoryLabelEnglishPrompt(label: string, searchText: string): StoryHeadlinePrompt {
  const user =
    `Name: ${asUntrusted(label ?? '', MAX_LABEL_CHARS)}\n` +
    `Search: ${asUntrusted(searchText ?? '', MAX_LABEL_CHARS)}\n\n` +
    `Write the English name now as a JSON object.`;
  return { system: STORY_LABEL_ENGLISH_SYSTEM_PROMPT, user };
}
