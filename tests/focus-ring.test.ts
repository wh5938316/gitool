import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

import { parseSync } from "oxc-parser"
import { describe, expect, it } from "vitest"

// A focus ring that is written but never drawn. Tailwind 4's `outline-none` (and
// `outline-hidden`) is `--tw-outline-style: none; outline-style: none`, and a variant's width
// (`focus-visible:outline-2`) is `outline-style: var(--tw-outline-style)`: with both on one
// element the style is still `none` when it is focused, and the ring's width, colour and offset
// draw nothing. `outline-none` also beats the app's own ring (index.css, `@layer base`), which
// the utilities layer overrides. No self-test can see this: none can give a window keyboard
// focus. The ring comes back by leaving `outline-none` off (the app's ring, or its offset
// changed with `focus-visible:outline-offset-*`), or, where it has to stay, by giving the same
// variant a style of its own (`focus-visible:outline-solid`).
//
// Read per class string, and per `cn(…)` / `cva(…)` call and `className` attribute with all
// their strings together. Not followed: a class string held in a constant and joined with
// another at the call, or classes a component is handed through its `className`.

const root = resolve(import.meta.dirname, "..")

const SKIPPED = ["src/lib/bindings", "src/routeTree.gen.ts"]

const STYLES = new Set(["solid", "dashed", "dotted", "double"])
const NO_OUTLINE = new Set(["none", "hidden"])

/** What in one set of classes is a ring that cannot be drawn: each such class, once. */
function deadRings(classes: string): Array<string> {
  const tokens = classes.split(/\s+/).filter((token) => token !== "")
  if (!tokens.some((token) => token === "outline-none" || token === "outline-hidden")) return []
  const dead: Array<string> = []
  for (const token of tokens) {
    const match = /^((?:[^:\s]+:)+)outline(?:-(\S+))?$/.exec(token)
    if (match === null) continue
    const variants = match[1] ?? ""
    const rest = match[2] ?? ""
    if (STYLES.has(rest) || NO_OUTLINE.has(rest)) continue
    const styled = [...STYLES].some((style) => tokens.includes(`${variants}outline-${style}`))
    if (!styled && !dead.includes(token)) dead.push(token)
  }
  return dead
}

type Node = { type: string; start: number; end: number; [key: string]: unknown }

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string" &&
  "start" in value &&
  typeof value.start === "number"

function filesUnder(path: string): Array<string> {
  if (SKIPPED.some((skipped) => relative(root, path).startsWith(skipped))) return []
  if (statSync(path).isDirectory())
    return readdirSync(path).flatMap((entry) => filesUnder(join(path, entry)))
  return /\.(ts|tsx)$/.test(path) && !/\.test\.tsx?$/.test(path) ? [path] : []
}

/** A string literal's or template's text, a template's expressions as gaps. */
function textOf(node: Node): string | undefined {
  if (node.type === "Literal") return typeof node["value"] === "string" ? node["value"] : undefined
  if (node.type !== "TemplateLiteral") return undefined
  const quasis = Array.isArray(node["quasis"]) ? node["quasis"] : []
  return quasis
    .map((quasi: unknown) =>
      isNode(quasi) &&
      typeof quasi["value"] === "object" &&
      quasi["value"] !== null &&
      "cooked" in quasi["value"]
        ? String(quasi["value"].cooked)
        : ""
    )
    .join(" ")
}

function children(node: Node): Array<Node> {
  return Object.entries(node)
    .filter(([key]) => key !== "type" && key !== "start" && key !== "end")
    .flatMap(([, value]: [string, unknown]): Array<unknown> =>
      Array.isArray(value) ? value : [value]
    )
    .filter(isNode)
}

function allTexts(node: Node): Array<string> {
  const own = textOf(node)
  return [...(own === undefined ? [] : [own]), ...children(node).flatMap(allTexts)]
}

/** Whether a node holds classes that go onto one element together. */
function isClassGroup(node: Node): boolean {
  if (node.type === "CallExpression") {
    const callee = node["callee"]
    return (
      isNode(callee) &&
      callee.type === "Identifier" &&
      ["cn", "cva"].includes(String(callee["name"]))
    )
  }
  if (node.type === "JSXAttribute") {
    const name = node["name"]
    return isNode(name) && name.type === "JSXIdentifier" && name["name"] === "className"
  }
  return false
}

type Finding = { file: string; line: number; dead: Array<string> }

