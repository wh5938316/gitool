import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"

import { copyText, replaceClipboard } from "@/features/paths/clipboard"
import { PathLabel, PathTooltip, TextWithPaths } from "@/features/paths/PathLabel"

// What hovering and clicking do runs in a real window: the branches and tools self-tests.
// Here: what is on the page before anyone touches it.

/** The text a person sees: the markup without its tags (attributes included). */
const textOf = (html: string) => html.replaceAll(/<[^>]*>/g, "")

describe("PathLabel", () => {
  it("shows the last folder and gives screen readers the whole path", () => {
    const html = renderToStaticMarkup(<PathLabel path="/work/projects/gitool" />)
    expect(textOf(html)).toBe("gitool")
    expect(html).toContain('aria-label="Copy /work/projects/gitool"')
    expect(html).toContain('data-path-label="/work/projects/gitool"')
    expect(html).toContain("<button")
  })

  it("keeps a program's folders, or shows the label it is given", () => {
    expect(
      textOf(renderToStaticMarkup(<PathLabel path="/opt/homebrew/bin/git" form="tail" />))
    ).toBe("…/homebrew/bin/git")
    expect(
      textOf(renderToStaticMarkup(<PathLabel path="/work/gitool" label="main checkout" />))
    ).toBe("main checkout")
  })

  it("puts nothing on the page before it is hovered: the whole path waits in the tooltip", () => {
    const html = renderToStaticMarkup(<PathLabel path="/a/very/long/path/to/a/repository" />)
    expect(html).not.toContain("data-path-full")
    expect(textOf(html)).not.toContain("/a/very")
  })
})

describe("PathTooltip", () => {
  it("leaves the element's own text and click alone", () => {
    const html = renderToStaticMarkup(
      <PathTooltip path="/work/projects/gitool" render={<a href="#repo" aria-label="gitool" />}>
        gitool
      </PathTooltip>
    )
    expect(html).toContain('href="#repo"')
    expect(html).toContain('data-path-tooltip="/work/projects/gitool"')
    expect(textOf(html)).toBe("gitool")
  })
})

describe("TextWithPaths", () => {
  it("shortens the paths it knows inside a message", () => {
    const html = renderToStaticMarkup(
      <TextWithPaths
        text="/work/projects/notes is not inside a git repository"
        paths={["/work/projects/notes"]}
      />
    )
    expect(textOf(html)).toBe("notes is not inside a git repository")
    expect(html).toContain('data-path-label="/work/projects/notes"')
  })
})

describe("copyText", () => {
  afterEach(() => {
    replaceClipboard(undefined)
  })

  it("goes to the replacement when there is one, never to the real clipboard", async () => {
    const copied: Array<string> = []
    replaceClipboard(async (text) => {
      copied.push(text)
    })
    await copyText("/work/projects/gitool")
    expect(copied).toEqual(["/work/projects/gitool"])
  })
})
