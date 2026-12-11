// Pass 1's user message and system prompt must ask for the same output. When the
// user message asked for bare numbers and the system prompt for {"k","s"} objects,
// a model that noticed the conflict explained it, reasoned per article in prose and
// ran out of tokens before closing the array, so the whole batch took the fallback.
import { buildRelevanceCalls } from '@/lib/news-harness/article-pipeline/scoring';
import {
  decodeCloudBatchResults,
  parseBatchRelevanceResponse,
} from '@/lib/news-harness/article-pipeline/scoring-decode';
import { DEFAULT_HARNESS_CONFIG } from '@/lib/news-harness/core/config';
import type { ScoringCandidate } from '@/lib/news-harness/core/types';

const CFG = DEFAULT_HARNESS_CONFIG.articlePipeline;

const fact = { id: 'f1', statement: 'I live in Utrecht and cycle to work.', places: 'Utrecht' };

function candidate(i: number, over: Partial<ScoringCandidate> = {}): ScoringCandidate {
  return {
    id: `a${i}`,
    titleEn: `Example headline ${i}`,
    descriptionEn: `Example description ${i}.`,
    countryCode: 'NLD',
    publicationName: 'Example News',
    languageCode: 'en',
    userTopicIds: ['t1'],
    relatedFacts: [fact],
    ...over,
  };
}

// Shape of a real reply to the contradictory prompt, with made-up content: the
// model names the conflict, follows the user message, reasons per article and is
// cut off by the token limit inside the array.
const CUT_OFF_REPLY = [
  'The system asks for objects `{"k":...,"s":...}` per article, but the user requests a JSON array of 3 numbers. I will follow the user\'s request.',
  '',
  'Article 0: a local closure on the reader\'s commute, decided. Home stake. Band 0.60-0.79 so 0.78.',
  'Article 1: a national strike, decided. Home stake so 0.70.',
  'Article 2: a product launch, no stake. 0.08.',
  '',
  '[0.78, 0.70, 0',
].join('\n');

describe('pass 1 output contract', () => {
  it('a reply cut off inside the array cannot be decoded, so the prompt must not invite it', () => {
    const scores = parseBatchRelevanceResponse(CUT_OFF_REPLY, 3, 'a0');
    expect(scores).toEqual([CFG.fallbackRelevance, CFG.fallbackRelevance, CFG.fallbackRelevance]);
  });

  it.each([
    ['topic', [candidate(0), candidate(1), candidate(2)]],
    ['headline', [0, 1, 2].map((i) => candidate(i, { relatedFacts: [], meta: { headlineScope: 'COUNTRY' } as never }))],
  ])('the %s user message asks for the objects its system prompt defines', (_name, cands) => {
    const { calls } = buildRelevanceCalls(cands, [fact.statement], CFG, undefined, undefined, '2026-12-11');
    expect(calls).toHaveLength(1);
    const { system, prompt } = calls[0];
    expect(system).toContain('{"k":"');
    expect(prompt.trimEnd().split('\n').pop()).toBe(
      'Return a JSON array of 3 objects ({"k","s"}), one per article, in order.',
    );
    expect(prompt).not.toMatch(/numbers \(one per article/);
  });

  it('the reply the matching prompt gets back decodes to the stake-banded scores', () => {
    const cands = [candidate(0), candidate(1), candidate(2)];
    const bundle = buildRelevanceCalls(cands, [fact.statement], CFG, undefined, undefined, '2026-12-11');
    const { scoreMap, failedIds } = decodeCloudBatchResults({
      batchResults: [{ id: 'score:0', output: '[{"k":"home","s":0.88},{"k":"home","s":0.7},{"k":"none","s":0.1}]' }],
      promptsById: bundle.promptsById,
      chunkIdToCandidates: bundle.chunkIdToCandidates,
    });
    expect([...scoreMap.values()]).toEqual([0.88, 0.7, 0.1]);
    expect(failedIds.size).toBe(0);
  });
});
