"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.SUPPORTED_LANGUAGES = exports.RTL_LANGUAGES = void 0;
exports.findSupportedLanguage = findSupportedLanguage;
exports.isReadableArticle = isReadableArticle;
exports.normalizeCode = normalizeCode;
exports.promptLanguageName = promptLanguageName;
var _languageCodes = require("./algorithms/language-codes");
/**
 * Every language the app can be set to: the languages ML Kit translates on
 * device, with Chinese split by script. `name` is the English name model
 * prompts use, `endonym` the native name, `mlkit` the ML Kit language code and
 * `rtl` whether the language is written right to left. Sorted by `name`.
 */
const SUPPORTED_LANGUAGES = exports.SUPPORTED_LANGUAGES = [{
  code: 'af',
  name: 'Afrikaans',
  endonym: 'Afrikaans',
  mlkit: 'af',
  rtl: false
}, {
  code: 'sq',
  name: 'Albanian',
  endonym: 'Shqip',
  mlkit: 'sq',
  rtl: false
}, {
  code: 'ar',
  name: 'Arabic',
  endonym: 'العربية',
  mlkit: 'ar',
  rtl: true
}, {
  code: 'be',
  name: 'Belarusian',
  endonym: 'Беларуская',
  mlkit: 'be',
  rtl: false
}, {
  code: 'bn',
  name: 'Bengali',
  endonym: 'বাংলা',
  mlkit: 'bn',
  rtl: false
}, {
  code: 'bg',
  name: 'Bulgarian',
  endonym: 'Български',
  mlkit: 'bg',
  rtl: false
}, {
  code: 'ca',
  name: 'Catalan',
  endonym: 'Català',
  mlkit: 'ca',
  rtl: false
}, {
  code: 'zh-Hans',
  name: 'Chinese (Simplified)',
  endonym: '简体中文',
  mlkit: 'zh',
  rtl: false
}, {
  code: 'zh-Hant',
  name: 'Chinese (Traditional)',
  endonym: '繁體中文',
  mlkit: 'zh',
  rtl: false
}, {
  code: 'hr',
  name: 'Croatian',
  endonym: 'Hrvatski',
  mlkit: 'hr',
  rtl: false
}, {
  code: 'cs',
  name: 'Czech',
  endonym: 'Čeština',
  mlkit: 'cs',
  rtl: false
}, {
  code: 'da',
  name: 'Danish',
  endonym: 'Dansk',
  mlkit: 'da',
  rtl: false
}, {
  code: 'nl',
  name: 'Dutch',
  endonym: 'Nederlands',
  mlkit: 'nl',
  rtl: false
}, {
  code: 'en',
  name: 'English',
  endonym: 'English',
  mlkit: 'en',
  rtl: false
}, {
  code: 'eo',
  name: 'Esperanto',
  endonym: 'Esperanto',
  mlkit: 'eo',
  rtl: false
}, {
  code: 'et',
  name: 'Estonian',
  endonym: 'Eesti',
  mlkit: 'et',
  rtl: false
}, {
  code: 'tl',
  name: 'Filipino',
  endonym: 'Filipino',
  mlkit: 'tl',
  rtl: false
}, {
  code: 'fi',
  name: 'Finnish',
  endonym: 'Suomi',
  mlkit: 'fi',
  rtl: false
}, {
  code: 'fr',
  name: 'French',
  endonym: 'Français',
  mlkit: 'fr',
  rtl: false
}, {
  code: 'gl',
  name: 'Galician',
  endonym: 'Galego',
  mlkit: 'gl',
  rtl: false
}, {
  code: 'ka',
  name: 'Georgian',
  endonym: 'ქართული',
  mlkit: 'ka',
  rtl: false
}, {
  code: 'de',
  name: 'German',
  endonym: 'Deutsch',
  mlkit: 'de',
  rtl: false
}, {
  code: 'el',
  name: 'Greek',
  endonym: 'Ελληνικά',
  mlkit: 'el',
  rtl: false
}, {
  code: 'gu',
  name: 'Gujarati',
  endonym: 'ગુજરાતી',
  mlkit: 'gu',
  rtl: false
}, {
  code: 'ht',
  name: 'Haitian Creole',
  endonym: 'Kreyòl ayisyen',
  mlkit: 'ht',
  rtl: false
}, {
  code: 'he',
  name: 'Hebrew',
  endonym: 'עברית',
  mlkit: 'he',
  rtl: true
}, {
  code: 'hi',
  name: 'Hindi',
  endonym: 'हिन्दी',
  mlkit: 'hi',
  rtl: false
}, {
  code: 'hu',
  name: 'Hungarian',
  endonym: 'Magyar',
  mlkit: 'hu',
  rtl: false
}, {
  code: 'is',
  name: 'Icelandic',
  endonym: 'Íslenska',
  mlkit: 'is',
  rtl: false
}, {
  code: 'id',
  name: 'Indonesian',
  endonym: 'Bahasa Indonesia',
  mlkit: 'id',
  rtl: false
}, {
  code: 'ga',
  name: 'Irish',
  endonym: 'Gaeilge',
  mlkit: 'ga',
  rtl: false
}, {
  code: 'it',
  name: 'Italian',
  endonym: 'Italiano',
  mlkit: 'it',
  rtl: false
}, {
  code: 'ja',
  name: 'Japanese',
  endonym: '日本語',
  mlkit: 'ja',
  rtl: false
}, {
  code: 'kn',
  name: 'Kannada',
  endonym: 'ಕನ್ನಡ',
  mlkit: 'kn',
  rtl: false
}, {
  code: 'ko',
  name: 'Korean',
  endonym: '한국어',
  mlkit: 'ko',
  rtl: false
}, {
  code: 'lv',
  name: 'Latvian',
  endonym: 'Latviešu',
  mlkit: 'lv',
  rtl: false
}, {
  code: 'lt',
  name: 'Lithuanian',
  endonym: 'Lietuvių',
  mlkit: 'lt',
  rtl: false
}, {
  code: 'mk',
  name: 'Macedonian',
  endonym: 'Македонски',
  mlkit: 'mk',
  rtl: false
}, {
  code: 'ms',
  name: 'Malay',
  endonym: 'Bahasa Melayu',
  mlkit: 'ms',
  rtl: false
}, {
  code: 'mt',
  name: 'Maltese',
  endonym: 'Malti',
  mlkit: 'mt',
  rtl: false
}, {
  code: 'mr',
  name: 'Marathi',
  endonym: 'मराठी',
  mlkit: 'mr',
  rtl: false
}, {
  code: 'no',
  name: 'Norwegian',
  endonym: 'Norsk',
  mlkit: 'no',
  rtl: false
}, {
  code: 'fa',
  name: 'Persian',
  endonym: 'فارسی',
  mlkit: 'fa',
  rtl: true
}, {
  code: 'pl',
  name: 'Polish',
  endonym: 'Polski',
  mlkit: 'pl',
  rtl: false
}, {
  code: 'pt',
  name: 'Portuguese',
  endonym: 'Português',
  mlkit: 'pt',
  rtl: false
}, {
  code: 'ro',
  name: 'Romanian',
  endonym: 'Română',
  mlkit: 'ro',
  rtl: false
}, {
  code: 'ru',
  name: 'Russian',
  endonym: 'Русский',
  mlkit: 'ru',
  rtl: false
}, {
  code: 'sk',
  name: 'Slovak',
  endonym: 'Slovenčina',
  mlkit: 'sk',
  rtl: false
}, {
  code: 'sl',
  name: 'Slovenian',
  endonym: 'Slovenščina',
  mlkit: 'sl',
  rtl: false
}, {
  code: 'es',
  name: 'Spanish',
  endonym: 'Español',
  mlkit: 'es',
  rtl: false
}, {
  code: 'sw',
  name: 'Swahili',
  endonym: 'Kiswahili',
  mlkit: 'sw',
  rtl: false
}, {
  code: 'sv',
  name: 'Swedish',
  endonym: 'Svenska',
  mlkit: 'sv',
  rtl: false
}, {
  code: 'ta',
  name: 'Tamil',
  endonym: 'தமிழ்',
  mlkit: 'ta',
  rtl: false
}, {
  code: 'te',
  name: 'Telugu',
  endonym: 'తెలుగు',
  mlkit: 'te',
  rtl: false
}, {
  code: 'th',
  name: 'Thai',
  endonym: 'ไทย',
  mlkit: 'th',
  rtl: false
}, {
  code: 'tr',
  name: 'Turkish',
  endonym: 'Türkçe',
  mlkit: 'tr',
  rtl: false
}, {
  code: 'uk',
  name: 'Ukrainian',
  endonym: 'Українська',
  mlkit: 'uk',
  rtl: false
}, {
  code: 'ur',
  name: 'Urdu',
  endonym: 'اردو',
  mlkit: 'ur',
  rtl: true
}, {
  code: 'vi',
  name: 'Vietnamese',
  endonym: 'Tiếng Việt',
  mlkit: 'vi',
  rtl: false
}, {
  code: 'cy',
  name: 'Welsh',
  endonym: 'Cymraeg',
  mlkit: 'cy',
  rtl: false
}];
const SUPPORTED_CODES = new Set(SUPPORTED_LANGUAGES.map(l => l.code));

