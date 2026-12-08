import { useVirtualizer } from "@tanstack/react-virtual"
import type { TFunction } from "i18next"
import { memo, useRef } from "react"
import { useTranslation } from "react-i18next"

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

/** The letter says the kind, the colour only repeats it (Magpie's green, red, amber, accent). */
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
    return <span className="text-faint">{label}</span>
  if (entry.added === 0 && entry.removed === 0) return null
  return (
    <span className="font-mono tabular-nums">
      {entry.added > 0 && <span className="text-ok">+{formatCount(entry.added)}</span>}
      {entry.added > 0 && entry.removed > 0 && " "}
      {entry.removed > 0 && <span className="text-err">−{formatCount(entry.removed)}</span>}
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
        "absolute inset-x-1.5 top-0 flex items-center gap-2 rounded-md px-1.5 text-left text-xs outline-none hover:bg-pill/70 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-tint",
        current && "bg-pill text-fg hover:bg-pill"
      )}
      style={{ height: ROW_HEIGHT, transform: `translateY(${top}px)` }}
    >
      <span
        className={cn("w-3 shrink-0 font-mono text-cap font-semibold", STATUS_COLOR[entry.status])}
      >
        {STATUS_LETTER[entry.status]}
      </span>
      <span className="flex min-w-0 flex-1">
        <span className="truncate text-muted-foreground">{directory}</span>
        <span className="shrink-0 font-medium text-fg">{name}</span>
      </span>
      <span className="shrink-0 text-label">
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
  const { t } = useTranslation()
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
    <nav
      aria-label={t("diff.list.label")}
      className="flex w-72 shrink-0 flex-col border-r border-line bg-card-2"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line-2 px-3 text-xs">
        <span className="font-medium text-fg">
          {state.listed
            ? t("diff.list.files", { count: state.files.length })
            : t("diff.list.title")}
        </span>
        {state.phase === "loading" && (
          <span className="text-muted-foreground">{t("diff.list.loading")}</span>
        )}
        {state.listed && (
          <span className="ml-auto font-mono text-cap tabular-nums">
            <span className="text-ok">+{formatCount(state.added)}</span>{" "}
            <span className="text-err">−{formatCount(state.removed)}</span>
          </span>
        )}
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