function findingsIn(path: string): Array<Finding> {
  const source = readFileSync(path, "utf8")
  const { program } = parseSync(path, source)
  const lineAt = (offset: number) => source.slice(0, offset).split("\n").length
  const file = relative(root, path)
  const found: Array<Finding> = []
  const visit = (node: Node) => {
    const own = textOf(node)
    if (own !== undefined) {
      const dead = deadRings(own)
      if (dead.length > 0) found.push({ file, line: lineAt(node.start), dead })
    } else if (isClassGroup(node)) {
      // Only what no single string of the group shows by itself (that one is reported above).
      const texts = allTexts(node)
      const dead = deadRings(texts.join(" "))
      if (dead.length > 0 && texts.every((text) => deadRings(text).length === 0))
        found.push({ file, line: lineAt(node.start), dead })
    }
    for (const child of children(node)) visit(child)
  }
  for (const statement of program.body) if (isNode(statement)) visit(statement)
  return found
}

/** The stylesheet's innermost rules, comments out: each selector and what it declares. */
function cssRules(css: string): Array<{ selector: string; body: string }> {
  const bare = css.replaceAll(/\/\*[\s\S]*?\*\//g, "")
  return [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: (match[1] ?? "").replaceAll(/\s+/g, " ").trim(),
    body: match[2] ?? "",
  }))
}

/** Whether a selector is one `:where(…)` from end to end, so it weighs nothing. */
function weightless(selector: string): boolean {
  if (!selector.startsWith(":where(")) return false
  let depth = 0
  for (let index = ":where".length; index < selector.length; index += 1) {
    if (selector[index] === "(") depth += 1
    if (selector[index] === ")") depth -= 1
    if (depth === 0) return index === selector.length - 1
  }
  return false
}

describe("the app's focus ring", () => {
  const rules = cssRules(readFileSync(join(root, "src/index.css"), "utf8"))
  // The attribute src/components/last-input.ts writes on <html> (read as text: tests/ is not
  // the page's TypeScript project).
  const attribute = /INPUT_ATTRIBUTE = "([^"]+)"/.exec(
    readFileSync(join(root, "src/components/last-input.ts"), "utf8")
  )?.[1]
  const keyboard = `[${attribute ?? "?"}="keyboard"]`

  it("follows the attribute the last input is written to", () => {
    expect(attribute).toBe("data-input")
  })

  it("is drawn only while the last input was a key, weighing nothing", () => {
    const rings = rules.filter((rule) => rule.body.includes("outline: 2px solid var(--mp-accent)"))
    expect(rings.map((rule) => rule.selector)).toHaveLength(1)
    const ring = rings[0]?.selector ?? ""
    expect(weightless(ring)).toBe(true)
    expect(ring).toContain(`:root${keyboard}`)
    expect(ring).toContain(":focus-visible")
  })

  it("leaves no ring, not even WebKit's, after a pointer", () => {
    const none = rules.filter(
      (rule) => rule.body.includes("outline: none") && rule.selector.includes(`:not(${keyboard})`)
    )
    expect(none.map((rule) => rule.selector)).toHaveLength(1)
    expect(weightless(none[0]?.selector ?? "")).toBe(true)
    expect(none[0]?.selector).toContain(":focus-visible")
  })

  it("reads weight as it is", () => {
    expect(weightless(":where(a):focus-visible")).toBe(false)
    expect(weightless(":where(:root a:focus-visible)")).toBe(true)
  })
})

describe("focus rings", () => {
  it("finds a ring that outline-none keeps from being drawn", () => {
    expect(deadRings("outline-none focus-visible:outline-2 focus-visible:outline-tint")).toEqual([
      "focus-visible:outline-2",
      "focus-visible:outline-tint",
    ])
    expect(deadRings("outline-hidden focus-visible:outline-offset-[-2px]")).toEqual([
      "focus-visible:outline-offset-[-2px]",
    ])
    expect(deadRings("outline-none data-[open]:focus-visible:outline")).toEqual([
      "data-[open]:focus-visible:outline",
    ])
  })

  it("lets a ring through that is drawn", () => {
    // The app's own ring, its offset changed.
    expect(deadRings("rounded-md focus-visible:outline-offset-[-2px]")).toEqual([])
    // A width with no outline-none: the style falls back to the registered `solid`.
    expect(deadRings("focus-visible:outline-2 focus-visible:outline-tint")).toEqual([])
    // outline-none kept, the same variant giving the style back.
    expect(deadRings("outline-none focus-visible:outline-2 focus-visible:outline-solid")).toEqual(
      []
    )
    // No ring meant: a field's focus is its border, a popup has none.
    expect(deadRings("outline-none focus:border-tint")).toEqual([])
    expect(deadRings("outline-hidden focus-visible:outline-none")).toEqual([])
  })

  it("draws every ring written in src", () => {
    const findings = filesUnder(join(root, "src")).flatMap(findingsIn)
    expect(findings.map(({ file, line, dead }) => `${file}:${line} ${dead.join(" ")}`)).toEqual([])
  })
})
