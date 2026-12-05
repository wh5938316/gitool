import { describe, expect, it } from "vitest"

import { summarizeFrames } from "@/bench/measure"

describe("summarizeFrames", () => {
  it("reports percentiles, slow-frame counts and mean fps", () => {
    // 98 on-time frames, one just under two frames long, one very long.
    const deltas = [...Array.from({ length: 98 }, () => 16.7), 30, 50]
    const stats = summarizeFrames(deltas)

    expect(stats.frames).toBe(100)
    expect(stats.p50).toBe(16.7)
    expect(stats.p95).toBe(16.7)
    expect(stats.p99).toBe(30)
    expect(stats.max).toBe(50)
    expect(stats.over20ms).toBe(2)
    expect(stats.over33ms).toBe(1)
    expect(stats.meanFps).toBeCloseTo(58.25, 1)
  })

  it("is all zeros when nothing was recorded", () => {
    expect(summarizeFrames([])).toEqual({
      frames: 0,
      p50: 0,
      p95: 0,
      p99: 0,
      max: 0,
      over20ms: 0,
      over33ms: 0,
      meanFps: 0,
    })
  })
})
