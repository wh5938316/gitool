import { describe, expect, it } from "vitest"

import {
  type TreeFile,
  type TreeRow,
  buildTree,
  fileName,
  filesOf,
  flattenTree,
  keptTop,
  shapeOf,
} from "@/features/diff/file-tree"

const files = (...paths: Array<string>): Array<TreeFile> =>
  paths.map((path) => ({ key: path, path }))

/** Each row as text: two spaces a level, folders with a slash and whether they are open. */
const drawn = (rows: ReadonlyArray<TreeRow>) =>
  rows.map((row) =>
    row.kind === "folder"
      ? `${"  ".repeat(row.depth)}${row.name}/${row.open ? "" : " (closed)"}`
      : `${"  ".repeat(row.depth)}${fileName(row.file.path)}`
  )

describe("the tree of changed files", () => {
  it("joins folders that hold no file and one folder into one row", () => {
    const tree = buildTree(
      files(
        "crates/doc-extract/src/lib.rs",
        "crates/doc-extract/src/parse.rs",
        "crates/doc-extract/doc/notes.md",
        "crates/doc-extract/Cargo.toml"
      )
    )
    expect(drawn(flattenTree(tree, new Set()))).toEqual([
      "crates/doc-extract/",
      "  doc/",
      "    notes.md",
      "  src/",
      "    lib.rs",
      "    parse.rs",
      "  Cargo.toml",
    ])
    // The joined row stands for its deepest folder: that is what is folded.
    expect(tree.folders[0]?.path).toBe("crates/doc-extract")
  })

  it("joins down to a folder that holds a file or more than one folder", () => {
    expect(drawn(flattenTree(buildTree(files("a/b/c/d.txt", "a/b/e.txt")), new Set()))).toEqual([
      "a/b/",
      "  c/",
      "    d.txt",
      "  e.txt",
    ])
    expect(drawn(flattenTree(buildTree(files("a/b/c/d/e.txt")), new Set()))).toEqual([
      "a/b/c/d/",
      "  e.txt",
    ])
  })

  it("puts folders before files, each by name in code unit order", () => {
    const rows = flattenTree(
      buildTree(files("b.txt", "a/z.txt", "README.md", "Zeta/x.txt", "a/b/y.txt", "_x.ts")),
      new Set()
    )
    expect(drawn(rows)).toEqual([
      "Zeta/",
      "  x.txt",
      "a/",
      "  b/",
      "    y.txt",
      "  z.txt",
      "README.md",
      "_x.ts",
      "b.txt",
    ])
  })

  it("keeps two records of one path, in the order given", () => {
    const twins = [
      { key: "twin.txt", path: "twin.txt" },
      { key: "twin.txt#2", path: "twin.txt" },
      { key: "a.txt", path: "a.txt" },
    ]
    const rows = flattenTree(buildTree(twins), new Set())
    expect(rows.map((row) => (row.kind === "file" ? row.file.key : row.path))).toEqual([
      "a.txt",
      "twin.txt",
      "twin.txt#2",
    ])
  })

  it("leaves out what is in a folded folder, and says the folder is closed", () => {
    const tree = buildTree(files("src/a.ts", "src/lib/b.ts", "src/lib/c.ts", "top.md"))
    expect(drawn(flattenTree(tree, new Set(["src/lib"])))).toEqual([
      "src/",
      "  lib/ (closed)",
      "  a.ts",
      "top.md",
    ])
    expect(drawn(flattenTree(tree, new Set(["src"])))).toEqual(["src/ (closed)", "top.md"])
  })

  it("is empty for no files", () => {
    expect(flattenTree(buildTree([]), new Set())).toEqual([])
  })
})

describe("a list's shape", () => {
  it("reads back the files it was made from, keys and paths", () => {
    const list = [
      { key: "a#2", path: "a" },
      { key: "dir/b.ts", path: "dir/b.ts" },
    ]
    expect(filesOf(shapeOf(list))).toEqual(list)
    expect(filesOf(shapeOf([]))).toEqual([])
  })

  it("is the same while only what the files say changes", () => {
    const before = [{ key: "a", path: "a", added: 0 }]
    const after = [{ key: "a", path: "a", added: 12 }]
    expect(shapeOf(after)).toBe(shapeOf(before))
  })
})

describe("keeping the row at the top in place", () => {
  const ROW = 26

  it("follows the top row when rows come in or go above it", () => {
    // Scrolled to row 3 ("d") and 10px into it; a row comes in above.
    expect(
      keptTop(["a", "b", "c", "d", "e"], ["a", "x", "b", "c", "d", "e"], 3 * ROW + 10, ROW)
    ).toBe(4 * ROW + 10)
    expect(keptTop(["a", "b", "c", "d", "e"], ["c", "d", "e"], 3 * ROW + 10, ROW)).toBe(ROW + 10)
  })

  it("leaves the list be when nothing above the top row changed", () => {
    expect(keptTop(["a", "b", "c", "d"], ["a", "b", "c"], ROW, ROW)).toBeUndefined()
    // A folder below the top folded: its rows go, the top row stays where it is.
    expect(keptTop(["a", "b", "c", "d"], ["a", "b"], ROW * 1.5, ROW)).toBeUndefined()
  })

  it("keeps a list at its top there", () => {
    expect(keptTop(["a", "b"], ["x", "a", "b"], 0, ROW)).toBeUndefined()
  })

  it("holds the next row still there when the top row went", () => {
    // "c" (the top row) went, "d" (one below it) is now row 1: it stays one row below the top.
    expect(keptTop(["a", "b", "c", "d", "e"], ["a", "d", "e"], 2 * ROW, ROW)).toBe(0)
    expect(
      keptTop(["a", "b", "c", "d", "e"], ["x", "y", "z", "a", "d", "e"], 2 * ROW + 4, ROW)
    ).toBe(3 * ROW + 4)
  })

  it("leaves the list be when none of its rows is left", () => {
    expect(keptTop(["a", "b"], ["x"], ROW, ROW)).toBeUndefined()
  })
})
