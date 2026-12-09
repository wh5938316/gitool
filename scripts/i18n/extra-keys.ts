// Taking out of the Chinese catalog the keys the English one no longer has: what prune.ts runs,
// apart from the files so that tests/i18n-prune.test.ts can run it on texts of its own. Not a
// translation: only keys go, and nothing else in the text changes.
import { expectedKeys } from "../../src/i18n/rules.ts"

/** Chinese's plural forms (only `other`), as the catalog test reads them. */
const CHINESE_PLURALS = new Intl.PluralRules("zh-Hans").resolvedOptions().pluralCategories

export type Pruned = {
  /** The catalog's text without them: the same text, byte for byte, when there are none. */
  text: string
  /** The keys taken out, in the catalog's order. */
  removed: Array<string>
}

/** The layout writeChinese (catalog.ts) writes: two spaces, one entry a line, a newline last. */
const layout = (catalog: Readonly<Record<string, string>>) =>
  `${JSON.stringify(catalog, null, 2)}\n`

/**
 * `text` (src/i18n/zh-Hans.json) without the keys `english` (src/i18n/en.ts) no longer has, in
 * Chinese's plural forms (the English `_one` and `_other` of a plural are one `_other` here).
 * Only the keys of `english` count, never its texts. The entries kept, their order and their
 * text stay as they are; so does the file's layout, which is checked first: a text in another
 * layout is refused, not rewritten.
 */
export function pruneChinese(text: string, english: Readonly<Record<string, string>>): Pruned {
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("the Chinese catalog is not an object")
  const catalog: Record<string, string> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") throw new Error(`the Chinese catalog: ${key} is not a string`)
    catalog[key] = value
  }
  // Also catches a key written twice, which JSON.parse would quietly keep once.
  if (layout(catalog) !== text)
    throw new Error(
      "the Chinese catalog is not in the layout merge.ts writes (two spaces, one entry a line, a newline at the end); left as it is"
    )
  const wanted = new Set(expectedKeys(Object.keys(english), CHINESE_PLURALS))
  const removed = Object.keys(catalog).filter((key) => !wanted.has(key))
  if (removed.length === 0) return { text, removed }
  const kept = Object.fromEntries(Object.entries(catalog).filter(([key]) => wanted.has(key)))
  return { text: layout(kept), removed }
}
