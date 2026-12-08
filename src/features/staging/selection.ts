import type { ChangeRun, SideLine } from "@/features/staging/lines"

/**
 * What a Shift-click takes in, worked out from where the last plain click was (the anchor) and
 * where this one is: the files between two file boxes (in the list's order), the runs of changed
 * lines between two runs (in the diff's order, across files; a file only ticked whole counts as
 * one run), or the changed lines between two lines of one file (in the order the diff shows
 * them). Both ends are taken in, whichever comes first.
 */

/** The items of `items` from the one `isFrom` names to the one `isTo` names, both taken in. */
export function between<T>(
  items: ReadonlyArray<T>,
  isFrom: (item: T) => boolean,
  isTo: (item: T) => boolean
): Array<T> | undefined {
  const from = items.findIndex(isFrom)
  const to = items.findIndex(isTo)
  if (from === -1 || to === -1) return undefined
  return items.slice(Math.min(from, to), Math.max(from, to) + 1)
}

/** One unit of a run range: a run of changed lines of a file read by lines, or a whole file. */
export type Unit = { kind: "run"; key: string; run: ChangeRun } | { kind: "whole"; key: string }

/** Where a run range starts or ends: a changed line of a file (its run), or a whole file. */
export type UnitRef = { key: string; line: SideLine | undefined }

const holds = (run: ChangeRun, line: SideLine) =>
  (line.side === "deletions" ? run.deletions : run.additions).some(
    (candidate) => candidate.lineNumber === line.lineNumber
  )

/** Whether `unit` is the one `ref` names. */
export function isUnit(unit: Unit, ref: UnitRef): boolean {
  if (unit.key !== ref.key) return false
  if (unit.kind === "whole") return true
  return ref.line !== undefined && holds(unit.run, ref.line)
}

/** The units of a run range from `from` to `to`, in the order given. */
export const unitsBetween = (units: ReadonlyArray<Unit>, from: UnitRef, to: UnitRef) =>
  between(
    units,
    (unit) => isUnit(unit, from),
    (unit) => isUnit(unit, to)
  )

const sameLine = (a: SideLine, b: SideLine) => a.side === b.side && a.lineNumber === b.lineNumber

/** The changed lines from `from` to `to`, both taken in, in the order `lines` has them. */
export const linesBetween = (lines: ReadonlyArray<SideLine>, from: SideLine, to: SideLine) =>
  between(
    lines,
    (line) => sameLine(line, from),
    (line) => sameLine(line, to)
  )

/** What a click on a changed line's number does, by where it is and the keys held. */
export type LineClick = { kind: "run" } | { kind: "line" } | { kind: "runs" } | { kind: "lines" }

/**
 * A click on a changed line's gutter cell: on the run's strip (its left edge) the whole run, on
 * the number that line alone; with Shift, from the anchor: the runs between (strip), or the
 * lines between in one file (number).
 */
export function lineClick(at: { strip: boolean; shift: boolean }): LineClick {
  if (at.strip) return at.shift ? { kind: "runs" } : { kind: "run" }
  return at.shift ? { kind: "lines" } : { kind: "line" }
}
