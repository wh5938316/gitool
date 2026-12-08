import { itemIdFor } from "@/features/diff/patch"
import type { LineSide, SideLine } from "@/features/staging/lines"
import type { LineRange } from "@/lib/bindings/LineRange"
import type { Staged } from "@/lib/bindings/Staged"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"
import type { UncommittedFile } from "@/lib/bindings/UncommittedFile"

/** A file's staged lines: removed ones by their number in HEAD's version, added ones in the file's. */
export type StagedLines = { removed: ReadonlyArray<LineRange>; added: ReadonlyArray<LineRange> }

/**
 * What is known of which changed lines of a file are staged: none, all, these, or not yet (a
 * file with more runs of them than the list carries, until they are read).
 */
export type LineStanding =
  | { kind: "none" }
  | { kind: "all" }
  | { kind: "some"; lines: StagedLines }
  | { kind: "unknown" }

/**
 * The key of each record of the list: its path, and for a path that comes again (a deletion
 * staged while the file is still there shows as the deletion and as an untracked file) the
 * path with `#2`, `#3`. Records keep their key when what is staged changes, and the n-th
 * record of a path is the n-th section of that path in the diff, which numbers its items the
 * same way (`assignUniqueIds`).
 */
export function recordKeys(paths: ReadonlyArray<string>): Array<string> {
  const seen = new Map<string, number>()
  return paths.map((path) => {
    const count = (seen.get(path) ?? 0) + 1
    seen.set(path, count)
    return count === 1 ? path : `${path}#${count}`
  })
}

/** The diff item that shows the record with `key`. */
export const itemIdOfKey = (key: string) => itemIdFor(key)

/** A checkbox's three states. */
export type BoxState = "checked" | "mixed" | "unchecked"

export function boxOf(staged: Staged): BoxState {
  if (staged === "all") return "checked"
  return staged === "partly" ? "mixed" : "unchecked"
}

/**
 * The box at the head of the list, for everything at once: unticked while nothing is staged,
 * ticked once every file is staged whole (the staged changes the files no longer show are staged
 * by what they are), partly otherwise; none for an empty list. A file with unresolved conflicts
 * counts as not staged, as the list and the bar count it.
 */
export function headBox(data: Uncommitted): BoxState | undefined {
  if (data.files.length === 0 && data.hidden.length === 0) return undefined
  const staged = data.files.map((file) =>
    file.whole?.reason === "conflicted" ? "none" : file.staged
  )
  if (staged.every((state) => state === "all")) return "checked"
  if (data.hidden.length === 0 && staged.every((state) => state === "none")) return "unchecked"
  return "mixed"
}

/**
 * What a press on the head box does to the list as it is: with every file staged whole (the box
 * ticked), unstage everything staged, the staged changes the files no longer show with it;
 * otherwise stage every file not staged whole. All in one operation, each path once (two records
 * of one path are one file to git, and the core refuses a path asked for twice). Files with
 * unresolved conflicts are left out: nothing can be ticked while there are any.
 */
export function headPress(data: Uncommitted): {
  staging: boolean
  files: Array<{ path: string; fingerprint: string }>
} {
  const staging = headBox(data) !== "checked"
  const tickable = data.files.filter((file) => file.whole?.reason !== "conflicted")
  const picked = staging
    ? tickable.filter((file) => file.staged !== "all")
    : [...tickable.filter((file) => file.staged !== "none"), ...data.hidden]
  const seen = new Set<string>()
  const files: Array<{ path: string; fingerprint: string }> = []
  for (const { path, fingerprint } of picked) {
    if (seen.has(path)) continue
    seen.add(path)
    files.push({ path, fingerprint })
  }
  return { staging, files }
}

/** The head box's entry among the ticks on their way (`Pending`): no record has this key. */
export const HEAD_BOX = "\u0000head"

/**
 * A folder's box's entry among the ticks on their way, by the folder's path. Kept apart from
 * the records' keys (paths): a file deleted where a folder of that name now is has the
 * folder's path for its key.
 */
export const folderBoxKey = (folder: string) => `\u0000folder:${folder}`

/**
 * Whether a file is in a folder of the tree, at any depth: the folder by its path from the top
 * (a row that stands for several folders, `a/b/c`, by the deepest). `src/login.ts` is not in
 * `src/login`.
 */
export const inFolder = (folder: string, path: string) => path.startsWith(`${folder}/`)

/**
 * The box of every folder of the tree, by its path: as the head box is for the whole list, over
 * the files in the folder at any depth, shown or folded away. Unticked while none of them has
 * anything staged, ticked once every one is staged whole, partly otherwise; a file with
 * unresolved conflicts counts as not staged (any conflict stops all ticking, so its box is
 * disabled then anyway). The staged changes the files no longer show are not in the tree and
 * count for no folder. One pass over the files: `files` is every record, each as the list draws
 * its box now.
 */
export function folderBoxes(
  files: ReadonlyArray<Pick<UncommittedFile, "path" | "staged" | "whole">>
): Map<string, BoxState> {
  const seen = new Map<string, { all: boolean; none: boolean }>()
  for (const file of files) {
    const staged = file.whole?.reason === "conflicted" ? "none" : file.staged
    for (let at = file.path.indexOf("/"); at !== -1; at = file.path.indexOf("/", at + 1)) {
      const folder = file.path.slice(0, at)
      const so = seen.get(folder)
      if (so === undefined) seen.set(folder, { all: staged === "all", none: staged === "none" })
      else {
        so.all &&= staged === "all"
        so.none &&= staged === "none"
      }
    }
  }
  const boxes = new Map<string, BoxState>()
  for (const [folder, { all, none }] of seen)
    boxes.set(folder, all ? "checked" : none ? "unchecked" : "mixed")
  return boxes
}

