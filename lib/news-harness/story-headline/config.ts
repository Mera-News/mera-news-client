// news-harness — story-headline tuning constants (PURE, RN-free).
//
// Shares the same 4096-ctx / 1024-out budget as every other on-device flow, so
// the input side must stay well under ~3072 tokens. We cap the number of titles
// fed in and truncate each so even a large story fits comfortably.

/** Max article titles fed to the headline prompt. */
export const MAX_TITLES = 12;

/** Each title is truncated to this many chars in the prompt. */
export const MAX_TITLE_CHARS = 140;

/** Target ceiling on the generated headline length (prompt guidance). */
export const MAX_HEADLINE_WORDS = 10;

/** Target ceiling on an English follow label (the follow card's own label cap). */
export const MAX_LABEL_WORDS = 5;

/** The label and its search text are each truncated to this many chars. */
export const MAX_LABEL_CHARS = 120;
