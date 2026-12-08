// Writes the review table to stdout: key | where it is shown | English | Chinese | notes, in
// the English catalog's order.
//
//   node scripts/i18n/table.ts <batch folder>… [notes.json …] > table.md
//
// A batch folder is one translate.sh kept (its batch.json and the notes.json merge.ts left):
// a key's translator note comes from the last folder whose batch had the key, so a key
// translated again keeps only the note of its latest translation (none, if that one had
// none). A .json file of key → note adds a note of its own (a reviewer's, say). Also noted:
// a Chinese wider than its English where en.ts marks the place narrow, a plural's English
// singular, a missing translation.
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"

import { displayWidth, englishFor, expectedKeys, pluralBase } from "../../src/i18n/rules.ts"
import { batchKeys, narrowKeys, print, readChinese, readEnglish, readStrings } from "./catalog.ts"

const english = readEnglish()
const byKey = new Map(english.map((entry) => [entry.key, entry]))
const englishByKey = Object.fromEntries(english.map((entry) => [entry.key, entry.en]))
const narrow = narrowKeys(english)
const chinese = readChinese()

const translatorNote = new Map<string, string | undefined>()
const extraNotes: Record<string, Array<string>> = {}
for (const path of process.argv.slice(2)) {
  if (statSync(path).isDirectory()) {
    const notesFile = join(path, "notes.json")
    const notes = existsSync(notesFile) ? readStrings(notesFile) : {}
    for (const key of batchKeys(join(path, "batch.json"))) translatorNote.set(key, notes[key])
  } else
    for (const [key, note] of Object.entries(readStrings(path))) (extraNotes[key] ??= []).push(note)
}

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", "<br>")
const categories = new Intl.PluralRules("zh-Hans").resolvedOptions().pluralCategories

print("| 键 | 在哪显示 | 英文 | 中文 | 备注 |")
print("| --- | --- | --- | --- | --- |")
let missing = 0
for (const key of expectedKeys(
  english.map((entry) => entry.key),
  categories
)) {
  const base = pluralBase(key)
  // A plural's note is written above its `_one`.
  const source = (base === undefined ? undefined : byKey.get(`${base}_one`)) ?? byKey.get(key)
  const en = englishFor(key, englishByKey)
  const zh = chinese[key]
  const remarks: Array<string> = []
  const note = translatorNote.get(key)
  if (note !== undefined) remarks.push(note)
  remarks.push(...(extraNotes[key] ?? []))
  if (base !== undefined) {
    const one = byKey.get(`${base}_one`)?.en
    if (one !== undefined) remarks.push(`复数；英文单数：${one}`)
  }
  if (zh === undefined) {
    remarks.push("缺译文")
    missing += 1
  } else if (narrow.has(key) && displayWidth(zh) > displayWidth(en))
    remarks.push(`窄位置，比英文宽（${displayWidth(zh)} > ${displayWidth(en)}）`)
  const where = [source?.where ?? "", source?.note ?? ""].filter((part) => part !== "").join(" — ")
  print(
    `| \`${key}\` | ${cell(where)} | ${cell(en)} | ${cell(zh ?? "")} | ${cell(remarks.join("；"))} |`
  )
}
if (missing > 0) process.stderr.write(`${missing} entries have no Chinese\n`)
