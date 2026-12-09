// Takes out of src/i18n/zh-Hans.json the keys src/i18n/en.ts no longer has (a text deleted
// from the interface), and prints which. Not a translation: only keys go; the entries kept,
// their order and the file's layout stay as they are (extra-keys.ts), and with nothing to take
// out the file is not written at all.
//
//   node scripts/i18n/prune.ts [--dry]
import { readFileSync, writeFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { ZH_FILE, print, readEnglish } from "./catalog.ts"
import { pruneChinese } from "./extra-keys.ts"

const { values } = parseArgs({ options: { dry: { type: "boolean", default: false } } })

const english = Object.fromEntries(readEnglish().map((entry) => [entry.key, entry.en]))
const { text, removed } = pruneChinese(readFileSync(ZH_FILE, "utf8"), english)
if (removed.length === 0) {
  print("nothing to take out: every key of zh-Hans.json is in en.ts")
} else {
  if (!values.dry) writeFileSync(ZH_FILE, text)
  print(`${values.dry ? "would take out" : "took out"} ${removed.length}:`)
  for (const key of removed) print(`  ${key}`)
}
