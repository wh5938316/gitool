// Exports the entries to translate into Chinese, in batches of about 100 by area, each entry
// with what a translator needs: the English, where it is shown, the note above its key and
// how wide the English is. Writes <out>/batch-NN.json.
//
//   node scripts/i18n/export.ts --out <dir> [--size 100] [--keys a.b,c.] [--problems <file>]
//
// Without --keys: the entries the Chinese catalog lacks. With --keys: those keys (or every key
// starting with a prefix ending in "."), with the Chinese they have now. --problems: the
// problems.json merge.ts wrote for a batch it refused (key → reasons), or a reviewer's list
// (key → a reason or reasons); its keys are exported with the reasons.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { displayWidth, expectedKeys, pluralBase } from "../../src/i18n/rules.ts"
import {
  type BatchEntry,
  type EnglishEntry,
  isRecord,
  print,
  readChinese,
  readEnglish,
  readJson,
} from "./catalog.ts"

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    size: { type: "string", default: "100" },
    keys: { type: "string" },
    problems: { type: "string" },
  },
})
if (values.out === undefined) throw new Error("--out <dir> is required")
const size = Number(values.size)

const english = readEnglish()
const byKey = new Map<string, EnglishEntry>(english.map((entry) => [entry.key, entry]))
const chinese = readChinese()
const categories = new Intl.PluralRules("zh-Hans").resolvedOptions().pluralCategories
const wanted = expectedKeys(
  english.map((entry) => entry.key),
  categories
)

/** The reasons merge.ts refused each key for. */
const problems = new Map<string, Array<string>>()
if (values.problems !== undefined) {
  // Key → a reason, or key → reasons (what merge.ts writes); anything else is refused.
  const read = readJson(values.problems)
  if (!isRecord(read)) throw new Error(`${values.problems}: not an object of key → reasons`)
  for (const [key, reasons] of Object.entries(read)) {
    if (typeof reasons === "string") problems.set(key, [reasons])
    else if (Array.isArray(reasons) && reasons.every((reason) => typeof reason === "string"))
      problems.set(key, reasons.map(String))
    else throw new Error(`${values.problems}: ${key} is neither a reason nor a list of reasons`)
  }
  if (problems.size === 0) throw new Error(`${values.problems} names no entry`)
}
const picked = values.keys?.split(",").map((key) => key.trim()) ?? [...problems.keys()]
const chosen =
  picked.length > 0
    ? wanted.filter((key) => picked.some((p) => (p.endsWith(".") ? key.startsWith(p) : key === p)))
    : wanted.filter((key) => chinese[key] === undefined)

/** One entry as the translator sees it. A plural shows its English singular too. */
function entryOf(key: string): BatchEntry {
  const base = pluralBase(key)
  const source = byKey.get(key) ?? byKey.get(`${base ?? ""}_other`)
  if (source === undefined) throw new Error(`${key} is not in en.ts`)
  // A plural's note is written above its `_one`.
  const noted = base === undefined ? source : (byKey.get(`${base}_one`) ?? source)
  const entry: BatchEntry = { key, en: source.en, where: source.where }
  // Only the places marked narrow in en.ts have a width to keep to.
  if (noted.note.startsWith("Narrow:")) entry.enWidth = displayWidth(source.en)
  if (base !== undefined) {
    entry.enOne = byKey.get(`${base}_one`)?.en
    entry.plural = "Chinese has one form for every count: translate the plural, keep {{count}}."
  }
  if (noted.note !== "") entry.note = noted.note
  if (chinese[key] !== undefined) entry.current = chinese[key]
  const fix = problems.get(key)
  if (fix !== undefined) entry.fix = fix
  return entry
}

// Batches by area (the key's first part), split when an area is larger than a batch.
const batches: Array<Array<BatchEntry>> = []
let current: Array<BatchEntry> = []
let area = ""
for (const key of chosen) {
  const next = key.split(".")[0] ?? ""
  if (
    current.length > 0 &&
    (current.length >= size || (next !== area && current.length >= size / 2))
  ) {
    batches.push(current)
    current = []
  }
  area = next
  current.push(entryOf(key))
}
if (current.length > 0) batches.push(current)

mkdirSync(values.out, { recursive: true })
for (const [index, entries] of batches.entries()) {
  const name = `batch-${String(index + 1).padStart(2, "0")}.json`
  writeFileSync(join(values.out, name), `${JSON.stringify({ entries }, null, 2)}\n`)
  print(
    `${name}: ${entries.length} entries (${entries[0]?.key ?? ""} … ${entries.at(-1)?.key ?? ""})`
  )
}
if (batches.length === 0) print("nothing to translate")
