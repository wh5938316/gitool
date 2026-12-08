import { useVirtualizer } from "@tanstack/react-virtual"
import type { TFunction } from "i18next"
import { memo, useMemo } from "react"
import { useTranslation } from "react-i18next"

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
import { formatCount } from "@/features/diff/format"
import { FILE_HEADER_HEIGHT } from "@/features/diff/options"
import type { DiffSession } from "@/features/diff/session"
import type { FileEntry } from "@/features/diff/state"
import { useStore } from "@/features/diff/store"
import { cn } from "@/lib/utils"

/**
 * What the right-hand side of a row says when there are no line counts to show, in the
 * interface's language; a file still to come shows a mark, not a word.
 */
function kindLabel(kind: FileEntry["kind"], t: TFunction): string | undefined {
  switch (kind) {
    case "pending":
      return "…"
    case "unchanged":
      return t("diff.list.unchanged")
    case "binary":
      return t("diff.list.binary")
    case "tooLarge":
      return t("diff.list.notLoaded")
    case "unmerged":
      return t("diff.list.conflict")
    default:
      return undefined
  }
}

function Counts({ entry }: { entry: FileEntry }) {
  const { t } = useTranslation()
  const label = kindLabel(entry.kind, t)
  if (label !== undefined && !(entry.kind === "tooLarge" && entry.fullLoad.state === "loaded"))
    return <span className="shrink-0 text-label text-faint">{label}</span>
  return <LineCounts added={entry.added} removed={entry.removed} />
}

const FileRow = memo(function FileRow({
  entry,
  depth,
  current,
  top,
  onSelect,
}: {
  entry: FileEntry
  /** Its level in the tree; undefined in the flat list. */
  depth: number | undefined
  current: boolean
  top: number
  onSelect: (path: string) => void
}) {
  return (
    <button
      type="button"
      data-file-row={entry.path}
      data-scroll-key={`file:${entry.path}`}
      aria-current={current ? "true" : undefined}
      title={entry.previousPath === null ? entry.path : `${entry.previousPath} → ${entry.path}`}
      onClick={() => {
        onSelect(entry.path)
      }}
      className={cn(
        LIST_ROW,
        ROW_HOVER,
        "text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-tint",
        current && CURRENT_ROW
      )}
      style={{ height: ROW_HEIGHT, transform: `translateY(${top}px)` }}
    >
      <FileLead path={entry.path} depth={depth} />
      <span className="flex min-w-0 flex-1">
        <FileName path={entry.path} tree={depth !== undefined} />
      </span>
      <Counts entry={entry} />
      <StatusLetter status={entry.status} />
    </button>
  )
})

/** A row of the list: a file, by its path (its entry is read as it is now), or a folder. */
type Row = TreeRow | { kind: "file"; file: { key: string; path: string }; depth: undefined }

const keyOf = (row: Row) => (row.kind === "folder" ? `d:${row.path}` : `f:${row.file.key}`)

/**
 * The changed files beside the diff. Shows as soon as the list of names arrives and
 * fills in line counts as each file's patch does. As a flat list in git's order, or as a tree
 * of folders (the switch in its heading). Only the visible rows are rendered, so a checkout with
 * thousands of changed files costs no more than one with forty.
 */
export function FileList({ session }: { session: DiffSession }) {
  const { t } = useTranslation()
  const state = useStore(session.state)
  const current = useStore(session.currentPath)
  const tree = usePreferences().fileList === "tree"
  const [folded, toggle] = useFolded(session)

  const files = useListFiles(
    useMemo(
      () => state.files.map((entry) => ({ key: entry.path, path: entry.path })),
      [state.files]
    )
  )
  const treeRows = useTreeRows(files, tree, folded)
  const rows: ReadonlyArray<Row> = useMemo(
    () => treeRows ?? files.map((file) => ({ kind: "file", file, depth: undefined })),
    [treeRows, files]
  )
  const keys = useMemo(() => rows.map(keyOf), [rows])
  const scroller = useListScroller(keys)

  // Re-renders only when the range of visible rows changes, not on every pixel of
  // scrolling; rows have a fixed height, so nothing is measured.
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: rowHeight,
    overscan: OVERSCAN_ROWS,
    getItemKey: (index) => keys[index] ?? index,
  })

  return (
    <nav
      aria-label={t("diff.list.label")}
      data-file-list={tree ? "tree" : "list"}
      className="flex w-72 shrink-0 flex-col border-r border-line bg-card-2"
    >
      {/* As high as the diff's file headers, so their bottom lines are one line across. */}
      <div
        className="flex shrink-0 items-center gap-2 border-b border-line-2 px-3 text-xs"
        style={{ height: FILE_HEADER_HEIGHT }}
      >
        <span className="min-w-0 truncate font-medium text-fg">
          {state.listed
            ? t("diff.list.files", { count: state.files.length })
            : t("diff.list.title")}
        </span>
        {state.phase === "loading" && (
          <span className="shrink-0 text-muted-foreground">{t("diff.list.loading")}</span>
        )}
        {/* The totals, then the switch, at the right end together. */}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {state.listed && (
            <span className="font-mono text-cap tabular-nums">
              <span className="text-ok">+{formatCount(state.added)}</span>{" "}
              <span className="text-err">−{formatCount(state.removed)}</span>
            </span>
          )}
          <ViewSwitch />
        </span>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
        <div className="relative" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((item) => {
            const row = rows[item.index]
            if (row === undefined) return null
            if (row.kind === "folder")
              return (
                <FolderRow
                  key={keyOf(row)}
                  row={row}
                  top={item.start}
                  tickRoom={false}
                  onToggle={toggle}
                />
              )
            const index = state.indexByPath.get(row.file.path)
            const entry = index === undefined ? undefined : state.files[index]
            return (
              entry !== undefined && (
                <FileRow
                  key={keyOf(row)}
                  entry={entry}
                  depth={row.depth}
                  current={entry.path === current}
                  top={item.start}
                  onSelect={session.handle.revealFile}
                />
              )
            )
          })}
        </div>
      </div>
    </nav>
  )
}
