// Gives the entries of src/i18n/zh-Hans.json new keys after the same keys were renamed in
// src/i18n/en.ts, and prints which. Not a translation: only keys change; every text, the order
// of the entries and the file's layout stay as they are (extra-keys.ts).
//
//   node scripts/i18n/rename.ts <renames.json> [--dry]
//
// <renames.json>: an object of English keys, old to new ({ "a.old_one": "a.new_one", … }).
// Refused, with nothing written: a key the Chinese catalog does not have, two keys becoming one,
// a new key the catalog has already, an old key en.ts still has, a new one it does not have.
import { readFileSync, writeFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { expectedKeys } from "../../src/i18n/rules.ts"
import { ZH_FILE, print, readEnglish, readStrings } from "./catalog.ts"
import { chineseRenames, renameChineseKeys } from "./extra-keys.ts"

const { values, positionals } = parseArgs({
  options: { dry: { type: "boolean", default: false } },
  allowPositionals: true,
})
const [file] = positionals
if (file === undefined || positionals.length > 1)
  throw new Error("usage: node scripts/i18n/rename.ts <renames.json> [--dry]")

const renames = readStrings(file)
// The English catalog must have been renamed first: the new keys are its keys, the old ones not.
const chinesePlurals = new Intl.PluralRules("zh-Hans").resolvedOptions().pluralCategories
const english = new Set(
  expectedKeys(
    readEnglish().map((entry) => entry.key),
    chinesePlurals
  )
)
const map = chineseRenames(renames)
const stale = [...map.keys()].filter((key) => english.has(key))
if (stale.length > 0) throw new Error(`en.ts still has: ${stale.join(", ")}`)
const unknown = [...map.values()].filter((key) => !english.has(key))
if (unknown.length > 0) throw new Error(`en.ts has no: ${unknown.join(", ")}`)

const { text, renamed } = renameChineseKeys(readFileSync(ZH_FILE, "utf8"), renames)
if (renamed.length === 0) {
  print("nothing to rename")
} else {
  if (!values.dry) writeFileSync(ZH_FILE, text)
  print(`${values.dry ? "would rename" : "renamed"} ${renamed.length}:`)
  for (const [from, to] of renamed) print(`  ${from} → ${to}`)
}
