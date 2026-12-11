import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { parseSync } from "oxc-parser"
import { describe, expect, it } from "vitest"

import { SHOT_LIST, SHOT_SCHEMES, shotFile } from "../src/bench/shots-states.ts"

// The list of the `shots` pictures (src/bench/shots-states.ts) against the walk that takes them
// (src/bench/shots-check.ts), read without running it: every `snap(page, state)` the walk can
// make is listed once, and every listed one is made. The order is checked by the walk itself,
// which stops at a picture that is not the next one listed; a full run (no --shot) also fails
// in bench/shots.mjs when a listed picture was not taken.

const root = resolve(import.meta.dirname, "..")

type Node = { type: string; start: number; end: number; [key: string]: unknown }

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string" &&
  "start" in value &&
  typeof value.start === "number"

function children(node: Node): Array<Node> {
  return Object.entries(node)
    .filter(([key]) => key !== "type" && key !== "start" && key !== "end")
    .flatMap(([, value]: [string, unknown]): Array<unknown> =>
      Array.isArray(value) ? value : [value]
    )
    .filter(isNode)
}

/** Every node with the nodes it is inside, outermost first. */
function* walk(node: Node, above: Array<Node> = []): Generator<[Node, Array<Node>]> {
  yield [node, above]
  for (const child of children(node)) yield* walk(child, [...above, node])
}

const nameOf = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Identifier" && typeof node["name"] === "string"
    ? node["name"]
    : undefined

const stringOf = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Literal" && typeof node["value"] === "string"
    ? node["value"]
    : undefined

const argumentsOf = (call: Node): Array<unknown> =>
  Array.isArray(call["arguments"]) ? call["arguments"] : []

/**
 * The strings an argument of a call can be: a string, or a name bound by an enclosing
 * `for (const name of ["…", …])`, or a parameter of the enclosing function, followed to the
 * string at its place in every call of that function. Throws on anything else: the test has to
 * be taught a new way of naming pictures, not skip it.
 */
function valuesOf(argument: unknown, above: Array<Node>, program: Node): Array<string> {
  const text = stringOf(argument)
  if (text !== undefined) return [text]
  const name = nameOf(argument)
  if (name === undefined) throw new Error(`a snap argument that is not a string or a name`)
  for (const outer of above.toReversed()) {
    if (outer.type === "ForOfStatement") {
      const left = outer["left"]
      const first: unknown =
        isNode(left) && Array.isArray(left["declarations"]) ? left["declarations"][0] : undefined
      const declared = isNode(first) ? nameOf(first["id"]) : undefined
      const right = outer["right"]
      if (declared === name && isNode(right) && right.type === "ArrayExpression") {
        const elements = Array.isArray(right["elements"]) ? right["elements"] : []
        const strings = elements.map(stringOf)
        if (strings.some((value) => value === undefined))
          throw new Error(`for (const ${name} of …) has an element that is not a string`)
        return strings.filter((value) => value !== undefined)
      }
    }
    if (outer.type === "FunctionDeclaration") {
      const params = Array.isArray(outer["params"]) ? outer["params"] : []
      const at = params.findIndex((param) => nameOf(param) === name)
      const fn = nameOf(outer["id"])
      if (at === -1 || fn === undefined) continue
      return [...walk(program)]
        .filter(([node]) => node.type === "CallExpression" && nameOf(node["callee"]) === fn)
        .flatMap(([call, callAbove]) => valuesOf(argumentsOf(call)[at], callAbove, program))
    }
  }
  throw new Error(`cannot tell what ${name} is where snap is called with it`)
}

/** Every (page, state) the walk can picture, as `page-state`, once per call it can make. */
function snapped(): Array<string> {
  const file = resolve(root, "src/bench/shots-check.ts")
  const { program, errors } = parseSync(file, readFileSync(file, "utf8"))
  expect(errors).toEqual([])
  const top: unknown = program
  if (!isNode(top)) throw new Error("no program")
  const found: Array<string> = []
  for (const [node, above] of walk(top)) {
    if (node.type !== "CallExpression" || nameOf(node["callee"]) !== "snap") continue
    const [page, state] = argumentsOf(node)
    for (const each of valuesOf(page, above, top))
      for (const other of valuesOf(state, above, top)) found.push(`${each}-${other}`)
  }
  return found
}

