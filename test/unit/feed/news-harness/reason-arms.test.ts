// The reason prompt after reason-v2 was promoted, plus the arms around it.
//
// A promotion is the moment a measurement can quietly stop being true: the
// shipped prompt has to be the string that was actually rated, and the thing it
// beat has to remain available or the comparison cannot be repeated. Both are
// asserted here rather than trusted.
import {
  CLOUD_REASON_SYSTEM_PROMPT,
  CLOUD_HEADLINE_REASON_SYSTEM_PROMPT,
  CLOUD_REASON_SYSTEM_PROMPT_V1,
  CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_V1,
  CLOUD_REASON_SYSTEM_PROMPT_PRE_GEO,
  CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_PRE_GEO,
  LOCAL_REASON_SYSTEM_PROMPT,
  resolvePromptVariant,
  promptVariantIds,
  REASON_V1_ID,
  REASON_V3_ID,
} from '@/lib/news-harness/index';
import { relevanceSystemPromptFor, reasonSystemPromptFor } from '@/lib/news-harness/article-pipeline/scoring';
import { VERDICT_SLOT_ID, applyVerdictSlot } from '@/lib/news-harness/prompts/reason-arms';
import { DEFAULT_HARNESS_CONFIG } from '@/lib/news-harness/core/config';
import { estimateTokens } from '@/lib/algorithms/estimate-tokens';
import { undoNamedNoteLine, undoUx1ReasonLabelRule } from './ux1-reason-label';

const CFG = DEFAULT_HARNESS_CONFIG.articlePipeline;

