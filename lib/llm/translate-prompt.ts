// The browser page translation prompt: the system slot and the keyed JSON message. Pure, so the
// prompt-hash test can build it without a platform host.
import { CLOUD_BASE_SLOTS } from '../harnesses/slots.generated';
import { render } from '../harnesses/template';
import { asUntrusted } from '../news-harness/prompts/untrusted-text';
import { findSupportedLanguage } from '../supported-languages';

/** How much of each neighbour a retried piece carries. */
const NEIGHBOUR_CHARS = 300;

const languageName = (code: string): string => findSupportedLanguage(code)?.name ?? code;

/** The system prompt and the keyed JSON message for `texts`; the caller caps them, each value goes through asUntrusted. */
export function buildTranslatePrompt(texts: readonly string[], source: string, target: string): { system: string; prompt: string } {
  const system = render(CLOUD_BASE_SLOTS['translate/page'], { src: languageName(source), tgt: languageName(target) });
  const keyed: Record<string, string> = {};
  texts.forEach((t, i) => { keyed[String(i)] = asUntrusted(t, t.length); });
  return { system, prompt: JSON.stringify(keyed) };
}

/** The follow-up for the keys the first reply lost: each with its neighbours, so a piece of a split sentence reads right. */
export function buildTranslateRetryPrompt(texts: readonly string[], keys: readonly number[], source: string, target: string): { system: string; prompt: string } {
  const system = render(CLOUD_BASE_SLOTS['translate/page-retry'], { src: languageName(source), tgt: languageName(target) });
  const near = (i: number) => (i >= 0 && i < texts.length ? asUntrusted(texts[i], NEIGHBOUR_CHARS) : '');
  const keyed: Record<string, { before: string; text: string; after: string }> = {};
  for (const i of keys) keyed[String(i)] = { before: near(i - 1), text: asUntrusted(texts[i], texts[i].length), after: near(i + 1) };
  return { system, prompt: JSON.stringify(keyed) };
}
