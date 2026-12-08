import { describe, expect, it } from "vitest"

import { fileAtTop } from "@/features/diff/top-file"

// Three files: at 0 (100 tall, then 8 of space), at 108 (50 tall), at 166.
const TOPS = [0, 108, 166]
const topOf = (index: number) => TOPS[index]
const at = (scrollTop: number) => fileAtTop(TOPS.length, topOf, scrollTop)

describe("the file at the top of the diff", () => {
  it("is the first one before any scrolling", () => {
    expect(at(0)).toBe(0)
  })

  it("changes when the next header's top reaches the view's top, not before", () => {
    expect(at(107)).toBe(0)
    expect(at(107.5)).toBe(0)
    expect(at(108)).toBe(1)
  })

  it("is still the file whose end, or the space after it, is at the top", () => {
    // File 0 ends at 100; 100 to 108 is the space between files.
    expect(at(100)).toBe(0)
    expect(at(104)).toBe(0)
  })

  it("is the last one past the end of the last file, the first one above the first", () => {
    expect(at(10_000)).toBe(2)
    expect(at(-20)).toBe(0)
  })

  it("is none without files, and skips files the viewer does not know yet", () => {
    expect(fileAtTop(0, topOf, 50)).toBe(-1)
    // The third file not placed yet: taken as below everything.
    expect(fileAtTop(3, (index) => (index === 2 ? undefined : TOPS[index]), 500)).toBe(1)
  })
})
