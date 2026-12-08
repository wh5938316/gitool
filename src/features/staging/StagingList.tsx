import { useVirtualizer } from "@tanstack/react-virtual"
import { memo, useMemo, useRef } from "react"

import { InfoTip } from "@/components/info-tip"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatCount, splitPath } from "@/features/diff/format"
import type { DiffSession } from "@/features/diff/session"
import { useStore } from "@/features/diff/store"
import type { Pending, StagingController } from "@/features/staging/controller"
import { boxOf } from "@/features/staging/model"
import { StageBox } from "@/features/staging/StageBox"
import { words } from "@/features/staging/words"
import type { ChangeStatus } from "@/lib/bindings/ChangeStatus"
import type { HiddenChange } from "@/lib/bindings/HiddenChange"
import type { UncommittedFile } from "@/lib/bindings/UncommittedFile"
import { cn } from "@/lib/utils"

const ROW_HEIGHT = 26
const OVERSCAN_ROWS = 6
const rowHeight = () => ROW_HEIGHT

const STATUS_LETTER: Record<ChangeStatus, string> = {
  added: "A",
  deleted: "D",
  modified: "M",
  renamed: "R",
  copied: "C",
  typeChanged: "T",
  unmerged: "U",
  unknown: "?",
}

const STATUS_COLOR: Record<ChangeStatus, string> = {
  added: "text-ok",
  deleted: "text-err",
  modified: "text-warn",
  renamed: "text-tint",
  copied: "text-tint",
  typeChanged: "text-fg-2",
  unmerged: "text-err",
  unknown: "text-muted-foreground",
}

type Row =
  | { kind: "file"; key: string; file: UncommittedFile }
  | { kind: "hidden-head" }
  | { kind: "hidden"; change: HiddenChange }

function rowKey(row: Row): string {
  if (row.kind === "hidden-head") return "h"
  if (row.kind === "hidden") return `h:${row.change.path}`
  return `f:${row.key}`
}

