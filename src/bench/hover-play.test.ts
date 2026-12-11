import { describe, expect, it } from "vitest"

import { playedSelector } from "@/bench/hover-play"

describe("a hover played from the stylesheets", () => {
  it("plays every :hover of a selector by the attribute", () => {
    expect(playedSelector(".hover\\:bg-pill\\/70:hover")).toBe(
      ".hover\\:bg-pill\\/70[data-played-hover]"
    )
    expect(playedSelector(":is(:where(.group\\/row):hover .group-hover\\/row\\:opacity-100)")).toBe(
      ":is(:where(.group\\/row)[data-played-hover] .group-hover\\/row\\:opacity-100)"
    )
    expect(playedSelector("a:hover, b:hover > c")).toBe(
      "a[data-played-hover], b[data-played-hover] > c"
    )
  })

  it("leaves `hover` inside a class name as it is", () => {
    // MenuRow's ground: the class names `hover` after an escaped colon; the pseudo-class ends it.
    expect(
      playedSelector(
        ".has-data-\\[row-primary\\]\\:hover\\:bg-pill\\/70:has([data-row-primary]):hover"
      )
    ).toBe(
      ".has-data-\\[row-primary\\]\\:hover\\:bg-pill\\/70:has([data-row-primary])[data-played-hover]"
    )
    expect(playedSelector(".hover\\:bg-pill")).toBeUndefined()
  })

  it("names no hover where there is none, or a longer pseudo-class", () => {
    expect(playedSelector(".row:focus-visible")).toBeUndefined()
    expect(playedSelector(".x:hovering")).toBeUndefined()
    expect(playedSelector(".x:hover-y")).toBeUndefined()
  })
})
