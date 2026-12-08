import { DiffHunksRenderer, type HunksRenderResult, type RowSpec } from "@pierre/diffs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { type LineMarker, MARK_ATTRIBUTE, installLineMarker } from "@/bench/line-marks"
import { parsePatch } from "@/features/diff/patch"
import { changedLines, everyOtherLine } from "@/features/staging/lines"

// The renderer the viewer uses, without a viewer or a window: what its layout hands the DOM
// reconciler shows what a toggle will change on screen.
const PATCH = `diff --git a/sample.ts b/sample.ts
index 1111111..2222222 100644
--- a/sample.ts
+++ b/sample.ts
@@ -3,6 +3,6 @@ function head() {
 const three = 3
-const four = 4
-const five = 5
+const four = "four"
 const six = 6
+const added = true
 const seven = 7
 const eight = 8
`

function fileDiffOf(patch: string) {
  const [file] = parsePatch(patch)
  if (file === undefined) throw new Error("the sample patch did not parse")
  return file.fileDiff
}

const isChangeRow = (spec: RowSpec) =>
  spec.content.properties["data-line-type"] === "change-addition" ||
  spec.content.properties["data-line-type"] === "change-deletion"

const rowsOf = (result: HunksRenderResult | undefined) => result?.columns.unified ?? []

describe("the row decoration hook", () => {
  let marker: LineMarker
  beforeAll(() => {
    marker = installLineMarker()
  })
  afterAll(() => {
    marker.uninstall()
  })

  it("marks the chosen lines, and only their attributes change", async () => {
    const fileDiff = fileDiffOf(PATCH)
    const renderer = new DiffHunksRenderer({ diffStyle: "unified", theme: "pierre-light" })
    // Loads the highlighter, so the renders below are synchronous and highlighted.
    await renderer.asyncRender(fileDiff)
    const plain = rowsOf(renderer.renderDiff(fileDiff))
    expect(plain.filter(isChangeRow)).toHaveLength(4)

    const picked = everyOtherLine(changedLines(fileDiff))
    marker.mark(fileDiff, picked)
    marker.on = true
    const marked = rowsOf(renderer.renderDiff(fileDiff))

    const markedKeys = marked
      .filter((spec) => spec.content.properties[MARK_ATTRIBUTE] === "")
      .map((spec) => [
        spec.content.properties["data-line-type"],
        spec.content.properties["data-line"],
      ])
    // Every other changed line in display order: "const four = 4" (old 4) and
    // `const four = "four"` (new 4); "const five = 5" and the added line stay unmarked.
    expect(markedKeys).toEqual([
      ["change-deletion", 4],
      ["change-addition", 4],
    ])
    const rows = marked.map((spec, index) => {
      const before = plain[index]
      const isMarked = spec.content.properties[MARK_ATTRIBUTE] === ""
      return {
        key: spec.key === before?.key,
        gutterMarkedAlike: (spec.gutter.properties[MARK_ATTRIBUTE] === "") === isMarked,
        // Marked: a new cell for the reconciler to patch, with the same children, so the row's
        // text and tokens are not written again. Unmarked: the very same cells, left alone.
        cells:
          before !== undefined &&
          (isMarked
            ? spec.content !== before.content &&
              spec.content.children === before.content.children &&
              spec.gutter.children === before.gutter.children
            : spec.content === before.content && spec.gutter === before.gutter),
      }
    })
    expect(rows).toEqual(rows.map(() => ({ key: true, gutterMarkedAlike: true, cells: true })))

    marker.on = false
    const cleared = rowsOf(renderer.renderDiff(fileDiff))
    expect(cleared.some((spec) => spec.content.properties[MARK_ATTRIBUTE] !== undefined)).toBe(
      false
    )
    expect(cleared.some((spec) => spec.gutter.properties[MARK_ATTRIBUTE] !== undefined)).toBe(false)
  })
})
