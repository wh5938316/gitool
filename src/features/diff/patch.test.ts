import { describe, expect, it } from "vitest"

import {
  assignUniqueIds,
  classifySection,
  highlightKey,
  parsePatch,
  parseSection,
  sectionHeader,
  splitPatchSections,
  toDiffItem,
} from "@/features/diff/patch"
import { isPlaceholder, withPlaceholderLine } from "@/features/diff/placeholder"

// Hand-written in the shape `git diff --no-color --no-ext-diff` prints.
const MODIFIED = `diff --git a/keep.ts b/keep.ts
index 422c2b7..55dce13 100644
--- a/keep.ts
+++ b/keep.ts
@@ -1,3 +1,3 @@
 a
-b
+B
 diff --git looks like a header but is a context line
`
const ADDED = `diff --git a/added.ts b/added.ts
new file mode 100644
index 0000000..3e75765
--- /dev/null
+++ b/added.ts
@@ -0,0 +1,2 @@
+one
+two
`
const EMPTY_ADDED = `diff --git a/empty.ts b/empty.ts
new file mode 100644
index 0000000..e69de29
`
const DELETED = `diff --git a/gone.ts b/gone.ts
deleted file mode 100644
index 3367afd..0000000
--- a/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
-old
`
const BINARY = `diff --git a/img.bin b/img.bin
index 88768ef..f68ed80 100644
Binary files a/img.bin and b/img.bin differ
`
const RENAMED = `diff --git a/move me.ts b/moved.ts
similarity index 100%
rename from move me.ts
rename to moved.ts
`
const RENAMED_CHANGED = `diff --git a/old.ts b/new.ts
similarity index 80%
rename from old.ts
rename to new.ts
index 1111111..2222222 100644
--- a/old.ts
+++ b/new.ts
@@ -1,2 +1,2 @@
 keep
-before
+after
`
const MODE = `diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`
/** What the backend sends for a file over the size limit: its header, without hunks. */
const TOO_LARGE = `diff --git a/huge.ts b/huge.ts
index 1234567..89abcde 100644
--- a/huge.ts
+++ b/huge.ts
`
const HUGE_WHOLE = `${TOO_LARGE}@@ -1,2 +1,2 @@
-a
+b
 c
`
const UNMERGED = `diff --cc conflict.ts
index 1111111,2222222..0000000
--- a/conflict.ts
+++ b/conflict.ts
@@@ -1,1 -1,1 +1,5 @@@
++<<<<<<< HEAD
 +ours
`

describe("splitPatchSections", () => {
  it("cuts at file headers only, never at content that looks like one", () => {
    const sections = splitPatchSections(MODIFIED + ADDED + UNMERGED + BINARY)
    expect(sections).toEqual([MODIFIED, ADDED, UNMERGED, BINARY])
  })

  it("returns nothing for an empty patch", () => {
    expect(splitPatchSections("")).toEqual([])
  })
})

describe("classifySection", () => {
  it.each([
    ["modified", MODIFIED, "text"],
    ["added", ADDED, "text"],
    ["deleted", DELETED, "text"],
    ["renamed with changes", RENAMED_CHANGED, "text"],
    ["binary", BINARY, "binary"],
    ["over the size limit", TOO_LARGE, "tooLarge"],
    ["empty file added", EMPTY_ADDED, "metadata"],
    ["pure rename", RENAMED, "metadata"],
    ["mode change", MODE, "metadata"],
    ["combined diff", UNMERGED, "unmerged"],
  ])("%s", (_name, section, kind) => {
    expect(classifySection(section)).toBe(kind)
  })
})

