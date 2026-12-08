// Checks Codex's answer for one batch against the rules (src/i18n/rules.ts) and merges the
// entries that pass into src/i18n/zh-Hans.json. Entries that fail are left out and written,
// with their reasons, to <answer dir>/problems.json, for `export.ts --problems` to send back.
// Codex's notes go to <answer dir>/notes.json, for the review table.
//
//   node scripts/i18n/merge.ts <out.json> --batch <batch.json> [--dry]
import { writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"

import { displayWidth, englishFor, problemsOf } from "../../src/i18n/rules.ts"
import {
  batchKeys,
  isRecord,
  narrowKeys,
  print,
  readChinese,
  readEnglish,
  readJson,
  writeChinese,
} from "./catalog.ts"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { batch: { type: "string" }, dry: { type: "boolean", default: false } },
})
const answerFile = positionals[0]
if (answerFile === undefined || values.batch === undefined)
  throw new Error("usage: merge.ts <out.json> --batch <batch.json> [--dry]")

const english = readEnglish()
const englishByKey = Object.fromEntries(english.map((entry) => [entry.key, entry.en]))
const narrow = narrowKeys(english)
const keys = batchKeys(values.batch)
const answer = readJson(answerFile)
const translations =
  isRecord(answer) && isRecord(answer["translations"]) ? answer["translations"] : {}
const chinese = readChinese()

const problems: Record<string, Array<string>> = {}
const notes: Record<string, string> = {}
const wide: Array<string> = []
let taken = 0
for (const key of keys) {
  const given = translations[key]
  const zh = isRecord(given) ? given["zh"] : undefined
  const note = isRecord(given) ? given["note"] : undefined
  if (typeof zh !== "string") {
    problems[key] = ["missing from the answer"]
    continue
  }
  const source = englishFor(key, englishByKey)
  const found = problemsOf(source, zh, key)
  if (found.length > 0) {
    problems[key] = found
    continue
  }
  if (narrow.has(key) && displayWidth(zh) > displayWidth(source)) wide.push(key)
  if (typeof note === "string" && note.trim() !== "") notes[key] = note.trim()
  chinese[key] = zh
  taken += 1
}
for (const key of Object.keys(translations))
  if (!keys.includes(key)) problems[key] = ["not in the batch"]

const dir = dirname(answerFile)
writeFileSync(join(dir, "problems.json"), `${JSON.stringify(problems, null, 2)}\n`)
writeFileSync(join(dir, "notes.json"), `${JSON.stringify(notes, null, 2)}\n`)
if (!values.dry)
  writeChinese(
    chinese,
    english.map((entry) => entry.key)
  )

print(`${values.dry ? "would take" : "took"} ${taken} of ${keys.length}`)
for (const [key, reasons] of Object.entries(problems))
  print(`  refused ${key}: ${reasons.join("; ")}`)
if (wide.length > 0) print(`  narrow, and wider than the English: ${wide.join(", ")}`)
process.exit(Object.keys(problems).length > 0 ? 1 : 0)
