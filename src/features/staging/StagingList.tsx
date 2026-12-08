import { useVirtualizer } from "@tanstack/react-virtual"
import { memo, useMemo } from "react"

import { TriangleWarningIcon } from "@/components/icons"
import { InfoTip } from "@/components/info-tip"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { usePreferences } from "@/features/appearance/preferences"
import {
  CURRENT_ROW,
  FileLead,
  FileName,
  FolderRow,
  LIST_ROW,
  LineCounts,
  OVERSCAN_ROWS,
  ROW_HEIGHT,
  ROW_HOVER,
  StatusLetter,
  ViewSwitch,
  rowHeight,
  useFolded,
  useListFiles,
  useListScroller,
  useTreeRows,
} from "@/features/diff/file-rows"
import type { TreeRow } from "@/features/diff/file-tree"
import { FILE_HEADER_HEIGHT } from "@/features/diff/options"
import type { DiffSession } from "@/features/diff/session"
import { useStore } from "@/features/diff/store"
import type { Pending, StagingController } from "@/features/staging/controller"
import { HEAD_BOX, boxOf } from "@/features/staging/model"
import { StageBox } from "@/features/staging/StageBox"
import { words } from "@/features/staging/words"
import type { HiddenChange } from "@/lib/bindings/HiddenChange"
import type { UncommittedFile } from "@/lib/bindings/UncommittedFile"
import { cn } from "@/lib/utils"

type Row =
  | { kind: "file"; key: string; file: UncommittedFile; depth: number | undefined }
  | Extract<TreeRow, { kind: "folder" }>
  | { kind: "hidden-head" }
  | { kind: "hidden"; change: HiddenChange }

function rowKey(row: Row): string {
  if (row.kind === "hidden-head") return "h"
  if (row.kind === "hidden") return `h:${row.change.path}`
  if (row.kind === "folder") return `d:${row.path}`
  return `f:${row.key}`
}

