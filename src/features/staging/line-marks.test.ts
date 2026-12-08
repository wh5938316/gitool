import { DiffHunksRenderer, type HunksRenderResult, type RowSpec } from "@pierre/diffs"
import { describe, expect, it } from "vitest"

import { parsePatch } from "@/features/diff/patch"
import {
  FIRST_ATTRIBUTE,
  PENDING_ATTRIBUTE,
  RUN_ATTRIBUTE,
  STAGE_ATTRIBUTE,
  addMarksResolver,
  hookAvailable,
  installLineMarks,
} from "@/features/staging/line-marks"
import { changedLines } from "@/features/staging/lines"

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

const rowsOf = (result: HunksRenderResult | undefined) => result?.columns.unified ?? []
const changeRow = (spec: RowSpec) =>
  String(spec.content.properties["data-line-type"]).startsWith("change-")
const describeRow = (spec: RowSpec) => [
  spec.content.properties["data-line-type"],
  spec.content.properties["data-line"],
  spec.gutter.properties[STAGE_ATTRIBUTE],
  spec.gutter.properties[RUN_ATTRIBUTE],
  spec.gutter.properties[FIRST_ATTRIBUTE] === "" ? "first" : "",
  spec.gutter.properties[PENDING_ATTRIBUTE] === "" ? "pending" : "",
]

describe("the undocumented decoration hook of @pierre/diffs", () => {
  // The library is pinned to the version this hook was measured on; an upgrade that drops or
  // renames it fails here, before anyone sees a diff without ticks.
  it("is there in the installed version", () => {
    expect(hookAvailable()).toBe(true)
  })

  it("is found missing on a renderer without it", () => {
    class Without {
      get diffCache() {
        return undefined
      }
    }
    class Complete extends Without {
      getUnifiedLineDecoration() {
        return this
      }
      getSplitLineDecoration() {
        return this
      }
    }
    expect(hookAvailable(Without.prototype)).toBe(false)
    expect(hookAvailable(Object.prototype)).toBe(false)
    // Methods inherited from elsewhere do not count: the wrapper replaces the prototype's own.
    expect(hookAvailable(Complete.prototype)).toBe(false)
    const own: object = Object.defineProperties(new Without(), {
      diffCache: { get: () => undefined },
      getUnifiedLineDecoration: { value: () => undefined },
      getSplitLineDecoration: { value: () => undefined },
    })
    expect(hookAvailable(own)).toBe(true)
  })

  it("puts the ticks on the gutter of a file's changed rows, and nothing on another file", async () => {
    expect(installLineMarks()).toBe(true)
    // Installing twice wraps once.
    expect(installLineMarks()).toBe(true)
    const fileDiff = fileDiffOf(PATCH)
    const other = fileDiffOf(PATCH)
    const renderer = new DiffHunksRenderer({ diffStyle: "unified", theme: "pierre-light" })
    const otherRenderer = new DiffHunksRenderer({ diffStyle: "unified", theme: "pierre-light" })
    await renderer.asyncRender(fileDiff)
    await otherRenderer.asyncRender(other)
    const before = rowsOf(renderer.renderDiff(fileDiff))
    expect(before.filter(changeRow).map(describeRow)).toEqual([
      ["change-deletion", 4, undefined, undefined, "", ""],
      ["change-deletion", 5, undefined, undefined, "", ""],
      ["change-addition", 4, undefined, undefined, "", ""],
      ["change-addition", 6, undefined, undefined, "", ""],
    ])

    // Old line 4 and new line 4 staged, new line 6 on its way.
    const lines = changedLines(fileDiff)
    const index = (side: string, number: number) =>
      lines.find((line) => line.side === side && line.lineNumber === number)?.lineIndex ?? -1
    const stop = addMarksResolver((asked) =>
      asked === fileDiff
        ? {
            staged: {
              deletions: new Set([index("deletions", 4)]),
              additions: new Set([index("additions", 4)]),
            },
            pending: { deletions: new Set(), additions: new Set([index("additions", 6)]) },
            // The first run (old 4 and 5, new 4) partly staged, starting at old 4; the second
            // (new 6) not staged.
            runs: {
              deletions: new Map([
                [index("deletions", 4), { first: true, run: "some" as const }],
                [index("deletions", 5), { first: false, run: "some" as const }],
              ]),
              additions: new Map([
                [index("additions", 4), { first: false, run: "some" as const }],
                [index("additions", 6), { first: true, run: "none" as const }],
              ]),
            },
            whole: false,
          }
        : undefined
    )
    try {
      const marked = rowsOf(renderer.renderDiff(fileDiff))
      expect(marked.filter(changeRow).map(describeRow)).toEqual([
        ["change-deletion", 4, "staged", "some", "first", ""],
        ["change-deletion", 5, "unstaged", "some", "", ""],
        ["change-addition", 4, "staged", "some", "", ""],
        ["change-addition", 6, "unstaged", "none", "first", "pending"],
      ])
      // Unchanged lines and their cells are left exactly as they were; a marked row keeps its
      // text (the same children), so the reconciler only sets attributes.
      const kept = marked.map((spec, at) => {
        const was = before[at]
        return {
          content: spec.content === was?.content,
          gutter: changeRow(spec)
            ? spec.gutter.children === was?.gutter.children
            : spec.gutter === was?.gutter,
        }
      })
      expect(kept).toEqual(marked.map(() => ({ content: true, gutter: true })))
      expect(
        rowsOf(otherRenderer.renderDiff(other)).some(
          (spec) => spec.gutter.properties[STAGE_ATTRIBUTE] !== undefined
        )
      ).toBe(false)
    } finally {
      stop()
    }
    const after = rowsOf(renderer.renderDiff(fileDiff))
    expect(after.some((spec) => spec.gutter.properties[STAGE_ATTRIBUTE] !== undefined)).toBe(false)
  })

  it("marks a file only ticked whole as one run, the file's", async () => {
    expect(installLineMarks()).toBe(true)
    const fileDiff = fileDiffOf(PATCH)
    const renderer = new DiffHunksRenderer({ diffStyle: "unified", theme: "pierre-light" })
    await renderer.asyncRender(fileDiff)
    const lines = changedLines(fileDiff)
    const first = lines[0]
    const runs = { deletions: new Map(), additions: new Map() }
    for (const line of lines)
      runs[line.side].set(line.lineIndex, { first: line === first, run: "some" as const })
    const stop = addMarksResolver((asked) =>
      asked === fileDiff
        ? {
            staged: { deletions: new Set(), additions: new Set() },
            pending: { deletions: new Set(), additions: new Set() },
            runs,
            whole: true,
          }
        : undefined
    )
    try {
      expect(rowsOf(renderer.renderDiff(fileDiff)).filter(changeRow).map(describeRow)).toEqual([
        ["change-deletion", 4, "whole", "some", "first", ""],
        ["change-deletion", 5, "whole", "some", "", ""],
        ["change-addition", 4, "whole", "some", "", ""],
        ["change-addition", 6, "whole", "some", "", ""],
      ])
    } finally {
      stop()
    }
  })
})
