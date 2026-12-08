import { type FileDiffMetadata, processFile } from "@pierre/diffs"

import type { PatchFile } from "@/features/diff/patch"

/**
 * A file with no lines in its patch (a binary file, one whose permissions alone changed, an
 * empty file added or removed) has nothing under its header: the viewer draws no row for it.
 * The staging view wants one there all the same, a row like any line's, whose number cell is
 * the file's switch and whose text says what the file is (the owner: no tick box on the right,
 * a row under the file's title instead). So such a file is given one stand-in line before the
 * viewer has it, saying `text`; the header (paths, modes, object ids, change type) stays the
 * file's own. Nothing here is sent anywhere: the stand-in is only drawn.
 */

const placeholders = new WeakSet<FileDiffMetadata>()

/** Whether a file object's one line is a stand-in, not content. */
export const isPlaceholder = (fileDiff: FileDiffMetadata) => placeholders.has(fileDiff)

/**
 * `file` with one stand-in line saying `text`: an added line, or a removed one for a file that
 * was deleted (a deleted file has no added side). `file` itself is returned for a file that has
 * lines, or when the stand-in cannot be made.
 */
export function withPlaceholderLine(file: PatchFile, text: string): PatchFile {
  const { fileDiff } = file
  if (fileDiff.hunks.length > 0) return file
  const name = fileDiff.name === "" ? file.path : fileDiff.name
  const line = text.replaceAll("\n", " ")
  const body =
    fileDiff.type === "deleted" ? `@@ -1 +0,0 @@\n-${line}\n` : `@@ -0,0 +1 @@\n+${line}\n`
  const stand = processFile(
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n${body}`,
    {
      isGitDiff: true,
    }
  )
  if (stand === undefined || stand.hunks.length !== 1) return file
  const prepared: FileDiffMetadata = {
    ...fileDiff,
    hunks: stand.hunks,
    additionLines: stand.additionLines,
    deletionLines: stand.deletionLines,
    additionCharacterCount: stand.additionCharacterCount,
    deletionCharacterCount: stand.deletionCharacterCount,
    splitLineCount: stand.splitLineCount,
    unifiedLineCount: stand.unifiedLineCount,
  }
  placeholders.add(prepared)
  return { ...file, fileDiff: prepared }
}
