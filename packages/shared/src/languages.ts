/**
 * Languages a creation can be made in. Captions split text at spaces and layouts read from left to
 * right, so languages that need something else (Japanese, Chinese, Thai, Arabic, Hebrew) are not
 * offered yet.
 */
export const LANGUAGES = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  nl: "Dutch",
  pl: "Polish",
  sv: "Swedish",
  da: "Danish",
  nb: "Norwegian",
  fi: "Finnish",
  cs: "Czech",
  sk: "Slovak",
  hu: "Hungarian",
  ro: "Romanian",
  bg: "Bulgarian",
  hr: "Croatian",
  el: "Greek",
  tr: "Turkish",
  uk: "Ukrainian",
  id: "Indonesian",
  vi: "Vietnamese",
  ko: "Korean",
  hi: "Hindi",
} as const;
export type Language = keyof typeof LANGUAGES;
export const LANGUAGE_KEYS = Object.keys(LANGUAGES) as [Language, ...Language[]];
