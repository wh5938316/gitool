import { describe, expect, it } from "vitest"

import { parsePatch, toDiffItem } from "@/features/diff/patch"
import { type ShownItem, planReload } from "@/features/diff/reload"

const section = (path: string, blob: string, line: string) =>
  `diff --git a/${path} b/${path}\nindex 1111111..${blob} 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${line}\n`
const header = (path: string, blob: string) =>
  `diff --git a/${path} b/${path}\nindex 1111111..${blob} 100644\n--- a/${path}\n+++ b/${path}\n`

function shownFrom(patch: string, version = 0, loadedInFull = false): Map<string, ShownItem> {
  return new Map(
    parsePatch(patch).map((file) => [
      file.id,
      { item: toDiffItem(file, version), path: file.path, header: file.header, loadedInFull },
    ])
  )
}

describe("planReload", () => {
  it("keeps unchanged items as they are and bumps the version of changed ones", () => {
    const previous = shownFrom(section("a.ts", "aaaaaaa", "x") + section("b.ts", "bbbbbbb", "y"), 3)
    const next = parsePatch(
      section("new.ts", "ccccccc", "n") +
        section("a.ts", "aaaaaaa", "x") +
        section("b.ts", "bbbbbb2", "y2")
    )
    const plan = planReload(previous, next)
    expect(plan.items.map((item) => [item.id, item.version])).toEqual([
      ["diff:new.ts", 0],
      ["diff:a.ts", 3],
      ["diff:b.ts", 4],
    ])
    expect(plan.items[1]).toBe(previous.get("diff:a.ts")?.item)
    expect(plan.refetch).toEqual([])
  })

  it("drops files that are no longer changed", () => {
    const previous = shownFrom(section("a.ts", "aaaaaaa", "x") + section("gone.ts", "ddddddd", "z"))
    const plan = planReload(previous, parsePatch(section("a.ts", "aaaaaaa", "x")))
    expect(plan.items.map((item) => item.id)).toEqual(["diff:a.ts"])
    expect([...plan.shown.keys()]).toEqual(["diff:a.ts"])
  })

  it("keeps a file the user loaded in full while it is unchanged, and refetches it once it changes", () => {
    const loaded = shownFrom(section("huge.ts", "eeeeeee", "whole"), 1, true)

    const unchanged = planReload(loaded, parsePatch(header("huge.ts", "eeeeeee")))
    expect(unchanged.items[0]).toBe(loaded.get("diff:huge.ts")?.item)
    expect(unchanged.keptInFull).toEqual(["huge.ts"])
    expect(unchanged.refetch).toEqual([])

    const changed = planReload(loaded, parsePatch(header("huge.ts", "eeeeee2")))
    expect(changed.items[0]?.version).toBe(2)
    expect(changed.refetch).toEqual(["huge.ts"])
  })
})
