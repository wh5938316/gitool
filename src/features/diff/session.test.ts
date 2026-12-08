import type { CodeViewDiffItem } from "@pierre/diffs"
import type { CodeViewHandle } from "@pierre/diffs/react"
import { afterEach, describe, expect, it } from "vitest"

import { isPlaceholder } from "@/features/diff/placeholder"
import { DiffSession } from "@/features/diff/session"
import type { DiffLoader } from "@/features/diff/source"
import { prepareFile } from "@/features/staging/stand-in"
import { i18n } from "@/i18n"

const PATCH = [
  "diff --git a/logo.png b/logo.png",
  "index 1111111..2222222 100644",
  "Binary files a/logo.png and b/logo.png differ",
  "diff --git a/a.txt b/a.txt",
  "index 1111111..2222222 100644",
  "--- a/a.txt",
  "+++ b/a.txt",
  "@@ -1 +1 @@",
  "-one",
  "+two",
  "",
].join("\n")

/** A loader with one patch, counting how often it is read. */
function loader() {
  const reads = { list: 0, stream: 0, file: 0 }
  const bytes = new TextEncoder().encode(PATCH).buffer
  const load: DiffLoader = {
    listFiles: () => {
      reads.list += 1
      return Promise.resolve([])
    },
    streamPatch: (onBatch) => {
      reads.stream += 1
      onBatch(bytes)
      return Promise.resolve({
        files: 2,
        truncatedFiles: 0,
        truncated: [],
        bytes: bytes.byteLength,
        batches: 1,
        gitMs: 0,
        complete: true,
        fingerprint: "f",
      })
    },
    filePatch: () => {
      reads.file += 1
      return Promise.reject(new Error("not asked"))
    },
    fingerprint: () => Promise.resolve("f"),
  }
  return { load, reads }
}

/** The viewer's handle, as far as the session uses it: the items it was given and updated with. */
function viewer() {
  const added: Array<CodeViewDiffItem> = []
  const updated: Array<CodeViewDiffItem> = []
  const handle = {
    addItems: (items: Array<CodeViewDiffItem>) => {
      added.push(...items)
    },
    updateItem: (item: CodeViewDiffItem) => {
      updated.push(item)
    },
    getInstance: () => undefined,
    scrollTo: () => {},
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in with the methods the session calls
  return { handle: handle as unknown as CodeViewHandle<undefined, undefined>, added, updated }
}

const firstLine = (item: CodeViewDiffItem | undefined) =>
  item?.type === "diff" ? item.fileDiff.additionLines[0]?.trimEnd() : undefined

afterEach(async () => {
  await i18n.changeLanguage("en")
})

describe("a diff session whose files are prepared", () => {
  it("makes a stand-in line again in another language, and nothing else", async () => {
    const { load, reads } = loader()
    const view = viewer()
    const session = new DiffSession(load, undefined, undefined, prepareFile)
    session.codeView.current = view.handle
    session.start()
    await session.handle.probe.loaded()
    const binary = view.added.find((item) => item.id === "diff:logo.png")
    expect(firstLine(binary)).toBe("Binary file")

    await i18n.changeLanguage("zh-Hans")
    // Only the stand-in, in the new language, as a new version of its item; nothing read again.
    expect(view.updated.map((item) => item.id)).toEqual(["diff:logo.png"])
    const again = view.updated[0]
    expect(firstLine(again)).toBe(i18n.getFixedT("zh-Hans")("staging.row.binary"))
    expect(again?.version).toBe((binary?.version ?? 0) + 1)
    expect(again?.type === "diff" && isPlaceholder(again.fileDiff)).toBe(true)
    // The session knows the new file object, for whoever draws on its rows.
    expect(again?.type === "diff" && session.itemIdOf(again.fileDiff)).toBe("diff:logo.png")
    expect(session.shownItem("diff:logo.png")?.fileDiff).toBe(
      again?.type === "diff" ? again.fileDiff : undefined
    )
    expect(reads).toEqual({ list: 1, stream: 1, file: 0 })

    // Gone with the view: a switch then changes nothing.
    session.dispose()
    await i18n.changeLanguage("en")
    expect(view.updated).toHaveLength(1)
  })
})
