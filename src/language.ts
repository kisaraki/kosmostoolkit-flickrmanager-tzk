export type Language = "zh-Hant" | "en";
export const displayLanguage = (locale: string): Language =>
  /^zh(?:[-_]|$)/i.test(locale) ? "zh-Hant" : "en";
