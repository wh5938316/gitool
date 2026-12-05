import { useVirtualizer } from "@tanstack/react-virtual"
import { memo, useRef } from "react"

import { formatCount, splitPath } from "@/features/diff/format"
import type { DiffSession } from "@/features/diff/session"
import type { FileEntry } from "@/features/diff/state"
import { useStore } from "@/features/diff/store"
import type { ChangeStatus } from "@/lib/bindings/ChangeStatus"
import { cn } from "@/lib/utils"

const ROW_HEIGHT = 26
/** Rows rendered beyond each edge of the visible ones. */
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
  added: "text-emerald-600 dark:text-emerald-400",
  deleted: "text-red-600 dark:text-red-400",
  modified: "text-amber-600 dark:text-amber-400",
  renamed: "text-sky-600 dark:text-sky-400",
  copied: "text-sky-600 dark:text-sky-400",
  typeChanged: "text-violet-600 dark:text-violet-400",
  unmerged: "text-red-600 dark:text-red-400",
  unknown: "text-muted-foreground",
}

/** What the right-hand side of a row says when there are no line counts to show. */
const KIND_LABEL: Partial<Record<FileEntry["kind"], string>> = {
  pending: "…",
  unchanged: "unchanged",
  binary: "binary",
  tooLarge: "not loaded",
  unmerged: "conflict",
}

function Counts({ entry }: { entry: FileEntry }) {
  const label = KIND_LABEL[entry.kind]
  if (label !== undefined && !(entry.kind === "tooLarge" && entry.fullLoad.state === "loaded"))
    return <span className="text-muted-foreground">{label}</span>
  if (entry.added === 0 && entry.removed === 0) return null
  return (
    <span className="font-mono tabular-nums">
      {entry.added > 0 && (
        <span className="text-emerald-600 dark:text-emerald-400">+{formatCount(entry.added)}</span>
      )}
      {entry.added > 0 && entry.removed > 0 && " "}
      {entry.removed > 0 && (
        <span className="text-red-600 dark:text-red-400">−{formatCount(entry.removed)}</span>
      )}
    </span>
  )
}

const FileRow = memo(function FileRow({
  entry,
  current,
  top,
  onSelect,
}: {
  entry: FileEntry
  current: boolean
  top: number
  onSelect: (path: string) => void
}) {
  const { directory, name } = splitPath(entry.path)
  return (
    <button
      type="button"
      data-file-row={entry.path}
      aria-current={current ? "true" : undefined}
      title={entry.previousPath === null ? entry.path : `${entry.previousPath} → ${entry.path}`}
      onClick={() => {
        onSelect(entry.path)
      }}
      className={cn(
        "absolute inset-x-0 top-0 flex items-center gap-2 px-3 text-left text-xs hover:bg-muted",
        current && "bg-muted"
      )}
      style={{ height: ROW_HEIGHT, transform: `translateY(${top}px)` }}
    >
      <span className={cn("w-3 shrink-0 font-mono font-semibold", STATUS_COLOR[entry.status])}>
        {STATUS_LETTER[entry.status]}
      </span>
      <span className="flex min-w-0 flex-1">
        <span className="truncate text-muted-foreground">{directory}</span>
        <span className="shrink-0 font-medium">{name}</span>
      </span>
      <span className="shrink-0 text-[11px]">
        <Counts entry={entry} />
      </span>
    </button>
  )
})

/**
 * The changed files beside the diff. Shows as soon as the list of names arrives and
 * fills in line counts as each file's patch does. Only the visible rows are rendered,
 * so a checkout with thousands of changed files costs no more than one with forty.
 */
export function FileList({ session }: { session: DiffSession }) {
  const state = useStore(session.state)
  const current = useStore(session.currentPath)
  const scroller = useRef<HTMLDivElement>(null)
  // Re-renders only when the range of visible rows changes, not on every pixel of
  // scrolling; rows have a fixed height, so nothing is measured.
  const rows = useVirtualizer({
    count: state.files.length,
    getScrollElement: () => scroller.current,
    estimateSize: rowHeight,
    overscan: OVERSCAN_ROWS,
  })

  return (
    <nav aria-label="Changed files" className="flex w-72 shrink-0 flex-col border-r">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <span className="font-medium">
          {state.listed ? `${formatCount(state.files.length)} files` : "Files"}
        </span>
        {state.phase === "loading" && <span className="text-muted-foreground">loading…</span>}
        <span className="ml-auto font-mono tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">
            +{formatCount(state.added)}
          </span>{" "}
          <span className="text-red-600 dark:text-red-400">−{formatCount(state.removed)}</span>
        </span>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
        <div className="relative" style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map((row) => {
            const entry = state.files[row.index]
            return (
              entry !== undefined && (
                <FileRow
                  key={entry.path}
                  entry={entry}
                  current={entry.path === current}
                  top={row.start}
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
