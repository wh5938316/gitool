import { describe, expect, it } from "vitest"

import { type DialogFrame, judgeEntrance } from "@/bench/hold-still"

const frame = (
  t: number,
  top: number | null,
  entering: boolean,
  reading: boolean
): DialogFrame => ({
  t,
  top,
  height: top === null ? null : 200,
  entering,
  reading,
})

/** A dialog that comes in at `rest`, waits, and gets its preview; `jump` moves it on the answer. */
function opening(rest: number, jump = 0, rise = 8): Array<DialogFrame> {
  return [
    frame(0, null, false, false),
    frame(16, rest + rise, true, true),
    frame(33, rest + rise / 2, true, true),
    frame(50, rest + 1, true, true),
    frame(66, rest, false, true),
    frame(83, rest, false, true),
    frame(100, rest + jump, false, false),
    frame(116, rest + jump, false, false),
  ]
}

describe("judgeEntrance", () => {
  it("holds for a dialog whose top edge only rises into place", () => {
    const verdict = judgeEntrance(opening(111), 8)
    expect(verdict.holds).toBe(true)
    expect(verdict.movedAfterEntrance).toBe(0)
    expect(verdict.belowRestDuringEntrance).toBe(8)
    expect(verdict.heldAfterEntrance).toBe(2)
    expect(verdict.answered).toBe(2)
  })

  it("fails when the top edge moves once the preview comes", () => {
    const verdict = judgeEntrance(opening(250, -133), 8)
    expect(verdict.holds).toBe(false)
    expect(verdict.movedAfterEntrance).toBe(133)
  })

  it("fails when the entrance moves it further than the entrance itself does", () => {
    expect(judgeEntrance(opening(111, 0, 20), 8).holds).toBe(false)
    expect(judgeEntrance(opening(111, 0, 9), 8).holds).toBe(true)
  })

  it("judges nothing it did not see: no wait after the entrance, or no answer", () => {
    const noWait = opening(111).map((each) => ({ ...each, reading: each.entering }))
    expect(judgeEntrance(noWait, 8).holds).toBe(false)
    const noAnswer = opening(111).map((each) => ({ ...each, reading: true }))
    expect(judgeEntrance(noAnswer, 8).holds).toBe(false)
    expect(judgeEntrance([frame(0, null, false, false)], 8).holds).toBe(false)
  })

  it("with less motion there is no entrance: every frame counts as after it", () => {
    const still = opening(111).map((each) => ({
      ...each,
      top: each.top === null ? null : 111,
      entering: false,
    }))
    const verdict = judgeEntrance(still, 8)
    expect(verdict.enteringFrames).toBe(0)
    expect(verdict.holds).toBe(true)
  })
})