function Counts({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null
  return (
    <span className="font-mono tabular-nums">
      {added > 0 && <span className="text-ok">+{formatCount(added)}</span>}
      {added > 0 && removed > 0 && " "}
      {removed > 0 && <span className="text-err">−{formatCount(removed)}</span>}
    </span>
  )
}

function Name({ path, onClick }: { path: string; onClick?: () => void }) {
  const { directory, name } = splitPath(path)
  const shown = (
    <>
      <span className="truncate text-muted-foreground">{directory}</span>
      <span className="shrink-0 font-medium text-fg">{name}</span>
    </>
  )
  if (onClick === undefined)
    return (
      <span className="flex min-w-0 flex-1" title={path}>
        {shown}
      </span>
    )
  return (
    <button
      type="button"
      title={path}
      onClick={onClick}
      className="flex min-w-0 flex-1 rounded-xs text-left outline-none focus-visible:outline-2 focus-visible:outline-tint"
    >
      {shown}
    </button>
  )
}

const rowClass =
  "absolute inset-x-1.5 top-0 flex items-center gap-2 rounded-md px-1.5 text-xs hover:bg-pill/70"

const FileRow = memo(function FileRow({
  row,
  top,
  current,
  pending,
  blocked,
  controller,
}: {
  row: Extract<Row, { kind: "file" }>
  top: number
  current: boolean
  pending: boolean
  blocked: boolean
  controller: StagingController
}) {
  const { file, key } = row
  const lines = file.lines
  const box = boxOf(file.staged)
  const partly =
    lines !== null && lines.stagedAdded !== null && lines.stagedRemoved !== null && box === "mixed"
  return (
    <div
      data-stage-row={key}
      data-staged={file.staged}
      // Why the file is ticked only whole, for the self-test: not shown (the owner asked for no
      // hint on these rows; its strip and the list's box tick it whole anyway).
      data-whole-only={file.whole?.reason}
      aria-current={current ? "true" : undefined}
      className={cn(rowClass, current && "bg-pill text-fg hover:bg-pill")}
      style={{ height: ROW_HEIGHT, transform: `translateY(${top}px)` }}
    >
      <StageBox
        state={box}
        pending={pending}
        disabled={blocked}
        label={file.staged === "all" ? words.unstageFile(file.path) : words.stageFile(file.path)}
        onTick={(shift) => {
          controller.clickFile(key, shift)
        }}
      />
      <span
        className={cn("w-3 shrink-0 font-mono text-cap font-semibold", STATUS_COLOR[file.status])}
      >
        {STATUS_LETTER[file.status]}
      </span>
      <Name
        path={file.path}
        onClick={() => {
          controller.revealKey(key)
        }}
      />
      <span className="flex shrink-0 items-center gap-1.5 text-label">
        {partly && lines.stagedAdded !== null && lines.stagedRemoved !== null && (
          <Tooltip>
            <TooltipTrigger
              render={<span data-lines-staged className="font-mono text-tint tabular-nums" />}
            >
              {words.linesStaged(
                lines.stagedAdded + lines.stagedRemoved,
                lines.added + lines.removed
              )}
            </TooltipTrigger>
            <TooltipContent>
              {words.linesStagedTip(
                lines.stagedAdded + lines.stagedRemoved,
                lines.added + lines.removed
              )}
            </TooltipContent>
          </Tooltip>
        )}
        {lines !== null && <Counts added={lines.added} removed={lines.removed} />}
      </span>
    </div>
  )
})

/** One row of the list, of whichever kind. */
function RowView({
  row,
  top,
  current,
  pending,
  blocked,
  controller,
}: {
  row: Row
  top: number
  current: string | undefined
  pending: Pending
  blocked: boolean
  controller: StagingController
}) {
  const style = { height: ROW_HEIGHT, transform: `translateY(${top}px)` }
  if (row.kind === "file")
    return (
      <FileRow
        row={row}
        top={top}
        current={row.file.path === current}
        pending={pending.has(row.key)}
        blocked={blocked}
        controller={controller}
      />
    )
  if (row.kind === "hidden-head")
    return (
      <div
        data-hidden-heading
        className="absolute inset-x-1.5 top-0 flex items-end gap-1.5 px-1.5 pb-1 text-label font-medium tracking-wide text-muted-foreground uppercase"
        style={style}
      >
        {words.hiddenHeading}
        <InfoTip>{words.hiddenTip}</InfoTip>
      </div>
    )
  const { change } = row
  return (
    <div data-stage-hidden={change.path} className={rowClass} style={style}>
      <StageBox
        state="checked"
        pending={pending.has(`hidden:${change.path}`)}
        disabled={blocked}
        label={words.unstageHidden(change.path)}
        onTick={() => {
          controller.unstageHidden(change)
        }}
      />
      <span
        className={cn("w-3 shrink-0 font-mono text-cap font-semibold", STATUS_COLOR[change.status])}
      >
        {STATUS_LETTER[change.status]}
      </span>
      <Name path={change.path} />
      <InfoTip>{change.words}</InfoTip>
    </div>
  )
}

/**
 * The changes beside the Uncommitted diff, from the core's list (not the diff's): every file
 * with its tick (runs of lines and single lines are ticked in the diff), files only ticked whole
 * with the reason a hover away, and at the end the staged changes the files no longer show.
 * Only the rows in view are rendered.
 */
export function StagingList({
  controller,
  session,
}: {
  controller: StagingController
  session: DiffSession
}) {
  const data = useStore(controller.data)
  const pending = useStore(controller.pending)
  const current = useStore(session.currentPath)
  const scroller = useRef<HTMLDivElement>(null)
  const blocked = (data?.uncommitted.blockers.length ?? 0) > 0

  const rows = useMemo(() => {
    const list: Array<Row> = (data?.records ?? []).map(({ key, file }) => ({
      kind: "file",
      key,
      file,
    }))
    if ((data?.uncommitted.hidden.length ?? 0) > 0) {
      list.push({ kind: "hidden-head" })
      for (const change of data?.uncommitted.hidden ?? []) list.push({ kind: "hidden", change })
    }
    return list
  }, [data])

  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: rowHeight,
    overscan: OVERSCAN_ROWS,
    getItemKey: (index) => {
      const row = rows[index]
      return row === undefined ? index : rowKey(row)
    },
  })

  return (
    <nav
      aria-label={words.listLabel}
      data-staging-list
      className="flex w-72 shrink-0 flex-col border-r border-line bg-card-2"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line-2 px-3 text-xs">
        <span className="font-medium text-fg">
          {data === undefined
            ? words.filesHeading
            : words.files(data.uncommitted.files.length + data.uncommitted.hidden.length)}
        </span>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-scroll">
        <div className="relative" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((item) => {
            const row = rows[item.index]
            return row === undefined ? null : (
              <RowView
                key={rowKey(row)}
                row={row}
                top={item.start}
                current={current}
                pending={pending}
                blocked={blocked}
                controller={controller}
              />
            )
          })}
        </div>
      </div>
    </nav>
  )
}
