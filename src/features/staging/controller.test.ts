import { describe, expect, it, vi } from "vitest"

import { parsePatch } from "@/features/diff/patch"
import type { DiffSession } from "@/features/diff/session"
import { changedLines } from "@/features/staging/lines"
import { HEAD_BOX, folderBoxKey } from "@/features/staging/model"
import type { Operation } from "@/lib/bindings/Operation"
import type { RunResult } from "@/lib/bindings/RunResult"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"
import type { UncommittedFile } from "@/lib/bindings/UncommittedFile"

const runs: Array<Operation> = []
const outcomes: Array<RunResult["outcome"]> = []
vi.mock("@/lib/backend", () => ({
  backend: {
    operationRunNow: vi.fn<
      (id: number, folder: string, operation: Operation) => Promise<RunResult>
    >((_id, _folder, operation) => {
      runs.push(operation)
      const outcome = outcomes.shift() ?? { kind: "done" }
      return Promise.resolve({
        operation,
        outcome,
        message: outcome.kind === "done" ? "Staged." : "Nothing was run.",
        details: "",
        steps: [],
        pullRequest: null,
        signIn: null,
        commit: null,
      })
    }),
    stagingStagedLines: vi.fn<() => Promise<ArrayBuffer>>(() =>
      Promise.reject(new Error("not asked in these tests"))
    ),
    clipboardWrite: vi.fn<() => Promise<null>>(() => Promise.resolve(null)),
  },
}))

const { StagingController } = await import("@/features/staging/controller")
const { checkoutOf, localRepo } = await import("@/features/machines/where")

const HEAD = "a".repeat(40)
const WORK = "b".repeat(40)
// Old lines 4 and 5 became new line 4; new line 6 was added; old line 21 went.
const PATCH = `diff --git a/src/a.ts b/src/a.ts
index ${HEAD}..${WORK} 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3,6 +3,6 @@
 keep three
-old four
-old five
+new four
 keep six
+added six
 keep seven
 keep eight
@@ -20,4 +20,3 @@
 keep twenty
-old twenty-one
 keep twenty-two
 keep twenty-three
`

const [onlyFile] = parsePatch(PATCH)
if (onlyFile === undefined) throw new Error("the sample patch did not parse")
const parsed = onlyFile
const fileDiff = parsed.fileDiff

const file = (over: Partial<UncommittedFile> = {}): UncommittedFile => ({
  path: "src/a.ts",
  status: "modified",
  untracked: false,
  whole: null,
  staged: "none",
  lines: { removed: 3, added: 2, stagedRemoved: 0, stagedAdded: 0 },
  mode: null,
  stagedLines: null,
  stagedLinesOnRequest: false,
  headBlob: HEAD,
  worktreeBlob: WORK,
  fingerprint: "f0",
  ...over,
})

const listOf = (files: Array<UncommittedFile>, more: Partial<Uncommitted> = {}): Uncommitted => ({
  folder: "/r",
  head: HEAD,
  branch: "main",
  files,
  hidden: [],
  blockers: [],
  ...more,
})

// A second file: lines 2 and 9 changed in place, two runs in two hunks.
const B_HEAD = "c".repeat(40)
const B_WORK = "d".repeat(40)
const PATCH_B = `diff --git a/src/b.ts b/src/b.ts
index ${B_HEAD}..${B_WORK} 100644
--- a/src/b.ts
+++ b/src/b.ts
@@ -1,3 +1,3 @@
 one
-two
+TWO
 three
@@ -8,3 +8,3 @@
 eight
-nine
+NINE
 ten
`
const [secondFile] = parsePatch(PATCH_B)
if (secondFile === undefined) throw new Error("the second sample patch did not parse")
const fileB = (over: Partial<UncommittedFile> = {}): UncommittedFile =>
  file({
    path: "src/b.ts",
    lines: { removed: 2, added: 2, stagedRemoved: 0, stagedAdded: 0 },
    headBlob: B_HEAD,
    worktreeBlob: B_WORK,
    fingerprint: "b0",
    ...over,
  })
/** A file only ticked whole, between a.ts and b.ts by path. */
const binary = (over: Partial<UncommittedFile> = {}): UncommittedFile =>
  file({
    path: "src/art.png",
    whole: { reason: "binary", words: "a binary file" },
    lines: null,
    headBlob: null,
    worktreeBlob: null,
    fingerprint: "p0",
    ...over,
  })

// A new file, only ticked whole.
const PATCH_NEW = `diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index ${"0".repeat(40)}..${"f".repeat(40)}
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+first
+second
`
const [parsedNew] = parsePatch(PATCH_NEW)
if (parsedNew === undefined) throw new Error("the new file's patch did not parse")
const newFile = parsedNew
const added = (over: Partial<UncommittedFile> = {}): UncommittedFile =>
  file({
    path: "src/new.ts",
    status: "added",
    untracked: true,
    whole: { reason: "untracked", words: "a new file, not tracked yet" },
    lines: null,
    headBlob: null,
    worktreeBlob: "f".repeat(40),
    fingerprint: "n0",
    ...over,
  })

