import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import type * as React from "react"
import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"

import { FileTypeIcon, FolderTypeIcon } from "@/components/file-type-icons"
import { BulletListIcon, ChevronRightIcon, ListTreeIcon } from "@/components/icons"
import { THUMB, useSegmentThumb } from "@/components/segment-thumb"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { type FileListView, setPreference, usePreferences } from "@/features/appearance/preferences"
import {
  type TreeFile,
  type TreeRow,
  buildTree,
  filesOf,
  flattenTree,
  keptTop,
  shapeOf,
} from "@/features/diff/file-tree"
import { formatCount, splitPath } from "@/features/diff/format"
import type { ChangeStatus } from "@/lib/bindings/ChangeStatus"
import { cn } from "@/lib/utils"

/**
 * What the two changed-file lists beside a diff share (`diff/FileList`, and
 * `staging/StagingList` with its ticks): their rows' sizes and look, the file and folder rows'
 * parts, the switch between a flat list and a tree, and the tree laid out into rows.
 */

export const ROW_HEIGHT = 26
/** Rows rendered beyond each edge of the visible ones. */
export const OVERSCAN_ROWS = 6
export const rowHeight = () => ROW_HEIGHT

/**
 * A row of a list: across the whole column, its ground from edge to edge with no corners (the
 * owner: the column is narrow as it is), its contents kept in from the edges as before.
 */
const ROW_LAYOUT = "flex items-center gap-1.5 px-3 text-xs"
/** Where a row stands in its list; its contents laid out by the row itself or by its button. */
export const ROW_PLACE = "absolute inset-x-0 top-0"
export const LIST_ROW = `${ROW_PLACE} ${ROW_LAYOUT}`
/**
 * A row's button across the whole row (`ROW_PLACE`, which carries the ground): a press anywhere
 * on the row but its tick is the button's. Its focus ring drawn inside it, as the row has no room
 * around it.
 */
export const ROW_BUTTON = `${ROW_LAYOUT} size-full text-left focus-visible:outline-offset-[-2px]`
/**
 * A tick laid over the room `TickRoom` keeps for it at the start of a row's button: beside the
 * button, not in it (no control inside another), and above it, as a positioned element. At the
 * row's own inset, so the tick is where it would be in the row's flow. As high as the row, to
 * centre the tick, but only the tick itself (its direct child) takes the pointer: the rest of
 * its column, above and below the tick, is the row's button's.
 */
export const TICK_OVER =
  "pointer-events-none absolute inset-y-0 left-3 flex items-center [&>*]:pointer-events-auto"
export const ROW_HOVER = "hover:bg-pill/70"
export const CURRENT_ROW = "bg-pill text-fg hover:bg-pill"

/** The room of a tick at the start of a row's button, where `TICK_OVER` lays the tick. */
export function TickRoom() {
  return <span aria-hidden className="size-3.5 shrink-0" />
}

/** How far each level of the tree is in, and how wide a folder's arrow is. */
const INDENT = 10
const ARROW = 14
/** A thin line in each level's step, under the arrow of the folder that level is in. */
const GUIDE = `linear-gradient(to right, transparent ${ARROW / 2 - 0.5}px, var(--color-line) ${ARROW / 2 - 0.5}px, var(--color-line) ${ARROW / 2 + 0.5}px, transparent ${ARROW / 2 + 0.5}px)`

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

/** At the very end of a file's row: the kind of change, as git's letter. */
export function StatusLetter({ status }: { status: ChangeStatus }) {
  return (
    <span
      data-status-letter={status}
      className={cn(
        "w-3 shrink-0 text-center font-mono text-cap font-semibold",
        STATUS_COLOR[status]
      )}
    >
      {STATUS_LETTER[status]}
    </span>
  )
}

