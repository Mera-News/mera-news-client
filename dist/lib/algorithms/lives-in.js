"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.LIVES_IN = void 0;
// The one wording test for "this statement says the reader lives somewhere": "Lives in ...", and the
// reader's own "I live in ...", saved as typed when no model answered. Opening words only, so a
// relative ("My parents live in ...") never matches.
const LIVES_IN = exports.LIVES_IN = /^\s*(?:i\s+)?lives?\s+in\b/i;