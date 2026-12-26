// The one wording test for "this statement says the reader lives somewhere": "Lives in ...", and the
// reader's own "I live in ...", saved as typed when no model answered. Opening words only, so a
// relative ("My parents live in ...") never matches.
export const LIVES_IN = /^\s*(?:i\s+)?lives?\s+in\b/i;
