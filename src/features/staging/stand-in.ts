import type { PatchFile } from "@/features/diff/patch"
import { withPlaceholderLine } from "@/features/diff/placeholder"
import { t } from "@/i18n"

/**
 * What the stand-in line of a file with no lines to click says, in the code's place: what the
 * file is (a binary file, a permission change, an empty file added or removed), in the
 * interface's language now (the diff's session makes the line again when it changes). Undefined
 * for a file that has lines, or whose lines are only not loaded yet (over the size limit) or
 * cannot be drawn (a conflict): those get no stand-in.
 */
export function standInText(file: PatchFile): string | undefined {
  if (file.kind === "binary") return t("staging.row.binary")
  if (file.kind !== "metadata") return undefined
  const { prevMode, mode, type } = file.fileDiff
  if (prevMode !== undefined && mode !== undefined)
    return t("staging.row.mode", { old: prevMode, now: mode })
  if (type === "new") return t("staging.row.emptyAdded")
  if (type === "deleted") return t("staging.row.emptyDeleted")
  return t("staging.row.noLines")
}

/**
 * A file as the Uncommitted diff shows it: one with no lines to click gets its stand-in line
 * (`src/features/diff/placeholder.ts`), whose number cell is the file's switch.
 */
export function prepareFile(file: PatchFile): PatchFile {
  const text = standInText(file)
  return text === undefined ? file : withPlaceholderLine(file, text)
}