/** A stand-in for the diff's session: the files above, as the items the core's keys name. */
function fakeSession(header = parsed.header) {
  const calls = { reloads: 0 }
  const shown = new Map([
    ["diff:src/a.ts", { path: "src/a.ts", header, fileDiff }],
    [
      "diff:src/b.ts",
      { path: "src/b.ts", header: secondFile?.header ?? "", fileDiff: secondFile?.fileDiff },
    ],
    ["diff:src/new.ts", { path: "src/new.ts", header: newFile.header, fileDiff: newFile.fileDiff }],
  ])
  const session = {
    shownItem: (id: string) => shown.get(id),
    itemIdOf: (asked: unknown) =>
      asked === fileDiff
        ? "diff:src/a.ts"
        : asked === secondFile?.fileDiff
          ? "diff:src/b.ts"
          : asked === newFile.fileDiff
            ? "diff:src/new.ts"
            : undefined,
    viewer: () => undefined,
    itemOrder: () => [...shown.keys()],
    reload: () => {
      calls.reloads += 1
      return Promise.resolve()
    },
    revealItem: () => {},
    revealLine: () => {},
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in with the methods the controller calls
  return { session: session as unknown as DiffSession, calls }
}

/** A controller whose reads answer from `lists`, one per read (the last one repeats). */
function controllerWith(lists: Array<Uncommitted>, header?: string) {
  const reads = { count: 0 }
  const controller = new StagingController(
    checkoutOf(localRepo(1), "/r"),
    () => {
      const list = lists[Math.min(reads.count + 1, lists.length - 1)]
      reads.count += 1
      return list === undefined ? Promise.reject(new Error("no list")) : Promise.resolve(list)
    },
    true
  )
  const { session, calls } = fakeSession(header)
  controller.attach(session)
  const first = lists[0]
  if (first !== undefined) controller.setData(first)
  return { controller, reads, calls }
}

const idle = (controller: InstanceType<typeof StagingController>) =>
  vi.waitFor(() => {
    expect(controller.pending.get().size).toBe(0)
  })

describe("ticking a line", () => {
  it("stages the line alone, as a span of its side, with the file's fingerprint", async () => {
    runs.length = 0
    const { controller, reads } = controllerWith([listOf([file()])])
    controller.toggleLine("src/a.ts", { side: "deletions", lineNumber: 4 })
    // On its way: the line is faint, nothing is drawn ticked.
    expect(controller.pending.get().get("src/a.ts")?.lines).toEqual([
      { side: "deletions", lineNumber: 4 },
    ])
    expect(controller.marksFor(fileDiff)?.staged.deletions.size).toBe(0)
    await idle(controller)
    expect(runs).toEqual([
      {
        kind: "stage",
        files: [
          {
            path: "src/a.ts",
            fingerprint: "f0",
            pick: { kind: "lines", mode: false, spans: [{ side: "old", first: 4, last: 4 }] },
          },
        ],
      },
    ])
    // The list is read again after the tick; that is what the boxes follow.
    expect(reads.count).toBe(1)
  })

  it("decides each tick on the list read after the one before", async () => {
    runs.length = 0
    const staged = file({
      staged: "partly",
      fingerprint: "f1",
      lines: { removed: 3, added: 2, stagedRemoved: 1, stagedAdded: 1 },
      stagedLines: { removed: [{ first: 4, last: 4 }], added: [{ first: 4, last: 4 }] },
    })
    const { controller } = controllerWith([listOf([file()]), listOf([staged])])
    // Two clicks on the same line before the first is done: tick, then untick.
    controller.toggleLine("src/a.ts", { side: "additions", lineNumber: 4 })
    controller.toggleLine("src/a.ts", { side: "additions", lineNumber: 4 })
    await idle(controller)
    expect(runs.map((run) => run.kind)).toEqual(["stage", "unstage"])
    const second = runs[1]
    expect(second?.kind === "unstage" && second.files[0]?.fingerprint).toBe("f1")
  })

  it("draws the staged lines from the list, by each side's line index", () => {
    const staged = file({
      staged: "partly",
      lines: { removed: 3, added: 2, stagedRemoved: 1, stagedAdded: 0 },
      stagedLines: { removed: [{ first: 21, last: 21 }], added: [] },
    })
    const { controller } = controllerWith([listOf([staged])])
    const marks = controller.marksFor(fileDiff)
    expect(
      [...(marks?.staged.deletions ?? [])].map((index) => fileDiff.deletionLines[index])
    ).toEqual(["old twenty-one\n"])
    expect(marks?.staged.additions.size).toBe(0)
  })

  it("draws nothing, and sends nothing, while the diff on screen is older than the file", async () => {
    runs.length = 0
    const older = parsed.header.replace(WORK, "c".repeat(40))
    const { controller, calls, reads } = controllerWith([listOf([file()])], older)
    expect(controller.marksFor(fileDiff)).toBeUndefined()
    controller.toggleLine("src/a.ts", { side: "deletions", lineNumber: 4 })
    await idle(controller)
    expect(runs).toEqual([])
    expect(controller.problem.get()).toMatch(/older than the file/)
    // Both are read again: the diff and the list.
    expect(calls.reloads).toBe(1)
    expect(reads.count).toBe(1)
  })
})

describe("ticking a run, a file, a hidden change", () => {
  it("ticks the rest of a run that is partly ticked, and unticks one that is all ticked", async () => {
    runs.length = 0
    const partly = file({
      staged: "partly",
      lines: { removed: 3, added: 2, stagedRemoved: 1, stagedAdded: 0 },
      stagedLines: { removed: [{ first: 4, last: 4 }], added: [] },
    })
    const all = file({
      staged: "partly",
      fingerprint: "f2",
      lines: { removed: 3, added: 2, stagedRemoved: 2, stagedAdded: 1 },
      stagedLines: { removed: [{ first: 4, last: 5 }], added: [{ first: 4, last: 4 }] },
    })
    const { controller } = controllerWith([listOf([partly]), listOf([all])])
    controller.toggleRun("src/a.ts", { side: "additions", lineNumber: 4 })
    controller.toggleRun("src/a.ts", { side: "deletions", lineNumber: 5 })
    await idle(controller)
    const spans = [
      { side: "old", first: 4, last: 5 },
      { side: "new", first: 4, last: 4 },
    ]
    expect(runs.map((run) => run.kind)).toEqual(["stage", "unstage"])
    for (const run of runs)
      expect(run.kind !== "commit" && "files" in run && run.files[0]?.pick).toEqual({
        kind: "lines",
        mode: false,
        spans,
      })
  })

  it("stages the whole of a partly staged file, unstages a wholly staged one", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([file({ staged: "partly" })]),
      listOf([file({ staged: "all", fingerprint: "f3" })]),
    ])
    controller.toggleFile("src/a.ts")
    controller.toggleFile("src/a.ts")
    await idle(controller)
    expect(runs).toEqual([
      { kind: "stage", files: [{ path: "src/a.ts", fingerprint: "f0", pick: { kind: "file" } }] },
      { kind: "unstage", files: [{ path: "src/a.ts", fingerprint: "f3", pick: { kind: "file" } }] },
    ])
  })

  it("puts a hidden change back to HEAD's version", async () => {
    runs.length = 0
    const change = { path: "gone.ts", status: "modified" as const, words: "…", fingerprint: "h1" }
    const { controller } = controllerWith([listOf([], { hidden: [change] })])
    controller.unstageHidden(change)
    await idle(controller)
    expect(runs).toEqual([
      { kind: "unstage", files: [{ path: "gone.ts", fingerprint: "h1", pick: { kind: "file" } }] },
    ])
  })

  it("says a refusal and reads both again when the file changed meanwhile", async () => {
    runs.length = 0
    outcomes.push({
      kind: "refused",
      reasons: ["src/a.ts changed since it was read; read it again"],
      changed: true,
    })
    const { controller, calls } = controllerWith([listOf([file()])])
    controller.toggleFile("src/a.ts")
    await idle(controller)
    expect(controller.problem.get()).toBe("src/a.ts changed since it was read; read it again")
    expect(calls.reloads).toBe(1)
  })

  it("says what git said when a tick fails", async () => {
    runs.length = 0
    outcomes.push({
      kind: "refused",
      reasons: ["a merge is under way in this folder"],
      changed: false,
    })
    const { controller, calls } = controllerWith([listOf([file()])])
    controller.toggleFile("src/a.ts")
    await idle(controller)
    expect(controller.problem.get()).toBe("Not staged: a merge is under way in this folder")
    expect(calls.reloads).toBe(0)
  })
})

