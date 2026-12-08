// Checks a Codex run's event stream (`codex exec --json`): every completed item must be an
// agent message. A command, a file change, a web search or anything else voids the batch.
//
//   node scripts/i18n/audit.ts <events.jsonl>     exit 0 clean, 1 void
import { readFileSync } from "node:fs"

import { isRecord, print } from "./catalog.ts"

const file = process.argv[2]
if (file === undefined) throw new Error("usage: audit.ts <events.jsonl>")

const kinds = new Map<string, number>()
const others: Array<string> = []
let usage: unknown
let failed = false
for (const line of readFileSync(file, "utf8").split("\n")) {
  if (line.trim() === "") continue
  const event: unknown = JSON.parse(line)
  if (!isRecord(event)) continue
  if (event["type"] === "turn.completed") usage = event["usage"]
  if (event["type"] === "turn.failed" || event["type"] === "error") failed = true
  if (event["type"] !== "item.completed") continue
  const item = event["item"]
  const kind = isRecord(item) && typeof item["type"] === "string" ? item["type"] : "(none)"
  kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
  if (kind !== "agent_message") others.push(kind)
}
const answered = kinds.has("agent_message")
print(`items: ${JSON.stringify(Object.fromEntries(kinds))}`)
if (usage !== undefined) print(`usage: ${JSON.stringify(usage)}`)
if (failed) print("VOID: the turn failed")
if (others.length > 0) print(`VOID: items other than agent_message: ${others.join(", ")}`)
if (!answered) print("VOID: no agent message")
process.exit(failed || others.length > 0 || !answered ? 1 : 0)
