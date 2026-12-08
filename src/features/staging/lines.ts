import type { FileDiffMetadata, Hunk } from "@pierre/diffs"

/**
 * Where a rendered diff line sits in the patch, worked out from the parsed hunks alone. A
 * click on a line number gives its side and the line number on that side
 * (`onLineNumberClick`'s `annotationSide` and `lineNumber`, the row's `data-line`); staging
 * that line needs the run of changed lines it is in, and the line paired with it.
 *
 * The numbering follows the library's own row walk (`DiffRowCursor`): a hunk side starts at
 * its header's start, or one past it when its count is 0 (`@@ -0,0 +1,3 @@`), and each
 * context line moves both sides on while a deletion moves only the old side and an addition
 * only the new one. Within a change block the deletions come first, as git prints them.
 */

export type LineSide = "deletions" | "additions"

export type LineKind = "context" | "deletion" | "addition"

export type LineLocation = {
  hunkIndex: number
  kind: LineKind
  /** Line number in the old file; undefined for an addition. */
  oldLine: number | undefined
  /** Line number in the new file; undefined for a deletion. */
  newLine: number | undefined
  /** Index into `fileDiff.deletionLines`; undefined for an addition. */
  deletionLineIndex: number | undefined
  /** Index into `fileDiff.additionLines`; undefined for a deletion. */
  additionLineIndex: number | undefined
  /**
   * The line's position among its hunk's body lines, 0-based, in the order the patch prints
   * them: what a partial patch for `git apply --cached` is cut from.
   */
  hunkLineIndex: number
}

/** One added or deleted line, in the order a unified diff shows it. */
export type ChangedLine = {
  side: LineSide
  hunkIndex: number
  /** Index into `deletionLines` or `additionLines`: what the row decoration hook is given. */
  lineIndex: number
  /** Number on its side: what a rendered row carries in `data-line`. */
  lineNumber: number
}

/** The first line number of one side of a hunk, as the library numbers its rows. */
function firstLine(start: number, count: number): number {
  return count === 0 ? start + 1 : start
}

function sideRange(hunk: Hunk, side: LineSide): { first: number; count: number } {
  return side === "deletions"
    ? { first: firstLine(hunk.deletionStart, hunk.deletionCount), count: hunk.deletionCount }
    : { first: firstLine(hunk.additionStart, hunk.additionCount), count: hunk.additionCount }
}

/** The hunk whose `side` covers `lineNumber`, by binary search (hunks run in file order). */
function hunkAt(hunks: ReadonlyArray<Hunk>, side: LineSide, lineNumber: number): number {
  let low = 0
  let high = hunks.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const hunk = hunks[middle]
    if (hunk === undefined) return -1
    const { first, count } = sideRange(hunk, side)
    if (lineNumber < first) high = middle - 1
    else if (lineNumber >= first + count) low = middle + 1
    else return middle
  }
  return -1
}

/** Walks one hunk's lines in patch order, stopping when `visit` returns a value. */
function walkHunk<T>(
  hunk: Hunk,
  visit: (line: {
    kind: LineKind
    oldLine: number
    newLine: number
    deletionLineIndex: number
    additionLineIndex: number
    hunkLineIndex: number
  }) => T | undefined
): T | undefined {
  let oldLine = firstLine(hunk.deletionStart, hunk.deletionCount)
  let newLine = firstLine(hunk.additionStart, hunk.additionCount)
  let deletionLineIndex = hunk.deletionLineIndex
  let additionLineIndex = hunk.additionLineIndex
  let hunkLineIndex = 0
  for (const block of hunk.hunkContent) {
    if (block.type === "context") {
      for (let offset = 0; offset < block.lines; offset += 1) {
        const found = visit({
          kind: "context",
          oldLine: oldLine + offset,
          newLine: newLine + offset,
          deletionLineIndex: deletionLineIndex + offset,
          additionLineIndex: additionLineIndex + offset,
          hunkLineIndex: hunkLineIndex + offset,
        })
        if (found !== undefined) return found
      }
      oldLine += block.lines
      newLine += block.lines
      deletionLineIndex += block.lines
      additionLineIndex += block.lines
      hunkLineIndex += block.lines
      continue
    }
    for (let offset = 0; offset < block.deletions; offset += 1) {
      const found = visit({
        kind: "deletion",
        oldLine: oldLine + offset,
        newLine,
        deletionLineIndex: deletionLineIndex + offset,
        additionLineIndex,
        hunkLineIndex: hunkLineIndex + offset,
      })
      if (found !== undefined) return found
    }
    for (let offset = 0; offset < block.additions; offset += 1) {
      const found = visit({
        kind: "addition",
        oldLine,
        newLine: newLine + offset,
        deletionLineIndex,
        additionLineIndex: additionLineIndex + offset,
        hunkLineIndex: hunkLineIndex + block.deletions + offset,
      })
      if (found !== undefined) return found
    }
    oldLine += block.deletions
    newLine += block.additions
    deletionLineIndex += block.deletions
    additionLineIndex += block.additions
    hunkLineIndex += block.deletions + block.additions
  }
  return undefined
}

/**
 * The line a click reported (`side`, `lineNumber`) as a place in the patch, or undefined when
 * no hunk shows that line (a click can only land on a shown line, so that means the numbers
 * and the hunks disagree). In a unified view a context line reports the additions side.
 */