/**
 * A click on a changed line's gutter cell as the viewer reports it: on its number, or on the
 * run's strip at the cell's left edge; with Shift or not.
 */
function clickNumber(
  controller: InstanceType<typeof StagingController>,
  key: string,
  side: "deletions" | "additions",
  lineNumber: number,
  { strip = false, shiftKey = false }: { strip?: boolean; shiftKey?: boolean } = {}
) {
  const left = 100
  controller.onLineNumberClick(
    {
      type: "diff-line",
      annotationSide: side,
      lineType: side === "deletions" ? "change-deletion" : "change-addition",
      lineNumber,
      numberElement: { getBoundingClientRect: () => ({ left }) },
      event: { shiftKey, clientX: strip ? left + 4 : left + 40 },
    },
    { type: "diff", item: { id: `diff:${key}` } }
  )
}

const kinds = () => runs.map((run) => run.kind)
const picksOf = (index: number) => {
  const run = runs[index]
  return run !== undefined && (run.kind === "stage" || run.kind === "unstage") ? run.files : []
}

describe("clicks on line numbers", () => {
  it("ticks the whole run on its strip, the line alone on its number", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()])])
    clickNumber(controller, "src/a.ts", "additions", 4, { strip: true })
    await idle(controller)
    clickNumber(controller, "src/a.ts", "deletions", 5)
    await idle(controller)
    expect(picksOf(0).map((pick) => pick.pick)).toEqual([
      {
        kind: "lines",
        mode: false,
        spans: [
          { side: "old", first: 4, last: 5 },
          { side: "new", first: 4, last: 4 },
        ],
      },
    ])
    // The number: old line 5 alone.
    expect(picksOf(1).map((pick) => pick.pick)).toEqual([
      { kind: "lines", mode: false, spans: [{ side: "old", first: 5, last: 5 }] },
    ])
  })

  it("takes the runs from the last click, across files, in one operation", async () => {
    runs.length = 0
    // a.ts (three runs), the binary file, b.ts (two runs): the diff's order. Read after the
    // first click: a.ts's last run staged.
    const lastRunStaged = file({
      staged: "partly",
      fingerprint: "f1",
      lines: { removed: 3, added: 2, stagedRemoved: 1, stagedAdded: 0 },
      stagedLines: { removed: [{ first: 21, last: 21 }], added: [] },
    })
    const { controller } = controllerWith([
      listOf([file(), binary(), fileB()]),
      listOf([lastRunStaged, binary(), fileB()]),
    ])
    clickNumber(controller, "src/a.ts", "deletions", 21, { strip: true })
    clickNumber(controller, "src/b.ts", "additions", 2, { strip: true, shiftKey: true })
    await idle(controller)
    expect(kinds()).toEqual(["stage", "stage"])
    // The range: a.ts's last run (already staged by the first click, so not sent again), the
    // binary file whole, b.ts's first run; not b.ts's second.
    expect(picksOf(1)).toEqual([
      { path: "src/art.png", fingerprint: "p0", pick: { kind: "file" } },
      {
        path: "src/b.ts",
        fingerprint: "b0",
        pick: {
          kind: "lines",
          mode: false,
          spans: [
            { side: "old", first: 2, last: 2 },
            { side: "new", first: 2, last: 2 },
          ],
        },
      },
    ])
  })

  it("takes the lines from the last line clicked with Shift, in one file", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()])])
    clickNumber(controller, "src/a.ts", "deletions", 4)
    clickNumber(controller, "src/a.ts", "additions", 6, { shiftKey: true })
    await idle(controller)
    // Old 4, 5, new 4, 6, in the order the diff shows them; the anchor's line goes again (it is
    // wanted staged, which changes nothing for a line already staged).
    expect(picksOf(1).map((pick) => pick.pick)).toEqual([
      {
        kind: "lines",
        mode: false,
        spans: [
          { side: "old", first: 4, last: 5 },
          { side: "new", first: 4, last: 4 },
          { side: "new", first: 6, last: 6 },
        ],
      },
    ])
  })

  it("starts afresh with Shift on a line of another file", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file(), fileB()])])
    clickNumber(controller, "src/a.ts", "deletions", 4)
    clickNumber(controller, "src/b.ts", "deletions", 9, { shiftKey: true })
    await idle(controller)
    expect(picksOf(1).map((pick) => pick.path)).toEqual(["src/b.ts"])
    expect(picksOf(1)[0]?.pick).toEqual({
      kind: "lines",
      mode: false,
      spans: [{ side: "old", first: 9, last: 9 }],
    })
  })

  it("follows the order the diff shows, not the core's, for a range of runs", async () => {
    runs.length = 0
    // The core lists the new file between a.ts and b.ts (it was ticked whole and is in git's
    // list now); the diff on screen still shows it last, after b.ts.
    const { controller } = controllerWith([
      listOf([file(), added({ staged: "all", untracked: false }), fileB()]),
    ])
    clickNumber(controller, "src/a.ts", "deletions", 21, { strip: true })
    clickNumber(controller, "src/b.ts", "additions", 2, { strip: true, shiftKey: true })
    await idle(controller)
    // a.ts's run again (the list read back here does not have it staged) and b.ts's first run:
    // not the new file, which the diff shows after b.ts.
    expect(picksOf(1).map((pick) => pick.path)).toEqual(["src/a.ts", "src/b.ts"])
  })

  it("leaves out a file of a range whose diff is older, and says so", async () => {
    runs.length = 0
    const older = binary()
    const stale = fileB({ worktreeBlob: "e".repeat(40) })
    const lastRunStaged = file({
      staged: "partly",
      fingerprint: "f1",
      lines: { removed: 3, added: 2, stagedRemoved: 1, stagedAdded: 0 },
      stagedLines: { removed: [{ first: 21, last: 21 }], added: [] },
    })
    const { controller, calls } = controllerWith([
      listOf([file(), older, stale]),
      listOf([lastRunStaged, older, stale]),
    ])
    clickNumber(controller, "src/a.ts", "deletions", 21, { strip: true })
    clickNumber(controller, "src/b.ts", "additions", 9, { strip: true, shiftKey: true })
    await idle(controller)
    expect(picksOf(1).map((pick) => pick.path)).toEqual(["src/art.png"])
    expect(controller.problem.get()).toBe(
      "src/b.ts was left out of the range: the diff on screen is older than the file; it is read again"
    )
    expect(calls.reloads).toBe(1)
  })
})

