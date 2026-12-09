// Changes to the Chinese catalog's keys alone, apart from the files so that tests can run them on
// texts of their own: taking out the keys the English one no longer has (what prune.ts runs) and
// giving entries new keys after the English ones were renamed (what rename.ts runs). Neither is
// a translation: only keys change, and nothing else in the text does.
import { expectedKeys, pluralBase } from "../../src/i18n/rules.ts"

/** Chinese's plural forms (only `other`), as the catalog test reads them. */
const CHINESE_PLURALS = new Intl.PluralRules("zh-Hans").resolvedOptions().pluralCategories

export type Pruned = {
  /** The catalog's text without them: the same text, byte for byte, when there are none. */
  text: string
  /** The keys taken out, in the catalog's order. */
  removed: Array<string>
}

export type Renamed = {
  /** The catalog's text with the new keys: the same text, byte for byte, when there are none. */
  text: string
  /** Each key given a new one, old and new, in the catalog's order. */
  renamed: Array<[string, string]>
}

/** The layout writeChinese (catalog.ts) writes: two spaces, one entry a line, a newline last. */
const layout = (catalog: Readonly<Record<string, string>>) =>
  `${JSON.stringify(catalog, null, 2)}\n`

/**
 * The Chinese catalog in `text`, checked to be in the layout `layout` writes: a text in another
 * layout is refused, not rewritten, so that a change of keys changes nothing else.
 */
function readCatalog(text: string): Record<string, string> {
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
  return catalog
}

/**
 * `text` (src/i18n/zh-Hans.json) without the keys `english` (src/i18n/en.ts) no longer has, in
 * Chinese's plural forms (the English `_one` and `_other` of a plural are one `_other` here).
 * Only the keys of `english` count, never its texts. The entries kept, their order and their
 * text stay as they are; so does the file's layout, which is checked first: a text in another
 * layout is refused, not rewritten.
 */
export function pruneChinese(text: string, english: Readonly<Record<string, string>>): Pruned {
  const catalog = readCatalog(text)
  const wanted = new Set(expectedKeys(Object.keys(english), CHINESE_PLURALS))
  const removed = Object.keys(catalog).filter((key) => !wanted.has(key))
  if (removed.length === 0) return { text, removed }
  const kept = Object.fromEntries(Object.entries(catalog).filter(([key]) => wanted.has(key)))
  return { text: layout(kept), removed }
}

/**
 * Renames of English keys (old key to new, as en.ts writes them) in Chinese's plural forms: the
 * English `_one` and `_other` of a plural are one `_other` here, so the forms of a plural must go
 * to the same forms of one new plural, and a key that is a plural form only to one that is too.
 */
export function chineseRenames(renames: Readonly<Record<string, string>>): Map<string, string> {
  const out = new Map<string, string>()
  const add = (from: string, to: string) => {
    const known = out.get(from)
    if (known !== undefined && known !== to)
      throw new Error(`${from} is renamed both to ${known} and to ${to}`)
    out.set(from, to)
  }
  const plurals = new Map<string, string>()
  for (const [from, to] of Object.entries(renames)) {
    if (from === to) throw new Error(`${from} is "renamed" to itself`)
    const fromBase = pluralBase(from)
    const toBase = pluralBase(to)
    if (fromBase === undefined && toBase === undefined) {
      add(from, to)
      continue
    }
    if (
      fromBase === undefined ||
      toBase === undefined ||
      from.slice(fromBase.length) !== to.slice(toBase.length)
    )
      throw new Error(`${from} → ${to}: a plural form goes to the same form of another plural`)
    const known = plurals.get(fromBase)
    if (known !== undefined && known !== toBase)
      throw new Error(`the forms of ${fromBase} go to two plurals, ${known} and ${toBase}`)
    plurals.set(fromBase, toBase)
  }
  for (const [fromBase, toBase] of plurals)
    for (const category of CHINESE_PLURALS) add(`${fromBase}_${category}`, `${toBase}_${category}`)
  return out
}

/**
 * `text` (src/i18n/zh-Hans.json) with its entries under new keys, by `renames` (English keys,
 * old to new; see chineseRenames). Only keys change: every entry's text, the order of the
 * entries and the file's layout stay as they are. Refuses, leaving the text alone, when a key
 * to rename is not in the catalog, when two keys would get one new key, and when a new key is
 * one the catalog has already (and keeps).
 */
export function renameChineseKeys(
  text: string,
  renames: Readonly<Record<string, string>>
): Renamed {
  const catalog = readCatalog(text)
  const map = chineseRenames(renames)
  const missing = [...map.keys()].filter((key) => !Object.hasOwn(catalog, key))
  if (missing.length > 0)
    throw new Error(`not in the Chinese catalog, so not renamed: ${missing.join(", ")}`)
  const targets = new Map<string, string>()
  for (const [from, to] of map) {
    const other = targets.get(to)
    if (other !== undefined) throw new Error(`${other} and ${from} would both become ${to}`)
    targets.set(to, from)
    if (Object.hasOwn(catalog, to) && !map.has(to))
      throw new Error(`${from} would become ${to}, which the catalog has already`)
  }
  if (map.size === 0) return { text, renamed: [] }
  const renamed: Array<[string, string]> = []
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(catalog)) {
    const to = map.get(key)
    if (to !== undefined) renamed.push([key, to])
    out[to ?? key] = value
  }
  return { text: layout(out), renamed }
}
