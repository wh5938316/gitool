// Writes what Codex gets for one batch: the prompt (scripts/i18n/prompt.md, then the
// translator's section of docs/i18n.md) to <dir>/prompt.md, the entries to <dir>/source.json,
// and the shape its answer must have (every key of the batch, required) to <dir>/schema.json.
//
//   node scripts/i18n/prompt.ts <batch.json> <dir>
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { batchKeys, isRecord, print, readJson, root } from "./catalog.ts"

const [batchFile, dir] = process.argv.slice(2)
if (batchFile === undefined || dir === undefined)
  throw new Error("usage: prompt.ts <batch.json> <dir>")

const guide = readFileSync(resolve(root, "docs/i18n.md"), "utf8")
const section = /<!-- translator:start -->([\s\S]*?)<!-- translator:end -->/.exec(guide)?.[1]
if (section === undefined) throw new Error("docs/i18n.md has no translator section")
const template = readFileSync(resolve(import.meta.dirname, "prompt.md"), "utf8")
writeFileSync(
  join(dir, "prompt.md"),
  `${template.trim()}\n\n${section.trim()}\n\n# 要翻译的条目\n\n`
)

const batch = readJson(batchFile)
const entries = isRecord(batch) ? batch["entries"] : undefined
writeFileSync(join(dir, "source.json"), `${JSON.stringify(entries, null, 2)}\n`)

const item = {
  type: "object",
  properties: { zh: { type: "string" }, note: { type: "string" } },
  required: ["zh", "note"],
  additionalProperties: false,
}
const keys = batchKeys(batchFile)
const schema = {
  type: "object",
  properties: {
    translations: {
      type: "object",
      properties: Object.fromEntries(keys.map((key) => [key, item])),
      required: keys,
      additionalProperties: false,
    },
  },
  required: ["translations"],
  additionalProperties: false,
}
writeFileSync(join(dir, "schema.json"), `${JSON.stringify(schema, null, 2)}\n`)
print(`${keys.length} entries`)
