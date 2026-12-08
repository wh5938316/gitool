import { describe, expect, it } from "vitest"

import {
  boxOf,
  byLines,
  decodeFileLines,
  diffMatches,
  folderBoxes,
  folderPress,
  headBox,
  headPress,
  headerBlobs,
  isStaged,
  itemIdOfKey,
  lineStanding,
  recordKeys,
  summarize,
} from "@/features/staging/model"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"
import type { UncommittedFile } from "@/lib/bindings/UncommittedFile"

const HEAD = "a".repeat(40)
const WORK = "b".repeat(40)

const file = (over: Partial<UncommittedFile> = {}): UncommittedFile => ({
  path: "src/a.ts",
  status: "modified",
  untracked: false,
  whole: null,
  staged: "none",
  lines: { removed: 3, added: 4, stagedRemoved: 0, stagedAdded: 0 },
  mode: null,
  stagedLines: null,
  stagedLinesOnRequest: false,
  headBlob: HEAD,
  worktreeBlob: WORK,
  fingerprint: "0123456789abcdef",
  ...over,
})

describe("recordKeys", () => {
  it("is the path, numbered from the second time a path comes", () => {
    expect(recordKeys(["a.txt", "b.txt", "a.txt", "a.txt"])).toEqual([
      "a.txt",
      "b.txt",
      "a.txt#2",
      "a.txt#3",
    ])
  })

  it("names the diff's item for the same section", () => {
    // The diff numbers a second section of one path the same way (`assignUniqueIds`).
    expect(itemIdOfKey("a.txt")).toBe("diff:a.txt")
    expect(itemIdOfKey("a.txt#2")).toBe("diff:a.txt#2")
  })
})

describe("boxes and standing", () => {
  it("draws all, some and none of a file", () => {
    expect(boxOf("all")).toBe("checked")
    expect(boxOf("partly")).toBe("mixed")
    expect(boxOf("none")).toBe("unchecked")
  })

  it("reads a file by lines only when the core says so", () => {
    expect(byLines(file())).toBe(true)
    expect(
      byLines(file({ whole: { reason: "binary", words: "a binary file" }, lines: null }))
    ).toBe(false)
    // A new file with text has line counts but is whole only.
    expect(byLines(file({ whole: { reason: "added", words: "a new file" } }))).toBe(false)
  })

  it("knows none, all, the lines given, or not yet", () => {
    expect(lineStanding(file(), undefined)).toEqual({ kind: "none" })
    const all = file({ lines: { removed: 3, added: 4, stagedRemoved: 3, stagedAdded: 4 } })
    expect(lineStanding(all, undefined)).toEqual({ kind: "all" })
    const lines = { removed: [{ first: 2, last: 3 }], added: [{ first: 7, last: 7 }] }
    const some = file({
      staged: "partly",
      lines: { removed: 3, added: 4, stagedRemoved: 2, stagedAdded: 1 },
      stagedLines: lines,
    })
    const standing = lineStanding(some, undefined)
    expect(standing).toEqual({ kind: "some", lines })
    expect(isStaged(standing, { side: "deletions", lineNumber: 3 })).toBe(true)
    expect(isStaged(standing, { side: "additions", lineNumber: 3 })).toBe(false)
    expect(isStaged(standing, { side: "additions", lineNumber: 7 })).toBe(true)
    const many = file({
      staged: "partly",
      lines: { removed: 300, added: 300, stagedRemoved: 100, stagedAdded: 100 },
      stagedLinesOnRequest: true,
    })
    expect(lineStanding(many, undefined)).toEqual({ kind: "unknown" })
    expect(isStaged({ kind: "unknown" }, { side: "additions", lineNumber: 1 })).toBeUndefined()
    expect(lineStanding(many, lines)).toEqual({ kind: "some", lines })
  })
})

