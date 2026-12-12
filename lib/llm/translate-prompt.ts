// The browser page translation prompt: the system slot and the keyed JSON message. Pure, so the
// prompt-hash test can build it without a platform host.
import { CLOUD_BASE_SLOTS } from '../harnesses/slots.generated';
import { render } from '../harnesses/template';
import { asUntrusted } from '../news-harness/prompts/untrusted-text';
import { findSupportedLanguage } from '../supported-languages';

const languageName = (code: string): string => findSupportedLanguage(code)?.name ?? code;

/** The system prompt and the keyed JSON message for `texts`; the caller caps them, each value goes through asUntrusted. */
export function buildTranslatePrompt(texts: readonly string[], source: string, target: string): { system: string; prompt: string } {
  const system = render(CLOUD_BASE_SLOTS['translate/page'], { src: languageName(source), tgt: languageName(target) });
  const keyed: Record<string, string> = {};
  texts.forEach((t, i) => { keyed[String(i)] = asUntrusted(t, t.length); });
  return { system, prompt: JSON.stringify(keyed) };
}