describe("Shift on the list's boxes", () => {
  it("takes the files from the last box to the state it left, in the list's order", async () => {
    runs.length = 0
    const staged = file({ staged: "all", fingerprint: "f9" })
    // Listed by path: src/a.ts, src/art.png, src/b.ts.
    const { controller } = controllerWith([
      listOf([staged, binary({ staged: "all" }), fileB({ staged: "partly" })]),
      listOf([
        file({ fingerprint: "f9b" }),
        binary({ staged: "all" }),
        fileB({ staged: "partly" }),
      ]),
    ])
    controller.clickFile("src/a.ts")
    controller.clickFile("src/b.ts", true)
    await idle(controller)
    // The first box unticked a.ts; the range unticks the rest that has anything staged.
    expect(kinds()).toEqual(["unstage", "unstage"])
    expect(picksOf(1).map((pick) => pick.path)).toEqual(["src/art.png", "src/b.ts"])
  })

  it("asks for a path once when a range takes both of its records", async () => {
    runs.length = 0
    // src/b.ts twice: its deletion staged while the file is still there (two records), both
    // left as they are by the range's staging; then the untracked one.
    const deletion = fileB({ status: "deleted", staged: "none", fingerprint: "bd" })
    const untracked = fileB({ untracked: true, staged: "none", fingerprint: "bu" })
    const { controller } = controllerWith([listOf([file(), deletion, untracked])])
    controller.clickFile("src/a.ts")
    controller.clickFile("src/b.ts#2", true)
    await idle(controller)
    // a.ts again (the list read back here still has it unstaged), and src/b.ts once.
    expect(picksOf(1).map((pick) => pick.path)).toEqual(["src/a.ts", "src/b.ts"])
  })

  it("is a plain click when the last click was not a file's box", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file(), fileB()])])
    clickNumber(controller, "src/a.ts", "deletions", 4)
    controller.clickFile("src/b.ts", true)
    await idle(controller)
    expect(picksOf(1)).toEqual([{ path: "src/b.ts", fingerprint: "b0", pick: { kind: "file" } }])
  })

  it("takes the files between in the order the list shows them (a tree's)", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([file(), binary(), fileB()]),
      listOf([file(), binary(), fileB({ staged: "all", fingerprint: "b1" })]),
    ])
    // Shown in another order than by path, art.png (between them by path) not among them.
    const shown = ["src/b.ts", "src/a.ts", "src/art.png"]
    controller.clickFile("src/b.ts", false, shown)
    controller.clickFile("src/a.ts", true, shown)
    await idle(controller)
    expect(kinds()).toEqual(["stage", "stage"])
    expect(picksOf(1).map((pick) => pick.path)).toEqual(["src/a.ts"])
  })

  it("is a plain click when the last box is not shown any more (its folder folded)", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file(), binary(), fileB()])])
    controller.clickFile("src/a.ts")
    controller.clickFile("src/b.ts", true, ["src/art.png", "src/b.ts"])
    await idle(controller)
    expect(picksOf(1)).toEqual([{ path: "src/b.ts", fingerprint: "b0", pick: { kind: "file" } }])
  })
})