describe("the diff on screen against the core's read", () => {
  const header = `diff --git a/src/a.ts b/src/a.ts\nindex ${HEAD}..${WORK} 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n`

  it("reads both blobs off the index line", () => {
    expect(headerBlobs(header)).toEqual({ old: HEAD, new: WORK })
    expect(headerBlobs("diff --git a/x b/x\nold mode 100644\nnew mode 100755\n")).toBeUndefined()
  })

  it("matches only the same versions", () => {
    expect(diffMatches(file(), header)).toBe(true)
    expect(diffMatches(file({ worktreeBlob: "c".repeat(40) }), header)).toBe(false)
    expect(diffMatches(file({ headBlob: "c".repeat(40) }), header)).toBe(false)
    expect(diffMatches(file(), "diff --git a/x b/x\n")).toBe(false)
    // A file HEAD does not have: the diff's zeros stand for none.
    const added = `diff --git a/n b/n\nnew file mode 100644\nindex ${"0".repeat(40)}..${WORK}\n`
    expect(diffMatches(file({ headBlob: null }), added)).toBe(true)
  })
})

const bytes = (...values: Array<number>) => new Uint8Array(values).buffer

describe("decodeFileLines", () => {
  it("reads the core's compact form", () => {
    const fingerprint = Array.from(new TextEncoder().encode("0123456789abcdef"))
    // Removed: one run, 4..5. Added: 2..2, then 5..6 (3 past 2, one line beyond its first).
    const raw = bytes(1, ...fingerprint, 1, 4, 1, 2, 2, 0, 3, 1)
    expect(decodeFileLines(raw)).toEqual({
      fingerprint: "0123456789abcdef",
      lines: {
        removed: [{ first: 4, last: 5 }],
        added: [
          { first: 2, last: 2 },
          { first: 5, last: 6 },
        ],
      },
    })
  })

  it("reads numbers of more than one byte, and refuses what it does not know", () => {
    const fingerprint = Array.from({ length: 16 }, () => 48)
    // 300 is 0xAC 0x02 in LEB128.
    const raw = bytes(1, ...fingerprint, 1, 0xac, 0x02, 0, 0)
    expect(decodeFileLines(raw).lines.removed).toEqual([{ first: 300, last: 300 }])
    expect(() => decodeFileLines(bytes(2, ...fingerprint, 0, 0))).toThrow(/version 2/)
    expect(() => decodeFileLines(bytes(1, ...fingerprint, 1))).toThrow(/too soon/)
  })
})

describe("summarize", () => {
  it("counts the staged files, the hidden ones included", () => {
    const data: Uncommitted = {
      folder: "/r",
      head: HEAD,
      branch: "main",
      blockers: [],
      files: [
        file({
          staged: "partly",
          lines: { removed: 3, added: 4, stagedRemoved: 1, stagedAdded: 2 },
        }),
        file({ path: "b.ts" }),
        file({
          path: "new.ts",
          status: "added",
          staged: "all",
          whole: { reason: "added", words: "a new file" },
          lines: { removed: 0, added: 5, stagedRemoved: null, stagedAdded: null },
        }),
      ],
      hidden: [{ path: "gone.ts", status: "modified", words: "changed back", fingerprint: "x" }],
    }
    expect(summarize(data)).toEqual({ stagedFiles: 3, files: 4, hidden: 1 })
  })

  it("does not count a file with unresolved conflicts as staged", () => {
    const conflicted = file({
      path: "both.txt",
      status: "unmerged",
      staged: "partly",
      whole: { reason: "conflicted", words: "unresolved conflicts" },
      lines: null,
    })
    const data: Uncommitted = {
      folder: "/r",
      head: HEAD,
      branch: "main",
      blockers: ["1 file has unresolved conflicts"],
      files: [conflicted],
      hidden: [],
    }
    expect(summarize(data)).toEqual({ stagedFiles: 0, files: 1, hidden: 0 })
  })
})

const list = (files: Array<UncommittedFile>, hidden: Uncommitted["hidden"] = []): Uncommitted => ({
  folder: "/r",
  head: HEAD,
  branch: "main",
  blockers: [],
  files,
  hidden,
})

