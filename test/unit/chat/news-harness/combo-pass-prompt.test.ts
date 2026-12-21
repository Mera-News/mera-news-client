// The bridge pass prompt: topics that exist only because a fact sits beside the facts it is read with.

import {
  COMBO_PASS_MAX_TOPICS,
  COMBO_PASS_TOPIC_SYSTEM_PROMPT,
  buildComboPassUserMessage,
} from '@/lib/news-harness/prompts/persona-prompts';

describe('COMBO_PASS_TOPIC_SYSTEM_PROMPT', () => {
  it('asks for topics that reach the reader where they live now and name the fact', () => {
    expect(COMBO_PASS_TOPIC_SYSTEM_PROMPT).toMatch(/reach the reader where they live now/);
    expect(COMBO_PASS_TOPIC_SYSTEM_PROMPT).toMatch(/contains at least one word from the fact itself/);
    expect(COMBO_PASS_TOPIC_SYSTEM_PROMPT).toMatch(/JSON array/);
  });

  it('keeps the ceiling at four', () => {
    expect(COMBO_PASS_MAX_TOPICS).toBe(4);
  });
});

describe('buildComboPassUserMessage', () => {
  it('carries the fact, the facts it is read with and the ceiling', () => {
    const msg = buildComboPassUserMessage('Parents live in Bhopal', ['From India', 'Lives in Nieuw-West, Amsterdam']);
    expect(msg).toBe(
      `Fact: "Parents live in Bhopal"\nRead with: "From India"; "Lives in Nieuw-West, Amsterdam"\nGenerate at most ${COMBO_PASS_MAX_TOPICS} topics`,
    );
  });

  it('adds a Place line after the Fact only when places are given', () => {
    const msg = buildComboPassUserMessage('Works as a nurse', ['From Kenya'], 4, 'Rzeszów, Podkarpackie, Poland');
    expect(msg.split('\n')[1]).toBe('Place: Rzeszów, Podkarpackie, Poland');
    expect(buildComboPassUserMessage('Works as a nurse', ['From Kenya'], 4, null)).not.toContain('Place:');
  });

  it('escapes what it interpolates', () => {
    expect(buildComboPassUserMessage('a <<b>>', ['c'])).not.toContain('<<');
  });
});
