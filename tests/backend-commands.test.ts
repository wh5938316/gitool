import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

const root = resolve(import.meta.dirname, "..")
const read = (path: string) => readFileSync(resolve(root, path), "utf8")

/** Command names inside `tauri::generate_handler![...]`, without their module path. */
function registeredCommands(): Array<string> {
  const source = read("src-tauri/src/lib.rs")
  const list = /generate_handler!\[([^\]]*)\]/.exec(source)?.[1]
  if (list === undefined) throw new Error("no generate_handler![...] in src-tauri/src/lib.rs")
  return list
    .split(",")
    .map((entry) => entry.trim().split("::").at(-1) ?? "")
    .filter((name) => name.length > 0)
    .toSorted((a, b) => a.localeCompare(b))
}

/** Command names the page invokes. */
function invokedCommands(): Array<string> {
  const source = read("src/lib/backend.ts")
  return [
    ...new Set(
      [...source.matchAll(/invoke<[^(]*\(\s*"([a-z_]+)"/g)].map((match) => match[1] ?? "")
    ),
  ].toSorted((a, b) => a.localeCompare(b))
}

describe("backend.ts", () => {
  // Commands are called by name, so a typo or a command removed on one side would
  // otherwise only show up when that button is pressed.
  it("has one function for every command the Rust side registers, and no others", () => {
    expect(invokedCommands()).toEqual(registeredCommands())
  })

  // Repositories are archived and only deleted from the archive (`repo_delete` refuses
  // one that is not archived); the old one-step removal must not come back as a way round.
  it("has no command that removes a repository without archiving it first", () => {
    expect(registeredCommands()).not.toContain("repo_remove")
    expect(registeredCommands()).toEqual(expect.arrayContaining(["repo_archive", "repo_delete"]))
  })
})
