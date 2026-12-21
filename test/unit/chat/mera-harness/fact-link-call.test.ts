import { buildFactLinkUserMessage, parseFactLinkAnswer } from '@/lib/mera-harness/core/fact-link-call';

describe('parseFactLinkAnswer', () => {
  it('maps short ids back to indexes and drops unknown and repeated ones', () => {
    expect(parseFactLinkAnswer('{"read_with": ["f2", "f9", "f2"], "supports": ["F1", "x"]}', 3)).toEqual({
      readWith: [1],
      supports: [0],
    });
  });

  it('reads an answer wrapped in prose or a fence', () => {
    expect(parseFactLinkAnswer('```json\n{"read_with": ["f1"]}\n```', 1)).toEqual({ readWith: [0], supports: [] });
  });

  it.each(['', 'no', '{"read_with": [', '[1, 2]', '{"read_with": "f1"} trailing }'])('answers null or empty lists for %j', (text) => {
    const out = parseFactLinkAnswer(text, 2);
    expect(out === null || (out.readWith.length === 0 && out.supports.length === 0)).toBe(true);
  });
});

describe('buildFactLinkUserMessage', () => {
  it('numbers the other facts f1..fn and escapes them', () => {
    expect(buildFactLinkUserMessage('Parents live in Bhopal', ['From India', 'Lives in <b>Amsterdam</b>'])).toBe(
      'New fact: "Parents live in Bhopal"\nOther facts:\n[f1] "From India"\n[f2] "Lives in < b >Amsterdam< /b >"',
    );
  });
});
