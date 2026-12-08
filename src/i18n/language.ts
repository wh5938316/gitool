import { onPreferencesChange, preferences } from "@/features/appearance/preferences"
import { i18n, resolveLanguage } from "@/i18n"

/** The system's preferred languages, as the web view reports them. */
function systemLanguages(): ReadonlyArray<string> {
  if (navigator.languages.length > 0) return navigator.languages
  return navigator.language === "" ? [] : [navigator.language]
}

function apply() {
  const next = resolveLanguage(preferences().language, systemLanguages())
  document.documentElement.lang = next
  if (i18n.language === next) return
  // Synchronous: the catalogs are bundled, so the next `t()` already speaks the new language
  // (language.test.ts holds it to that).
  void i18n.changeLanguage(next)
}

let following = false

/**
 * Puts the interface in the chosen language now, before the first render, and again whenever
 * the choice changes in Settings (or a self-test keeps its preferences in memory, which means
 * English) or, while following the system, the system's language changes. Components that
 * show words re-render through `useTranslation`; nothing reloads.
 */
export function followLanguagePreference() {
  if (following) return
  following = true
  apply()
  onPreferencesChange(apply)
  window.addEventListener("languagechange", apply)
}