/** Lines added and removed, before the letter; nothing when there are none. */
export function LineCounts({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null
  return (
    <span className="shrink-0 font-mono text-label tabular-nums" data-line-counts>
      {added > 0 && <span className="text-ok">+{formatCount(added)}</span>}
      {added > 0 && removed > 0 && " "}
      {removed > 0 && <span className="text-err">−{formatCount(removed)}</span>}
    </span>
  )
}

/** The steps of a tree row's indent, one thin line each. */
function Indent({ depth }: { depth: number }) {
  if (depth === 0) return null
  return (
    <span
      aria-hidden
      className="h-full shrink-0"
      style={{ width: depth * INDENT, backgroundImage: GUIDE, backgroundSize: `${INDENT}px 100%` }}
    />
  )
}

/**
 * A folder's arrow (in a file's row, the room of one), and the step from it to the icon: 4px
 * (`me-1`), with the arrow's own margins about as far as the icon is from the name. One part for
 * both kinds of row, so a file's icon stays under the icons of the folders beside it.
 */
function ArrowRoom({ children }: { children?: React.ReactNode }) {
  return (
    <span aria-hidden className="me-1 grid shrink-0 place-items-center" style={{ width: ARROW }}>
      {children}
    </span>
  )
}

/**
 * What starts a file's row after its tick: in the tree its indent and its folder's arrow's room,
 * then its type icon. `depth` undefined: the flat list.
 */
export function FileLead({ path, depth }: { path: string; depth: number | undefined }) {
  return (
    <span className="flex h-full shrink-0 items-center">
      {depth !== undefined && (
        <>
          <Indent depth={depth} />
          <ArrowRoom />
        </>
      )}
      <FileTypeIcon path={path} />
    </span>
  )
}

/** A file's name: in the flat list its folders faint before it, in the tree the name alone. */
export function FileName({ path, tree }: { path: string; tree: boolean }) {
  const { directory, name } = splitPath(path)
  return (
    <>
      {!tree && <span className="truncate text-muted-foreground">{directory}</span>}
      <span className={cn("font-medium text-fg", tree ? "truncate" : "shrink-0")}>{name}</span>
    </>
  )
}

/**
 * A folder of the tree: its arrow, its icon and its name (the folders it stands for, when it
 * holds nothing but one of them); a press anywhere on it but its tick folds or unfolds it. With
 * `tickRoom` (the Uncommitted list) it starts with the room of a tick, in the column of the files'
 * ticks, and `tick`, the folder's box, is laid over that room (`TICK_OVER`): beside the button
 * that folds, not in it (no control inside another), and above it; only the box takes the
 * pointer there, so the button takes a press anywhere else on the row, above and below the box
 * too.
 */
export function FolderRow({
  row,
  top,
  tickRoom,
  tick,
  onToggle,
}: {
  row: Extract<TreeRow, { kind: "folder" }>
  top: number
  tickRoom: boolean
  tick?: React.ReactNode
  onToggle: (path: string) => void
}) {
  return (
    <div
      data-scroll-key={`folder:${row.path}`}
      className={cn(ROW_PLACE, ROW_HOVER)}
      style={{ height: ROW_HEIGHT, transform: `translateY(${top}px)` }}
    >
      {tickRoom && tick !== undefined && <span className={TICK_OVER}>{tick}</span>}
      <button
        type="button"
        data-folder-row={row.path}
        aria-expanded={row.open}
        title={row.path}
        onClick={() => {
          onToggle(row.path)
        }}
        className={ROW_BUTTON}
      >
        {tickRoom && <TickRoom />}
        <span className="flex h-full shrink-0 items-center">
          <Indent depth={row.depth} />
          <ArrowRoom>
            <ChevronRightIcon
              className={cn(
                "size-3 text-muted-foreground transition-transform duration-150",
                row.open && "rotate-90"
              )}
            />
          </ArrowRoom>
          <FolderTypeIcon open={row.open} />
        </span>
        <span className="min-w-0 flex-1 truncate text-fg-2">{row.name}</span>
      </button>
    </div>
  )
}

const VIEWS: ReadonlyArray<{
  value: FileListView
  Icon: (props: React.ComponentProps<"svg">) => React.ReactElement
}> = [
  { value: "list", Icon: BulletListIcon },
  { value: "tree", Icon: ListTreeIcon },
]

/** Each view's name, by kind, looked up in the language shown. */
const VIEW_NAME = { list: "diff.list.viewList", tree: "diff.list.viewTree" } as const

/**
 * At the right of a list's heading (the list places it): the flat list or the tree, as two icons
 * on a segmented control (the chosen one on the sliding thumb). The choice is kept on this
 * machine and shared by both lists.
 */
export function ViewSwitch({ className }: { className?: string }) {
  const { t } = useTranslation()
  const { fileList } = usePreferences()
  const group = useRef<HTMLDivElement>(null)
  useSegmentThumb(group, "[data-checked]")
  return (
    <RadioGroup
      ref={group}
      aria-label={t("diff.list.view")}
      value={fileList}
      onValueChange={(next) => {
        const chosen = VIEWS.find((view) => view.value === next)
        if (chosen !== undefined) setPreference("fileList", chosen.value)
      }}
      data-file-list-view={fileList}
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-md bg-pill p-0.5",
        className
      )}
    >
      <span aria-hidden data-seg-thumb className={cn(THUMB, "rounded-[5px]")} />
      {VIEWS.map(({ value, Icon }) => (
        <Tooltip key={value}>
          <TooltipTrigger
            render={
              <Radio.Root
                value={value}
                aria-label={t(VIEW_NAME[value])}
                data-value={value}
                className="mp-press relative z-[1] grid h-5 w-6 place-items-center rounded-[5px] text-muted-foreground hover:text-fg-2 data-checked:text-fg [&_svg]:size-3.5"
              />
            }
          >
            <Icon />
          </TooltipTrigger>
          <TooltipContent>{t(VIEW_NAME[value])}</TooltipContent>
        </Tooltip>
      ))}
    </RadioGroup>
  )
}

