import { describe, expect, it } from "vitest"

import { parsePatch } from "@/features/diff/patch"
import {
  changeRuns,
  changedLines,
  everyOtherLine,
  locateLine,
  runAt,
  runLines,
  spansOf,
} from "@/features/staging/lines"

// Hand-written in the shape `git diff` prints: two hunks, a change block with more deletions
// than additions, an addition with no deletion beside it, and a lone deletion.
const MODIFIED = `diff --git a/sample.ts b/sample.ts
index 1111111..2222222 100644
--- a/sample.ts
+++ b/sample.ts
@@ -3,6 +3,6 @@ function head() {
 keep three
-old four
-old five
+new four
 keep six
+added six
 keep seven
 keep eight
@@ -20,4 +20,3 @@
 keep twenty
-old twenty-one
 keep twenty-two
 keep twenty-three
`

const ADDED = `diff --git a/fresh.ts b/fresh.ts
new file mode 100644
index 0000000..3e75765
--- /dev/null
+++ b/fresh.ts
@@ -0,0 +1,2 @@
+one
+two
`

function fileDiffOf(patch: string) {
  const [file] = parsePatch(patch)
  if (file === undefined) throw new Error("the sample patch did not parse")
  return file.fileDiff
}

describe("locateLine", () => {
  const fileDiff = fileDiffOf(MODIFIED)

  it("finds an addition by its new line number", () => {
    const at = locateLine(fileDiff, "additions", 4)
    expect(at).toMatchObject({ hunkIndex: 0, kind: "addition", newLine: 4, hunkLineIndex: 3 })
    expect(at?.oldLine).toBeUndefined()
    expect(fileDiff.additionLines[at?.additionLineIndex ?? -1]?.trimEnd()).toBe("new four")
  })

  it("finds a deletion by its old line number", () => {
    const at = locateLine(fileDiff, "deletions", 5)
    expect(at).toMatchObject({ hunkIndex: 0, kind: "deletion", oldLine: 5, hunkLineIndex: 2 })
    expect(at?.newLine).toBeUndefined()
    expect(fileDiff.deletionLines[at?.deletionLineIndex ?? -1]?.trimEnd()).toBe("old five")
  })

  it("gives a context line both numbers", () => {
    // "keep six": old line 6, new line 5 once two lines went and one came.
    expect(locateLine(fileDiff, "additions", 5)).toMatchObject({
      kind: "context",
      oldLine: 6,
      newLine: 5,
      hunkLineIndex: 4,
    })
    expect(locateLine(fileDiff, "deletions", 6)).toMatchObject({ kind: "context", newLine: 5 })
    expect(locateLine(fileDiff, "additions", 6)).toMatchObject({
      kind: "addition",
      hunkLineIndex: 5,
    })
  })

  it("finds lines of a later hunk", () => {
    expect(locateLine(fileDiff, "deletions", 21)).toMatchObject({
      hunkIndex: 1,
      kind: "deletion",
      hunkLineIndex: 1,
    })
    const context = locateLine(fileDiff, "additions", 21)
    expect(context).toMatchObject({ hunkIndex: 1, kind: "context", oldLine: 22 })
    expect(fileDiff.additionLines[context?.additionLineIndex ?? -1]?.trimEnd()).toBe(
      "keep twenty-two"
    )
  })

  it("says nothing for a line no hunk shows", () => {
    expect(locateLine(fileDiff, "additions", 12)).toBeUndefined()
    expect(locateLine(fileDiff, "deletions", 2)).toBeUndefined()
    expect(locateLine(fileDiff, "additions", 99)).toBeUndefined()
  })

  it("numbers an added file from 1 and has no old side", () => {
    const added = fileDiffOf(ADDED)
    expect(locateLine(added, "additions", 1)).toMatchObject({ kind: "addition", newLine: 1 })
    expect(locateLine(added, "additions", 2)).toMatchObject({ hunkLineIndex: 1 })
    expect(locateLine(added, "deletions", 1)).toBeUndefined()
  })
})