function Name({ path, tree, onClick }: { path: string; tree: boolean; onClick?: () => void }) {
  const shown = <FileName path={path} tree={tree} />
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

const FileRow = memo(function FileRow({
  row,
  top,
  current,
  staged,
  pending,
  blocked,
  order,
  controller,
}: {
  row: Extract<Row, { kind: "file" }>
  top: number
  current: boolean
  /** As the box is drawn now (`StagingController.listState`): the outcome of a press on its way. */
  staged: UncommittedFile["staged"]
  /** Faint: a tick asked for in the list is on its way. */
  pending: boolean
  blocked: boolean
  /** The file rows in the order shown, for a Shift-click; undefined in the flat list. */
  order: ReadonlyArray<string> | undefined
  controller: StagingController
}) {
  const { file, key, depth } = row
  const box = boxOf(staged)
  return (
    <div
      data-stage-row={key}
      data-staged={staged}
      // Why the file is ticked only whole, for the self-test: not shown (the owner asked for no
      // hint on these rows; its strip and the list's box tick it whole anyway).
      data-whole-only={file.whole?.reason}
      data-scroll-key={`file:${key}`}
      aria-current={current ? "true" : undefined}
      className={cn(LIST_ROW, ROW_HOVER, current && CURRENT_ROW)}
      style={{ height: ROW_HEIGHT, transform: `translateY(${top}px)` }}
    >
      {file.whole?.reason === "conflicted" ? (
        // Unresolved conflicts: nothing to tick until they are resolved, so the conflict's mark
        // in the tick's place, not a tick that would read as partly staged.
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                data-stage-conflict={key}
                aria-label={words.conflicted(file.path)}
                className="grid size-3.5 shrink-0 place-items-center text-err [&_svg]:size-3.5"
              />
            }
          >
            <TriangleWarningIcon />
          </TooltipTrigger>
          <TooltipContent>{words.conflictedTip}</TooltipContent>
        </Tooltip>
      ) : (
        <StageBox
          state={box}
          pending={pending}
          disabled={blocked}
          label={file.staged === "all" ? words.unstageFile(file.path) : words.stageFile(file.path)}
          onTick={(shift) => {
            controller.clickFile(key, shift, order)
          }}
        />
      )}
      <FileLead path={file.path} depth={depth} />
      <Name
        path={file.path}
        tree={depth !== undefined}
        onClick={() => {
          controller.revealKey(key)
        }}
      />
      {file.lines !== null && <LineCounts added={file.lines.added} removed={file.lines.removed} />}
      <StatusLetter status={file.status} />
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
  order,
  onFold,
  controller,
}: {
  row: Row
  top: number
  current: string | undefined
  pending: Pending
  blocked: boolean
  order: ReadonlyArray<string> | undefined
  onFold: (path: string) => void
  controller: StagingController
}) {
  const style = { height: ROW_HEIGHT, transform: `translateY(${top}px)` }
  // Read on every list render (it follows the ticks on their way and the list read back).
  const view = row.kind === "file" ? controller.listState(row.key) : undefined
  if (row.kind === "file")
    return (
      <FileRow
        row={row}
        top={top}
        current={row.file.path === current}
        staged={view?.staged ?? row.file.staged}
        pending={view?.faint ?? false}
        blocked={blocked}
        order={order}
        controller={controller}
      />
    )
  if (row.kind === "folder") return <FolderRow row={row} top={top} tickRoom onToggle={onFold} />
  if (row.kind === "hidden-head")
    return (
      <div
        data-hidden-heading
        data-scroll-key="hidden-heading"
        className="absolute inset-x-0 top-0 flex items-end gap-1.5 px-3 pb-1 text-label font-medium tracking-wide text-muted-foreground uppercase"
        style={style}
      >
        {words.hiddenHeading}
        <InfoTip>{words.hiddenTip}</InfoTip>
      </div>
    )
  const { change } = row
  return (
    <div
      data-stage-hidden={change.path}
      data-scroll-key={`hidden:${change.path}`}
      className={cn(LIST_ROW, ROW_HOVER)}
      style={style}
    >
      <StageBox
        state="checked"
        pending={pending.has(`hidden:${change.path}`)}
        disabled={blocked}
        label={words.unstageHidden(change.path)}
        onTick={() => {
          controller.unstageHidden(change)
        }}
      />
      <FileLead path={change.path} depth={undefined} />
      <Name path={change.path} tree={false} />
      <InfoTip>{change.words}</InfoTip>
      <StatusLetter status={change.status} />
    </div>
  )
}

/**
 * The changes beside the Uncommitted diff, from the core's list (not the diff's): every file
 * with its tick (runs of lines and single lines are ticked in the diff), files only ticked whole
 * with the reason a hover away, and at the end the staged changes the files no longer show.
 * As a flat list by path or as a tree of folders (the switch in its heading); the staged changes
 * the files no longer show are flat at the end either way, and folders have no tick in this
 * version. The box in the heading ticks every file at once, or unticks everything staged.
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
  const tree = usePreferences().fileList === "tree"
  const [folded, toggle] = useFolded(session)
  const blocked = (data?.uncommitted.blockers.length ?? 0) > 0
  // Recomputed whenever the list or the ticks on their way change (both read above).
  const all = data === undefined ? undefined : controller.headState()

  const files = useListFiles(
    useMemo(() => (data?.records ?? []).map(({ key, file }) => ({ key, path: file.path })), [data])
  )
  const treeRows = useTreeRows(files, tree, folded)

  const rows = useMemo(() => {
    const byKey = data?.byKey
    const list: Array<Row> = []
    if (treeRows === undefined)
      for (const { key, file } of data?.records ?? [])
        list.push({ kind: "file", key, file, depth: undefined })
    else
      for (const row of treeRows) {
        if (row.kind === "folder") {
          list.push(row)
          continue
        }
        const file = byKey?.get(row.file.key)
        if (file !== undefined)
          list.push({ kind: "file", key: row.file.key, file, depth: row.depth })
      }
    if ((data?.uncommitted.hidden.length ?? 0) > 0) {
      list.push({ kind: "hidden-head" })
      for (const change of data?.uncommitted.hidden ?? []) list.push({ kind: "hidden", change })
    }
    return list
  }, [data, treeRows])
  const keys = useMemo(() => rows.map(rowKey), [rows])
  // A Shift-click in the tree takes the files between as the tree shows them, the ones in
  // folded folders left out; in the flat list, the records' own order.
  const order = useMemo(
    () =>
      treeRows === undefined
        ? undefined
        : rows.flatMap((row) => (row.kind === "file" ? [row.key] : [])),
    [rows, treeRows]
  )
  const scroller = useListScroller(keys)

  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: rowHeight,
    overscan: OVERSCAN_ROWS,
    getItemKey: (index) => keys[index] ?? index,
  })

  return (
    <nav
      aria-label={words.listLabel}
      data-staging-list={tree ? "tree" : "list"}
      className="flex w-72 shrink-0 flex-col border-r border-line bg-card-2"
    >
      {/* As high as the diff's file headers, so their bottom lines are one line across. */}
      <div
        className="flex shrink-0 items-center gap-2 border-b border-line-2 px-3 text-xs"
        style={{ height: FILE_HEADER_HEIGHT }}
      >
        {all !== undefined && (
          <span className="flex shrink-0" data-stage-all={all}>
            <StageBox
              state={all}
              pending={pending.has(HEAD_BOX)}
              disabled={blocked}
              label={all === "checked" ? words.unstageAll : words.stageAll}
              onTick={() => {
                controller.clickAll()
              }}
            />
          </span>
        )}
        <span className="min-w-0 truncate font-medium text-fg">
          {data === undefined
            ? words.filesHeading
            : words.files(data.uncommitted.files.length + data.uncommitted.hidden.length)}
        </span>
        <ViewSwitch className="ml-auto" />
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
                order={order}
                onFold={toggle}
                controller={controller}
              />
            )
          })}
        </div>
      </div>
    </nav>
  )
}
