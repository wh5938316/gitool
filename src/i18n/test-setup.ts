import { i18n } from "@/i18n"

// Vitest runs this before every test file: the interface's words are set up and in English,
// so tests compare the English text whatever the machine's language. `@/i18n` starts in
// English already; this also undoes a language a previous file switched to.
await i18n.changeLanguage("en")