/** App languages written right to left. */
const RTL_LANGUAGES = exports.RTL_LANGUAGES = new Set(SUPPORTED_LANGUAGES.filter(l => l.rtl).map(l => l.code));

/**
 * A supported app-language code for `raw`, else null. Aliases resolve
 * (`iw` -> `he`, `nb-NO` -> `no`, `fil-PH` -> `tl`), Chinese keeps its script
 * (`zh-Hant-TW` -> `zh-Hant`, `zh-CN` -> `zh-Hans`) and any region drops
 * (`pt-BR` -> `pt`).
 */
function normalizeCode(raw) {
  const canonical = (0, _languageCodes.canonicalizeLanguageCode)(raw);
  if (!canonical) return null;
  if (SUPPORTED_CODES.has(canonical)) return canonical;
  const primary = (0, _languageCodes.primarySubtag)(canonical);
  return SUPPORTED_CODES.has(primary) ? primary : null;
}

/** The entry for `code` after normalizing, else undefined. */
function findSupportedLanguage(code) {
  const normalized = normalizeCode(code);
  return normalized ? SUPPORTED_LANGUAGES.find(l => l.code === normalized) : undefined;
}

/** The English name a model prompt uses for `code` ("Hindi"); English when the code is not an app language. */
function promptLanguageName(code) {
  return findSupportedLanguage(code)?.name ?? 'English';
}

/**
 * Outside the in-app browser the reader sees only the app language or English. An article is
 * readable when its original language is one of those, when it has an English title, or when it
 * carries no language code (cannot be proven foreign). Mirrors the app's `pickDisplayTitle`.
 */
function isReadableArticle(article, appLanguage) {
  if (article.title_en || article.title_en_internal_only) return true;
  if (!article.language_code) return true;
  const base = c => (0, _languageCodes.primarySubtag)((0, _languageCodes.canonicalizeLanguageCode)(c) ?? c ?? '');
  const lang = base(article.language_code);
  return lang === 'en' || lang === base(appLanguage);
}