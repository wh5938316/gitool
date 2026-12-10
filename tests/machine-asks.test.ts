import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

// What the page may ask another machine is the core's own list (`MachineAsk`, remote/page.rs),
// a part of the protocol's list (`asks!` in remote/requests.rs): never what only the app's own
// code sends (`ping`, `focused`), holds (`subscribe`) or must never reach (`shutdown`), and not
// `stagedLines`. The types keep it so already; this reads the code as text, whole-line comments
// left out, as a second check: the page's way to another machine (the shell's machines.rs and
// the core's page.rs) names none of those requests, and never reaches this machine's core.

const root = resolve(import.meta.dirname, "..")
const read = (path: string) => readFileSync(resolve(root, path), "utf8")
const code = (source: string) =>
  source
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n")

const NOT_FOR_THE_PAGE = ["ping", "focused", "subscribe", "shutdown", "stagedLines"]
const PAGE_WAY = ["src-tauri/src/machines.rs", "crates/gitool-core/src/remote/page.rs"]
const FORBIDDEN: Array<RegExp> = [
  /\bShutdown\b/g,
  /\bStagedLines\b/g,
  /\bFocused\b/g,
  /\bSubscribe\b/g,
  /\brequests::Ping\b/g,
  /\bsubscribe(_owned)?\s*\(/g,
  /\.reads\s*\(/g,
  /\.bookkeeping\s*\(/g,
  /\.operations\s*\(/g,
]

/** The protocol's kinds, in the list's order. */
function protocolKinds(): Array<string> {
  const source = read("crates/gitool-core/src/remote/requests.rs")
  const list = source.slice(source.indexOf("asks! {"))
  return [...list.matchAll(/=\s*"([A-Za-z]+)",\s*since\s+\d+/g)].map((match) => match[1] ?? "")
}

/** The kinds of the page's list, as the generated type has them. */
function pageKinds(): Array<string> {
  const binding = read("src/lib/bindings/MachineAsk.ts")
  return [...binding.matchAll(/"kind": "([A-Za-z]+)"/g)].map((match) => match[1] ?? "")
}

/** What in one file of the page's way names a request it may not, or this machine's core. */
function reaches(source: string): Array<string> {
  const text = code(source)
  return FORBIDDEN.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[0]))
}

describe("what the page may ask another machine", () => {
  it("is the protocol's list without what the page never causes", () => {
    const protocol = protocolKinds()
    expect(protocol).toHaveLength(36)
    const page = [...pageKinds(), "patch", "patchStream"]
    for (const kind of page) expect(protocol).toContain(kind)
    for (const kind of NOT_FOR_THE_PAGE) {
      expect(protocol).toContain(kind)
      expect(page).not.toContain(kind)
    }
    expect([...page].toSorted()).toEqual(
      protocol.filter((kind) => !NOT_FOR_THE_PAGE.includes(kind)).toSorted()
    )
  })

  it("goes a way that names none of the others and not this machine's core", () => {
    const offenders = PAGE_WAY.flatMap((path) =>
      reaches(read(path)).map((found) => `${path}: ${found}`)
    )
    expect(offenders).toEqual([])
  })

  it("lists the same kinds the core does", () => {
    const listed = read("crates/gitool-core/src/remote/page.rs")
    const constant = /NOT_FOR_THE_PAGE: \[&str; 5\] = \[([^\]]*)\]/.exec(listed)?.[1] ?? ""
    expect([...constant.matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1])).toEqual(
      NOT_FOR_THE_PAGE
    )
  })

  // The check itself, on what it must catch and what it must let through.
  it("catches each way past it", () => {
    expect(reaches("client.ask(&requests::Shutdown {})")).toEqual(["Shutdown"])
    expect(reaches("let s = client.subscribe_owned(Topic::Records)")).toEqual(["subscribe_owned("])
    expect(reaches("machine.reads().overview(id)")).toEqual([".reads("])
    expect(reaches("machine.bookkeeping ().add_repository(&path)")).toEqual([".bookkeeping ("])
    expect(reaches("client.ask(&requests::Ping { message })")).toEqual(["requests::Ping"])
    expect(reaches("// requests::Shutdown is never sent\nlet x = 1;")).toEqual([])
    expect(reaches("page::answer(&client, ask)")).toEqual([])
  })
})
