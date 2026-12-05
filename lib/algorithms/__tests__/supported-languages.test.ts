import {
    normalizeCode,
    promptLanguageName,
    RTL_LANGUAGES,
    SUPPORTED_LANGUAGES,
} from '../../supported-languages';

// ML Kit's on-device translation languages, as the news server lists them.
const MLKIT = (
    'af ar be bg bn ca cs cy da de el en eo es et fa fi fr ga gl gu he hi hr ht ' +
    'hu id is it ja ka kn ko lt lv mk mr ms mt nl no pl pt ro ru sk sl sq sv sw ' +
    'ta te th tl tr uk ur vi zh'
).split(' ');

describe('SUPPORTED_LANGUAGES', () => {
    it('covers every ML Kit language once, with Chinese split by script', () => {
        expect(new Set(SUPPORTED_LANGUAGES.map((l) => l.mlkit))).toEqual(new Set(MLKIT));
        expect(SUPPORTED_LANGUAGES.length).toBe(MLKIT.length + 1);
        expect(new Set(SUPPORTED_LANGUAGES.map((l) => l.code)).size).toBe(SUPPORTED_LANGUAGES.length);
    });

    it('is sorted by English name', () => {
        const names = SUPPORTED_LANGUAGES.map((l) => l.name);
        expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
    });

    it('marks exactly Arabic, Hebrew, Persian and Urdu right to left', () => {
        expect([...RTL_LANGUAGES].sort()).toEqual(['ar', 'fa', 'he', 'ur']);
    });
});

describe('promptLanguageName', () => {
    it('keeps the names prompts used for the first 20 languages', () => {
        const before: Record<string, string> = {
            ar: 'Arabic', 'zh-Hans': 'Chinese (Simplified)', 'zh-Hant': 'Chinese (Traditional)',
            nl: 'Dutch', en: 'English', fr: 'French', de: 'German', hi: 'Hindi', id: 'Indonesian',
            it: 'Italian', ja: 'Japanese', ko: 'Korean', pl: 'Polish', pt: 'Portuguese', ru: 'Russian',
            es: 'Spanish', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian', vi: 'Vietnamese',
        };
        for (const [code, name] of Object.entries(before)) expect(promptLanguageName(code)).toBe(name);
    });

    it('names a new language, and falls back to English for none or an unknown one', () => {
        expect(promptLanguageName('bn')).toBe('Bengali');
        expect(promptLanguageName('fil-PH')).toBe('Filipino');
        expect(promptLanguageName(null)).toBe('English');
        expect(promptLanguageName('xx')).toBe('English');
    });
});

describe('normalizeCode', () => {
    it.each([
        ['nb-NO', 'no'],
        ['nn', 'no'],
        ['fil-PH', 'tl'],
        ['iw', 'he'],
        ['he-IL', 'he'],
        ['zh-Hant-TW', 'zh-Hant'],
        ['zh-TW', 'zh-Hant'],
        ['zh-CN', 'zh-Hans'],
        ['pt-BR', 'pt'],
        ['bn-BD', 'bn'],
        ['ES', 'es'],
    ])('%s -> %s', (raw, code) => {
        expect(normalizeCode(raw)).toBe(code);
    });

    it('returns null for a language the app does not offer', () => {
        expect(normalizeCode('yue')).toBeNull();
        expect(normalizeCode('sr-Latn')).toBeNull();
        expect(normalizeCode('')).toBeNull();
        expect(normalizeCode(undefined)).toBeNull();
    });
});
