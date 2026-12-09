import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  MOST_NODES,
  MOST_TREE_DEPTH,
  linkTarget,
  plainText,
} from "@/features/commits/message-markdown"
import { parseMessage } from "@/features/commits/message-parse"
import { MOST_DEPTH, MOST_LINKS, MessageMarkdown } from "@/features/commits/MessageMarkdown"

// A commit message is anyone's words: what the page makes of one is checked here, as markup
// (the clicks, and the worker the page reads it in, run in the `commits` self-test). How long a
// text takes to read is no promise of the reader's: the page stops it after a time limit
// (message-reader.test.ts).

const html = (text: string) =>
  renderToStaticMarkup(<MessageMarkdown text={text} tree={parseMessage(text)} />)
/** The words a person sees: the markup without its tags. */
const words = (markup: string) => markup.replaceAll(/<[^>]*>/g, "")
/** Every element's name in the markup. */
const elements = (markup: string) =>
  [...markup.matchAll(/<([a-z][a-z0-9]*)[\s>/]/g)].map((match) => match[1])
/** Every link the markup makes: what a click copies. */
const links = (markup: string) =>
  [...markup.matchAll(/data-message-link="([^"]*)"/g)].map((match) =>
    (match[1] ?? "").replaceAll("&amp;", "&")
  )