/**
 * What a press on a folder's box does to the list as it is: what a press on the head box does
 * (`headPress`), to the files in the folder at any depth only. With every one of them staged
 * whole, unstage them all; otherwise stage every one not staged whole. One operation, each path
 * once, files with unresolved conflicts left out; the staged changes the files no longer show
 * are not in the folder.
 */
export function folderPress(data: Uncommitted, folder: string): ReturnType<typeof headPress> {
  return headPress({
    ...data,
    files: data.files.filter((file) => inFolder(folder, file.path)),
    hidden: [],
  })
}

/** Whether a file's lines can be picked one by one, as the core says. */
export const byLines = (file: UncommittedFile) => file.whole === null && file.lines !== null

/** What is known of a line-by-line file's staged lines, from the list (and lines read apart). */
export function lineStanding(
  file: UncommittedFile,
  readApart: StagedLines | undefined
): LineStanding {
  if (file.lines?.stagedAdded === 0 && file.lines.stagedRemoved === 0) return { kind: "none" }
  if (
    file.lines !== null &&
    file.lines.stagedAdded === file.lines.added &&
    file.lines.stagedRemoved === file.lines.removed
  )
    return { kind: "all" }
  if (file.stagedLines !== null) return { kind: "some", lines: file.stagedLines }
  if (file.stagedLinesOnRequest && readApart !== undefined)
    return { kind: "some", lines: readApart }
  return { kind: "unknown" }
}

const inRanges = (ranges: ReadonlyArray<LineRange>, number: number) =>
  ranges.some((range) => range.first <= number && number <= range.last)

/** Whether a changed line is staged; undefined while that is not known. */
export function isStaged(standing: LineStanding, line: SideLine): boolean | undefined {
  if (standing.kind === "unknown") return undefined
  if (standing.kind !== "some") return standing.kind === "all"
  return inRanges(
    line.side === "deletions" ? standing.lines.removed : standing.lines.added,
    line.lineNumber
  )
}

/** The side as the core names it. */
export const coreSide = (side: LineSide) => (side === "deletions" ? "old" : "new")

/**
 * The two blobs a section's `index <old>..<new>` line names: HEAD's version and the file's,
 * which the core's `headBlob` and `worktreeBlob` name too when the diff on screen is the one it
 * read. Undefined when the header has no such line (a mode change alone).
 */
export function headerBlobs(header: string): { old: string; new: string } | undefined {
  const found = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(header)
  if (found === null) return undefined
  const [, before = "", after = ""] = found
  return { old: before, new: after }
}

const ZERO = /^0+$/

/**
 * Whether the diff on screen shows the version of a line-by-line file the core read: its
 * `index` line names the same blobs. Line numbers on screen mean nothing to the core otherwise.
 */
export function diffMatches(file: UncommittedFile, header: string): boolean {
  const blobs = headerBlobs(header)
  if (blobs === undefined) return false
  return sameBlob(blobs.old, file.headBlob) && sameBlob(blobs.new, file.worktreeBlob)
}

/** A blob the diff names against one the core read (none: the diff's zeros). */
const sameBlob = (shown: string, read: string | null) =>
  read === null ? ZERO.test(shown) : read === shown

/**
 * Reads a file's staged lines in the core's compact form (`FileLines::to_bytes`): a version
 * byte (1), the fingerprint's 16 characters, then for removed and then added lines the number
 * of runs and each run as two LEB128 numbers: how far its first line is past the previous
 * run's last (from 0), and how many lines it has beyond its first.
 */
export function decodeFileLines(raw: ArrayBuffer): { fingerprint: string; lines: StagedLines } {
  const bytes = new Uint8Array(raw)
  if (bytes[0] !== 1)
    throw new Error(`unknown form of staged lines (version ${bytes[0] ?? "none"})`)
  const fingerprint = new TextDecoder().decode(bytes.subarray(1, 17))
  let at = 17
  const next = () => {
    let value = 0
    let shift = 0
    for (;;) {
      const byte = bytes[at]
      if (byte === undefined) throw new Error("the staged lines end too soon")
      at += 1
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return value
      shift += 7
    }
  }
  const side = () => {
    const runs: Array<LineRange> = []
    const count = next()
    let previous = 0
    for (let run = 0; run < count; run += 1) {
      const first = previous + next()
      const last = first + next()
      runs.push({ first, last })
      previous = last
    }
    return runs
  }
  const removed = side()
  const added = side()
  return { fingerprint, lines: { removed, added } }
}

/** What the commit bar says: how much is staged, of how much. */
export type StagedSummary = {
  /** Files with something staged, the hidden changes included. */
  stagedFiles: number
  files: number
  /** Staged changes the files in the folder no longer show. */
  hidden: number
}

export function summarize(data: Uncommitted): StagedSummary {
  // A file with unresolved conflicts is not staged, whatever its index entries say: the list
  // shows it with the conflict's mark, not a tick, and the count follows the list.
  const staged = data.files.filter(
    (file) => file.staged !== "none" && file.whole?.reason !== "conflicted"
  ).length
  return {
    stagedFiles: staged + data.hidden.length,
    files: data.files.length + data.hidden.length,
    hidden: data.hidden.length,
  }
}