export function locateLine(
  fileDiff: Pick<FileDiffMetadata, "hunks">,
  side: LineSide,
  lineNumber: number
): LineLocation | undefined {
  const hunkIndex = hunkAt(fileDiff.hunks, side, lineNumber)
  const hunk = fileDiff.hunks[hunkIndex]
  if (hunk === undefined) return undefined
  return walkHunk(hunk, (line) => {
    if (line.kind === "addition" && side !== "additions") return undefined
    if (line.kind === "deletion" && side !== "deletions") return undefined
    if ((side === "deletions" ? line.oldLine : line.newLine) !== lineNumber) return undefined
    return {
      hunkIndex,
      kind: line.kind,
      oldLine: line.kind === "addition" ? undefined : line.oldLine,
      newLine: line.kind === "deletion" ? undefined : line.newLine,
      deletionLineIndex: line.kind === "addition" ? undefined : line.deletionLineIndex,
      additionLineIndex: line.kind === "deletion" ? undefined : line.additionLineIndex,
      hunkLineIndex: line.hunkLineIndex,
    }
  })
}

/** Every added and deleted line of a file, in the order a unified diff shows them. */
export function changedLines(fileDiff: Pick<FileDiffMetadata, "hunks">): Array<ChangedLine> {
  const lines: Array<ChangedLine> = []
  for (const [hunkIndex, hunk] of fileDiff.hunks.entries()) {
    walkHunk(hunk, (line) => {
      if (line.kind === "deletion")
        lines.push({
          side: "deletions",
          hunkIndex,
          lineIndex: line.deletionLineIndex,
          lineNumber: line.oldLine,
        })
      else if (line.kind === "addition")
        lines.push({
          side: "additions",
          hunkIndex,
          lineIndex: line.additionLineIndex,
          lineNumber: line.newLine,
        })
      return undefined
    })
  }
  return lines
}

/**
 * Every other changed line, starting with the first: the measurement's worst case for marks
 * that cannot be held as ranges, since no two marked lines are next to each other.
 */
export function everyOtherLine<T>(lines: ReadonlyArray<T>): Array<T> {
  return lines.filter((_line, index) => index % 2 === 0)
}

/** A changed line by its number on its side and its index into that side's lines. */
export type RunLine = { lineNumber: number; lineIndex: number }

/**
 * One run of changed lines: removed lines then added lines with no unchanged line between
 * them, as git prints a change. The staging core's blocks are these runs (its diff has no
 * context, the drawn one three lines; the edit script is the same), and a span it is given
 * must stay inside one.
 */
export type ChangeRun = {
  hunkIndex: number
  deletions: Array<RunLine>
  additions: Array<RunLine>
}

/** Every run of changed lines of a file, in the order the diff shows them. */
export function changeRuns(fileDiff: Pick<FileDiffMetadata, "hunks">): Array<ChangeRun> {
  const runs: Array<ChangeRun> = []
  for (const [hunkIndex, hunk] of fileDiff.hunks.entries()) {
    let current: ChangeRun | undefined
    walkHunk(hunk, (line) => {
      if (line.kind === "context") {
        current = undefined
        return undefined
      }
      if (current === undefined) {
        current = { hunkIndex, deletions: [], additions: [] }
        runs.push(current)
      }
      if (line.kind === "deletion")
        current.deletions.push({ lineNumber: line.oldLine, lineIndex: line.deletionLineIndex })
      else current.additions.push({ lineNumber: line.newLine, lineIndex: line.additionLineIndex })
      return undefined
    })
  }
  return runs
}

/** The run that holds the changed line `lineNumber` of `side`, and where in it. */
export function runAt(
  runs: ReadonlyArray<ChangeRun>,
  side: LineSide,
  lineNumber: number
): { run: ChangeRun; offset: number } | undefined {
  for (const run of runs) {
    const lines = side === "deletions" ? run.deletions : run.additions
    const offset = lines.findIndex((line) => line.lineNumber === lineNumber)
    if (offset !== -1) return { run, offset }
  }
  return undefined
}

/** A changed line by its side and its number on that side. */
export type SideLine = { side: LineSide; lineNumber: number }

/** Every line of a run. */
export function runLines(run: ChangeRun): Array<SideLine> {
  return [
    ...run.deletions.map((line) => ({ side: "deletions" as const, lineNumber: line.lineNumber })),
    ...run.additions.map((line) => ({ side: "additions" as const, lineNumber: line.lineNumber })),
  ]
}

/** First and last line of a span, counting from 1, on one side. */
export type SideSpan = { side: LineSide; first: number; last: number }

/**
 * `lines` as spans: per side, numbers next to each other merged. Two changed lines with
 * consecutive numbers on one side have no unchanged line between them (it would take a number
 * of its own), so no span takes in an unchanged line, which the core refuses.
 */
export function spansOf(lines: ReadonlyArray<SideLine>): Array<SideSpan> {
  const spans: Array<SideSpan> = []
  for (const side of ["deletions", "additions"] as const) {
    const numbers = [
      ...new Set(lines.filter((line) => line.side === side).map((line) => line.lineNumber)),
    ].toSorted((a, b) => a - b)
    for (const number of numbers) {
      const last = spans.at(-1)
      if (last?.side === side && last.last + 1 === number) last.last = number
      else spans.push({ side, first: number, last: number })
    }
  }
  return spans
}
