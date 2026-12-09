// What the i18n scripts share: the English source with the comments written for translators
// (src/i18n/en.ts), the Chinese translation (src/i18n/zh-Hans.json), and reading JSON safely.
// Node runs these scripts as they are (its type stripping), so they use only erasable syntax.
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { type Comment, parseSync } from "oxc-parser"

export const root = resolve(import.meta.dirname, "../..")
const EN_FILE = resolve(root, "src/i18n/en.ts")
export const ZH_FILE = resolve(root, "src/i18n/zh-Hans.json")

export type EnglishEntry = { key: string; en: string; where: string; note: string }

/** The text of a comment, without its markers and leading stars. */
function commentText(comment: Comment): string {
  return comment.value
    .replace(/^\*/, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*?\s?/, "").trim())
    .filter((line) => line !== "")
    .join(" ")
}

/**
 * The English entries in their order: key, text, where it is shown (the `// @where` comment
 * above it) and the note just above it (`/** … *\/`), if any.
 */
export function readEnglish(): Array<EnglishEntry> {
  const source = readFileSync(EN_FILE, "utf8")
  const { program, comments, errors } = parseSync("en.ts", source)
  if (errors.length > 0) throw new Error("src/i18n/en.ts does not parse")
  const exported = program.body.find((node) => node.type === "ExportNamedDeclaration")
  const declaration = exported?.type === "ExportNamedDeclaration" ? exported.declaration : null
  const init =
    declaration?.type === "VariableDeclaration" ? declaration.declarations[0]?.init : undefined
  const object = init?.type === "TSAsExpression" ? init.expression : init
  if (object?.type !== "ObjectExpression") throw new Error("en.ts exports no object")
  const entries: Array<EnglishEntry> = []
  let where = ""
  let previousEnd = object.start
  for (const property of object.properties) {
    if (property.type !== "Property" || property.key.type !== "Literal")
      throw new Error("en.ts: every entry is a quoted key and a string")
    let note = ""
    for (const comment of comments) {
      if (comment.start < previousEnd || comment.end > property.start) continue
      const text = commentText(comment)
      if (comment.type === "Line" && text.startsWith("@where")) {
        where = text.replace(/^@where\s*/, "")
        note = ""
      } else if (comment.type === "Block") note = text
    }
    const key = String(property.key.value)
    const { value } = property
    if (value.type !== "Literal" || typeof value.value !== "string")
      throw new Error(`${key}: the text must be a plain string`)
    entries.push({ key, en: value.value, where, note })
    previousEnd = property.end
  }
  return entries
}

/**
 * The keys of the places en.ts marks narrow (a note starting "Narrow:"), the only ones with a
 * width to keep to; a plural's note is above its `_one`, and counts for all its forms.
 */
export function narrowKeys(entries: ReadonlyArray<EnglishEntry>): Set<string> {
  const keys = new Set<string>()
  for (const entry of entries) {
    if (!entry.note.startsWith("Narrow:")) continue
    keys.add(entry.key)
    const base = /^(.+)_one$/.exec(entry.key)?.[1]
    if (base !== undefined) keys.add(`${base}_other`)
  }
  return keys
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function readJson(file: string): unknown {
  const value: unknown = JSON.parse(readFileSync(file, "utf8"))
  return value
}

/** A JSON object of strings, or an error naming the file. */
export function readStrings(file: string): Record<string, string> {
  const value = readJson(file)
  if (!isRecord(value)) throw new Error(`${file} is not an object`)
  const out: Record<string, string> = {}
  for (const [key, text] of Object.entries(value)) {
    if (typeof text !== "string") throw new Error(`${file}: ${key} is not a string`)
    out[key] = text
  }
  return out
}

export const readChinese = () => readStrings(ZH_FILE)

/** Writes the Chinese catalog in the English catalog's order. */
export function writeChinese(chinese: Record<string, string>, order: ReadonlyArray<string>) {
  const sorted: Record<string, string> = {}
  for (const key of order) if (chinese[key] !== undefined) sorted[key] = chinese[key]
  for (const [key, text] of Object.entries(chinese)) sorted[key] ??= text
  writeFileSync(ZH_FILE, `${JSON.stringify(sorted, null, 2)}\n`)
}

/** One exported entry, as a translator gets it (export.ts writes them, the others read them). */
export type BatchEntry = {
  key: string
  en: string
  where: string
  /** Only for the places marked narrow (`Narrow:` in the note). */
  enWidth?: number
  enOne?: string
  plural?: string
  note?: string
  current?: string
  fix?: Array<string>
}

/** The keys of a batch file from export.ts. */
export function batchKeys(file: string): Array<string> {
  const value = readJson(file)
  const entries = isRecord(value) ? value["entries"] : undefined
  if (!Array.isArray(entries)) throw new Error(`${file} has no entries`)
  return entries.map((entry: unknown) => {
    const key = isRecord(entry) ? entry["key"] : undefined
    if (typeof key !== "string") throw new Error(`${file}: an entry has no key`)
    return key
  })
}

export function print(line: string) {
  process.stdout.write(`${line}\n`)
}