const listed = SHOT_LIST.flatMap((phase) => phase.shots.map((shot) => `${shot.page}-${shot.state}`))

/** A listed picture's file name, by its phase and `page-state`. */
function fileOf(phase: string, state: string, scheme: "light" | "dark" = "light"): string {
  const found = SHOT_LIST.find((each) => each.phase === phase)
  const at = found?.shots.findIndex((shot) => `${shot.page}-${shot.state}` === state) ?? -1
  const shot = found?.shots[at]
  if (found === undefined || shot === undefined) throw new Error(`${phase} ${state}`)
  return shotFile(scheme, found.first + at + 1, shot.page, shot.state)
}

describe("the list of the shots pictures", () => {
  it("is what the walk pictures: every snap listed once, every listed one snapped", () => {
    const calls = snapped()
    expect(calls.length).toBeGreaterThan(100)
    expect(calls.toSorted()).toEqual(listed.toSorted())
  })

  it("names each picture once", () => {
    expect(new Set(listed).size).toBe(listed.length)
    const files = SHOT_LIST.flatMap((phase) =>
      SHOT_SCHEMES.flatMap((scheme) =>
        phase.shots.map((shot, at) => shotFile(scheme, phase.first + at + 1, shot.page, shot.state))
      )
    )
    expect(new Set(files).size).toBe(files.length)
  })

  it("numbers the pictures as they always were", () => {
    // The pictures per launch of a full run (both schemes), as bench/shots.mjs prints them.
    expect(SHOT_LIST.map((phase) => [phase.phase, phase.shots.length * 2])).toEqual([
      ["main", 88],
      ["states", 12],
      ["git-missing", 6],
      ["sessions", 68],
      ["operations", 52],
      ["commits", 30],
      ["staging", 32],
      ["machines", 28],
    ])
    expect(fileOf("main", "home-empty", "dark")).toBe("dark-01-home-empty.png")
    expect(fileOf("main", "archive-empty")).toBe("light-43-archive-empty.png")
    // main has grown past states' first number: 41 to 44 are in both.
    expect(fileOf("states", "branches-missing")).toBe("light-41-branches-missing.png")
    // Rows under the pointer, each last in its phase: the numbers before them stay.
    expect(fileOf("main", "branches-row-hover")).toBe("light-44-branches-row-hover.png")
    expect(fileOf("sessions", "sessions-drawer-row-hover")).toBe(
      "light-113-sessions-drawer-row-hover.png"
    )
    expect(fileOf("sessions", "sessions-page-row-hover", "dark")).toBe(
      "dark-114-sessions-page-row-hover.png"
    )
    expect(fileOf("commits", "commits-row-hover")).toBe("light-175-commits-row-hover.png")
    expect(fileOf("git-missing", "git-missing-default")).toBe("light-61-git-missing-default.png")
    expect(fileOf("sessions", "sessions-page-branches")).toBe(
      "light-102-sessions-page-branches.png"
    )
    expect(fileOf("operations", "operations-pull-request-reading")).toBe(
      "light-146-operations-pull-request-reading.png"
    )
    expect(fileOf("commits", "commits-commit-reading")).toBe("light-171-commits-commit-reading.png")
    expect(fileOf("staging", "staging-detached-info", "dark")).toBe(
      "dark-216-staging-detached-info.png"
    )
    expect(fileOf("machines", "machines-sidebar")).toBe("light-221-machines-sidebar.png")
    expect(fileOf("machines", "machines-settings-remove", "dark")).toBe(
      "dark-233-machines-settings-remove.png"
    )
  })

  it("says why the pictures that vary from run to run do", () => {
    const varying = SHOT_LIST.flatMap((phase) =>
      phase.shots.flatMap((shot, at) => (shot.varies === undefined ? [] : [phase.first + at + 1]))
    )
    // Found by comparing whole runs of one build with each other (2026-12-09): clocks, hashes
    // made at the moment, and two groups made in the same millisecond.
    expect(varying).toEqual([
      82, 84, 102, 106, 122, 161, 162, 163, 164, 165, 166, 167, 168, 172, 173, 174, 175, 213, 214,
      215, 216, 230,
    ])
    const reasons = SHOT_LIST.flatMap((phase) => phase.shots.flatMap((shot) => shot.varies ?? []))
    expect(reasons.filter((reason) => reason.trim().length < 10)).toEqual([])
  })
})