describe("the box at the head of the list", () => {
  it("stages every file not staged whole in one operation, faint until it is through", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([file({ staged: "all" }), binary(), fileB({ staged: "partly" })]),
    ])
    controller.clickAll()
    expect([...controller.pending.get().keys()]).toEqual(
      expect.arrayContaining([HEAD_BOX, "src/a.ts", "src/art.png", "src/b.ts"])
    )
    await idle(controller)
    expect(runs).toEqual([
      {
        kind: "stage",
        files: [
          { path: "src/art.png", fingerprint: "p0", pick: { kind: "file" } },
          { path: "src/b.ts", fingerprint: "b0", pick: { kind: "file" } },
        ],
      },
    ])
  })

  it("unstages everything when every file is staged, the hidden changes too", async () => {
    runs.length = 0
    const change = { path: "gone.ts", status: "modified" as const, words: "…", fingerprint: "h1" }
    const { controller } = controllerWith([
      listOf([file({ staged: "all" }), fileB({ staged: "all" })], { hidden: [change] }),
    ])
    controller.clickAll()
    await idle(controller)
    expect(runs).toEqual([
      {
        kind: "unstage",
        files: [
          { path: "src/a.ts", fingerprint: "f0", pick: { kind: "file" } },
          { path: "src/b.ts", fingerprint: "b0", pick: { kind: "file" } },
          { path: "gone.ts", fingerprint: "h1", pick: { kind: "file" } },
        ],
      },
    ])
  })

  it("is decided on the list read after the tick before it", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([file(), fileB({ staged: "all" })]),
      listOf([file({ staged: "all", fingerprint: "f1" }), fileB({ staged: "all" })]),
    ])
    // a.ts ticked, then the head box: by then every file is staged, so it unstages them all.
    controller.toggleFile("src/a.ts")
    controller.clickAll()
    await idle(controller)
    expect(kinds()).toEqual(["stage", "unstage"])
    expect(picksOf(1).map((pick) => [pick.path, pick.fingerprint])).toEqual([
      ["src/a.ts", "f1"],
      ["src/b.ts", "b0"],
    ])
  })
})

describe("the run strips", () => {
  it("marks each line with its run's state, and the run's first line", () => {
    const staged = file({
      staged: "partly",
      lines: { removed: 3, added: 2, stagedRemoved: 2, stagedAdded: 0 },
      stagedLines: {
        removed: [
          { first: 4, last: 4 },
          { first: 21, last: 21 },
        ],
        added: [],
      },
    })
    const { controller } = controllerWith([listOf([staged])])
    const marks = controller.marksFor(fileDiff)
    const at = (side: "deletions" | "additions", number: number) => {
      const line = changedLines(fileDiff).find(
        (candidate) => candidate.side === side && candidate.lineNumber === number
      )
      return line === undefined ? undefined : marks?.runs[side].get(line.lineIndex)
    }
    // Old 4, 5 and new 4: one run, one of three staged; new 6 alone, not staged; old 21 alone,
    // staged.
    expect(at("deletions", 4)).toEqual({ first: true, run: "some" })
    expect(at("deletions", 5)).toEqual({ first: false, run: "some" })
    expect(at("additions", 4)).toEqual({ first: false, run: "some" })
    expect(at("additions", 6)).toEqual({ first: true, run: "none" })
    expect(at("deletions", 21)).toEqual({ first: true, run: "all" })
  })
})

describe("a file only ticked whole", () => {
  it("is ticked whole by a click on any of its line numbers or its strip", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([added()]),
      listOf([added({ staged: "all", untracked: false, fingerprint: "n1" })]),
    ])
    clickNumber(controller, "src/new.ts", "additions", 2)
    clickNumber(controller, "src/new.ts", "additions", 1, { strip: true })
    await idle(controller)
    expect(runs).toEqual([
      { kind: "stage", files: [{ path: "src/new.ts", fingerprint: "n0", pick: { kind: "file" } }] },
      {
        kind: "unstage",
        files: [{ path: "src/new.ts", fingerprint: "n1", pick: { kind: "file" } }],
      },
    ])
  })

  it("is one run, the file's, marked from its first line", () => {
    const { controller } = controllerWith([listOf([added({ staged: "partly" })])])
    const marks = controller.marksFor(newFile.fileDiff)
    expect(marks?.whole).toBe(true)
    expect([...(marks?.runs.additions.values() ?? [])]).toEqual([
      { first: true, run: "some" },
      { first: false, run: "some" },
    ])
    expect(marks?.staged.additions.size).toBe(0)
  })
})

