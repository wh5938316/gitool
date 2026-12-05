import { describe, expect, it } from "vitest"

import { parsePatch } from "@/features/diff/patch"
import {
  type DiffState,
  entryFor,
  filesListed,
  fullLoadFailed,
  fullLoadFinished,
  fullLoadStarted,
  initialDiffState,
  patchArrived,
  sizesKnown,
  streamFinished,
} from "@/features/diff/state"
import type { ChangedFile } from "@/lib/bindings/ChangedFile"

const section = (path: string, added: number, removed: number) =>
  [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${removed} +1,${added} @@`,
    ...Array.from({ length: removed }, (_, n) => `-old ${n}`),
    ...Array.from({ length: added }, (_, n) => `+new ${n}`),
    "",
  ].join("\n")

const tooLarge = (path: string) =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n`

const changed = (path: string, status: ChangedFile["status"] = "modified"): ChangedFile => ({
  path,
  previousPath: null,
  status,
})

const summary = (state: DiffState) =>
  state.files.map((entry) => [entry.path, entry.kind, entry.added, entry.removed])

describe("file list state", () => {
  it("shows the list before any patch, then fills rows in as batches arrive", () => {
    let state = filesListed(initialDiffState, [changed("a.ts"), changed("b.ts"), changed("c.ts")])
    expect(state.listed).toBe(true)
    expect(summary(state)).toEqual([
      ["a.ts", "pending", 0, 0],
      ["b.ts", "pending", 0, 0],
      ["c.ts", "pending", 0, 0],
    ])

    state = patchArrived(state, parsePatch(section("a.ts", 2, 1)))
    state = patchArrived(state, parsePatch(section("b.ts", 0, 3)))
    expect(summary(state)).toEqual([
      ["a.ts", "text", 2, 1],
      ["b.ts", "text", 0, 3],
      ["c.ts", "pending", 0, 0],
    ])
    expect([state.added, state.removed, state.shownFiles]).toEqual([2, 4, 2])
    expect(entryFor(state, "a.ts")?.itemId).toBe("diff:a.ts")
  })

  it("leaves no row pending once the stream has ended", () => {
    let state = filesListed(initialDiffState, [changed("a.ts"), changed("reverted.ts")])
    state = streamFinished(patchArrived(state, parsePatch(section("a.ts", 1, 1))))
    expect(state.phase).toBe("done")
    expect(summary(state)).toEqual([
      ["a.ts", "text", 1, 1],
      ["reverted.ts", "unchanged", 0, 0],
    ])
  })

  it("keeps the list's order when part of the patch arrives before the list", () => {
    let state = patchArrived(initialDiffState, parsePatch(section("b.ts", 1, 0)))
    state = filesListed(state, [changed("a.ts"), changed("b.ts")])
    expect(summary(state)).toEqual([
      ["a.ts", "pending", 0, 0],
      ["b.ts", "text", 1, 0],
    ])
    expect(state.shownFiles).toBe(1)
  })

  it("adds files the patch has but the list did not, with a status from the patch", () => {
    let state = filesListed(initialDiffState, [changed("a.ts")])
    state = patchArrived(
      state,
      parsePatch(
        `${section("a.ts", 1, 1)}diff --git a/new.ts b/new.ts\nnew file mode 100644\nindex 0000000..3e75765\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+x\n`
      )
    )
    expect(summary(state)).toEqual([
      ["a.ts", "text", 1, 1],
      ["new.ts", "text", 1, 0],
    ])
    expect(entryFor(state, "new.ts")?.status).toBe("added")
  })

  it("adds up a second section for the same path into one row", () => {
    let state = filesListed(initialDiffState, [changed("link", "typeChanged")])
    const [deletion, addition] = parsePatch(section("link", 0, 2) + section("link", 1, 0))
    if (deletion === undefined || addition === undefined) throw new Error("expected two sections")
    state = patchArrived(state, [deletion, { ...addition, id: "diff:link#2" }])
    expect(summary(state)).toEqual([["link", "text", 1, 2]])
    expect(entryFor(state, "link")?.itemId).toBe("diff:link")
    expect(state.shownFiles).toBe(1)
  })

  it("tracks loading a file that was over the size limit", () => {
    let state = filesListed(initialDiffState, [changed("small.ts"), changed("huge.ts")])
    state = patchArrived(state, parsePatch(section("small.ts", 1, 0) + tooLarge("huge.ts")))
    expect(entryFor(state, "huge.ts")?.kind).toBe("tooLarge")

    state = fullLoadStarted(state, "huge.ts")
    expect(entryFor(state, "huge.ts")?.fullLoad).toEqual({ state: "loading" })

    state = fullLoadFailed(state, "huge.ts", "fatal: something")
    expect(entryFor(state, "huge.ts")?.fullLoad).toEqual({
      state: "failed",
      message: "fatal: something",
    })

    const [whole] = parsePatch(section("huge.ts", 40, 30))
    if (whole === undefined) throw new Error("expected one section")
    state = fullLoadFinished(fullLoadStarted(state, "huge.ts"), "huge.ts", whole)
    expect(entryFor(state, "huge.ts")).toMatchObject({
      kind: "text",
      added: 40,
      removed: 30,
      fullLoad: { state: "loaded" },
    })
    expect([state.added, state.removed]).toEqual([41, 30])
  })

  it("records the size of files that arrived over the limit", () => {
    let state = filesListed(initialDiffState, [changed("small.ts"), changed("huge.ts")])
    state = patchArrived(state, parsePatch(section("small.ts", 1, 0) + tooLarge("huge.ts")))
    expect(entryFor(state, "huge.ts")?.patchBytes).toBeUndefined()
    const sized = sizesKnown(streamFinished(state), new Map([["huge.ts", 3_200_000]]))
    expect(entryFor(sized, "huge.ts")?.patchBytes).toBe(3_200_000)
    expect(entryFor(sized, "small.ts")?.patchBytes).toBeUndefined()
    expect(sizesKnown(sized, new Map())).toBe(sized)
  })
})
