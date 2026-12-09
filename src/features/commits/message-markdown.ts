/**
 * A commit message's body read as Markdown (CommonMark with GitHub's additions: tables, task
 * lists, strikethrough, bare addresses as links, footnotes) is a syntax tree that
 * `MessageMarkdown.tsx` draws with React elements of its own: nothing becomes HTML from the
 * text. A message is anyone's words, so what the tree may hold is drawn as words when in doubt:
 * HTML is shown as text, an image as its description or address (nothing is fetched), a link
 * only when it is http, https or mailto, and then a click copies it rather than opening it.
 *
 * The reading itself (`message-parse.ts`) runs in a worker with a time limit
 * (`message-reader.ts`): micromark takes time that grows with the square of some texts' length
 * (seconds for 32 KiB of unmatched `*a_`), and a message is anyone's 64 KiB. This module is
 * what the page needs of a tree, and what the worker uses to make it small.
 */
import type { Definition, Nodes, Root } from "mdast"

/** Where a link goes, when it may be one: what a click copies. */
export type LinkTarget = { kind: "web" | "mail"; copy: string }

/**
 * `url` as a link, or null when it is not http, https or mailto (a `javascript:` URL, a
 * relative path, anything else is shown as the words it carries). A mail link copies the
 * address alone.
 */
export function linkTarget(url: string): LinkTarget | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return { kind: "web", copy: url }
  if (parsed.protocol !== "mailto:") return null
  let address = parsed.pathname
  try {
    address = decodeURIComponent(address)
  } catch {
    // An address with a stray "%" is copied as written.
  }
  return address.trim() === "" ? null : { kind: "mail", copy: address }
}

/**
 * Every node under `root`, itself first, in the order they are written. A walk with a stack of
 * its own, not a call per level: lists or quotes nested thousands deep (`- - - - …`) would
 * otherwise run out of the engine's.
 */
function* walk(root: Nodes): Generator<Nodes> {
  const stack: Array<Nodes> = [root]
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    yield node
    if ("children" in node)
      for (let at = node.children.length - 1; at >= 0; at -= 1) {
        const child = node.children[at]
        if (child !== undefined) stack.push(child)
      }
  }
}

/** The definitions a reference link or image (`[text][label]`) may name, by their label. */
export function definitionsOf(root: Root): Map<string, Definition> {
  const found = new Map<string, Definition>()
  for (const node of walk(root))
    // The first definition of a label counts, as in CommonMark.
    if (node.type === "definition" && !found.has(node.identifier)) found.set(node.identifier, node)
  return found
}

/** Blocks whose words start a line of their own in `plainText`. */
const LINES = new Set(["paragraph", "heading", "code", "html", "thematicBreak", "tableRow"])

/** The words of `node` and everything in it, without its marks; a block's on a line of its own. */
export function plainText(node: Nodes): string {
  const words: Array<string> = []
  for (const each of walk(node)) {
    if (LINES.has(each.type) && words.length > 0) words.push("\n")
    if (each.type === "image" || each.type === "imageReference") words.push(each.alt ?? "")
    else if (each.type === "break") words.push("\n")
    else if (each.type !== "definition" && "value" in each && typeof each.value === "string")
      words.push(each.value)
  }
  return words.join("")
}

/**
 * How deep a tree the worker hands over: below this, each node holds its words as one text
 * node. Deeper than the drawing ever goes (it shows containers past `MOST_DEPTH`, 16, as their
 * words, and each level of those is at most two levels of the tree: a list and its item), and
 * shallow enough that copying the tree from the worker cannot run out of stack.
 */
export const MOST_TREE_DEPTH = 64

/**
 * How many nodes a tree may have to be drawn: past this, the message is shown as plain text.
 * Each becomes an element or more on the page's own thread; 64 KiB of one-word list items would
 * be 48,000 of them. A long changelog of a thousand items is about 4,000.
 */
export const MOST_NODES = 20_000

/**
 * `root` made ready to leave the worker, in place: no source positions (half its size), and
 * nothing deeper than `MOST_TREE_DEPTH`. Null when it has more than `MOST_NODES` nodes.
 */
export function settleTree(root: Root): Root | null {
  const stack: Array<[Nodes, number]> = [[root, 0]]
  let count = 0
  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    const [node, depth] = entry
    count += 1
    if (count > MOST_NODES) return null
    delete node.position
    if (!("children" in node)) continue
    if (depth >= MOST_TREE_DEPTH) {
      // A text node where blocks or items belong: never drawn as such (see above), only read
      // by `plainText` when an ancestor is shown as its words.
      Object.assign(node, { children: [{ type: "text", value: plainText(node) }] })
      continue
    }
    for (const child of node.children) stack.push([child, depth + 1])
  }
  return root
}