/** A drag on src/a.ts from a removed line to an added one. */
const range = (from: number, to: number, staging = true) => ({
  key: "src/a.ts",
  from: { side: "deletions" as const, lineNumber: from },
  to: { side: "additions" as const, lineNumber: to },
  staging,
})

describe("lines dragged over", () => {
  it("stages every changed line between, in the diff's order, in one operation", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()])])
    // From old 5 to new 6: old 5, new 4, new 6 (old 4 comes before old 5).
    controller.sendDrag(range(5, 6), fileDiff)
    expect(controller.pending.get().get("src/a.ts")?.lines).toEqual([
      { side: "deletions", lineNumber: 5 },
      { side: "additions", lineNumber: 4 },
      { side: "additions", lineNumber: 6 },
    ])
    await idle(controller)
    expect(picksOf(0).map((pick) => pick.pick)).toEqual([
      {
        kind: "lines",
        mode: false,
        spans: [
          { side: "old", first: 5, last: 5 },
          { side: "new", first: 4, last: 4 },
          { side: "new", first: 6, last: 6 },
        ],
      },
    ])
  })

  it("draws the lines as the press made them, not faint, until the tick is through", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()])])
    controller.sendDrag(range(5, 4), fileDiff)
    const marks = controller.marksFor(fileDiff)
    const indexOf = (side: "deletions" | "additions", number: number) =>
      changedLines(fileDiff).find((line) => line.side === side && line.lineNumber === number)
        ?.lineIndex ?? -1
    // Old 5 and new 4 drawn staged at once; neither faint; their run partly staged.
    expect(marks?.staged.deletions.has(indexOf("deletions", 5))).toBe(true)
    expect(marks?.staged.additions.has(indexOf("additions", 4))).toBe(true)
    expect(marks?.staged.deletions.has(indexOf("deletions", 4))).toBe(false)
    expect(marks?.pending.deletions.size).toBe(0)
    expect(marks?.pending.additions.size).toBe(0)
    expect(marks?.runs.deletions.get(indexOf("deletions", 4))?.run).toBe("some")
    await idle(controller)
  })

  it("draws a whole file as the press made it until the tick is through", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([added()])])
    controller.sendDrag(
      {
        key: "src/new.ts",
        from: { side: "additions", lineNumber: 1 },
        to: { side: "additions", lineNumber: 1 },
        staging: true,
      },
      newFile.fileDiff
    )
    const marks = controller.marksFor(newFile.fileDiff)
    expect([...(marks?.runs.additions.values() ?? [])].map((row) => row.run)).toEqual([
      "all",
      "all",
    ])
    expect(marks?.pending.additions.size).toBe(0)
    await idle(controller)
  })

  it("leaves out the lines already as the first one was made", async () => {
    runs.length = 0
    const partly = file({
      staged: "partly",
      lines: { removed: 3, added: 2, stagedRemoved: 1, stagedAdded: 1 },
      stagedLines: { removed: [{ first: 4, last: 4 }], added: [{ first: 4, last: 4 }] },
    })
    const { controller } = controllerWith([listOf([partly])])
    // Unstaging from old 4 to new 6: only old 4 and new 4 are staged.
    controller.sendDrag(range(4, 6, false), fileDiff)
    await idle(controller)
    expect(kinds()).toEqual(["unstage"])
    expect(picksOf(0).map((pick) => pick.pick)).toEqual([
      {
        kind: "lines",
        mode: false,
        spans: [
          { side: "old", first: 4, last: 4 },
          { side: "new", first: 4, last: 4 },
        ],
      },
    ])
  })

  it("sends nothing when the diff was read again since the lines were dragged over", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()])])
    const [reread] = parsePatch(PATCH)
    if (reread === undefined) throw new Error("the sample patch did not parse")
    controller.sendDrag(range(4, 6), reread.fileDiff)
    await idle(controller)
    expect(runs).toEqual([])
    expect(controller.problem.get()).toMatch(/read again while the lines were dragged over/)
  })

  it("takes the whole of a file only ticked whole", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([added()])])
    controller.sendDrag(
      {
        key: "src/new.ts",
        from: { side: "additions", lineNumber: 1 },
        to: { side: "additions", lineNumber: 2 },
        staging: true,
      },
      newFile.fileDiff
    )
    expect(controller.pending.get().get("src/new.ts")?.whole).toBe(true)
    await idle(controller)
    expect(runs).toEqual([
      { kind: "stage", files: [{ path: "src/new.ts", fingerprint: "n0", pick: { kind: "file" } }] },
    ])
  })

  it("is taken whole when Shift follows it, from where it ended", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()])])
    controller.sendDrag(range(4, 4), fileDiff)
    clickNumber(controller, "src/a.ts", "additions", 6, { shiftKey: true })
    await idle(controller)
    expect(kinds()).toEqual(["stage", "stage"])
    // From new 4 (where the drag ended) to new 6.
    expect(picksOf(1).map((pick) => pick.pick)).toEqual([
      {
        kind: "lines",
        mode: false,
        spans: [
          { side: "new", first: 4, last: 4 },
          { side: "new", first: 6, last: 6 },
        ],
      },
    ])
  })
})

