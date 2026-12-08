import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

import { parseSync } from "oxc-parser"
import { describe, expect, it } from "vitest"

// No English written into the page: every word a person reads comes from src/i18n/en.ts, so
// the Chinese interface has no English left in it. Reads the source of the parts already
// translated and finds English in JSX text, in the attributes people read (aria-label, title,
// label…), in strings shown as JSX children, in what the status pill is given, and in the
// label/description fields of module-level tables.

const root = resolve(import.meta.dirname, "..")

/** The parts held to this. The rest is translated later (docs/i18n.md, "还没翻译的地方"). */
const CHECKED = [
  "src/components",
  "src/routes",
  "src/features/appearance",
  "src/features/commits",
  "src/features/diff",
  "src/features/live",
  "src/features/operations",
  "src/features/paths",
  "src/features/repos",
  "src/features/scroll",
  "src/features/sessions",
  "src/features/settings",
  "src/features/tasks",
]

/** Within those, not yet, or not words for people. */
const SKIPPED: ReadonlyArray<{ path: string; why: string }> = [
  { path: "src/routes/diff.tsx", why: "a developer's page for one diff, not in the app's menus" },
  { path: "src/routes/bench.diff.tsx", why: "the diff benchmark's page" },
  { path: "src/components/icons.tsx", why: "icon paths only" },
]

/** Single findings that are meant, each with why. */
const ALLOWED: ReadonlyArray<{ file: string; text: string; why: string }> = [
  {
    file: "src/components/status-pill.tsx",
    text: "Copied",
    why: "copyAndAnnounce builds English sentences for the pages not translated yet",
  },
  {
    file: "src/components/status-pill.tsx",
    text: "Could not copy",
    why: "copyAndAnnounce builds English sentences for the pages not translated yet",
  },
]

/** Words that are names in every language (docs/i18n.md, "不翻的词"), and a language's own name. */
const NAMES = [
  "GitHub CLI",
  "GitHub",
  "Claude Code Desktop",
  "Claude Code",
  "Claude Desktop",
  "Claude",
  "ChatGPT",
  "Codex",
  "Warp",
  "iTerm2",
  "Ghostty",
  "Finder",
  "gitool",
  "PATH",
  "HEAD",
  "git",
  "gh",
  "English",
]

/** Attributes whose value is read by people (or screen readers) on any element. */
const TEXT_ATTRIBUTES = new Set(["aria-label", "title", "placeholder", "alt", "label"])
/** And on this app's own components, where these props are shown. */
const COMPONENT_TEXT_PROPS = new Set(["name", "description", "message", "what", "hint"])
/** Fields of module-level tables that hold what a page shows. */
const TABLE_FIELDS = new Set(["label", "name", "title", "description", "why", "text", "hint"])
/** What puts a sentence in the status pill. */
const ANNOUNCERS = new Set(["announce", "copyAndAnnounce", "copyAndSay"])

type Finding = { file: string; line: number; text: string; where: string }

function filesUnder(path: string): Array<string> {
  if (statSync(path).isDirectory())
    return readdirSync(path).flatMap((entry) => filesUnder(join(path, entry)))
  return /\.(ts|tsx)$/.test(path) && !/\.test\.tsx?$/.test(path) ? [path] : []
}

/** Whether a text still has English once the names and paths (`/opt/homebrew/bin/git`) are out. */
function hasEnglish(text: string): boolean {
  let rest = text.replaceAll(/(^|\s)[~/]\S*/g, " ")
  for (const name of NAMES) rest = rest.replaceAll(new RegExp(`\\b${name}\\b`, "g"), " ")
  return /[A-Za-z]{2,}/.test(rest)
}

type Node = { type: string; start: number; end: number; [key: string]: unknown }

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string" &&
  "start" in value &&
  typeof value.start === "number"

const nodes = (value: unknown): Array<Node> => (Array.isArray(value) ? value.filter(isNode) : [])

/** A template literal's text, its expressions as gaps. */
const templateText = (node: Node) =>
  nodes(node["quasis"])
    .map((quasi) => {
      const value = quasi["value"]
      return typeof value === "object" && value !== null && "cooked" in value
        ? String(value.cooked)
        : ""
    })
    .join(" ")

/** The string literals an expression can come to: both sides of `?:`, the right of `&&`. */
function strings(node: unknown): Array<string> {
  if (!isNode(node)) return []
  switch (node.type) {
    case "Literal":
      return typeof node["value"] === "string" ? [node["value"]] : []
    case "TemplateLiteral":
      return [templateText(node)]
    case "ConditionalExpression":
      return [...strings(node["consequent"]), ...strings(node["alternate"])]
    case "LogicalExpression":
      return [...strings(node["left"]), ...strings(node["right"])]
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return strings(node["expression"])
    default:
      return []
  }
}

