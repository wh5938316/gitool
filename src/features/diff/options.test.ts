import { DEFAULT_CODE_VIEW_LAYOUT } from "@pierre/diffs"
import { describe, expect, it } from "vitest"

import {
  DIFF_FILE_METRICS,
  DIFF_LAYOUT,
  FILE_HEADER_CSS,
  FILE_HEADER_HEIGHT,
} from "@/features/diff/options"

describe("the diff's layout", () => {
  it("puts the first file's header at the top, the library's gaps elsewhere", () => {
    expect(DIFF_LAYOUT.paddingTop).toBe(0)
    expect(DIFF_LAYOUT.gap).toBe(DEFAULT_CODE_VIEW_LAYOUT.gap)
    expect(DIFF_LAYOUT.paddingBottom).toBe(DEFAULT_CODE_VIEW_LAYOUT.paddingBottom)
  })

  it("draws a file's header at the list's header row's height, and tells the viewer so", () => {
    // The list's header row is `h-9`: 36px.
    expect(FILE_HEADER_HEIGHT).toBe(36)
    expect(DIFF_FILE_METRICS.diffHeaderHeight).toBe(FILE_HEADER_HEIGHT)
    expect(FILE_HEADER_CSS).toContain(`height:${FILE_HEADER_HEIGHT}px`)
    expect(FILE_HEADER_CSS).toContain(`min-height:${FILE_HEADER_HEIGHT}px`)
    expect(FILE_HEADER_CSS).toContain("box-sizing:border-box")
  })
})