describe("the permission row", () => {
  it("is drawn for a file whose lines and permissions both changed, at once as pressed", async () => {
    runs.length = 0
    const both = file({ mode: { old: "100644", new: "100755", staged: false } })
    const { controller } = controllerWith([listOf([both])])
    expect(controller.marksFor(fileDiff)?.above).toEqual({
      kind: "mode",
      staged: false,
      pending: false,
      text: "Permissions 100644 → 100755",
    })
    controller.toggleMode("src/a.ts")
    const above = controller.marksFor(fileDiff)?.above
    expect(above?.kind === "mode" && above.staged).toBe(true)
    await idle(controller)
    expect(picksOf(0).map((pick) => pick.pick)).toEqual([{ kind: "lines", spans: [], mode: true }])
  })

  it("is not drawn for a file only ticked whole (its one row is the file's)", () => {
    const { controller } = controllerWith([
      listOf([added({ mode: { old: "100644", new: "100755", staged: false } })]),
    ])
    expect(controller.marksFor(newFile.fileDiff)?.above).toBeUndefined()
  })
})

describe("while nothing can be ticked", () => {
  it("draws no switch and sends nothing for a press on a line number or a strip", async () => {
    runs.length = 0
    const both = file({ mode: { old: "100644", new: "100755", staged: false } })
    const { controller } = controllerWith([
      listOf([both], { blockers: ["a merge is under way in this folder"] }),
    ])
    const marks = controller.marksFor(fileDiff)
    expect(marks?.plain).toBe(true)
    expect(marks?.runs.deletions.size).toBe(0)
    expect(marks?.runs.additions.size).toBe(0)
    // The permission change is said, with no switch.
    expect(marks?.above).toEqual({ kind: "says", text: "Permissions 100644 → 100755" })
    clickNumber(controller, "src/a.ts", "deletions", 4)
    clickNumber(controller, "src/a.ts", "deletions", 4, { strip: true })
    await idle(controller)
    expect(runs).toEqual([])
  })
})

describe("a file whose staged content matches none of its lines", () => {
  it("says so in a row above its lines", () => {
    const { controller } = controllerWith([
      listOf([
        added({
          staged: "partly",
          untracked: false,
          whole: { reason: "unreproducible", words: "staged, then changed again" },
        }),
      ]),
    ])
    const above = controller.marksFor(newFile.fileDiff)?.above
    expect(above?.kind).toBe("says")
    expect(above?.kind === "says" && above.text).toMatch(/matches none of these lines/)
  })

  it("is the only file only ticked whole that has that row", () => {
    const { controller } = controllerWith([listOf([added()])])
    expect(controller.marksFor(newFile.fileDiff)?.above).toBeUndefined()
  })
})

/**
 * Every state the list's box of src/a.ts is drawn in, from now on, without repeats: read once
 * the changes of one moment are all in (as a render sees them, after the stores it reads).
 */
function watchBox(controller: InstanceType<typeof StagingController>) {
  const seen: Array<string> = []
  const read = () => {
    const state = controller.listState("src/a.ts")
    const text = state === undefined ? "gone" : `${state.staged}${state.faint ? " faint" : ""}`
    if (seen.at(-1) !== text) seen.push(text)
  }
  let queued = false
  const note = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      read()
    })
  }
  read()
  controller.pending.subscribe(note)
  controller.data.subscribe(note)
  return seen
}

// What the core reads back after old 5 and new 4 were staged.
const twoStaged = () =>
  file({
    staged: "partly",
    fingerprint: "f1",
    lines: { removed: 3, added: 2, stagedRemoved: 1, stagedAdded: 1 },
    stagedLines: { removed: [{ first: 5, last: 5 }], added: [{ first: 4, last: 4 }] },
  })

describe("the list's box while a tick is on its way", () => {
  it("goes straight to the outcome of a press on a line number, never faint, never back", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()]), listOf([twoStaged()])])
    const seen = watchBox(controller)
    controller.sendDrag(range(5, 4), fileDiff)
    await idle(controller)
    expect(seen).toEqual(["none", "partly"])
    expect(controller.headState()).toBe("mixed")
  })

  it("changes once for a run's strip, after the list is read back, never faint", async () => {
    runs.length = 0
    const runStaged = file({
      staged: "partly",
      fingerprint: "f1",
      lines: { removed: 3, added: 2, stagedRemoved: 2, stagedAdded: 1 },
      stagedLines: { removed: [{ first: 4, last: 5 }], added: [{ first: 4, last: 4 }] },
    })
    const { controller } = controllerWith([listOf([file()]), listOf([runStaged])])
    const seen = watchBox(controller)
    clickNumber(controller, "src/a.ts", "deletions", 4, { strip: true })
    await idle(controller)
    expect(seen).toEqual(["none", "partly"])
  })

  it("is faint while a tick asked for in the list is on its way, then the outcome", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([file()]),
      listOf([file({ staged: "all", fingerprint: "f1" })]),
    ])
    const seen = watchBox(controller)
    controller.clickFile("src/a.ts")
    await idle(controller)
    expect(seen).toEqual(["none", "none faint", "all"])
  })
})

/** A file in a folder below src. */
const deep = (over: Partial<UncommittedFile> = {}) =>
  file({ path: "src/deep/c.ts", fingerprint: "c0", ...over })

/** Each folder's box as drawn, by path, with a mark for the faint one. */
const boxes = (controller: InstanceType<typeof StagingController>) =>
  Object.fromEntries(
    [...controller.folderStates()].map(([folder, box]) => [
      folder,
      controller.pending.get().has(folderBoxKey(folder)) ? `${box} faint` : box,
    ])
  )

