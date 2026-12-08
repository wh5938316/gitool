import { type CodeViewDiffItem, type FileDiffMetadata, processFile } from "@pierre/diffs"

/** What one file's section of the patch turned out to hold. */
export type PatchFileKind =
  /** Hunks: shown as a diff. */
  | "text"
  /** git only says that the contents differ. */
  | "binary"
  /** Over the size limit: only the header was sent, the hunks have to be fetched. */
  | "tooLarge"
  /** No content change: a mode change, a pure rename, an empty file added or removed. */
  | "metadata"
  /** A combined diff of a file with merge conflicts, which the viewer cannot draw. */
  | "unmerged"

/** One file's section of a patch, parsed and ready to show. */
export type PatchFile = {
  /** The CodeView item id. Derived from the path, so a reload finds the same item. */
  id: string
  path: string
  /** Where a renamed file came from. */
  previousPath: string | undefined
  kind: PatchFileKind
  added: number
  removed: number
  /**
   * Everything before the first hunk. Its `index <old>..<new>` line names both sides'
   * contents, so an unchanged header means an unchanged file, even when one copy was
   * cut to the header by the size limit and the other was not.
   */
  header: string
  fileDiff: FileDiffMetadata
}

/** Lines that start a file's section. Content lines start with ' ', '+', '-' or '\'. */
const SECTION_STARTS = ["diff --git ", "diff --cc ", "diff --combined "] as const
const LINE_BREAK_THEN_DIFF = "\ndiff --"
const HUNK_AT_LINE_START = "\n@@ "

function startsSection(text: string, at: number): boolean {
  return SECTION_STARTS.some((start) => text.startsWith(start, at))
}

/** Cuts a patch into one string per file, in order. Text before the first file is dropped. */
export function splitPatchSections(text: string): Array<string> {
  const starts: Array<number> = []
  if (startsSection(text, 0)) starts.push(0)
  for (let at = text.indexOf(LINE_BREAK_THEN_DIFF); at !== -1;) {
    if (startsSection(text, at + 1)) starts.push(at + 1)
    at = text.indexOf(LINE_BREAK_THEN_DIFF, at + 1)
  }
  return starts.map((start, index) => text.slice(start, starts[index + 1] ?? text.length))
}

/** Where the first hunk of a section starts, or -1 when it has none. */
function firstHunkAt(section: string): number {
  if (section.startsWith("@@ ")) return 0
  const at = section.indexOf(HUNK_AT_LINE_START)
  return at === -1 ? -1 : at + 1
}

/** The header of a section: every line before its first hunk. */
export function sectionHeader(section: string): string {
  const at = firstHunkAt(section)
  return at === -1 ? section : section.slice(0, at)
}

/**
 * What a section holds, from its raw text. The parsed metadata cannot tell these apart:
 * a binary file, a file cut to its header and a mode change all come out with no hunks.
 *
 * A file over the size limit is recognised by having `---`/`+++` lines but no hunk:
 * git prints those lines only for a content diff, which always has at least one hunk,
 * so the hunks must have been dropped on the way.
 */
export function classifySection(section: string): PatchFileKind {
  if (!section.startsWith("diff --git ")) return "unmerged"
  if (firstHunkAt(section) !== -1) return "text"
  if (/^(?:Binary files |GIT binary patch)/m.test(section)) return "binary"
  if (/^\+\+\+ /m.test(section)) return "tooLarge"
  return "metadata"
}

/** The path a combined diff is about: `diff --cc <path>`. */
function combinedDiffPath(section: string): string {
  const [firstLine = ""] = section.split("\n", 1)
  return firstLine.replace(/^diff --(?:cc|combined) /, "").trim()
}

/** Header-only metadata for a section the parser cannot read. */
function emptyFileDiff(name: string): FileDiffMetadata {
  return {
    name,
    type: "change",
    hunks: [],
    splitLineCount: 0,
    unifiedLineCount: 0,
    isPartial: true,
    additionLines: [],
    deletionLines: [],
    additionCharacterCount: 0,
    deletionCharacterCount: 0,
  }
}

export const itemIdFor = (path: string) => `diff:${path}`

/** Parses one file's section. Never throws: what cannot be read is shown as a header. */
export function parseSection(section: string): PatchFile {
  const kind = classifySection(section)
  const fileDiff =
    kind === "unmerged"
      ? emptyFileDiff(combinedDiffPath(section))
      : (processFile(section, { isGitDiff: true }) ?? emptyFileDiff(""))
  let added = 0
  let removed = 0
  for (const hunk of fileDiff.hunks) {
    added += hunk.additionLines
    removed += hunk.deletionLines
  }
  return {
    id: itemIdFor(fileDiff.name),
    path: fileDiff.name,
    previousPath: fileDiff.prevName,
    kind,
    added,
    removed,
    header: sectionHeader(section),
    fileDiff,
  }
}

const decoder = new TextDecoder()

/** Parses a batch of whole files, as the backend streams them. */
export function parsePatch(patch: ArrayBuffer | string): Array<PatchFile> {
  const text = typeof patch === "string" ? patch : decoder.decode(patch)
  return splitPatchSections(text).map(parseSection)
}

/**
 * Gives every file a unique item id. git can print two sections for one path (a file
 * replaced by a symlink is a deletion plus an addition); the second gets a suffix.
 * `seen` carries over between the batches of one load.
 */
export function assignUniqueIds(files: Array<PatchFile>, seen: Map<string, number>): void {
  for (const file of files) {
    const count = seen.get(file.id) ?? 0
    seen.set(file.id, count + 1)
    if (count > 0) file.id = `${file.id}#${count + 1}`
  }
}

/** An `index` line naming both sides by their full object ids (SHA-1 or SHA-256). */
const FULL_INDEX_LINE = /^index (?:[0-9a-f]{40}|[0-9a-f]{64})\.\.(?:[0-9a-f]{40}|[0-9a-f]{64})\b/m

/**
 * The key the highlighter keeps a file's highlighted rows under (the viewer's `cacheKey`), so
 * that a file scrolled out of view and back, or kept across a reload, is not highlighted again.
 * Only for a section whose `index` line names both sides by their full ids (the Uncommitted
 * diff asks git for them): those ids fix both contents, the header fixes the path (and so the
 * language) and the modes; the counts tell a file cut to its header from the same file loaded
 * whole; a stand-in line (see `placeholder.ts`) is part of what is drawn, so its text is in the
 * key too. Anything else (short ids, no `index` line) has no key: never a wrong hit, at the
 * price of highlighting again. The highlighter checks its own options (the theme) itself.
 */
export function highlightKey(file: PatchFile): string | undefined {
  if (!FULL_INDEX_LINE.test(file.header)) return undefined
  const { fileDiff } = file
  return [
    "gitool",
    file.header,
    fileDiff.hunks.length,
    fileDiff.unifiedLineCount,
    fileDiff.splitLineCount,
    fileDiff.additionLines.length,
    fileDiff.deletionLines.length,
    // A deleted file's stand-in is a removed line.
    fileDiff.hunks.length > 0 && file.kind !== "text"
      ? (fileDiff.additionLines[0] ?? fileDiff.deletionLines[0] ?? "")
      : "",
  ].join("\u0000")
}

export function toDiffItem(file: PatchFile, version = 0): CodeViewDiffItem {
  // Set on the file object itself (ours, parsed here): others know it by identity (the
  // session's item for it, a stand-in's mark).
  file.fileDiff.cacheKey ??= highlightKey(file)
  return { type: "diff", id: file.id, fileDiff: file.fileDiff, version }
}
