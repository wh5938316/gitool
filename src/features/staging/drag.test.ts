import { describe, expect, it } from "vitest"

import { type Drag, dragLines, dragMoved, startDrag, stepDrag } from "@/features/staging/drag"
import type { SideLine } from "@/features/staging/lines"

const old = (lineNumber: number): SideLine => ({ side: "deletions", lineNumber })
const now = (lineNumber: number): SideLine => ({ side: "additions", lineNumber })

/** The diff's file object the drag started on, and one read since. */
const SHOWN = { file: "as shown" }
const REREAD = { file: "read again" }

/** A drag on a.ts from old line 4 (unstaged, so it stages), moved over to new line 6. */
function moved(): Drag {
  const started = startDrag("a.ts", old(4), false, SHOWN)
  const over = stepDrag(started, { kind: "over", key: "a.ts", line: now(6) }, SHOWN).drag
  if (over === undefined) throw new Error("the drag ended on its first move")
  return over
}

describe("a drag over line numbers", () => {
  it("makes the lines what the first one became, sent once when the button comes up", () => {
    const drag = moved()
    expect(drag.staging).toBe(true)
    expect(dragMoved(drag)).toBe(true)
    expect(stepDrag(drag, { kind: "release", key: "a.ts", line: now(7) }, SHOWN)).toEqual({
      drag: undefined,
      send: { key: "a.ts", from: old(4), to: now(7), staging: true },
    })
    // A staged first line unstages.
    expect(startDrag("a.ts", old(4), true, SHOWN).staging).toBe(false)
  })

  it("ends on the last line passed over when let go off the lines but in the file", () => {
    expect(
      stepDrag(moved(), { kind: "release", key: "a.ts", line: undefined }, SHOWN).send
    ).toEqual({ key: "a.ts", from: old(4), to: now(6), staging: true })
  })

  it("sends nothing when let go outside its file or outside the diff", () => {
    expect(stepDrag(moved(), { kind: "release", key: "b.ts", line: old(2) }, SHOWN)).toEqual({
      drag: undefined,
      send: undefined,
    })
    expect(stepDrag(moved(), { kind: "release", key: undefined, line: undefined }, SHOWN)).toEqual({
      drag: undefined,
      send: undefined,
    })
  })

  it("sends nothing when the pointer is cancelled, the window left or Escape pressed", () => {
    expect(stepDrag(moved(), { kind: "cancel" }, SHOWN)).toEqual({
      drag: undefined,
      send: undefined,
    })
  })

  it("sends nothing when the diff was read again while the button was down", () => {
    const drag = moved()
    expect(stepDrag(drag, { kind: "over", key: "a.ts", line: now(7) }, REREAD).drag).toBeUndefined()
    expect(
      stepDrag(drag, { kind: "release", key: "a.ts", line: now(7) }, REREAD).send
    ).toBeUndefined()
    // The file gone from the diff altogether.
    expect(
      stepDrag(drag, { kind: "release", key: "a.ts", line: now(7) }, undefined).send
    ).toBeUndefined()
  })

  it("stays in its own file: lines of another passed over are not taken", () => {
    const drag = moved()
    const over = stepDrag(drag, { kind: "over", key: "b.ts", line: old(9) }, SHOWN).drag
    expect(over?.to).toEqual(now(6))
  })

  it("switches the pressed line alone when let go where it was pressed", () => {
    const started = startDrag("a.ts", old(4), false, SHOWN)
    expect(dragMoved(started)).toBe(false)
    expect(stepDrag(started, { kind: "release", key: "a.ts", line: old(4) }, SHOWN).send).toEqual({
      key: "a.ts",
      from: old(4),
      to: old(4),
      staging: true,
    })
  })

  it("shrinks back to the pressed line when the pointer comes back to it", () => {
    // Pressed on line 1, over to line 3, back to line 1 with the button down: line 1 alone.
    const back = stepDrag(moved(), { kind: "over", key: "a.ts", line: old(4) }, SHOWN).drag
    expect(back?.to).toEqual(old(4))
    expect(back === undefined ? undefined : dragMoved(back)).toBe(false)
    expect(
      back === undefined
        ? "ended"
        : stepDrag(back, { kind: "release", key: "a.ts", line: undefined }, SHOWN).send
    ).toEqual({ key: "a.ts", from: old(4), to: old(4), staging: true })
  })

  it("covers the changed lines between its ends in the diff's order, either way round", () => {
    const order = [old(4), old(5), now(4), now(6), old(21)]
    expect(dragLines(order, { from: old(5), to: now(6) })).toEqual([old(5), now(4), now(6)])
    expect(dragLines(order, { from: now(6), to: old(5) })).toEqual([old(5), now(4), now(6)])
    expect(dragLines(order, { from: old(5), to: now(9) })).toBeUndefined()
  })
})