describe("changedLines", () => {
  const fileDiff = fileDiffOf(MODIFIED)
  const lines = changedLines(fileDiff)

  it("lists every changed line in the order a unified diff shows it", () => {
    expect(lines.map((line) => [line.side, line.lineNumber, line.hunkIndex])).toEqual([
      ["deletions", 4, 0],
      ["deletions", 5, 0],
      ["additions", 4, 0],
      ["additions", 6, 0],
      ["deletions", 21, 1],
    ])
  })

  it("agrees with locateLine on every line", () => {
    for (const line of lines) {
      const at = locateLine(fileDiff, line.side, line.lineNumber)
      expect(at?.hunkIndex).toBe(line.hunkIndex)
      expect(at?.kind).toBe(line.side === "deletions" ? "deletion" : "addition")
      const index = line.side === "deletions" ? at?.deletionLineIndex : at?.additionLineIndex
      expect(index).toBe(line.lineIndex)
    }
  })

  it("picks every other line, never two neighbours", () => {
    expect(everyOtherLine(lines).map((line) => [line.side, line.lineNumber])).toEqual([
      ["deletions", 4],
      ["additions", 4],
      ["deletions", 21],
    ])
  })
})

describe("changeRuns", () => {
  it("cuts each hunk into runs at its unchanged lines", () => {
    const runs = changeRuns(fileDiffOf(MODIFIED))
    expect(
      runs.map((run) => [
        run.hunkIndex,
        run.deletions.map((line) => line.lineNumber),
        run.additions.map((line) => line.lineNumber),
      ])
    ).toEqual([
      [0, [4, 5], [4]],
      [0, [], [6]],
      [1, [21], []],
    ])
  })

  it("keeps each line's index into its side's lines", () => {
    const fileDiff = fileDiffOf(MODIFIED)
    const [first] = changeRuns(fileDiff)
    expect(fileDiff.deletionLines[first?.deletions[1]?.lineIndex ?? -1]?.trimEnd()).toBe("old five")
    expect(fileDiff.additionLines[first?.additions[0]?.lineIndex ?? -1]?.trimEnd()).toBe("new four")
  })

  it("finds the run of a changed line, not of an unchanged one", () => {
    const runs = changeRuns(fileDiffOf(MODIFIED))
    expect(runAt(runs, "additions", 6)?.offset).toBe(0)
    expect(runAt(runs, "deletions", 5)?.offset).toBe(1)
    expect(runAt(runs, "additions", 5)).toBeUndefined()
    expect(runLines(runs[0] ?? { hunkIndex: 0, deletions: [], additions: [] })).toEqual([
      { side: "deletions", lineNumber: 4 },
      { side: "deletions", lineNumber: 5 },
      { side: "additions", lineNumber: 4 },
    ])
  })
})

describe("spansOf", () => {
  it("merges numbers next to each other, per side", () => {
    expect(
      spansOf([
        { side: "additions", lineNumber: 5 },
        { side: "deletions", lineNumber: 3 },
        { side: "additions", lineNumber: 2 },
        { side: "additions", lineNumber: 3 },
        { side: "deletions", lineNumber: 2 },
        { side: "additions", lineNumber: 3 },
      ])
    ).toEqual([
      { side: "deletions", first: 2, last: 3 },
      { side: "additions", first: 2, last: 3 },
      { side: "additions", first: 5, last: 5 },
    ])
  })

  it("never takes in an unchanged line between two runs", () => {
    // Removed lines 4 and 5 of one run, and 21 of another: two spans.
    const runs = changeRuns(fileDiffOf(MODIFIED))
    const lines = runs.flatMap(runLines).filter((line) => line.side === "deletions")
    expect(spansOf(lines)).toEqual([
      { side: "deletions", first: 4, last: 5 },
      { side: "deletions", first: 21, last: 21 },
    ])
  })

  it("gives nothing for nothing", () => {
    expect(spansOf([])).toEqual([])
  })
})