describe("parsePatch", () => {
  it("names, counts and classifies every file of a batch", () => {
    const files = parsePatch(
      new TextEncoder().encode(MODIFIED + ADDED + DELETED + RENAMED + BINARY + TOO_LARGE + UNMERGED)
        .buffer
    )
    expect(
      files.map(({ id, path, previousPath, kind, added, removed }) => ({
        id,
        path,
        previousPath,
        kind,
        added,
        removed,
      }))
    ).toEqual([
      {
        id: "diff:keep.ts",
        path: "keep.ts",
        previousPath: undefined,
        kind: "text",
        added: 1,
        removed: 1,
      },
      {
        id: "diff:added.ts",
        path: "added.ts",
        previousPath: undefined,
        kind: "text",
        added: 2,
        removed: 0,
      },
      {
        id: "diff:gone.ts",
        path: "gone.ts",
        previousPath: undefined,
        kind: "text",
        added: 0,
        removed: 1,
      },
      {
        id: "diff:moved.ts",
        path: "moved.ts",
        previousPath: "move me.ts",
        kind: "metadata",
        added: 0,
        removed: 0,
      },
      {
        id: "diff:img.bin",
        path: "img.bin",
        previousPath: undefined,
        kind: "binary",
        added: 0,
        removed: 0,
      },
      {
        id: "diff:huge.ts",
        path: "huge.ts",
        previousPath: undefined,
        kind: "tooLarge",
        added: 0,
        removed: 0,
      },
      {
        id: "diff:conflict.ts",
        path: "conflict.ts",
        previousPath: undefined,
        kind: "unmerged",
        added: 0,
        removed: 0,
      },
    ])
    expect(files[2]?.fileDiff.type).toBe("deleted")
    expect(files[5]?.fileDiff.hunks).toEqual([])
  })

  it("gives a file cut by the size limit the same header as the whole file", () => {
    const [cut] = parsePatch(TOO_LARGE)
    const [whole] = parsePatch(HUGE_WHOLE)
    expect(cut?.header).toBe(whole?.header)
    expect(whole?.kind).toBe("text")
    expect(sectionHeader(HUGE_WHOLE)).toBe(TOO_LARGE)
  })
})

describe("assignUniqueIds", () => {
  it("suffixes a second section for the same path, across batches", () => {
    const seen = new Map<string, number>()
    const first = parsePatch(DELETED)
    const second = parsePatch(DELETED + DELETED)
    assignUniqueIds(first, seen)
    assignUniqueIds(second, seen)
    expect([...first, ...second].map((file) => file.id)).toEqual([
      "diff:gone.ts",
      "diff:gone.ts#2",
      "diff:gone.ts#3",
    ])
  })
})

describe("highlightKey", () => {
  const OLD = "1".repeat(40)
  const NEW = "2".repeat(40)
  const full = (body: string) =>
    parseSection(
      `diff --git a/a.ts b/a.ts\nindex ${OLD}..${NEW} 100644\n--- a/a.ts\n+++ b/a.ts\n${body}`
    )

  it("keys a file by its full ids, its header and its counts", () => {
    const file = full("@@ -1 +1 @@\n-old\n+new\n")
    const key = highlightKey(file)
    expect(key).toBeDefined()
    // The same section again: the same key.
    expect(highlightKey(full("@@ -1 +1 @@\n-old\n+new\n"))).toBe(key)
    // Cut to its header (over the size limit): another key.
    expect(highlightKey(full(""))).not.toBe(key)
  })

  it("gives no key without full ids", () => {
    const short = parseSection(
      "diff --git a/a.ts b/a.ts\nindex 1111111..2222222 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n"
    )
    expect(highlightKey(short)).toBeUndefined()
    const modeOnly = parseSection(
      "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n"
    )
    expect(highlightKey(modeOnly)).toBeUndefined()
  })

  it("keys a stand-in line by its text, and sets the key on the item's file object", () => {
    const binary = parseSection(
      `diff --git a/logo.png b/logo.png\nindex ${OLD}..${NEW} 100644\nBinary files a/logo.png and b/logo.png differ\n`
    )
    const one = withPlaceholderLine(binary, "Binary file")
    const other = withPlaceholderLine(binary, "Another text")
    expect(highlightKey(one)).not.toBe(highlightKey(other))
    const item = toDiffItem(one)
    expect(item.fileDiff).toBe(one.fileDiff)
    expect(item.fileDiff.cacheKey).toBe(highlightKey(one))
    expect(isPlaceholder(item.fileDiff)).toBe(true)
    // A deleted file's stand-in is a removed line: keyed by its text all the same (it is made
    // again in another language).
    const deleted = parseSection(
      `diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\nindex ${OLD}..${"0".repeat(40)}\n`
    )
    expect(highlightKey(withPlaceholderLine(deleted, "Empty file, deleted"))).not.toBe(
      highlightKey(withPlaceholderLine(deleted, "Another text"))
    )
  })
})
