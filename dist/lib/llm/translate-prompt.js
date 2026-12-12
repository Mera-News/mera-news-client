"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.buildTranslatePrompt = buildTranslatePrompt;
var _slots = require("../harnesses/slots.generated");
var _template = require("../harnesses/template");
var _untrustedText = require("../news-harness/prompts/untrusted-text");
var _supportedLanguages = require("../supported-languages");
// The browser page translation prompt: the system slot and the keyed JSON message. Pure, so the
// prompt-hash test can build it without a platform host.

const languageName = code => (0, _supportedLanguages.findSupportedLanguage)(code)?.name ?? code;

/** The system prompt and the keyed JSON message for `texts`; the caller caps them, each value goes through asUntrusted. */
function buildTranslatePrompt(texts, source, target) {
  const system = (0, _template.render)(_slots.CLOUD_BASE_SLOTS['translate/page'], {
    src: languageName(source),
    tgt: languageName(target)
  });
  const keyed = {};
  texts.forEach((t, i) => {
    keyed[String(i)] = (0, _untrustedText.asUntrusted)(t, t.length);
  });
  return {
    system,
    prompt: JSON.stringify(keyed)
  };
}