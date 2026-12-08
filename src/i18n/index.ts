import i18next, { t as translate } from "i18next"
import { initReactI18next } from "react-i18next"

import type { LanguageChoice } from "@/features/appearance/preferences"
import { en } from "@/i18n/en"
import { spacingProcessor, valueHook } from "@/i18n/spacing"
import zhHansCatalog from "@/i18n/zh-Hans.json"

/**
 * The interface's languages. English is the source (`en.ts`); Simplified Chinese is translated
 * from it (`zh-Hans.json`, see docs/i18n.md). Everything is bundled and set up synchronously:
 * nothing is fetched, and the first `t()` already has its words.
 *
 * This module always starts in English and reads no preference, no `navigator` and no
 * storage, so tests and self-tests see English whatever the machine's language. The app
 * switches to the chosen language before its first render (`followLanguagePreference` in
 * `language.ts`).
 */
export type Language = "en" | "zh-Hans"
export const LANGUAGES: ReadonlyArray<Language> = ["en", "zh-Hans"]

/**
 * A translation has every key of the English catalog but the plural forms its language does
 * not have: Chinese has one form for every count, so only `_other`. Checked by the type below
 * (a missing key fails `pnpm typecheck`) and, in full, by catalog.test.ts.
 */
type Translation<Source> = {
  readonly [K in keyof Source as K extends `${string}_one` ? never : K]: string
}
const zhHans: Translation<typeof en> = zhHansCatalog

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation"
    keySeparator: false
    nsSeparator: false
    resources: { translation: typeof en }
  }
}

// oxlint-disable-next-line import/no-named-as-default-member -- the named `use` reads as a React hook to the hooks rule
void i18next
  .use(initReactI18next)
  .use(spacingProcessor)
  .init({
    resources: { en: { translation: en }, "zh-Hans": { translation: zhHans } },
    lng: "en",
    fallbackLng: "en",
    supportedLngs: [...LANGUAGES],
    load: "currentOnly",
    // Keys hold dots and colons as plain characters: they are flat.
    keySeparator: false,
    nsSeparator: false,
    initAsync: false,
    // Nothing is HTML-escaped (React escapes what it renders); the hook only marks each value
    // in Chinese, so that the spacing post-processor can settle the spaces around it.
    interpolation: {
      escapeValue: true,
      escape: valueHook(() => i18next.language !== "zh-Hans"),
    },
    postProcess: [spacingProcessor.name],
    returnNull: false,
    react: { useSuspense: false },
  })

/** Translates a key in the current language, outside React (models, status messages). */
export const t = translate

export const i18n = i18next

/**
 * Which language a choice means. "system" follows the system's first preferred language:
 * Simplified Chinese when that is any Chinese, English otherwise (a Mac that lists English
 * first and Chinese second gets English).
 */
export function resolveLanguage(
  choice: LanguageChoice,
  systemLanguages: ReadonlyArray<string>
): Language {
  if (choice !== "system") return choice
  return (systemLanguages[0] ?? "").toLowerCase().startsWith("zh") ? "zh-Hans" : "en"
}

/** The language the interface is in now. */
export const currentLanguage = (): Language => (i18next.language === "zh-Hans" ? "zh-Hans" : "en")

/**
 * A formatter (`Intl.DateTimeFormat`, say) for the current language, made once per language.
 * English keeps the locale each caller used before there were languages (`"en"` or
 * `"en-US"`), so English output does not change; Chinese uses `zh-Hans`.
 */
export function perLanguage<T>(english: string, make: (locale: string) => T): () => T {
  const made = new Map<Language, T>()
  return () => {
    const language = currentLanguage()
    let found = made.get(language)
    if (found === undefined) {
      found = make(language === "en" ? english : language)
      made.set(language, found)
    }
    return found
  }
}
