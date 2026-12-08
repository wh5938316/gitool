import type { CodeViewItem } from "@pierre/diffs"

import { useStore } from "@/features/diff/store"
import type { StagingController } from "@/features/staging/controller"
import { boxOf } from "@/features/staging/model"
import { StageBox } from "@/features/staging/StageBox"
import { words } from "@/features/staging/words"

/** The record a diff item shows, with whether ticking is possible at all and what is on its way. */
function useRecord(controller: StagingController, item: CodeViewItem<undefined>) {
  const data = useStore(controller.data)
  const pending = useStore(controller.pending)
  const key = controller.keyOfItem(item.id)
  const file = key === undefined ? undefined : data?.byKey.get(key)
  return {
    key,
    file,
    pending: key !== undefined && pending.has(key),
    blocked: (data?.uncommitted.blockers.length ?? 0) > 0,
  }
}

/** Files read only whole for a reason that leaves nothing in the diff worth clicking. */
const NO_LINES_TO_CLICK: ReadonlySet<string> = new Set([
  "binary",
  "modeOnly",
  "symlink",
  "submodule",
  "typeChanged",
])

/**
 * Before a file's name in its header in the diff: the file's own tick, the same as its tick in
 * the list (Shift takes the files between, in the list's order), only for a file with no lines
 * to click (binary, permissions only, a link, a submodule, a changed kind, or a diff with no
 * changed line at all, an empty new file say). Every other file is ticked in the list or by its
 * runs' strips: the owner asked for no row of boxes on the right. Without the line marks (an
 * upgraded viewer) every file has it, as the lines cannot be clicked then.
 */
export function HeaderTick({
  controller,
  item,
}: {
  controller: StagingController
  item: CodeViewItem<undefined>
}) {
  const { key, file, pending, blocked } = useRecord(controller, item)
  if (key === undefined || file === undefined) return null
  const noLines =
    (file.whole !== null && NO_LINES_TO_CLICK.has(file.whole.reason)) ||
    (item.type === "diff" &&
      item.fileDiff.hunks.every((hunk) => hunk.additionLines === 0 && hunk.deletionLines === 0))
  if (controller.lineMarks && !noLines) return null
  return (
    <span data-stage-header={key} className="mr-2 inline-flex items-center">
      <StageBox
        state={boxOf(file.staged)}
        pending={pending}
        disabled={blocked}
        label={file.staged === "all" ? words.unstageFile(file.path) : words.stageFile(file.path)}
        onTick={(shift) => {
          controller.clickFile(key, shift)
        }}
      />
    </span>
  )
}

/**
 * At the right of a file's header, before its line counts: the tick of its permission change,
 * for a file whose lines and permissions both changed (staged apart). A file whose permissions
 * alone changed has only its file tick.
 */
export function HeaderModeTick({
  controller,
  item,
}: {
  controller: StagingController
  item: CodeViewItem<undefined>
}) {
  const { key, file, pending, blocked } = useRecord(controller, item)
  if (key === undefined || file === undefined || file.mode === null || file.whole !== null)
    return null
  const { mode } = file
  return (
    <span
      data-stage-header-mode={key}
      data-staged={mode.staged ? "checked" : "unchecked"}
      className="flex items-center gap-1.5"
    >
      <StageBox
        state={mode.staged ? "checked" : "unchecked"}
        pending={pending}
        disabled={blocked}
        label={mode.staged ? words.unstageMode : words.stageMode}
        onTick={() => {
          controller.toggleMode(key)
        }}
      />
      <span className="font-mono text-cap text-muted-foreground">
        {words.mode(mode.old, mode.new)}
      </span>
    </span>
  )
}
