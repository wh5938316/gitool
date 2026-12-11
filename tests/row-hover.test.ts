import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { PRIMARY } from "../src/components/row-press.ts"

// MenuRow's ground under the pointer (src/components/row-menu.tsx) lights the rows a press opens:
// those with the marker row-press.ts names. Read from the source: the marker renamed in one
// place and not the other would leave every row dark, and nothing but a window would show it.

const source = readFileSync(resolve(import.meta.dirname, "../src/components/row-menu.tsx"), "utf8")
const classes = /const PRIMARY_ROW_HOVER =\s*"([^"]+)"/.exec(source)?.[1]?.split(" ") ?? []

describe("the ground under the pointer", () => {
  it("is only on a row with a primary, read from the same marker", () => {
    // Every class, the fade included: one on every row would compete with the sidebar row's own.
    const onlyThere = `has-data-[${PRIMARY.slice("data-".length)}]:`
    expect(classes.length).toBeGreaterThan(0)
    expect(classes.filter((each) => !each.startsWith(onlyThere))).toEqual([])
    expect(classes).toContain(`${onlyThere}hover:bg-pill/70`)
  })

  it("is given to the row: MenuRow's trigger, the row's own element, takes it", () => {
    expect(source).toMatch(
      /<ContextMenuTrigger\s+render=\{render\}\s+className=\{PRIMARY_ROW_HOVER\}/
    )
  })
})
