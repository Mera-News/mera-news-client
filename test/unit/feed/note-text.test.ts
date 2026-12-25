import { localNoteOf, noteFor } from '@/lib/algorithms/note-text';

const ROW = { reason: 'The harbour report matters to you.', reasonLocal: 'Ten raport dotyczy ciebie.', reasonLocalLanguage: 'pl' };

describe('noteFor', () => {
  it('draws the local sentence when its language is the app language', () => {
    expect(noteFor(ROW, 'pl')).toEqual({ text: ROW.reasonLocal, language: 'pl' });
  });

  it.each([['another language', 'de'], ['an app in English', 'en']])('falls back to English for %s, with no language', (_what, app) => {
    expect(noteFor(ROW, app)).toEqual({ text: ROW.reason, language: undefined });
  });

  it('matches the language exactly', () => {
    expect(noteFor({ ...ROW, reasonLocalLanguage: 'zh-Hans' }, 'zh-Hant')).toEqual({ text: ROW.reason, language: undefined });
  });

  it('returns nothing for an empty reason, whatever the local fields hold', () => {
    expect(noteFor({ ...ROW, reason: '' }, 'pl')).toEqual({ text: '', language: undefined });
    expect(noteFor({}, 'pl')).toEqual({ text: '', language: undefined });
  });
});

describe('localNoteOf', () => {
  it('reads the pair off a row, and nothing when half of it is missing', () => {
    expect(localNoteOf(ROW)).toEqual({ text: ROW.reasonLocal, language: 'pl' });
    expect(localNoteOf({ reasonLocal: 'x' })).toBeNull();
    expect(localNoteOf({ reasonLocal: null, reasonLocalLanguage: null })).toBeNull();
  });
});