describe("a commit message's Markdown", () => {
  it("joins a paragraph's lines into one and keeps paragraphs apart", () => {
    const markup = html("The first line\nwraps at seventy-two.\n\nA second paragraph.")
    expect(elements(markup).filter((name) => name === "p")).toHaveLength(2)
    expect(markup).not.toContain("<br")
    expect(words(markup)).toContain("The first line\nwraps at seventy-two.")
    // A hard break stays one.
    expect(html("one  \ntwo")).toContain("<br/>")
  })

  it("draws lists, code, emphasis, quotes, rules, tables and task lists", () => {
    const markup = html(
      [
        "# Title",
        "",
        "## Smaller",
        "",
        "- one with `code`",
        "- two, **strong** and *emphasis* and ~~gone~~",
        "  1. nested",
        "",
        "> quoted",
        "",
        "---",
        "",
        "```ts",
        "const x = 1",
        "```",
        "",
        "| a | b |",
        "|:--|--:|",
        "| 1 | 2 |",
        "",
        "- [x] done",
        "- [ ] open",
        "",
        "A note.[^1]",
        "",
        "[^1]: The footnote.",
      ].join("\n")
    )
    const names = new Set(elements(markup))
    const wanted = ["h3", "h4", "ul", "ol", "li", "code", "strong", "em", "del", "blockquote"]
    wanted.push("hr", "pre", "table", "thead", "th", "td", "sup")
    expect(wanted.filter((name) => !names.has(name))).toEqual([])
    // Headings are no bigger than the page's own title (text-sm, 13px).
    expect(markup).not.toMatch(/text-(lg|xl|2xl|base)/)
    // No highlighting: the code is its words only.
    expect(markup).toContain("<pre")
    expect(markup).toMatch(/<code>const x = 1\n?<\/code>/)
    expect(markup).toContain('data-message-task="done"')
    expect(markup).toContain('data-message-task="open"')
    expect(markup).toContain("text-align:right")
    expect(words(markup)).toContain("The footnote.")
  })

  it("shows HTML as the words it is made of and runs none of it", () => {
    const markup = html(
      [
        "<script>alert(1)</script>",
        "",
        'Inline <b onclick="alert(1)">bold</b> and <img src=x onerror=alert(1)>.',
        "",
        "<div>",
        "<iframe src='https://example.com'></iframe>",
        "</div>",
      ].join("\n")
    )
    const names = new Set(elements(markup).slice(1))
    expect(["script", "b", "img", "iframe", "div"].filter((name) => names.has(name))).toEqual([])
    // No handler in any tag (the words "onclick=" are in the text, escaped).
    expect(markup).not.toMatch(/<[^>]*\son\w+=/i)
    expect(words(markup)).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
    expect(words(markup)).toContain("&lt;b onclick=&quot;alert(1)&quot;&gt;bold&lt;/b&gt;")
  })

  it("makes links only of http, https and mailto, and a click copies them", () => {
    const markup = html(
      [
        "[site](https://example.com/a?b=1&c=2) and <http://example.com/plain>",
        "and https://example.com/bare and www.example.com and someone@example.com",
        "and [mail](mailto:team@example.com?subject=hi).",
      ].join("\n")
    )
    expect(links(markup)).toEqual([
      "https://example.com/a?b=1&c=2",
      "http://example.com/plain",
      "https://example.com/bare",
      "http://www.example.com",
      "someone@example.com",
      "team@example.com",
    ])
    // A button, never an anchor: nothing navigates the window.
    expect(elements(markup)).not.toContain("a")
    expect(markup).not.toContain("href")
  })

  it("shows any other link as its words", () => {
    const markup = html(
      [
        "[one](javascript:alert(1)) [two](JaVaScRiPt:alert(1)) [three](  javascript:alert(1))",
        "[four](data:text/html,<script>alert(1)</script>) [five](vbscript:x) [six](file:///etc/passwd)",
        "[seven](/relative/path) [eight](#anchor) <javascript:alert(1)>",
        "[nine][evil]",
        "",
        "[evil]: javascript:alert(1)",
      ].join("\n")
    )
    expect(links(markup)).toEqual([])
    expect(markup).not.toContain("href")
    for (const word of ["one", "two", "four", "five", "six", "seven", "eight", "nine"])
      expect(words(markup)).toContain(word)
  })

  it("resolves a reference link through the same check", () => {
    expect(links(html("[docs][d]\n\n[d]: https://example.com/docs"))).toEqual([
      "https://example.com/docs",
    ])
  })

  it("never loads an image: its description, or its address, in words", () => {
    const markup = html(
      [
        "![a chart](https://example.com/chart.png)",
        "",
        "![](https://example.com/nameless.png)",
        "",
        "![by reference][pic]",
        "",
        "[pic]: https://example.com/ref.png",
      ].join("\n")
    )
    expect(elements(markup)).not.toContain("img")
    expect(markup).not.toContain("src=")
    expect(words(markup)).toContain("Image: a chart")
    expect(words(markup)).toContain("Image: https://example.com/nameless.png")
    expect(words(markup)).toContain("Image: by reference")
  })

  it("decodes character references without the page's HTML parser", () => {
    expect(words(html("&amp; &copy; &#x41; &nosuch;"))).toBe("&amp; © A &amp;nosuch;")
  })

  it("draws containers nested past a depth as their words", () => {
    for (const deep of [
      `${"- ".repeat(400)}bottom`,
      `${"> ".repeat(1000)}bottom`,
      `${"*a **a ".repeat(150)}bottom${" a** a*".repeat(150)}`,
      `${Array.from({ length: 300 }, (_, at) => `${"  ".repeat(at)}- level ${at}\n`).join("")}bottom`,
    ]) {
      const markup = html(deep)
      expect(markup).toContain('data-message-markdown="read"')
      expect(words(markup)).toContain("bottom")
      const nesting = Math.max(
        ...markup.split(/(?=<)/).reduce<Array<number>>((depths, tag) => {
          const last = depths.at(-1) ?? 0
          if (/^<\/(ul|ol|li|blockquote|em|strong)/.test(tag)) depths.push(last - 1)
          else if (/^<(ul|ol|li|blockquote|em|strong)[\s>]/.test(tag)) depths.push(last + 1)
          else depths.push(last)
          return depths
        }, [])
      )
      expect(nesting).toBeLessThanOrEqual(2 * MOST_DEPTH + 4)
    }
  })

  it("draws a long message, and one long line", () => {
    expect(words(html(`${"word ".repeat(13_000)}end`))).toContain("end")
    const mixed = Array.from(
      { length: 400 },
      (_, n) => `- item ${n} with \`code\` and **strong** and https://example.com/${n}\n`
    ).join("")
    expect(mixed.length).toBeGreaterThan(20_000)
    const markup = html(mixed)
    expect(elements(markup).filter((name) => name === "li")).toHaveLength(400)
    expect(links(markup)).toHaveLength(MOST_LINKS)
  })

  it("draws the first links of a message as links and the rest as their words", () => {
    const text = Array.from({ length: 300 }, (_, n) => `https://example.com/${n}`).join(" ")
    const markup = html(text)
    expect(links(markup)).toHaveLength(MOST_LINKS)
    expect(links(markup).at(-1)).toBe(`https://example.com/${MOST_LINKS - 1}`)
    expect(words(markup)).toContain("https://example.com/299")
  })

  it("leaves a message too big to draw as plain text", () => {
    expect(parseMessage("- a\n".repeat(MOST_NODES / 2))).toBeNull()
    expect(parseMessage("- a\n".repeat(1000))).not.toBeNull()
  })

  it("is shown as plain text when it could not be read, and as skeleton while it is", () => {
    const plain = renderToStaticMarkup(
      <MessageMarkdown text={"<b>*as*</b>\nwritten"} tree={null} />
    )
    expect(plain).toContain('data-message-markdown="plain"')
    expect(words(plain)).toBe("&lt;b&gt;*as*&lt;/b&gt;\nwritten")
    const reading = renderToStaticMarkup(<MessageMarkdown text="anything" tree={undefined} />)
    expect(reading).toContain('data-message-markdown="reading"')
    expect(words(reading)).toBe("")
    // Quotes nested thousands deep may run a recursive step of the reader out of stack (as
    // far as the engine's stack goes): never a throw, plain text then.
    const text = `${"> ".repeat(8192)}bottom`
    const deep = parseMessage(text)
    expect(words(renderToStaticMarkup(<MessageMarkdown text={text} tree={deep} />))).toContain(
      "bottom"
    )
  })

  it("hands over a tree without positions, and none deeper than the drawing goes", () => {
    const tree = parseMessage(`${"> ".repeat(1000)}bottom`)
    expect(tree).not.toBeNull()
    expect(JSON.stringify(tree)).not.toContain('"position"')
    let depth = 0
    for (let node: unknown = tree; ; depth += 1) {
      if (typeof node !== "object" || node === null || !("children" in node)) break
      if (!Array.isArray(node.children)) break
      node = node.children[0]
    }
    expect(depth).toBe(MOST_TREE_DEPTH + 1)
    expect(MOST_TREE_DEPTH).toBeGreaterThan(2 * (MOST_DEPTH + 2) + 4)
    expect(plainText({ type: "root", children: [] })).toBe("")
  })
})

describe("a link's target", () => {
  it("is http, https or mailto, and a mail link copies its address", () => {
    expect(linkTarget("https://example.com")).toEqual({ kind: "web", copy: "https://example.com" })
    expect(linkTarget("http://example.com/x")).toEqual({
      kind: "web",
      copy: "http://example.com/x",
    })
    expect(linkTarget("mailto:a%40b@example.com")).toEqual({
      kind: "mail",
      copy: "a@b@example.com",
    })
    expect(linkTarget("mailto:%zz@example.com")?.copy).toBe("%zz@example.com")
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,x",
      "ftp://example.com",
      "file:///etc/passwd",
      "/relative",
      "mailto:",
      "",
    ])
      expect({ url, target: linkTarget(url) }).toEqual({ url, target: null })
  })
})