/** Folded folders, by path, per list (its diff's session): kept while that diff is open. */
const foldedBy = new WeakMap<object, ReadonlySet<string>>()
const NONE: ReadonlySet<string> = new Set()
const foldListeners = new Set<() => void>()
const subscribeFolds = (listener: () => void) => {
  foldListeners.add(listener)
  return () => {
    foldListeners.delete(listener)
  }
}

/** The folders folded in the list `owner` stands for, and how to fold or unfold one. */
export function useFolded(owner: object): [ReadonlySet<string>, (path: string) => void] {
  const folded = useSyncExternalStore(subscribeFolds, () => foldedBy.get(owner) ?? NONE)
  const toggle = useCallback(
    (path: string) => {
      const next = new Set(foldedBy.get(owner) ?? NONE)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      foldedBy.set(owner, next)
      for (const listener of foldListeners) listener()
    },
    [owner]
  )
  return [folded, toggle]
}

/**
 * A list's files, as keys and paths, the same array for as long as those stay the same: a diff
 * streaming in changes only what its files say (their line counts), and the rows, the tree and
 * the kept place follow these, not that.
 */
export function useListFiles(files: ReadonlyArray<TreeFile>): ReadonlyArray<TreeFile> {
  // Worked out again only for a new array of files (the callers make one when their list
  // changes), not on every render: the list renders again as the diff scrolls (its current file).
  const shape = useMemo(() => shapeOf(files), [files])
  return useMemo(() => filesOf(shape), [shape])
}

/** The rows of a list's tree view (undefined while it shows the flat list). */
export function useTreeRows(
  files: ReadonlyArray<TreeFile>,
  tree: boolean,
  folded: ReadonlySet<string>
): Array<TreeRow> | undefined {
  const built = useMemo(() => (tree ? buildTree(files) : undefined), [files, tree])
  return useMemo(
    () => (built === undefined ? undefined : flattenTree(built, folded)),
    [built, folded]
  )
}

/**
 * The scroller of a list, which keeps the row at the top of its view where it was when its rows
 * change (a file comes in above it, a folder above it folds), by the rows' keys: they are all one
 * height, so this is arithmetic, with nothing measured. The list's scroller is its own, not a
 * page's view, so the page's keeper (features/scroll/keeper.ts) does not reach it.
 */
export function useListScroller(keys: ReadonlyArray<string>) {
  const scroller = useRef<HTMLDivElement>(null)
  const before = useRef<ReadonlyArray<string>>(keys)
  useLayoutEffect(() => {
    const element = scroller.current
    const was = before.current
    before.current = keys
    if (element === null || was === keys) return
    const top = keptTop(was, keys, element.scrollTop, ROW_HEIGHT)
    if (top !== undefined) element.scrollTop = top
  }, [keys])
  return scroller
}