const nameOf = (node: unknown): string => {
  if (!isNode(node)) return ""
  if (node.type === "JSXIdentifier" || node.type === "Identifier") return String(node["name"])
  if (node.type === "JSXNamespacedName")
    return `${nameOf(node["namespace"])}:${nameOf(node["name"])}`
  if (node.type === "JSXMemberExpression") return nameOf(node["property"])
  if (node.type === "Literal") return String(node["value"])
  return ""
}

function findingsIn(file: string): Array<Finding> {
  const source = readFileSync(file, "utf8")
  const path = relative(root, file)
  const { program, errors } = parseSync(path, source)
  if (errors.length > 0) throw new Error(`${path} does not parse`)
  const lineOf = (offset: number) => source.slice(0, offset).split("\n").length
  const found: Array<Finding> = []
  const report = (node: Node, texts: Array<string>, where: string) => {
    for (const text of texts)
      if (hasEnglish(text))
        found.push({ file: path, line: lineOf(node.start), text: text.trim(), where })
  }
  const visit = (node: unknown, parent: Node | undefined, element: string) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, parent, element)
      return
    }
    if (!isNode(node)) return
    let inside = element
    switch (node.type) {
      case "JSXElement":
        inside = nameOf(isNode(node["openingElement"]) ? node["openingElement"]["name"] : undefined)
        break
      case "JSXText":
        // As written: `&lt;` is a character, not the letters l and t.
        report(node, [String(node["value"]).replaceAll(/&[a-z]+;|&#\w+;/g, " ")], "JSX text")
        break
      case "JSXExpressionContainer":
        if (parent?.type === "JSXElement" || parent?.type === "JSXFragment")
          report(node, strings(node["expression"]), "JSX child")
        break
      case "JSXAttribute": {
        const name = nameOf(node["name"])
        const component = /^[A-Z]/.test(element)
        if (TEXT_ATTRIBUTES.has(name) || (component && COMPONENT_TEXT_PROPS.has(name))) {
          const value = node["value"]
          const texts = isNode(value)
            ? value.type === "JSXExpressionContainer"
              ? strings(value["expression"])
              : strings(value)
            : []
          report(node, texts, `${name}=`)
        }
        break
      }
      case "CallExpression":
        if (ANNOUNCERS.has(nameOf(node["callee"])))
          for (const argument of nodes(node["arguments"]))
            report(argument, strings(argument), `${nameOf(node["callee"])}()`)
        break
      case "Property":
        if (TABLE_FIELDS.has(nameOf(node["key"])))
          report(node, strings(node["value"]), `${nameOf(node["key"])}:`)
        break
      case "ImportDeclaration":
        if (
          path.endsWith(".tsx") &&
          nameOf(node["source"]) === "@/i18n" &&
          nodes(node["specifiers"]).some((s) => nameOf(s["imported"]) === "t")
        )
          found.push({
            file: path,
            line: lineOf(node.start),
            text: 'import { t } from "@/i18n"',
            where: "a component must translate through useTranslation(), to follow a switch",
          })
        break
      default:
        break
    }
    for (const [key, value] of Object.entries(node))
      if (key !== "type" && key !== "start" && key !== "end") visit(value, node, inside)
  }
  visit(program, undefined, "")
  return found
}

const isAllowed = (f: Finding) =>
  ALLOWED.some((entry) => entry.file === f.file && f.text.startsWith(entry.text))

describe("the translated parts of the page", () => {
  const skipped = new Set(SKIPPED.map((entry) => entry.path))
  const files = CHECKED.flatMap((dir) => filesUnder(resolve(root, dir))).filter(
    (file) => !skipped.has(relative(root, file))
  )

  it("are there to check", () => {
    expect(files.length).toBeGreaterThan(0)
    for (const entry of SKIPPED) expect(statSync(resolve(root, entry.path)).isFile()).toBe(true)
  })

  it("have no English written into them", () => {
    const findings = files.flatMap(findingsIn).filter((f) => !isAllowed(f))
    expect(findings.map((f) => `${f.file}:${f.line} ${f.where} ${JSON.stringify(f.text)}`)).toEqual(
      []
    )
  })

  it("allow only what is still there", () => {
    const all = files.flatMap(findingsIn)
    const unused = ALLOWED.filter(
      (entry) => !all.some((f) => entry.file === f.file && f.text.startsWith(entry.text))
    )
    expect(unused).toEqual([])
  })
})