describe("a folder's box in the tree", () => {
  it("stages every file in it not staged whole, in one operation, faint until through", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([file({ staged: "all" }), binary(), fileB({ staged: "partly" }), deep()]),
      listOf([
        file({ staged: "all" }),
        binary({ staged: "all", fingerprint: "p1" }),
        fileB({ staged: "all", fingerprint: "b1" }),
        deep({ staged: "all", fingerprint: "c1" }),
      ]),
    ])
    expect(boxes(controller)).toEqual({ src: "mixed", "src/deep": "unchecked" })
    controller.clickFolder("src")
    // The folder's box, the folder in it and every file in them are faint.
    expect([...controller.pending.get().keys()].toSorted()).toEqual(
      [
        folderBoxKey("src"),
        folderBoxKey("src/deep"),
        "src/a.ts",
        "src/art.png",
        "src/b.ts",
        "src/deep/c.ts",
      ].toSorted()
    )
    expect(boxes(controller)).toEqual({ src: "mixed faint", "src/deep": "unchecked faint" })
    expect(controller.listState("src/deep/c.ts")).toEqual({ staged: "none", faint: true })
    await idle(controller)
    expect(runs).toEqual([
      {
        kind: "stage",
        files: [
          { path: "src/art.png", fingerprint: "p0", pick: { kind: "file" } },
          { path: "src/b.ts", fingerprint: "b0", pick: { kind: "file" } },
          { path: "src/deep/c.ts", fingerprint: "c0", pick: { kind: "file" } },
        ],
      },
    ])
    expect(boxes(controller)).toEqual({ src: "checked", "src/deep": "checked" })
  })

  it("unstages every file in it when every one is staged whole, nothing outside it", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([file(), deep({ staged: "all" }), deep({ path: "src/deep/d.ts", staged: "all" })]),
    ])
    controller.clickFolder("src/deep")
    // The folder around it is not taken whole: drawn as it was until the list is read back.
    expect(boxes(controller)).toEqual({ src: "mixed", "src/deep": "checked faint" })
    expect(controller.listState("src/a.ts")).toEqual({ staged: "none", faint: false })
    await idle(controller)
    expect(runs).toEqual([
      {
        kind: "unstage",
        files: [
          { path: "src/deep/c.ts", fingerprint: "c0", pick: { kind: "file" } },
          { path: "src/deep/d.ts", fingerprint: "c0", pick: { kind: "file" } },
        ],
      },
    ])
  })

  it("is decided on the list read after the tick before it", async () => {
    runs.length = 0
    const { controller } = controllerWith([
      listOf([deep(), deep({ path: "src/deep/d.ts", staged: "all", fingerprint: "d0" })]),
      listOf([
        deep({ staged: "all", fingerprint: "c1" }),
        deep({ path: "src/deep/d.ts", staged: "all", fingerprint: "d0" }),
      ]),
    ])
    // c.ts ticked first, then the folder: by then every file in it is staged.
    controller.clickFile("src/deep/c.ts")
    controller.clickFolder("src/deep")
    await idle(controller)
    expect(kinds()).toEqual(["stage", "unstage"])
    expect(picksOf(1).map((pick) => [pick.path, pick.fingerprint])).toEqual([
      ["src/deep/c.ts", "c1"],
      ["src/deep/d.ts", "d0"],
    ])
  })

  it("sends nothing when there is nothing to change in it", async () => {
    runs.length = 0
    const conflicted = deep({
      status: "unmerged",
      staged: "all",
      whole: { reason: "conflicted", words: "unresolved conflicts" },
      lines: null,
    })
    const { controller } = controllerWith([listOf([file(), conflicted])])
    controller.clickFolder("src/deep")
    await idle(controller)
    expect(runs).toEqual([])
  })

  it("is faint with every folder while the head box's tick is on its way", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file(), deep()])])
    controller.clickAll()
    expect(boxes(controller)).toEqual({ src: "unchecked faint", "src/deep": "unchecked faint" })
    await idle(controller)
  })

  it("is not where a Shift-click on a file's box starts from", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file(), binary(), fileB()])])
    controller.clickFolder("src")
    controller.clickFile("src/b.ts", true)
    await idle(controller)
    // The folder's own operation, then src/b.ts alone, as a plain click.
    expect(picksOf(1)).toEqual([{ path: "src/b.ts", fingerprint: "b0", pick: { kind: "file" } }])
  })

  it("starts no range for a Shift-click after it, nor does the head box", async () => {
    for (const between of ["folder", "all"] as const) {
      runs.length = 0
      const { controller } = controllerWith([listOf([file(), binary(), fileB()])])
      controller.clickFile("src/a.ts")
      if (between === "folder") controller.clickFolder("src")
      else controller.clickAll()
      controller.clickFile("src/b.ts", true)
      await idle(controller)
      // Not a.ts to b.ts: b.ts alone, as a plain click.
      expect(picksOf(2)).toEqual([{ path: "src/b.ts", fingerprint: "b0", pick: { kind: "file" } }])
    }
  })

  it("shows a press on a line number in a file in it at once, never faint", async () => {
    runs.length = 0
    const { controller } = controllerWith([listOf([file()]), listOf([twoStaged()])])
    expect(boxes(controller)).toEqual({ src: "unchecked" })
    controller.sendDrag(range(5, 4), fileDiff)
    expect(boxes(controller)).toEqual({ src: "mixed" })
    await idle(controller)
    expect(boxes(controller)).toEqual({ src: "mixed" })
  })
})

describe("a list read again", () => {
  it("redraws nothing when only the stamp of its index is new", () => {
    const first = listOf([file()])
    const { controller } = controllerWith([first])
    const changes = { count: 0 }
    controller.data.subscribe(() => {
      changes.count += 1
    })
    // As the query keeps it: every part the same as before, the stamp new.
    controller.setData({ ...first, indexStamp: "new" })
    expect(changes.count).toBe(0)
    controller.setData({ ...first, files: [file({ staged: "all" })] })
    expect(changes.count).toBe(1)
  })
})
