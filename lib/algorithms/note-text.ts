// The note is stored in English (`reason`) and, when asked for, in one other language beside it.

/** The note's sentence in the language it was asked for, beside the English one. */
export interface LocalNote {
  text: string;
  language: string;
}

interface NoteFields {
  reason?: string | null;
  reasonLocal?: string | null;
  reasonLocalLanguage?: string | null;
}

/** A row's local sentence, to carry it along with a copy of the English one. */
export function localNoteOf(s: NoteFields): LocalNote | null {
  return s.reasonLocal && s.reasonLocalLanguage ? { text: s.reasonLocal, language: s.reasonLocalLanguage } : null;
}

/** The sentence to draw and its language. The local one only when its language is exactly the app's. */
export function noteFor(s: NoteFields, appLanguage: string): { text: string; language: string | undefined } {
  // Writers that clear `reason` leave the local columns behind.
  if (!s.reason) return { text: '', language: undefined };
  const local = localNoteOf(s);
  return local?.language === appLanguage ? local : { text: s.reason, language: undefined };
}
