import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { FONT_SIZES, cn } from "../src/lib/utils.ts"

// The sizes index.css gives Tailwind's theme that Tailwind itself does not have.
const TAILWIND_SIZES = /^(?:xs|sm|base|lg|\d*xl)$/
const css = readFileSync(resolve(import.meta.dirname, "../src/index.css"), "utf8")
const themeSizes = [...css.matchAll(/--text-([a-z0-9-]+):/g)]
  .map((match) => match[1] ?? "")
  .filter((name) => !name.includes("--") && !TAILWIND_SIZES.test(name))

// One class to an argument: the formatter sorts the classes inside a string given to `cn`, and
// these tests are about which of two comes later.
describe("cn", () => {
  it("knows every font size index.css adds", () => {
    expect(themeSizes).toContain("cap")
    expect(themeSizes.toSorted()).toEqual([...FONT_SIZES].toSorted())
  })

  it.each(FONT_SIZES)("keeps text-%s beside a colour, in either order", (size) => {
    expect(cn(`text-${size}`, "text-muted-foreground")).toBe(`text-${size} text-muted-foreground`)
    expect(cn("text-fg", `text-${size}`)).toBe(`text-fg text-${size}`)
  })

  it.each(FONT_SIZES)("lets the later of two sizes win, text-%s among them", (size) => {
    expect(cn("text-sm", `text-${size}`)).toBe(`text-${size}`)
    expect(cn(`text-${size}`, "text-xs")).toBe("text-xs")
    const other = FONT_SIZES.find((name) => name !== size) ?? ""
    expect(cn(`text-${other}`, `text-${size}`)).toBe(`text-${size}`)
  })

  it("still lets the later of two colours win", () => {
    expect(cn("text-cap", "text-fg", "text-err")).toBe("text-cap text-err")
  })
})