describe("the box at the head of the list", () => {
  const gone = {
    path: "gone.ts",
    status: "modified" as const,
    words: "changed back",
    fingerprint: "h1",
  }

  it("is unticked while nothing is staged, ticked once every file is staged whole, partly else", () => {
    expect(headBox(list([file(), file({ path: "b.ts" })]))).toBe("unchecked")
    expect(headBox(list([file({ staged: "all" }), file({ path: "b.ts", staged: "all" })]))).toBe(
      "checked"
    )
    expect(headBox(list([file({ staged: "all" }), file({ path: "b.ts" })]))).toBe("mixed")
    // A file partly staged is not staged whole.
    expect(headBox(list([file({ staged: "partly" })]))).toBe("mixed")
  })

  it("counts the staged changes the files no longer show as staged", () => {
    expect(headBox(list([file()], [gone]))).toBe("mixed")
    expect(headBox(list([file({ staged: "all" })], [gone]))).toBe("checked")
    expect(headBox(list([], [gone]))).toBe("checked")
  })

  it("is not there for an empty list", () => {
    expect(headBox(list([]))).toBeUndefined()
  })

  it("counts a file with unresolved conflicts as not staged, and leaves it out", () => {
    const conflicted = file({
      path: "both.txt",
      status: "unmerged",
      staged: "all",
      whole: { reason: "conflicted", words: "unresolved conflicts" },
      lines: null,
    })
    expect(headBox(list([conflicted]))).toBe("unchecked")
    expect(headPress(list([conflicted, file({ path: "b.ts" })])).files).toEqual([
      { path: "b.ts", fingerprint: "0123456789abcdef" },
    ])
  })

  it("stages every file not staged whole, unless every one is", () => {
    const press = headPress(
      list([
        file({ path: "a.ts", staged: "all", fingerprint: "fa" }),
        file({ path: "b.ts", staged: "partly", fingerprint: "fb" }),
        file({ path: "c.ts", fingerprint: "fc" }),
      ])
    )
    expect(press).toEqual({
      staging: true,
      files: [
        { path: "b.ts", fingerprint: "fb" },
        { path: "c.ts", fingerprint: "fc" },
      ],
    })
  })

  it("unstages everything staged when every file is, the hidden changes with them", () => {
    const press = headPress(
      list([file({ path: "a.ts", staged: "all", fingerprint: "fa" })], [gone])
    )
    expect(press).toEqual({
      staging: false,
      files: [
        { path: "a.ts", fingerprint: "fa" },
        { path: "gone.ts", fingerprint: "h1" },
      ],
    })
  })

  it("names each path once: two records of one path are one file", () => {
    // A deletion staged while the file is still there: the deletion, staged, and the file,
    // untracked, with one fingerprint.
    const deletion = file({ path: "twin.txt", status: "deleted", staged: "all", fingerprint: "t" })
    const untracked = file({ path: "twin.txt", status: "added", untracked: true, fingerprint: "t" })
    expect(headPress(list([deletion, untracked]))).toEqual({
      staging: true,
      files: [{ path: "twin.txt", fingerprint: "t" }],
    })
    expect(
      headPress(list([deletion, file({ path: "twin.txt", staged: "all", fingerprint: "t" })]))
    ).toEqual({ staging: false, files: [{ path: "twin.txt", fingerprint: "t" }] })
  })
})

/** A file with unresolved conflicts (git lists it staged, as the index has its stages). */
const conflicted = (path: string) =>
  file({
    path,
    status: "unmerged",
    staged: "all",
    whole: { reason: "conflicted", words: "unresolved conflicts" },
    lines: null,
  })

