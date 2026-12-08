import { describe, expect, it } from "vitest"

import type { ChangeRun } from "@/features/staging/lines"
import {
  type Unit,
  between,
  lineClick,
  linesBetween,
  unitsBetween,
} from "@/features/staging/selection"

const run = (old: Array<number>, added: Array<number>): ChangeRun => ({
  hunkIndex: 0,
  deletions: old.map((lineNumber, lineIndex) => ({ lineNumber, lineIndex })),
  additions: added.map((lineNumber, lineIndex) => ({ lineNumber, lineIndex })),
})

describe("between", () => {
  it("takes both ends in, whichever comes first", () => {
    const items = ["a", "b", "c", "d"]
    expect(
      between(
        items,
        (item) => item === "b",
        (item) => item === "d"
      )
    ).toEqual(["b", "c", "d"])
    expect(
      between(
        items,
        (item) => item === "d",
        (item) => item === "b"
      )
    ).toEqual(["b", "c", "d"])
    expect(
      between(
        items,
        (item) => item === "c",
        (item) => item === "c"
      )
    ).toEqual(["c"])
    expect(
      between(
        items,
        (item) => item === "x",
        (item) => item === "c"
      )
    ).toBeUndefined()
  })
})

describe("unitsBetween", () => {
  const units: Array<Unit> = [
    { kind: "run", key: "a.ts", run: run([4, 5], [4]) },
    { kind: "run", key: "a.ts", run: run([], [9]) },
    { kind: "whole", key: "art.png" },
    { kind: "run", key: "b.ts", run: run([2], [2]) },
    { kind: "run", key: "b.ts", run: run([9], [9]) },
  ]

  it("finds each end by any line of its run, and a whole file by its key", () => {
    const range = unitsBetween(
      units,
      { key: "a.ts", line: { side: "deletions", lineNumber: 5 } },
      { key: "b.ts", line: { side: "additions", lineNumber: 2 } }
    )
    expect(range?.map((unit) => unit.key)).toEqual(["a.ts", "a.ts", "art.png", "b.ts"])
    expect(
      unitsBetween(
        units,
        { key: "b.ts", line: { side: "deletions", lineNumber: 9 } },
        { key: "art.png", line: undefined }
      )?.map((unit) => unit.key)
    ).toEqual(["art.png", "b.ts", "b.ts"])
  })

  it("finds nothing for a line no run holds", () => {
    expect(
      unitsBetween(
        units,
        { key: "a.ts", line: { side: "additions", lineNumber: 5 } },
        { key: "b.ts", line: { side: "additions", lineNumber: 2 } }
      )
    ).toBeUndefined()
  })
})

describe("linesBetween", () => {
  it("takes the changed lines between two, in the diff's order", () => {
    const lines = [
      { side: "deletions" as const, lineNumber: 4 },
      { side: "deletions" as const, lineNumber: 5 },
      { side: "additions" as const, lineNumber: 4 },
      { side: "additions" as const, lineNumber: 6 },
    ]
    expect(
      linesBetween(
        lines,
        { side: "additions", lineNumber: 6 },
        { side: "deletions", lineNumber: 5 }
      )
    ).toEqual(lines.slice(1))
  })
})

describe("lineClick", () => {
  it("is the run on its strip, the line on its number, a range with Shift", () => {
    expect(lineClick({ strip: true, shift: false })).toEqual({ kind: "run" })
    expect(lineClick({ strip: false, shift: false })).toEqual({ kind: "line" })
    expect(lineClick({ strip: true, shift: true })).toEqual({ kind: "runs" })
    expect(lineClick({ strip: false, shift: true })).toEqual({ kind: "lines" })
  })
})
