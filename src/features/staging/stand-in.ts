import type { PatchFile } from "@/features/diff/patch"
import { withPlaceholderLine } from "@/features/diff/placeholder"
import { words } from "@/features/staging/words"

/**
 * What the stand-in line of a file with no lines to click says, in the code's place: what the
 * file is (a binary file, a permission change, an empty file added or removed). Undefined for a
 * file that has lines, or whose lines are only not loaded yet (over the size limit) or cannot be
 * drawn (a conflict): those get no stand-in.
 */
export function standInText(file: PatchFile): string | undefined {
  if (file.kind === "binary") return words.standInBinary
  if (file.kind !== "metadata") return undefined
  const { prevMode, mode, type } = file.fileDiff
  if (prevMode !== undefined && mode !== undefined) return words.mode(prevMode, mode)
  if (type === "new") return words.standInEmptyAdded
  if (type === "deleted") return words.standInEmptyDeleted
  return words.standInNoLines
}

/**
 * A file as the Uncommitted diff shows it: one with no lines to click gets its stand-in line
 * (`src/features/diff/placeholder.ts`), whose number cell is the file's switch.
 */
export function prepareFile(file: PatchFile): PatchFile {
  const text = standInText(file)
  return text === undefined ? file : withPlaceholderLine(file, text)
}
