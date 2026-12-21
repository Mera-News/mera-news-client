// mera-harness/core — the fact link call. PURE, RN-free.
//
// One call when a fact is added: which of the reader's other facts this one is read with (they say
// where its people are), and which other facts it is read with in turn. Statements only, no
// metadata. The other facts go by short ids (f1..fn) that the parser maps back.

import { CLOUD_BASE_SLOTS } from '../../harnesses/slots.generated';
import { escapeUntrusted } from './state-line';

export const FACT_LINK_MAX_TOKENS = 300;

export function factLinkSystemPrompt(): string {
  return CLOUD_BASE_SLOTS['fact-link/system'];
}

export function buildFactLinkUserMessage(newFact: string, others: readonly string[]): string {
  return [
    `New fact: "${escapeUntrusted(newFact, 400)}"`,
    'Other facts:',
    ...others.map((s, i) => `[f${i + 1}] "${escapeUntrusted(s, 400)}"`),
  ].join('\n');
}

export interface FactLinkAnswer {
  /** Indexes into `others` the new fact is read with. */
  readWith: number[];
  /** Indexes into `others` that are read with the new fact. */
  supports: number[];
}

/** Reads the model's JSON; unknown or repeated ids are dropped. Null when no answer object is there. */
export function parseFactLinkAnswer(text: string, otherCount: number): FactLinkAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const read = (key: string): number[] => {
    const list = (parsed as Record<string, unknown>)[key];
    if (!Array.isArray(list)) return [];
    const out = new Set<number>();
    for (const id of list) {
      const m = typeof id === 'string' ? /^f(\d+)$/i.exec(id.trim()) : null;
      const n = m ? Number(m[1]) - 1 : -1;
      if (n >= 0 && n < otherCount) out.add(n);
    }
    return [...out];
  };
  return { readWith: read('read_with'), supports: read('supports') };
}
