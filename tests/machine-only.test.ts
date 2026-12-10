import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

// An operation that changes a repository runs only through the machine's core
// (`Machine::operations()` in crates/gitool-core/src/machine): it passes the gate a restart into
// an update holds, so a restart never cuts one off and none starts under an install. A call the
// shell made to `operations::run` or `operations::run_now` itself would skip that gate. Read as
// text, comments left out; not followed: a function handed in from elsewhere.

const root = resolve(import.meta.dirname, "..")
const SHELL = "src-tauri/src"

/** What in one Rust file reaches `operations::run` or `run_now` without the machine. */
function directRuns(source: string): Array<string> {
  const code = source
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
  const found: Array<string> = []
  for (const match of code.matchAll(/\boperations::run(?:_now)?\s*\(/g)) found.push(match[0])
  // A name imported from the module, called bare, an alias of the module, or everything in it.
  for (const match of code.matchAll(/use\s+gitool_core::operations::\{([^}]*)\}/g)) {
    for (const name of (match[1] ?? "").split(",")) {
      const imported = name.trim().split(/\s+as\s+/)[0]
      if (imported === "run" || imported === "run_now" || imported === "*") {
        found.push(`use … ${name.trim()}`)
      }
    }
  }
  for (const match of code.matchAll(
    /use\s+gitool_core::operations::(?:run|run_now|\*)\s*(?:as\s+\w+\s*)?;/g
  )) {
    found.push(match[0])
  }
  for (const match of code.matchAll(/use\s+gitool_core::operations\s+as\s+\w+\s*;/g)) {
    found.push(match[0])
  }
  return found
}

function rustFiles(dir: string): Array<string> {
  return readdirSync(resolve(root, dir), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".rs"))
    .map((path) => join(dir, path))
}

describe("the shell", () => {
  it("runs operations only through the machine", () => {
    const offenders = rustFiles(SHELL).flatMap((path) =>
      directRuns(readFileSync(resolve(root, path), "utf8")).map((found) => `${path}: ${found}`)
    )
    expect(offenders).toEqual([])
  })

  it("has Rust files to read", () => {
    expect(rustFiles(SHELL)).toContain(join(SHELL, "lib.rs"))
  })

  // The check itself, on what it must catch and what it must let through.
  it("catches a direct run in each of its forms", () => {
    expect(directRuns("let r = operations::run(&context, path, &op, &snap, None, &c, f);")).toEqual(
      ["operations::run("]
    )
    expect(directRuns("gitool_core::operations::run_now (&context, path, &op, f)")).toEqual([
      "operations::run_now (",
    ])
    expect(directRuns("use gitool_core::operations::{Operation, run_now};")).toEqual([
      "use … run_now",
    ])
    expect(directRuns("use gitool_core::operations::{run as go};")).toEqual(["use … run as go"])
    expect(directRuns("use gitool_core::operations::run;")).toHaveLength(1)
    expect(directRuns("use gitool_core::operations::*;")).toHaveLength(1)
    expect(directRuns("use gitool_core::operations as ops;")).toHaveLength(1)
  })

  it("lets through the machine, the types and comments", () => {
    expect(directRuns("machine.operations().run(id, run, &op, &snap, None, &mut f)")).toEqual([])
    expect(directRuns("machine.operations().run_now(id, &folder, &op)")).toEqual([])
    expect(
      directRuns("use gitool_core::operations::{Operation, RunEvent, RunResult, Snapshot};")
    ).toEqual([])
    expect(directRuns("/// previews and runs at once (`operations::run_now(…)`)")).toEqual([])
  })
})
