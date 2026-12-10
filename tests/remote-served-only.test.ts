import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

// What another computer can reach goes through the machine's served face and the list of
// requests only (crates/gitool-core/src/remote, and the helper's program in src/bin): no
// operation that changes a repository, no hold on them, no way to the whole database, no
// opening of a session or its folder, no choosing of the git or gh program. The types keep it
// so already (the served face has none of these); this reads the code as text, whole-line
// comments left out, as a second check. Names in strings and at the end of a line count too:
// that code does not write them at all.

const root = resolve(import.meta.dirname, "..")
const PLACES = ["crates/gitool-core/src/remote", "crates/gitool-core/src/bin"]
const FORBIDDEN: Array<RegExp> = [
  /\.operations\s*\(/g,
  /\bhold_operations\s*\(/g,
  /\bwith_store\b/g,
  /\bsession_opening\s*\(/g,
  /\bsession_folder\s*\(/g,
  /\bset_tool_path\s*\(/g,
]

/** What in one Rust file reaches past the served face. */
function reaches(source: string): Array<string> {
  const code = source
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")
  return FORBIDDEN.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[0]))
}

function rustFiles(dir: string): Array<string> {
  return readdirSync(resolve(root, dir), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".rs"))
    .map((path) => join(dir, path))
}

describe("what is served to another computer", () => {
  it("reaches nothing but the served face", () => {
    const offenders = PLACES.flatMap(rustFiles).flatMap((path) =>
      reaches(readFileSync(resolve(root, path), "utf8")).map((found) => `${path}: ${found}`)
    )
    expect(offenders).toEqual([])
  })

  it("has Rust files to read", () => {
    const files = PLACES.flatMap(rustFiles)
    expect(files).toContain(join(PLACES[0] ?? "", "dispatch.rs"))
    expect(files).toContain(join(PLACES[1] ?? "", "gitool-helper.rs"))
  })

  // The check itself, on what it must catch and what it must let through.
  it("catches each way past it", () => {
    expect(reaches("machine.operations().run(id, run, &op, &snap, None, &mut f)")).toEqual([
      ".operations(",
    ])
    expect(reaches("let held = machine.hold_operations ();")).toEqual(["hold_operations ("])
    expect(reaches("self.inner.with_store(|store| store.repositories())")).toEqual(["with_store"])
    expect(reaches("let open = Inner::with_store;")).toEqual(["with_store"])
    expect(reaches("machine.reads().session_opening(key)")).toEqual(["session_opening("])
    expect(reaches("machine.reads().session_folder(key)")).toEqual(["session_folder("])
    expect(reaches("machine.bookkeeping().set_tool_path(Tool::Git, None)")).toEqual([
      "set_tool_path(",
    ])
    expect(reaches('let x = 1; let y = "with_store"; // not hidden')).toEqual(["with_store"])
  })

  it("lets through the served face, other names and comments", () => {
    expect(reaches("served.checkout(id, &key)?.patch(&target, None, None)")).toEqual([])
    expect(reaches("served.repository_folder(id)?.commit_page(&range, 0, 10)")).toEqual([])
    expect(reaches('let kinds = ["operationRun", "sessionOpening", "toolPathSet"];')).toEqual([])
    expect(reaches("fn set_tool_paths(&self) {}")).toEqual([])
    expect(reaches("    /// never reaches `with_store` or `.operations()`")).toEqual([])
    expect(reaches("//! nothing that changes a repository: no operations(")).toEqual([])
  })
})

// The helper writes to stderr only through its log (`remote::log`): `eprintln!` panics when
// stderr is a pipe whose reader left, and stdout is the protocol's. The one print is the line
// `gitool-helper version` answers with.
const PRINT = /\be?print(?:ln)?!/
const ALLOWED_PRINTS = ['crates/gitool-core/src/remote/helper.rs: println!("{}", version_line());']

/** The lines of one Rust file that use a print macro, whole-line comments left out. */
function prints(source: string): Array<string> {
  return source
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line) && PRINT.test(line))
    .map((line) => line.trim())
}

describe("the helper's output", () => {
  it("goes through its log, but for the version line", () => {
    const found = PLACES.flatMap(rustFiles).flatMap((path) =>
      prints(readFileSync(resolve(root, path), "utf8")).map((line) => `${path}: ${line}`)
    )
    expect(found).toEqual(ALLOWED_PRINTS)
  })

  // The check itself.
  it("catches each print macro and lets the rest through", () => {
    expect(prints('            eprintln!("{usage}");')).toEqual(['eprintln!("{usage}");'])
    expect(prints('println!("x"); eprint!("y")')).toEqual(['println!("x"); eprint!("y")'])
    expect(prints('    print!("{}", line);')).toEqual(['print!("{}", line);'])
    expect(prints('let _ = writeln!(std::io::stderr(), "{usage}");')).toEqual([])
    expect(prints('let line = format!("x"); let y = sprintln(1);')).toEqual([])
    expect(prints("    /// where `eprintln!` would panic.")).toEqual([])
  })
})