describe("a folder's box in the tree", () => {
  it("is the head box over the files in the folder, at any depth", () => {
    const boxes = folderBoxes([
      file({ path: "src/app.ts", staged: "all" }),
      file({ path: "src/login/form.tsx", staged: "all" }),
      file({ path: "src/login/style.css" }),
      file({ path: "src/login/deep/er/x.ts", staged: "all" }),
      file({ path: "assets/logo.png" }),
      file({ path: "top.ts", staged: "all" }),
    ])
    expect(Object.fromEntries(boxes)).toEqual({
      src: "mixed",
      "src/login": "mixed",
      "src/login/deep": "checked",
      "src/login/deep/er": "checked",
      assets: "unchecked",
    })
  })

  it("covers everything under the deepest folder of a row that stands for several", () => {
    // `crates/doc-extract` is one row (crates holds nothing else), by its deepest path.
    const files = [
      file({ path: "crates/doc-extract/src/lib.rs", staged: "all" }),
      file({ path: "crates/doc-extract/Cargo.toml", staged: "all" }),
    ]
    expect(folderBoxes(files).get("crates/doc-extract")).toBe("checked")
    expect(
      folderBoxes([...files, file({ path: "crates/doc-extract/README.md" })]).get(
        "crates/doc-extract"
      )
    ).toBe("mixed")
  })

  it("does not take a file whose name starts with the folder's", () => {
    const files = [file({ path: "src/login.ts", staged: "all" }), file({ path: "src/login/a.ts" })]
    expect(folderBoxes(files).get("src/login")).toBe("unchecked")
    expect(folderPress(list(files), "src/login").files.map((picked) => picked.path)).toEqual([
      "src/login/a.ts",
    ])
  })

  it("counts a partly staged file, or a file only ticked whole, by what is staged of it", () => {
    expect(folderBoxes([file({ path: "d/a.ts", staged: "partly" })]).get("d")).toBe("mixed")
    const binary = (staged: UncommittedFile["staged"]) =>
      file({
        path: "d/logo.png",
        staged,
        whole: { reason: "binary", words: "binary" },
        lines: null,
      })
    expect(folderBoxes([binary("all")]).get("d")).toBe("checked")
    expect(folderBoxes([binary("none")]).get("d")).toBe("unchecked")
  })

  it("counts a file with unresolved conflicts as not staged, and leaves it out", () => {
    expect(folderBoxes([conflicted("d/both.txt")]).get("d")).toBe("unchecked")
    const files = [conflicted("d/both.txt"), file({ path: "d/a.ts", staged: "all" })]
    expect(folderBoxes(files).get("d")).toBe("mixed")
    expect(folderPress(list(files), "d")).toEqual({ staging: true, files: [] })
    expect(folderPress(list([...files, file({ path: "d/b.ts", fingerprint: "fb" })]), "d")).toEqual(
      { staging: true, files: [{ path: "d/b.ts", fingerprint: "fb" }] }
    )
  })

  it("agrees with the head box over the same files", () => {
    const files = [
      file({ path: "a/x.ts", staged: "all" }),
      file({ path: "a/b/y.ts", staged: "partly" }),
      file({ path: "a/b/z.ts", staged: "all" }),
      file({ path: "c/w.ts" }),
    ]
    for (const [folder, box] of folderBoxes(files))
      expect(box).toBe(headBox(list(files.filter((shown) => shown.path.startsWith(`${folder}/`)))))
  })

  it("stages every file in it not staged whole, and only those", () => {
    const press = folderPress(
      list([
        file({ path: "src/a.ts", staged: "all", fingerprint: "fa" }),
        file({ path: "src/deep/b.ts", staged: "partly", fingerprint: "fb" }),
        file({ path: "src/c.ts", fingerprint: "fc" }),
        file({ path: "other/d.ts", fingerprint: "fd" }),
      ]),
      "src"
    )
    expect(press).toEqual({
      staging: true,
      files: [
        { path: "src/deep/b.ts", fingerprint: "fb" },
        { path: "src/c.ts", fingerprint: "fc" },
      ],
    })
  })

  it("unstages every file in it when every one is staged whole, and nothing outside it", () => {
    const gone = { path: "src/gone.ts", status: "modified" as const, words: "…", fingerprint: "h" }
    const press = folderPress(
      list(
        [
          file({ path: "src/a.ts", staged: "all", fingerprint: "fa" }),
          file({ path: "src/deep/b.ts", staged: "all", fingerprint: "fb" }),
          file({ path: "other/d.ts", staged: "all", fingerprint: "fd" }),
        ],
        [gone]
      ),
      "src"
    )
    // The staged change the files no longer show is not in the tree: it stays as it is.
    expect(press).toEqual({
      staging: false,
      files: [
        { path: "src/a.ts", fingerprint: "fa" },
        { path: "src/deep/b.ts", fingerprint: "fb" },
      ],
    })
  })

  it("names each path once: two records of one path are one file", () => {
    const deletion = file({
      path: "d/twin.txt",
      status: "deleted",
      staged: "all",
      fingerprint: "t",
    })
    const untracked = file({
      path: "d/twin.txt",
      status: "added",
      untracked: true,
      fingerprint: "t",
    })
    expect(folderBoxes([deletion, untracked]).get("d")).toBe("mixed")
    expect(folderPress(list([deletion, untracked]), "d")).toEqual({
      staging: true,
      files: [{ path: "d/twin.txt", fingerprint: "t" }],
    })
  })
})