describe('the promoted reason prompt', () => {
  it('is the pre-promotion text plus the rules, in that order', () => {
    // Byte-level, because "we promoted the arm" is only true if the shipped
    // string is the one the rater scored. Rebuilding it by hand, or tidying the
    // halves into a single literal, would silently break that.
    //
    // Asserted against the `_PRE_GEO` composites, not the shipped ones: the
    // article-scope promotion moved the shipped prompts onto a different base,
    // and `_V1` is deliberately frozen on the base the rater actually saw.
    expect(CLOUD_REASON_SYSTEM_PROMPT_PRE_GEO.startsWith(CLOUD_REASON_SYSTEM_PROMPT_V1)).toBe(
      true,
    );
    expect(
      CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_PRE_GEO.startsWith(
        CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_V1,
      ),
    ).toBe(true);
  });

  it('adds the same block to both reason prompts', () => {
    const a = CLOUD_REASON_SYSTEM_PROMPT_PRE_GEO.slice(CLOUD_REASON_SYSTEM_PROMPT_V1.length);
    const b = CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_PRE_GEO.slice(
      CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_V1.length,
    );
    expect(a).toBe(b);
  });

  it('is the pre-geo text plus the article-scope rule and the label rule, and nothing else', () => {
    // The second promotion, asserted the same way as the first: cut the one
    // section back out, undo the named label edit, and the archived string
    // must return byte for byte.
    const cut = (p: string) => undoNamedNoteLine(undoUx1ReasonLabelRule(p.replace(/\n\n## Article scope\n[^\n]*/, '')));
    expect(cut(CLOUD_REASON_SYSTEM_PROMPT)).toBe(CLOUD_REASON_SYSTEM_PROMPT_PRE_GEO);
    // NOT asserted for the headline twin: it took a SECOND change after the
    // promotion, dropping the anchor table to fit the gateway wire cap. Its
    // two-difference shape is pinned in geofix-arms.test.ts instead, where the
    // anchors can be named. Asserting one difference here would go green again
    // the day someone put the anchors back and blew the cap.
    expect(cut(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT)).not.toBe(
      CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_PRE_GEO,
    );
  });

  it('carries the three rules that were measured', () => {
    for (const p of [CLOUD_REASON_SYSTEM_PROMPT, CLOUD_HEADLINE_REASON_SYSTEM_PROMPT]) {
      expect(p).toMatch(/0\.6 and 0\.8/);
      expect(p).toMatch(/Never describe the feed/);
      expect(p).toMatch(/the connection is loose/);
    }
  });

  it('ends on the output contract', () => {
    for (const p of [CLOUD_REASON_SYSTEM_PROMPT, CLOUD_HEADLINE_REASON_SYSTEM_PROMPT]) {
      expect(p.trimEnd()).toMatch(/Output: single plain string, no prefixes, no markdown\.$/);
    }
  });

  it('never reached the on-device prompt', () => {
    // The promotion is cloud-only. LOCAL is built on a different base and states
    // its voice rule inline, so nothing here can touch it, and nothing measures
    // it either.
    expect(LOCAL_REASON_SYSTEM_PROMPT).not.toMatch(/Three additional rules/);
    expect(LOCAL_REASON_SYSTEM_PROMPT).not.toMatch(/Never describe the feed/);
  });
});

describe('the arms around it', () => {
  it('registers reason-v1 and reason-v3, and NOT reason-v2', () => {
    // reason-v2 IS the default now, so an arm by that name would just be the
    // shipped prompt under another id - the kind of thing that makes a later
    // result impossible to interpret.
    const ids = promptVariantIds();
    expect(ids).toContain(REASON_V1_ID);
    expect(ids).toContain(REASON_V3_ID);
    expect(ids).not.toContain('reason-v2');
  });

  it('reason-v1 is the pre-promotion text, exactly', () => {
    const v1 = resolvePromptVariant(REASON_V1_ID).systemPrompts!;
    expect(v1.reason).toBe(CLOUD_REASON_SYSTEM_PROMPT_V1);
    expect(v1.headlineReason).toBe(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_V1);
    // And it is genuinely different from what ships, or it is not a control.
    expect(v1.reason).not.toBe(CLOUD_REASON_SYSTEM_PROMPT);
  });

  it('reason-v3 is the SHIPPED prompt plus its own rules', () => {
    // v3 must build on v2, not on v1, or a v3-vs-v2 comparison measures both
    // changes at once.
    const v3 = resolvePromptVariant(REASON_V3_ID).systemPrompts!;
    expect(v3.reason!.startsWith(CLOUD_REASON_SYSTEM_PROMPT)).toBe(true);
    expect(v3.headlineReason!.startsWith(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT)).toBe(true);
    expect(v3.reason).toMatch(/A place belongs in the sentence only when the ARTICLE has an angle/);
    expect(v3.reason).toMatch(/Vary how the sentence opens/);
  });

  it('neither arm touches scoring or the text cap', () => {
    for (const id of [REASON_V1_ID, REASON_V3_ID]) {
      expect(relevanceSystemPromptFor(CFG, 'standard', id)).toBe(CFG.relevanceSystemPrompt);
      expect(relevanceSystemPromptFor(CFG, 'headline', id)).toBe(CFG.headlineRelevanceSystemPrompt);
      expect(resolvePromptVariant(id).articleTextMaxLength).toBeUndefined();
    }
  });

  it('routes the reason slots per arm', () => {
    expect(reasonSystemPromptFor(CFG, 'standard')).toBe(CLOUD_REASON_SYSTEM_PROMPT);
    expect(reasonSystemPromptFor(CFG, 'standard', REASON_V1_ID)).toBe(
      CLOUD_REASON_SYSTEM_PROMPT_V1,
    );
    expect(reasonSystemPromptFor(CFG, 'headline', REASON_V1_ID)).toBe(
      CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_V1,
    );
  });

  it('writes its rules without the punctuation the product bans', () => {
    const added = resolvePromptVariant(REASON_V3_ID).systemPrompts!.reason!.slice(
      CLOUD_REASON_SYSTEM_PROMPT.length,
    );
    expect(added).not.toMatch(/[—–―]/);
  });
});

describe('measured sizes after the promotion', () => {
  // Restated on purpose: the reason pass sends one call per article that clears
  // the gate, so these ride on every scored article.
  it('pins the promoted prompts', () => {
    expect(estimateTokens(CLOUD_REASON_SYSTEM_PROMPT)).toBe(5844);
    // Smaller than its pre-promotion twin, not larger: the headline reason
    // prompt gained the 130-token rule and then dropped the 1428-token anchor
    // table to fit the gateway wire cap. golden-prompts.test.ts owns that guard.
    expect(estimateTokens(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT)).toBe(7086);
  });

  it('pins the control arms, which are the current base minus the promoted rules, not the shipped bytes', () => {
    // reason-v1: the text reason-v2 beat, on the pre-geo base.
    expect(estimateTokens(CLOUD_REASON_SYSTEM_PROMPT_V1)).toBe(5057);
    expect(estimateTokens(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_V1)).toBe(7713);
    // pre-geo-control: v2's rules, on the pre-geo base. What ships today beat
    // exactly these two strings.
    expect(estimateTokens(CLOUD_REASON_SYSTEM_PROMPT_PRE_GEO)).toBe(5533);
    expect(estimateTokens(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_PRE_GEO)).toBe(8189);
  });

  it('costs 476 tokens per reason call to have promoted the v2 rules', () => {
    // 437 as measured; rule 3 later gained the line that keeps a story about something a fact
    // says they follow off the loose-match hedge.
    expect(
      estimateTokens(CLOUD_REASON_SYSTEM_PROMPT_PRE_GEO)
        - estimateTokens(CLOUD_REASON_SYSTEM_PROMPT_V1),
    ).toBe(476);
  });

  it('costs 148 tokens per call to have promoted the geo-scope rule and the domain clause', () => {
    // The geo-scope section plus the domain clause, in the shared base, so the same 148 on every prompt built on
    // it (147 since the read-with rule moved the rounding). The reason pass sends one call per article that clears the gate, so
    // this rides on every scored article, and pass 1 pays it per batch of five.
    // Measured with the label edit taken back out, which is its own named
    // change (see -reason-label.ts), and so is the named note line, so this still isolates the promotion.
    expect(
      estimateTokens(undoNamedNoteLine(undoUx1ReasonLabelRule(CLOUD_REASON_SYSTEM_PROMPT)))
        - estimateTokens(CLOUD_REASON_SYSTEM_PROMPT_PRE_GEO),
    ).toBe(147);
    // The headline reason prompt is NOT comparable this way: it also lost the
    // anchor table to the wire cap, so its delta is the sum of two changes.
    // Asserting 130 here would silently pin that second change as if it were
    // part of the promotion. It also gained RULE_NAME_BAN (108), so the
    // delta is the sum of three changes.
    expect(
      estimateTokens(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT_PRE_GEO)
        - estimateTokens(CLOUD_HEADLINE_REASON_SYSTEM_PROMPT),
    ).toBe(1103);
  });
});

describe('the rescore-reason-first arm', () => {
  const arm = resolvePromptVariant('rescore-reason-first');
  const prior = resolvePromptVariant('reason-rescore-prior');
  const WIRE_MARGIN_BYTES = Math.floor((0.9 * 65536) / 2) - 72;

  it('asks for the sentence before the tag and the score, and never for the old order', () => {
    const p = reasonSystemPromptFor(CFG, 'standard', arm.id);
    expect(p).toContain('{"reason":"…","k":"…","s":0.00}');
    expect(p).toContain('{"reason":"Evacuation ordered in Benimaclet, where you live.","k":"home","s":0.93}');
    expect(p).not.toContain('{"k":"…","s":0.00,"reason":"…"}');
    expect(p).not.toContain('Output: single plain string');
  });

  it('differs from reason-rescore-prior only in pass 2, and keeps its prior line', () => {
    expect(arm.reasonPriorScoreLine).toBe(prior.reasonPriorScoreLine);
    expect(relevanceSystemPromptFor(CFG, 'standard', arm.id)).toBe(CFG.relevanceSystemPrompt);
    expect(reasonSystemPromptFor(CFG, 'standard', arm.id)).not.toBe(reasonSystemPromptFor(CFG, 'standard', prior.id));
    expect(reasonSystemPromptFor(CFG, 'headline', arm.id)).toBe(CFG.headlineReasonSystemPrompt);
  });

  it('fits under the wire margin', () => {
    expect(Buffer.byteLength(reasonSystemPromptFor(CFG, 'standard', arm.id), 'utf8')).toBeLessThanOrEqual(WIRE_MARGIN_BYTES);
  });
});

describe('the verdict-slot arm', () => {
  const arm = resolvePromptVariant(VERDICT_SLOT_ID);
  const WIRE_MARGIN_BYTES = Math.floor((0.9 * 65536) / 2) - 72;

  it('asks for the sentence first, then both slots, then the tag and score', () => {
    const p = reasonSystemPromptFor(CFG, 'standard', arm.id);
    expect(p).toContain('{"reason":"…","changes":"yes","family_place":"no","k":"…","s":0.00}');
    expect(p).not.toContain('{"reason":"…","k":"…","s":0.00}');
    expect(p).not.toContain('Output: single plain string');
    expect(p.trimEnd().split('\n').pop()).toMatch(/^Output: exactly ONE JSON object/);
  });

  it('changes pass 2 only, and leaves the first-pass score out', () => {
    expect(arm.reasonPriorScoreLine).toBe('omit');
    expect(arm.rescorePolicy).toBeUndefined();
    expect(relevanceSystemPromptFor(CFG, 'standard', arm.id)).toBe(CFG.relevanceSystemPrompt);
    expect(reasonSystemPromptFor(CFG, 'headline', arm.id)).toBe(CFG.headlineReasonSystemPrompt);
  });

  it('fits under the wire margin', () => {
    expect(Buffer.byteLength(reasonSystemPromptFor(CFG, 'standard', arm.id), 'utf8')).toBeLessThanOrEqual(WIRE_MARGIN_BYTES);
  });

  describe('the policy code applies', () => {
    const ans = (changes: unknown, family: unknown) => JSON.stringify({ reason: 'x', changes, family_place: family, k: 'home', s: 0.7 });

    it.each([
      ['a change keeps pass 1', ans('yes', 'no'), 0.65, 0.65],
      ['a change in a family place keeps pass 1', ans('yes', 'yes'), 0.85, 0.85],
      ['no change hides the row', ans('no', 'no'), 0.65, 0.39],
      ['no change in a family place is kept at the lowest tier', ans('no', 'yes'), 0.65, 0.4],
      ['a row already under the gate is never raised', ans('no', 'yes'), 0.3, 0.3],
      ['a missing changes slot leaves pass 1', JSON.stringify({ reason: 'x', family_place: 'no' }), 0.65, 0.65],
      ['a missing family slot leaves pass 1', JSON.stringify({ reason: 'x', changes: 'no' }), 0.65, 0.65],
      ['a value other than yes or no leaves pass 1', ans('maybe', 'no'), 0.65, 0.65],
      ['a boolean leaves pass 1', ans(false, false), 0.65, 0.65],
      ['plain text leaves pass 1', 'Routine showers, no stake.', 0.65, 0.65],
      ['a truncated object leaves pass 1', '{"reason":"x","changes":"no"', 0.65, 0.65],
      ['a fenced object is read', '```json\n' + ans('no', 'no') + '\n```', 0.65, 0.39],
      ['a named row keeps pass 1 although it changes nothing', JSON.stringify({ reason: 'x', changes: 'no', family_place: 'no', k: 'named', s: 0.47 }), 0.47, 0.47],
      ['a named row scored above its band in pass 1 drops to the band top', JSON.stringify({ reason: 'x', changes: 'no', family_place: 'no', k: 'named', s: 0.47 }), 0.72, 0.55],
    ])('%s', (_name, output, pass1, expected) => {
      expect(applyVerdictSlot(pass1, output, CFG)).toBeCloseTo(expected, 10);
    });
  });
});
