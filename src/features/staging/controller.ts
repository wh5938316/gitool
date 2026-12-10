import type { CodeViewDiffItemContext, FileDiffMetadata, OnDiffLineClickProps } from "@pierre/diffs"

import { announce } from "@/components/status-pill"
import { messageOf } from "@/features/diff/load"
import { isPlaceholder } from "@/features/diff/placeholder"
import type { DiffSession } from "@/features/diff/session"
import { createStore } from "@/features/diff/store"
import * as dispatch from "@/features/machines/dispatch"
import type { LocalCheckout } from "@/features/machines/where"
import {
  type Drag,
  type DragEvent,
  type DragRange,
  dragLines,
  startDrag,
  stepDrag,
} from "@/features/staging/drag"
import {
  type FileMarks,
  type LineSets,
  type RowAbove,
  type RowInRun,
  DRAG_ATTRIBUTE,
  MODE_ATTRIBUTE,
  STAGE_ATTRIBUTE,
  addMarksResolver,
  onStrip,
  redraw,
} from "@/features/staging/line-marks"
import {
  type ChangeRun,
  type SideLine,
  changeRuns,
  changedLines,
  runAt,
  runLines,
  spansOf,
} from "@/features/staging/lines"
import {
  type BoxState,
  type LineStanding,
  type StagedLines,
  HEAD_BOX,
  byLines,
  coreSide,
  decodeFileLines,
  diffMatches,
  folderBoxKey,
  folderBoxes,
  folderPress,
  headBox,
  headPress,
  inFolder,
  isStaged,
  itemIdOfKey,
  lineStanding,
  recordKeys,
} from "@/features/staging/model"
import {
  type Unit,
  type UnitRef,
  between,
  lineClick,
  linesBetween,
  unitsBetween,
} from "@/features/staging/selection"
import { leftOutOfRange } from "@/features/staging/sentences"
import { t } from "@/i18n"
import type { FilePick } from "@/lib/bindings/FilePick"
import type { HiddenChange } from "@/lib/bindings/HiddenChange"
import type { Operation } from "@/lib/bindings/Operation"
import type { RunResult } from "@/lib/bindings/RunResult"
import type { Staged } from "@/lib/bindings/Staged"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"
import type { UncommittedFile } from "@/lib/bindings/UncommittedFile"

/** One record of the list with its key (see `recordKeys`). */
export type Keyed = { key: string; file: UncommittedFile }

/** What the list and the bar read: the core's answer, keyed. */
export type StagingData = {
  uncommitted: Uncommitted
  records: ReadonlyArray<Keyed>
  byKey: ReadonlyMap<string, UncommittedFile>
  /** Record keys by the id of the diff item that shows each. */
  keyByItem: ReadonlyMap<string, string>
  /** The records in the core's order, which is the diff's (git's files, then the untracked). */
  inDiffOrder: ReadonlyArray<Keyed>
}

/**
 * Where the last plain click was (a file's box, a run, a line), and what it did once its turn
 * came: a Shift-click from there takes everything between to that same state.
 */
type Anchor = {
  kind: "file" | "run" | "line"
  key: string
  line: SideLine | undefined
  /** Stage (true) or unstage, once the click has been planned. */
  staging: boolean | undefined
}

/** A tick asked for, carried out in turn: what it does is decided when its turn comes. */
type Intent =
  | { kind: "file"; key: string; anchor: Anchor }
  /** `order`: the file rows the list shows, in its order (its tree's); the records' when flat. */
  | { kind: "files"; to: string; anchor: Anchor; order: ReadonlyArray<string> | undefined }
  /** The box at the head of the list: every file, or everything staged (see `headPress`). */
  | { kind: "all" }
  /** A folder's box in the tree: the files in it, at any depth (see `folderPress`). */
  | { kind: "folder"; folder: string }
  | { kind: "mode"; key: string }
  | { kind: "run"; key: string; line: SideLine; anchor: Anchor }
  | { kind: "runs"; to: UnitRef; anchor: Anchor }
  | { kind: "line"; key: string; line: SideLine; anchor: Anchor }
  | { kind: "lines"; key: string; to: SideLine; anchor: Anchor }
  /**
   * Lines dragged over, with the diff's file object they were dragged over on, and the cells
   * drawn as the press made them until it is through.
   */
  | { kind: "drag"; range: DragRange; shown: FileDiffMetadata; painted: ReadonlySet<Element> }
  | { kind: "hidden"; change: HiddenChange }

/** What a tick or range does to the index, and how a refusal of it is said. */
type Planned = {
  operation: Operation
  failed: (reason: string) => string
  /** Said after it ran: files of a range left out, and why. */
  note: string | undefined
}

/** Ticks on their way, per record key (and per hidden path): for the faint boxes. */
export type Pending = ReadonlyMap<string, Touched>

/**
 * What a tick on its way touches in one record: the whole of it, or some lines. A press on a
 * line number (a drag) also says what it makes them (`toward`, by line, or for the whole file):
 * those are drawn so at once and stay so until the tick is through (the owner: a press switches
 * the line at once, with no flicker back), where other ticks only make their marks faint.
 */
type Touched = {
  whole: boolean
  lines: ReadonlyArray<SideLine>
  toward: ReadonlyMap<string, boolean>
  towardWhole: boolean | undefined
  /** The permission change, pressed on its row: what the press made it. */
  towardMode: boolean | undefined
  /**
   * Asked for in the list (a file's box, a range of them, select-all, a hidden change's box):
   * the list's own box shows it is on its way (faint). A tick asked for in the diff (a line
   * number, a drag, a strip, the permission row) leaves the list's box as it was until it can
   * show the outcome: one change, never a faint step in between (the owner saw it flicker).
   */
  fromList: boolean
}

const NOTHING_TOWARD: ReadonlyMap<string, boolean> = new Map()

const NO_LINES: LineSets = { deletions: new Set(), additions: new Set() }

/** Byte order of paths, as git sorts its own (for the paths a checkout has, code unit order). */
const byPath = (a: Keyed, b: Keyed) => {
  if (a.file.path === b.file.path) return 0
  return a.file.path < b.file.path ? -1 : 1
}

function keyed(uncommitted: Uncommitted): StagingData {
  const keys = recordKeys(uncommitted.files.map((file) => file.path))
  // Keyed in the core's order (the diff's: git's changes, then the untracked files), listed by
  // path: a file ticked whole leaves the untracked files for git's own list, and its row must
  // not move under the pointer for that. Two records of one path stay in the core's order.
  const inDiffOrder = uncommitted.files.map((file, index) => ({
    key: keys[index] ?? file.path,
    file,
  }))
  const records = inDiffOrder.toSorted(byPath)
  return {
    uncommitted,
    records,
    inDiffOrder,
    byKey: new Map(records.map((record) => [record.key, record.file])),
    keyByItem: new Map(records.map((record) => [itemIdOfKey(record.key), record.key])),
  }
}

const hiddenKey = (change: HiddenChange) => `hidden:${change.path}`

/**
 * The same list read again: every part as it was (the query keeps the parts of an answer that
 * equal the last one's), whatever the stamp of the index it was read from says. A new stamp
 * alone redraws nothing.
 */
const sameList = (shown: Uncommitted, read: Uncommitted) =>
  shown === read ||
  (shown.files === read.files &&
    shown.hidden === read.hidden &&
    shown.blockers === read.blockers &&
    shown.folder === read.folder &&
    shown.head === read.head &&
    shown.branch === read.branch)

/** A stage or an unstage of `files`, and how a refusal of it is said. */
function stage(files: Array<FilePick>, staging: boolean): Planned {
  return {
    operation: staging ? { kind: "stage", files } : { kind: "unstage", files },
    failed: (reason) =>
      t(staging ? "staging.tick.notStaged" : "staging.tick.notUnstaged", { reason }),
    note: undefined,
  }
}

/** The whole of a file (or a staged change the files no longer show). */
const wholePick = (file: { path: string; fingerprint: string }): FilePick => ({
  path: file.path,
  fingerprint: file.fingerprint,
  pick: { kind: "file" },
})

function isDiffLineClick(value: unknown): value is OnDiffLineClickProps {
  return (
    typeof value === "object" &&
    value !== null &&
    "lineType" in value &&
    "annotationSide" in value &&
    "lineNumber" in value &&
    "event" in value
  )
}

function isDiffItem(value: unknown): value is CodeViewDiffItemContext<undefined, undefined> {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "diff" &&
    "item" in value &&
    typeof value.item === "object" &&
    value.item !== null &&
    "id" in value.item &&
    typeof value.item.id === "string"
  )
}

/** A changed line's gutter cell that has its marks, among the elements an event went through. */
const CHANGED_CELL = `[data-column-number][${STAGE_ATTRIBUTE}]`

function changedCell(path: ReadonlyArray<EventTarget>): Element | undefined {
  for (const target of path)
    if (target instanceof Element && target.matches(CHANGED_CELL)) return target
  return undefined
}

/** Which changed line a gutter cell is, by the attributes the viewer gives it. */
function lineOfCell(cell: Element): SideLine | undefined {
  const type = cell.getAttribute("data-line-type")
  const lineNumber = Number(cell.getAttribute("data-column-number"))
  if (!Number.isInteger(lineNumber) || lineNumber < 1) return undefined
  if (type === "change-deletion") return { side: "deletions", lineNumber }
  if (type === "change-addition") return { side: "additions", lineNumber }
  return undefined
}

const lineKey = (line: SideLine) => `${line.side}:${line.lineNumber}`

/** Takes the drag's drawing off cells. */
function unpaint(cells: Iterable<Element>) {
  for (const cell of cells) cell.removeAttribute(DRAG_ATTRIBUTE)
}

/** Runs `then` after `count` animation frames (at once where there are none, as in tests). */
function afterFrames(count: number, then: () => void) {
  if (count <= 0 || typeof requestAnimationFrame !== "function") {
    then()
    return
  }
  requestAnimationFrame(() => {
    afterFrames(count - 1, then)
  })
}

/**
 * The ticks of one checkout's Uncommitted view: what is staged, as the core read it from the
 * real index, and every tick asked for, carried out one after another through
 * `operations::run_now` (the only way the index is written). Nothing is shown before the core
 * has answered: a tick on its way only makes its marks faint, and they are redrawn from the
 * list read after it (where lines are equal, the one staged may not be the one clicked).
 *
 * Ticks wait for each other and for the list read after the one before: each changes its
 * file's fingerprint, and a tick sent with the old one would be refused.
 */
export class StagingController {
  readonly data = createStore<StagingData | undefined>(undefined)
  readonly pending = createStore<Pending>(new Map())
  /** What the last tick that did not go through said; cleared by the next one asked. */
  readonly problem = createStore<string | undefined>(undefined)
  /** Staged lines read apart, for files with more runs than the list carries, by key. */
  readonly apart = createStore<ReadonlyMap<string, { fingerprint: string; lines: StagedLines }>>(
    new Map()
  )
  /** Ticks carried out, and reads of the list they led to: for the self-test. */
  readonly counts = { ticks: 0, refused: 0, failed: 0, reads: 0, redraws: 0 }

  private session: DiffSession | undefined
  private queue: Array<Intent> = []
  private running = false
  /** Moves whenever what the marks are drawn from changes; older cached marks are then stale. */
  private version = 0
  private readonly marks = new WeakMap<
    FileDiffMetadata,
    { version: number; marks: FileMarks | undefined }
  >()
  /** What each file object's rows were last drawn with, to redraw only those that moved. */
  private readonly drawn = new WeakMap<FileDiffMetadata, string>()
  private readonly asking = new Set<string>()

  /** The checkout ticked in: staging is this Mac's only. */
  readonly checkout: LocalCheckout
  readonly folder: string
  /** Whether lines can be marked and clicked (the decoration hook is there). */
  readonly lineMarks: boolean
  /** Reads the list again (its query, fetched now) and resolves with it. */
  private readonly read: () => Promise<Uncommitted>

  constructor(checkout: LocalCheckout, read: () => Promise<Uncommitted>, lineMarks: boolean) {
    this.checkout = checkout
    this.folder = checkout.path
    this.read = read
    this.lineMarks = lineMarks
  }

  /** The query brought a new list. */
  setData(uncommitted: Uncommitted) {
    const current = this.data.get()
    if (current !== undefined && sameList(current.uncommitted, uncommitted)) return
    this.data.set(keyed(uncommitted))
    this.askApart()
    this.changed()
  }

  /** The view's session: its items are what the marks are drawn on. */
  attach(session: DiffSession): () => void {
    this.session = session
    const stop = addMarksResolver((fileDiff) => this.marksFor(fileDiff))
    // A reload or a file loaded whole brings new file objects, whose marks are worked out as
    // their rows are laid out; the list's runs follow the session's state.
    return () => {
      stop()
      if (this.session === session) this.session = undefined
    }
  }

  // ---------------------------------------------------------------------------------------
  // What the page asks for

  /** The last plain click, where a Shift-click's range starts. */
  private anchor: Anchor | undefined

  private anchorAt(kind: Anchor["kind"], key: string, line: SideLine | undefined): Anchor {
    const anchor: Anchor = { kind, key, line, staging: undefined }
    this.anchor = anchor
    return anchor
  }

  /**
   * A file's box: the whole file; with Shift every file from the anchor's to this one, in the
   * order of `order` (the file rows the list shows: a tree's, folded folders' files left out) or
   * of the records. An anchor not among those (in a folder folded since) makes it a plain click.
   */
  clickFile(key: string, shift = false, order?: ReadonlyArray<string>) {
    const anchor = this.anchor
    if (shift && anchor?.kind === "file" && (order === undefined || order.includes(anchor.key)))
      this.ask({ kind: "files", to: key, anchor, order })
    else this.ask({ kind: "file", key, anchor: this.anchorAt("file", key, undefined) })
  }

  /**
   * The box at the head of the list (see `headPress`). Not an anchor for Shift, and a
   * Shift-click after it starts no range: it would run from a box clicked before this one.
   */
  clickAll() {
    this.anchor = undefined
    this.ask({ kind: "all" })
  }

  /**
   * A folder's box in the tree, by the folder's path (see `folderPress`). Shift makes no
   * difference; as the head box, it is not an anchor and a Shift-click after it starts no range.
   */
  clickFolder(folder: string) {
    this.anchor = undefined
    this.ask({ kind: "folder", folder })
  }

  /**
   * The run of changed lines that holds `line` (a click on its strip); with
   * Shift every run from the anchor's to this one, across files.
   */
  clickRun(key: string, line: SideLine, shift = false) {
    const anchor = this.anchor
    if (shift && anchor?.kind === "run") this.ask({ kind: "runs", to: { key, line }, anchor })
    else this.ask({ kind: "run", key, line, anchor: this.anchorAt("run", key, line) })
  }

  /**
   * One changed line (a click on its number); with Shift every changed line from the anchor's to
   * this one, in one file. From a line of another file it is a line of its own.
   */
  clickLine(key: string, line: SideLine, shift = false) {
    const anchor = this.anchor
    if (shift && anchor?.kind === "line" && anchor.key === key)
      this.ask({ kind: "lines", key, to: line, anchor })
    else this.ask({ kind: "line", key, line, anchor: this.anchorAt("line", key, line) })
  }

  toggleFile(key: string) {
    this.clickFile(key)
  }

  toggleRun(key: string, line: SideLine) {
    this.clickRun(key, line)
  }

  toggleLine(key: string, line: SideLine) {
    this.clickLine(key, line)
  }

  toggleMode(key: string) {
    this.ask({ kind: "mode", key })
  }

  unstageHidden(change: HiddenChange) {
    this.ask({ kind: "hidden", change })
  }

  /**
   * A click on a changed line's gutter cell: on the run's strip (its left edge) the whole run,
   * on the number that line alone; with Shift a range from the anchor (see `lineClick`). Given
   * to the viewer as `onLineNumberClick`, which calls it with the click and the item's context
   * (a file item's too, which this view never has). The click a drag ends with is not one.
   */
  readonly onLineNumberClick = (...args: ReadonlyArray<unknown>) => {
    const [props, context] = args
    if (!isDiffLineClick(props) || !isDiffItem(context)) return
    if (props.lineType !== "change-addition" && props.lineType !== "change-deletion") return
    // Nothing can be ticked here now: a press sends nothing (the band above says why).
    if (this.afterDrag || this.blocked()) return
    const key = this.keyOfItem(context.item.id)
    const file = key === undefined ? undefined : this.data.get()?.byKey.get(key)
    if (key === undefined || file === undefined) return
    const line: SideLine = { side: props.annotationSide, lineNumber: props.lineNumber }
    // A file only ticked whole is one run: its strip and its lines tick the whole file.
    if (!byLines(file)) {
      this.clickRun(key, line, props.event.shiftKey)
      return
    }
    // Where in the cell: read once, on the click.
    const offset = props.event.clientX - props.numberElement.getBoundingClientRect().left
    const click = lineClick({ strip: onStrip(offset), shift: props.event.shiftKey })
    if (click.kind === "line" || click.kind === "lines")
      this.clickLine(key, line, click.kind === "lines")
    else this.clickRun(key, line, click.kind === "runs")
  }

  /** The drag under way: the gesture, the file's shadow root, and the cells drawn as it goes. */
  private dragging:
    | {
        drag: Drag
        root: ShadowRoot
        order: ReadonlyArray<SideLine>
        /** A file only ticked whole: a drag over it takes the whole file. */
        whole: boolean
        painted: Set<Element>
        stop: () => void
      }
    | undefined

  /**
   * Just after a press on a number was carried out (or dropped) when the button came up: the
   * click the browser adds after it is part of that press, not a second tick.
   */
  private afterDrag = false

  /** Drags carried out and dropped: for the self-test. */
  readonly drags = { sent: 0, dropped: 0 }

  /**
   * A press on the page: on a changed line's number it switches that line at once and may drag
   * over others (see `drag.ts`); over a file only ticked whole it takes the whole file. A press on
   * a strip, and one with a key held, stay clicks (`onLineNumberClick`), as does any press the
   * page did not hear go down. Read once here: the cell's place, for the strip. Nothing is read
   * while the pointer moves.
   */
  readonly pointerDown = (event: PointerEvent) => {
    // A drag whose button came up where the page did not hear it (outside the window) ends here.
    if (this.dragging !== undefined) this.dragStep({ kind: "cancel" })
    if (!this.lineMarks || event.button !== 0 || this.blocked()) return
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
    const cell = changedCell(event.composedPath())
    const root = cell?.getRootNode()
    if (cell === undefined || !(root instanceof ShadowRoot)) return
    const key = this.keyOfHost(root.host)
    // The permission row: switched at once, as a number's press is (no drag from it).
    if (cell.hasAttribute(MODE_ATTRIBUTE)) {
      if (key !== undefined) this.toggleMode(key)
      return
    }
    const line = lineOfCell(cell)
    const file = key === undefined ? undefined : this.data.get()?.byKey.get(key)
    const shown = key === undefined ? undefined : this.session?.shownItem(itemIdOfKey(key))
    if (line === undefined || key === undefined || file === undefined || shown === undefined) return
    if (onStrip(event.clientX - cell.getBoundingClientRect().left)) return
    const whole = !byLines(file)
    // A whole file's lines stand as the file does: all staged unstages, anything less stages.
    const staged = whole ? file.staged === "all" : cell.getAttribute(STAGE_ATTRIBUTE) === "staged"
    const drag = startDrag(key, line, staged, shown.fileDiff)
    const order = changedLines(shown.fileDiff).map((changed) => ({
      side: changed.side,
      lineNumber: changed.lineNumber,
    }))
    const onOver = (over: Event) => {
      // Back over the diff with the button already up (let go outside the window): dropped.
      if (over instanceof PointerEvent && over.buttons === 0) {
        this.dragStep({ kind: "cancel" })
        return
      }
      const target = changedCell(over.composedPath())
      const at = target === undefined ? undefined : lineOfCell(target)
      if (at !== undefined) this.dragStep({ kind: "over", key, line: at })
    }
    const onUp = (up: PointerEvent) => {
      const path = up.composedPath()
      const target = changedCell(path)
      this.dragStep({
        kind: "release",
        key: path.includes(root.host) ? key : undefined,
        line:
          target === undefined || target.getRootNode() !== root ? undefined : lineOfCell(target),
      })
    }
    const onCancel = () => {
      this.dragStep({ kind: "cancel" })
    }
    const onKey = (pressed: KeyboardEvent) => {
      if (pressed.key === "Escape") onCancel()
    }
    root.addEventListener("pointerover", onOver)
    window.addEventListener("pointerup", onUp, true)
    window.addEventListener("pointercancel", onCancel, true)
    window.addEventListener("blur", onCancel)
    window.addEventListener("keydown", onKey, true)
    document.addEventListener("visibilitychange", onCancel)
    this.dragging = {
      drag,
      root,
      order,
      whole,
      painted: new Set(),
      stop: () => {
        root.removeEventListener("pointerover", onOver)
        window.removeEventListener("pointerup", onUp, true)
        window.removeEventListener("pointercancel", onCancel, true)
        window.removeEventListener("blur", onCancel)
        window.removeEventListener("keydown", onKey, true)
        document.removeEventListener("visibilitychange", onCancel)
      },
    }
    // Switched at once: the pressed line drawn as it will be.
    this.paintDrag()
  }

  /** The record key of a diff item's element (the viewer's host of its shadow root). */
  private keyOfHost(host: Element): string | undefined {
    const rendered = this.session?.viewer()?.getRenderedItems() ?? []
    const found = rendered.find((item) => item.element === host)
    return found === undefined ? undefined : this.keyOfItem(found.id)
  }

  /** One event of the drag under way: drawn as it goes, sent (or dropped) when it ends. */
  private dragStep(event: DragEvent) {
    const dragging = this.dragging
    if (dragging === undefined) return
    const shown = this.session?.shownItem(itemIdOfKey(dragging.drag.key))?.fileDiff
    const { drag, send } = stepDrag(dragging.drag, event, shown)
    if (drag !== undefined) {
      dragging.drag = drag
      this.paintDrag()
      return
    }
    dragging.stop()
    this.dragging = undefined
    // The click the browser gives where the button came up is part of the press.
    this.afterDrag = true
    setTimeout(() => {
      this.afterDrag = false
    }, 0)
    if (send === undefined || shown === undefined) {
      // Dropped: the lines go back to how they stand.
      unpaint(dragging.painted)
      this.drags.dropped += 1
      return
    }
    this.drags.sent += 1
    this.sendDrag(send, shown, dragging.painted)
  }

  /**
   * Lines dragged over, on the diff's file object they were dragged over on: one stage or
   * unstage, in turn. A Shift-click after it takes lines from where the drag ended.
   */
  sendDrag(range: DragRange, shown: FileDiffMetadata, painted: ReadonlySet<Element> = new Set()) {
    this.anchor = { kind: "line", key: range.key, line: range.to, staging: range.staging }
    this.ask({ kind: "drag", range, shown, painted })
  }

  /**
   * Draws the lines the drag covers as they will be, on the cells drawn now: an attribute set on
   * each, taken off the ones it no longer covers. Nothing is laid out again.
   */
  private paintDrag() {
    const dragging = this.dragging
    if (dragging === undefined) return
    const { drag, root, order, whole, painted } = dragging
    // A whole file: every line of it, as the drag takes the file.
    const covered = new Set((whole ? order : (dragLines(order, drag) ?? [])).map(lineKey))
    const state = drag.staging ? "staged" : "unstaged"
    for (const cell of root.querySelectorAll(CHANGED_CELL)) {
      const line = lineOfCell(cell)
      if (line !== undefined && covered.has(lineKey(line))) {
        cell.setAttribute(DRAG_ATTRIBUTE, state)
        painted.add(cell)
      } else if (painted.has(cell)) {
        cell.removeAttribute(DRAG_ATTRIBUTE)
        painted.delete(cell)
      }
    }
  }

  /** The record key of a diff item. */
  keyOfItem(itemId: string): string | undefined {
    return this.data.get()?.keyByItem.get(itemId)
  }

  /** The changed-line runs the diff shows for a record, once its patch is there. */
  runsOf(key: string): Array<ChangeRun> | undefined {
    const shown = this.session?.shownItem(itemIdOfKey(key))
    // A stand-in line has no runs: nothing of it is ever sent as lines.
    return shown === undefined || isPlaceholder(shown.fileDiff)
      ? undefined
      : changeRuns(shown.fileDiff)
  }

  /** Whether the diff on screen shows the version of the record's file the core read. */
  diffIsCurrent(key: string): boolean | undefined {
    const file = this.data.get()?.byKey.get(key)
    const shown = this.session?.shownItem(itemIdOfKey(key))
    if (file === undefined || shown === undefined) return undefined
    return diffMatches(file, shown.header)
  }

  /** What is known of a line-by-line record's staged lines. */
  standing(key: string): LineStanding | undefined {
    const file = this.data.get()?.byKey.get(key)
    if (file === undefined || !byLines(file)) return undefined
    const apart = this.apart.get().get(key)
    return lineStanding(file, apart?.fingerprint === file.fingerprint ? apart.lines : undefined)
  }

  revealKey(key: string) {
    this.session?.revealItem(itemIdOfKey(key))
  }

  revealLine(key: string, line: SideLine) {
    this.session?.revealLine(itemIdOfKey(key), line.side, line.lineNumber)
  }

  // ---------------------------------------------------------------------------------------
  // The marks

  /** The marks of a file object of this view's diff; undefined for a file not read by lines. */
  marksFor(fileDiff: FileDiffMetadata): FileMarks | undefined {
    const cached = this.marks.get(fileDiff)
    if (cached?.version === this.version) return cached.marks
    const marks = this.workOutMarks(fileDiff)
    this.marks.set(fileDiff, { version: this.version, marks })
    this.drawn.set(fileDiff, this.signature(fileDiff))
    return marks
  }

  private workOutMarks(fileDiff: FileDiffMetadata): FileMarks | undefined {
    const itemId = this.session?.itemIdOf(fileDiff)
    const key = itemId === undefined ? undefined : this.keyOfItem(itemId)
    const file = key === undefined ? undefined : this.data.get()?.byKey.get(key)
    if (key === undefined || file === undefined) return undefined
    if (this.blocked()) return this.plainMarks(file, fileDiff)
    if (!byLines(file)) return this.wholeMarks(key, file, fileDiff)
    // A stand-in line is no line of the file: a file the core reads by lines gets no marks on it.
    if (isPlaceholder(fileDiff)) return undefined
    if (this.diffIsCurrent(key) !== true) return undefined
    const standing = this.standing(key)
    if (standing === undefined || standing.kind === "unknown") return undefined
    const staged = { deletions: new Set<number>(), additions: new Set<number>() }
    const waiting = this.pending.get().get(key)
    const toward = waiting?.toward ?? NOTHING_TOWARD
    for (const line of changedLines(fileDiff)) {
      // A pressed line on its way is drawn as the press made it.
      const wanted = toward.get(lineKey(line))
      if (wanted ?? isStaged(standing, line) === true)
        (line.side === "deletions" ? staged.deletions : staged.additions).add(line.lineIndex)
    }
    // Each line's run, and the run's first line (removed lines come first): its strip.
    const runs = { deletions: new Map<number, RowInRun>(), additions: new Map<number, RowInRun>() }
    for (const run of changeRuns(fileDiff)) {
      const count = run.deletions.length + run.additions.length
      const ticked =
        run.deletions.filter((line) => staged.deletions.has(line.lineIndex)).length +
        run.additions.filter((line) => staged.additions.has(line.lineIndex)).length
      const state = ticked === 0 ? "none" : ticked === count ? "all" : "some"
      const first = run.deletions[0] ?? run.additions[0]
      for (const [side, lines] of [
        ["deletions", run.deletions],
        ["additions", run.additions],
      ] as const)
        for (const line of lines)
          runs[side].set(line.lineIndex, { first: line === first, run: state })
    }
    const above = this.modeRow(file, waiting)
    if (waiting === undefined)
      return { staged, pending: NO_LINES, runs, whole: false, note: false, plain: false, above }
    const indexes = new Map(
      changedLines(fileDiff).map((line) => [`${line.side}:${line.lineNumber}`, line] as const)
    )
    const pending = { deletions: new Set<number>(), additions: new Set<number>() }
    const lines = waiting.whole
      ? changedLines(fileDiff).map((line) => ({ side: line.side, lineNumber: line.lineNumber }))
      : waiting.lines
    for (const line of lines) {
      // Drawn as the press made it, not faint.
      if (toward.has(lineKey(line))) continue
      const found = indexes.get(`${line.side}:${line.lineNumber}`)
      if (found !== undefined)
        (found.side === "deletions" ? pending.deletions : pending.additions).add(found.lineIndex)
    }
    return { staged, pending, runs, whole: false, note: false, plain: false, above }
  }

  /**
   * The permission row of a file whose lines and permissions both changed (staged apart): as
   * the core read it, or as a press on it made it while that is on its way.
   */
  private modeRow(file: UncommittedFile, waiting: Touched | undefined): RowAbove | undefined {
    if (file.mode === null || file.whole !== null) return undefined
    const toward = waiting?.towardMode
    return {
      kind: "mode",
      staged: toward ?? file.mode.staged,
      pending: false,
      text: t("staging.row.mode", { old: file.mode.old, now: file.mode.new }),
    }
  }

  /**
   * How the list draws a record's box now: as the core read it, faint while a tick asked for
   * in the list is on its way. A tick asked for in the diff never makes it faint; a press on a
   * line number (or a drag, or the permission row) shows at once what the file will be (as the
   * diff's marks do), when that can be worked out from what is known of its staged lines;
   * otherwise the box stays as it was until the list is read back. Either way it changes once.
   */
  listState(key: string): { staged: Staged; faint: boolean } | undefined {
    const file = this.data.get()?.byKey.get(key)
    if (file === undefined) return undefined
    const waiting = this.pending.get().get(key)
    if (waiting === undefined) return { staged: file.staged, faint: false }
    if (waiting.fromList) return { staged: file.staged, faint: true }
    return { staged: this.pressedOutcome(key, file, waiting) ?? file.staged, faint: false }
  }

  /**
   * Every folder's box in the tree, by its path, as the list draws them: from every record's
   * `listState`, as the head box is. A press in the diff that shows its outcome in its file's
   * box at once shows it in the boxes of the folders around it too; a tick asked for in the list
   * changes them once, when the list is read back. A folder's box is faint, with the files in
   * it, while a press that takes all of it is on its way: on its own box, a folder's around it,
   * the head box. A tick on one file in it leaves it as drawn until the list is read back.
   */
  folderStates(): ReadonlyMap<string, BoxState> {
    const data = this.data.get()
    if (data === undefined) return new Map()
    return folderBoxes(
      data.records.map(({ key, file }) => ({
        path: file.path,
        whole: file.whole,
        staged: this.listState(key)?.staged ?? file.staged,
      }))
    )
  }

  /** The head box (select-all) as the list draws it: from every record's `listState`. */
  headState(): BoxState | undefined {
    const data = this.data.get()
    if (data === undefined) return undefined
    return headBox({
      ...data.uncommitted,
      files: data.records.map(({ key, file }) => ({
        ...file,
        staged: this.listState(key)?.staged ?? file.staged,
      })),
    })
  }

  /**
   * What a file will be once the presses on its way are through, worked out as the core works
   * it out: undefined when anything on its way is not a press (a strip's run, lines between),
   * or when its staged lines are not known line by line.
   */
  private pressedOutcome(key: string, file: UncommittedFile, waiting: Touched): Staged | undefined {
    if (!byLines(file)) {
      if (waiting.towardWhole === undefined) return undefined
      return waiting.towardWhole ? "all" : "none"
    }
    if (waiting.whole || waiting.lines.some((line) => !waiting.toward.has(lineKey(line))))
      return undefined
    const standing = this.standing(key)
    const counts = file.lines
    if (standing === undefined || standing.kind === "unknown" || counts === null) return undefined
    const total = counts.added + counts.removed
    let staged =
      standing.kind === "none"
        ? 0
        : standing.kind === "all"
          ? total
          : [...standing.lines.removed, ...standing.lines.added].reduce(
              (sum, run) => sum + run.last - run.first + 1,
              0
            )
    for (const [line, wanted] of waiting.toward) {
      const [side = "", number = ""] = line.split(":")
      const was = isStaged(standing, {
        side: side === "deletions" ? "deletions" : "additions",
        lineNumber: Number(number),
      })
      if (wanted && was !== true) staged += 1
      if (!wanted && was === true) staged -= 1
    }
    const content: Staged = staged <= 0 ? "none" : staged >= total ? "all" : "partly"
    if (file.mode === null) return content
    // Lines and permissions staged apart: all only when both are, none only when neither is.
    const mode = waiting.towardMode ?? file.mode.staged
    if (content === "none" && !mode) return "none"
    if (content === "all" && mode) return "all"
    return "partly"
  }

  /** Whether nothing can be ticked here now (a merge under way, unresolved conflicts, …). */
  private blocked(): boolean {
    return (this.data.get()?.uncommitted.blockers.length ?? 0) > 0
  }

  /**
   * The marks while nothing can be ticked: none on the lines (a plain diff, nothing to press);
   * a stand-in line still reads as words, and a permission change is said, with no switch.
   */
  private plainMarks(file: UncommittedFile, fileDiff: FileDiffMetadata): FileMarks {
    const empty = { deletions: new Map<number, RowInRun>(), additions: new Map<number, RowInRun>() }
    return {
      staged: NO_LINES,
      pending: NO_LINES,
      runs: empty,
      whole: !byLines(file),
      note: isPlaceholder(fileDiff),
      plain: true,
      above:
        file.mode !== null && file.whole === null
          ? {
              kind: "says",
              text: t("staging.row.mode", { old: file.mode.old, now: file.mode.new }),
            }
          : undefined,
    }
  }

  /**
   * The marks of a file only ticked whole (new, deleted, untracked, …): its changed lines are one
   * run, whose strip says how much of the file is staged.
   */
  private wholeMarks(key: string, file: UncommittedFile, fileDiff: FileDiffMetadata): FileMarks {
    const lines = changedLines(fileDiff)
    // A press on its way: the file drawn as the press made it, not faint.
    const toward = this.pending.get().get(key)?.towardWhole
    const run =
      toward !== undefined
        ? toward
          ? "all"
          : "none"
        : file.staged === "all"
          ? "all"
          : file.staged === "partly"
            ? "some"
            : "none"
    const first = lines[0]
    const runs = { deletions: new Map<number, RowInRun>(), additions: new Map<number, RowInRun>() }
    for (const line of lines) runs[line.side].set(line.lineIndex, { first: line === first, run })
    const pending = { deletions: new Set<number>(), additions: new Set<number>() }
    if (this.pending.get().has(key) && toward === undefined)
      for (const line of lines) pending[line.side].add(line.lineIndex)
    // A file with no lines to click has one stand-in line (its row under the header). A file
    // whose staged content matches none of its lines says so in a row above them: its lines then
    // show no ticks of their own, and a press stages the whole file as it is now.
    return {
      staged: NO_LINES,
      pending,
      runs,
      whole: true,
      note: isPlaceholder(fileDiff),
      plain: false,
      above:
        file.whole?.reason === "unreproducible" && !isPlaceholder(fileDiff)
          ? { kind: "says", text: t("staging.row.unreproducible") }
          : undefined,
    }
  }

  /** What a file object's marks depend on, in a word: compared to redraw only what moved. */
  private signature(fileDiff: FileDiffMetadata): string {
    const itemId = this.session?.itemIdOf(fileDiff)
    const key = itemId === undefined ? undefined : this.keyOfItem(itemId)
    if (key === undefined) return ""
    const file = this.data.get()?.byKey.get(key)
    const apart = this.apart.get().get(key)
    const waiting = this.pending.get().get(key)
    return [
      file?.fingerprint ?? "",
      this.blocked() ? "blocked" : "",
      file === undefined ? "" : this.diffIsCurrent(key) === true ? "current" : "old",
      apart?.fingerprint ?? "",
      waiting === undefined
        ? ""
        : [
            waiting.whole,
            waiting.towardWhole,
            waiting.towardMode,
            waiting.lines.map(lineKey).join(","),
            [...waiting.toward].map(([line, staging]) => `${line}=${staging}`).join(","),
          ].join(":"),
    ].join("|")
  }

  /** What the marks are drawn from changed: the rendered rows of the files that moved redraw. */
  private changed() {
    this.version += 1
    if (!this.lineMarks) return
    const viewer = this.session?.viewer()
    if (viewer === undefined) return
    this.counts.redraws += redraw(
      viewer,
      (fileDiff) => this.drawn.get(fileDiff) !== this.signature(fileDiff)
    )
  }

  /**
   * The interface's language changed: the marks are worked out again, so that the rows of words
   * above files (a permission change, why a file's lines show no ticks) are in it, and the files
   * on screen laid out again. Nothing is read again.
   */
  languageChanged() {
    this.version += 1
    if (!this.lineMarks) return
    const viewer = this.session?.viewer()
    if (viewer === undefined) return
    this.counts.redraws += redraw(viewer, () => true)
  }

  /** Reads apart the staged lines of files with more runs of them than the list carries. */
  private askApart() {
    const data = this.data.get()
    if (data === undefined) return
    for (const { key, file } of data.records) {
      if (!file.stagedLinesOnRequest) continue
      const known = this.apart.get().get(key)
      const asked = `${key}\u0000${file.fingerprint}`
      if (known?.fingerprint === file.fingerprint || this.asking.has(asked)) continue
      this.asking.add(asked)
      void dispatch
        .stagedLines(this.checkout, file.path)
        .then((raw) => {
          const read = decodeFileLines(raw)
          if (read.fingerprint !== file.fingerprint) return
          this.apart.update((map) => new Map(map).set(key, read))
          this.changed()
        })
        .catch(() => undefined)
        .finally(() => {
          this.asking.delete(asked)
        })
    }
  }

  // ---------------------------------------------------------------------------------------
  // Carrying ticks out

  private ask(intent: Intent) {
    this.problem.set(undefined)
    this.queue.push(intent)
    this.showPending()
    void this.pump()
  }

  /** The intent being carried out; faint along with those still waiting. */
  private active: Intent | undefined

  /** The faint boxes: what the intent under way and those waiting touch. */
  private showPending() {
    const next = new Map<string, Touched>()
    const intents = this.active === undefined ? this.queue : [this.active, ...this.queue]
    for (const intent of intents)
      for (const [key, touched] of this.touches(intent)) {
        const before = next.get(key)
        // A later press on the same lines decides how they are drawn.
        next.set(key, {
          whole: (before?.whole ?? false) || touched.whole,
          lines: [...(before?.lines ?? []), ...touched.lines],
          toward: new Map([...(before?.toward ?? []), ...touched.toward]),
          towardWhole: touched.towardWhole ?? before?.towardWhole,
          towardMode: touched.towardMode ?? before?.towardMode,
          fromList: (before?.fromList ?? false) || touched.fromList,
        })
      }
    this.pending.set(next)
    this.changed()
  }

  /**
   * The folders of the tree with files in them: in `folder` at any depth and it, or all; for
   * their boxes to be faint along with every file in them.
   */
  private foldersIn(folder: string | undefined): Array<string> {
    const found = new Set<string>()
    for (const { file } of this.data.get()?.records ?? [])
      if (folder === undefined || inFolder(folder, file.path))
        for (let at = file.path.indexOf("/"); at !== -1; at = file.path.indexOf("/", at + 1)) {
          const around = file.path.slice(0, at)
          if (folder === undefined || around === folder || inFolder(folder, around))
            found.add(around)
        }
    return [...found]
  }

  /** The record keys and lines an intent touches, as far as can be said before its turn. */
  private touches(intent: Intent): Array<[string, Touched]> {
    const fromList =
      intent.kind === "file" ||
      intent.kind === "files" ||
      intent.kind === "all" ||
      intent.kind === "folder" ||
      intent.kind === "hidden"
    const whole: Touched = {
      whole: true,
      lines: [],
      toward: NOTHING_TOWARD,
      towardWhole: undefined,
      towardMode: undefined,
      fromList,
    }
    const some = (lines: ReadonlyArray<SideLine>): Touched => ({
      whole: false,
      lines,
      toward: NOTHING_TOWARD,
      towardWhole: undefined,
      towardMode: undefined,
      fromList,
    })
    if (intent.kind === "hidden") return [[hiddenKey(intent.change), whole]]
    if (intent.kind === "all") {
      const data = this.data.get()
      return [
        [HEAD_BOX, whole],
        ...this.foldersIn(undefined).map((folder): [string, Touched] => [
          folderBoxKey(folder),
          whole,
        ]),
        ...(data?.records ?? []).map(({ key }): [string, Touched] => [key, whole]),
        ...(data?.uncommitted.hidden ?? []).map((change): [string, Touched] => [
          hiddenKey(change),
          whole,
        ]),
      ]
    }
    if (intent.kind === "folder") {
      const records = this.data.get()?.records ?? []
      return [
        ...this.foldersIn(intent.folder).map((folder): [string, Touched] => [
          folderBoxKey(folder),
          whole,
        ]),
        ...records
          .filter(({ file }) => inFolder(intent.folder, file.path))
          .map(({ key }): [string, Touched] => [key, whole]),
      ]
    }
    if (intent.kind === "file") return [[intent.key, whole]]
    if (intent.kind === "mode") {
      // Pressed on its row: drawn at once as the press makes it, as a line number's press is.
      const staged = this.data.get()?.byKey.get(intent.key)?.mode?.staged ?? false
      return [[intent.key, { ...some([]), towardMode: !staged }]]
    }
    if (intent.kind === "files")
      return (this.filesBetween(intent.anchor.key, intent.to, intent.order) ?? []).map((key) => [
        key,
        whole,
      ])
    if (intent.kind === "lines") return [[intent.key, some(this.linesFromAnchor(intent) ?? [])]]
    if (intent.kind === "drag") {
      const { key, staging } = intent.range
      const dragged = this.data.get()?.byKey.get(key)
      if (dragged !== undefined && !byLines(dragged))
        return [[key, { ...whole, towardWhole: staging }]]
      const lines = this.draggedLines(intent) ?? []
      return [
        [
          key,
          {
            whole: false,
            lines,
            toward: new Map(lines.map((line) => [lineKey(line), staging])),
            towardWhole: undefined,
            towardMode: undefined,
            fromList: false,
          },
        ],
      ]
    }
    if (intent.kind === "runs")
      return (this.unitsFromAnchor(intent) ?? []).map((unit) => [
        unit.key,
        unit.kind === "whole" ? whole : some(runLines(unit.run)),
      ])
    const runs = this.runsOf(intent.key) ?? []
    if (intent.kind === "line") return [[intent.key, some([intent.line])]]
    const found = runAt(runs, intent.line.side, intent.line.lineNumber)
    return [[intent.key, some(found === undefined ? [] : runLines(found.run))]]
  }

  /** The record keys from one file's to another's, in the list's order (`order`, or the records'). */
  private filesBetween(
    from: string,
    to: string,
    order: ReadonlyArray<string> | undefined
  ): Array<string> | undefined {
    const keys = order ?? (this.data.get()?.records ?? []).map((record) => record.key)
    return between(
      keys,
      (key) => key === from,
      (key) => key === to
    )
  }

  /**
   * Every run of changed lines of the diff, in the diff's order (git's files, then the untracked
   * ones): the runs of files read by lines, and each other file as one unit.
   */
  private units(): Array<Unit> {
    const units: Array<Unit> = []
    for (const { key, file } of this.recordsInDiffOrder()) {
      const runs = byLines(file) ? this.runsOf(key) : undefined
      if (runs === undefined || runs.length === 0) units.push({ kind: "whole", key })
      else for (const run of runs) units.push({ kind: "run", key, run })
    }
    return units
  }

  /**
   * The records in the order the diff on screen shows them. A new file ticked whole stays where
   * the diff had it (at the end, with the untracked files: the diff is not read again for it,
   * see `diff::fingerprint`), while the core lists it among git's files: the screen's order is
   * the one a range follows. The core's order while the diff does not show every record.
   */
  private recordsInDiffOrder(): ReadonlyArray<Keyed> {
    const data = this.data.get()
    if (data === undefined) return []
    const shown = this.session?.itemOrder() ?? []
    const records: Array<Keyed> = []
    for (const itemId of shown) {
      const key = data.keyByItem.get(itemId)
      const file = key === undefined ? undefined : data.byKey.get(key)
      if (key !== undefined && file !== undefined) records.push({ key, file })
    }
    return records.length === data.inDiffOrder.length ? records : data.inDiffOrder
  }

  private unitsFromAnchor(intent: Extract<Intent, { kind: "runs" }>) {
    return unitsBetween(
      this.units(),
      { key: intent.anchor.key, line: intent.anchor.line },
      intent.to
    )
  }

  private linesFromAnchor(intent: Extract<Intent, { kind: "lines" }>) {
    const shown = this.session?.shownItem(itemIdOfKey(intent.key))
    if (shown === undefined || intent.anchor.line === undefined || isPlaceholder(shown.fileDiff))
      return undefined
    const lines = changedLines(shown.fileDiff).map((line) => ({
      side: line.side,
      lineNumber: line.lineNumber,
    }))
    return linesBetween(lines, intent.anchor.line, intent.to)
  }

  /** The changed lines a drag covered, on the diff it was dragged over (not one read since). */
  private draggedLines(intent: Extract<Intent, { kind: "drag" }>) {
    const shown = this.session?.shownItem(itemIdOfKey(intent.range.key))
    if (shown?.fileDiff !== intent.shown || isPlaceholder(shown.fileDiff)) return undefined
    const lines = changedLines(shown.fileDiff).map((line) => ({
      side: line.side,
      lineNumber: line.lineNumber,
    }))
    return dragLines(lines, intent.range)
  }

  private async pump() {
    if (this.running) return
    this.running = true
    try {
      for (let intent = this.queue.shift(); intent !== undefined; intent = this.queue.shift()) {
        this.active = intent
        try {
          await this.carryOut(intent)
        } catch (error) {
          this.fail(t("staging.tick.notStaged", { reason: messageOf(error) }))
        }
        this.active = undefined
        // The faint boxes go with what no longer waits.
        this.showPending()
        // A press's cells, drawn as it made them since the button came up (the marks draw them
        // so too meanwhile, whatever the viewer redraws): back to the marks alone, once the rows
        // redrawn from the list read after it are on screen.
        if (intent.kind === "drag") afterFrames(2, () => unpaint(intent.painted))
      }
    } finally {
      this.running = false
    }
  }

  private fail(text: string) {
    this.problem.set(text)
    announce(text, true)
  }

  /** Reads the list again now, and has the view follow it. */
  async refresh(): Promise<void> {
    this.counts.reads += 1
    const fresh = await this.read()
    // Read back at the end of the tick under way: it is through, so the list and what is on
    // its way change together (one render), never the new list while the box is still faint.
    if (this.active !== undefined) {
      this.active = undefined
      this.data.set(keyed(fresh))
      this.askApart()
      this.showPending()
      return
    }
    this.setData(fresh)
  }

  /** The diff on screen is not the file the core read: both are read again. */
  private async readBoth() {
    await Promise.all([this.session?.reload(), this.refresh().catch(() => undefined)])
  }

  private async carryOut(intent: Intent) {
    const planned = await this.plan(intent)
    if (planned === undefined) return
    if ("problem" in planned) {
      this.fail(planned.problem)
      if (planned.stale) await this.readBoth()
      return
    }
    this.counts.ticks += 1
    let result: RunResult
    try {
      result = await dispatch.operationRunNow(this.checkout, planned.operation)
    } catch (error) {
      this.counts.failed += 1
      this.fail(planned.failed(messageOf(error)))
      await this.refresh().catch(() => undefined)
      return
    }
    this.report(result, planned.failed)
    if (result.outcome.kind === "refused" && result.outcome.changed) await this.readBoth()
    else await this.refresh()
    // Files of a range left out because the diff on screen is older: said, and read again.
    if (result.outcome.kind === "done" && planned.note !== undefined) {
      this.fail(planned.note)
      await this.session?.reload()
    }
  }

  private report(result: RunResult, failed: (reason: string) => string) {
    const { outcome } = result
    if (outcome.kind === "done") return
    if (outcome.kind === "refused") {
      this.counts.refused += 1
      const reason = outcome.reasons.join("; ")
      // A file that changed since it was read: the core's sentence says so and what to do.
      this.fail(outcome.changed ? reason : failed(reason))
      return
    }
    this.counts.failed += 1
    // git's own words, as it said them: the first line is the one that names the trouble
    // (an `index.lock` held by someone else, say).
    const said = result.details
      .trim()
      .split("\n")
      .find((line) => line.trim() !== "")
    this.fail(
      failed(
        said === undefined
          ? result.message
          : t("staging.tick.gitSaid", { message: result.message, said })
      )
    )
  }

  /** A pick of some changed lines of a file (no permission change), as spans. */
  private linesPick(file: UncommittedFile, lines: ReadonlyArray<SideLine>): FilePick {
    return {
      path: file.path,
      fingerprint: file.fingerprint,
      pick: {
        kind: "lines",
        mode: false,
        spans: spansOf(lines).map((span) => ({
          side: coreSide(span.side),
          first: span.first,
          last: span.last,
        })),
      },
    }
  }

  /** What a tick does now, with the list as it is: the operation, or why there is none. */
  private async plan(
    intent: Intent
  ): Promise<Planned | { problem: string; stale: boolean } | undefined> {
    const data = this.data.get()
    if (data === undefined) return undefined
    if (intent.kind === "hidden") {
      const change = data.uncommitted.hidden.find((hidden) => hidden.path === intent.change.path)
      return change === undefined ? undefined : stage([wholePick(change)], false)
    }
    if (intent.kind === "all" || intent.kind === "folder") {
      const { staging, files } =
        intent.kind === "all"
          ? headPress(data.uncommitted)
          : folderPress(data.uncommitted, intent.folder)
      return files.length === 0 ? undefined : stage(files.map(wholePick), staging)
    }
    if (intent.kind === "files") return this.planFiles(intent)
    if (intent.kind === "runs") return this.planRuns(intent)
    if (intent.kind === "lines") return this.planLines(intent)
    if (intent.kind === "drag") return this.planDrag(intent)
    const file = data.byKey.get(intent.key)
    if (file === undefined) return undefined
    if (intent.kind === "file") {
      intent.anchor.staging = file.staged !== "all"
      return stage([wholePick(file)], intent.anchor.staging)
    }
    if (intent.kind === "mode") {
      if (file.mode === null) return undefined
      if (!byLines(file)) return stage([wholePick(file)], !file.mode.staged)
      const pick: FilePick = {
        path: file.path,
        fingerprint: file.fingerprint,
        pick: { kind: "lines", spans: [], mode: true },
      }
      return stage([pick], !file.mode.staged)
    }
    // A file only ticked whole: a click on any of its lines is the whole file.
    if (!byLines(file)) {
      intent.anchor.staging = file.staged !== "all"
      return stage([wholePick(file)], intent.anchor.staging)
    }
    // A run or a line: only on the diff the core read, and with its staged lines known.
    if (this.diffIsCurrent(intent.key) !== true)
      return { problem: t("staging.tick.diffWasOld"), stale: true }
    let standing = this.standing(intent.key)
    if (standing?.kind === "unknown") {
      await this.readApartNow(intent.key, file)
      standing = this.standing(intent.key)
    }
    const runs = this.runsOf(intent.key) ?? []
    const run = runAt(runs, intent.line.side, intent.line.lineNumber)?.run
    if (run === undefined || standing === undefined || standing.kind === "unknown") return undefined
    const picked = intent.kind === "line" ? [intent.line] : runLines(run)
    // A line: the other way from how it stands. A run: all ticked unticks it, anything less
    // ticks the rest.
    const staging =
      intent.kind === "line"
        ? isStaged(standing, intent.line) !== true
        : !picked.every((line) => isStaged(standing, line) === true)
    intent.anchor.staging = staging
    return stage([this.linesPick(file, picked)], staging)
  }

  /** Shift on a file's box: every file from the anchor's, to the anchor's new state. */
  private planFiles(intent: Extract<Intent, { kind: "files" }>) {
    const staging = intent.anchor.staging
    if (staging === undefined) return { problem: t("staging.tick.rangeWithoutStart"), stale: false }
    const byKey = this.data.get()?.byKey
    // A path once: its two records (a deletion staged while the file is still there) would
    // otherwise ask the core for the same path twice, which it refuses. A file with unresolved
    // conflicts is left out, as select-all leaves it (it has no box).
    const seen = new Set<string>()
    const picks = (this.filesBetween(intent.anchor.key, intent.to, intent.order) ?? [])
      .map((key) => byKey?.get(key))
      .filter((file): file is UncommittedFile => file !== undefined)
      .filter((file) => file.whole?.reason !== "conflicted")
      .filter((file) => (staging ? file.staged !== "all" : file.staged !== "none"))
      .filter((file) => {
        if (seen.has(file.path)) return false
        seen.add(file.path)
        return true
      })
      .map(wholePick)
    return picks.length === 0 ? undefined : stage(picks, staging)
  }

  /**
   * Shift on a run's strip: every run from the anchor's, across files, to the anchor's new
   * state, in one operation. A file only ticked whole in between is taken whole; a file read by
   * lines whose diff on screen is not the one the core read is left out, and said so after.
   */
  private planRuns(intent: Extract<Intent, { kind: "runs" }>) {
    const staging = intent.anchor.staging
    if (staging === undefined) return { problem: t("staging.tick.rangeWithoutStart"), stale: false }
    const units = this.unitsFromAnchor(intent)
    const byKey = this.data.get()?.byKey
    if (units === undefined || byKey === undefined) return undefined
    const picks: Array<FilePick> = []
    const leftOut: Array<string> = []
    for (const key of new Set(units.map((unit) => unit.key))) {
      const file = byKey.get(key)
      if (file === undefined) continue
      const own = units.filter((unit) => unit.key === key)
      if (own.some((unit) => unit.kind === "whole")) {
        if (staging ? file.staged !== "all" : file.staged !== "none") picks.push(wholePick(file))
        continue
      }
      if (this.diffIsCurrent(key) !== true) {
        leftOut.push(file.path)
        continue
      }
      const standing = this.standing(key)
      // Lines already as wanted need nothing; when that is not known, all are sent (staging a
      // staged line changes nothing).
      const lines = own
        .flatMap((unit) => (unit.kind === "run" ? runLines(unit.run) : []))
        .filter(
          (line) =>
            standing === undefined ||
            standing.kind === "unknown" ||
            isStaged(standing, line) !== staging
        )
      if (lines.length > 0) picks.push(this.linesPick(file, lines))
    }
    const note = leftOut.length === 0 ? undefined : leftOutOfRange(leftOut.length, leftOut[0] ?? "")
    if (picks.length === 0) return note === undefined ? undefined : { problem: note, stale: true }
    return { ...stage(picks, staging), note }
  }

  /**
   * Lines dragged over: every changed line from the first to the last, in the diff's order, to
   * what the first one was made (lines already so left out). Only on the diff they were dragged
   * over and only when it is the file the core read; otherwise nothing is sent.
   */
  private planDrag(intent: Extract<Intent, { kind: "drag" }>) {
    const { key, staging } = intent.range
    const file = this.data.get()?.byKey.get(key)
    if (file === undefined) return undefined
    // A file only ticked whole: the whole file, unless it already is as the drag made it.
    if (!byLines(file)) {
      if (staging ? file.staged === "all" : file.staged === "none") return undefined
      return stage([wholePick(file)], staging)
    }
    const lines = this.draggedLines(intent)
    if (lines === undefined) return { problem: t("staging.tick.dragDropped"), stale: false }
    if (this.diffIsCurrent(key) !== true)
      return { problem: t("staging.tick.diffWasOld"), stale: true }
    const standing = this.standing(key)
    const wanted = lines.filter(
      (line) =>
        standing === undefined ||
        standing.kind === "unknown" ||
        isStaged(standing, line) !== staging
    )
    return wanted.length === 0 ? undefined : stage([this.linesPick(file, wanted)], staging)
  }

  /** Shift on a line number: every changed line from the anchor's, in its file. */
  private planLines(intent: Extract<Intent, { kind: "lines" }>) {
    const staging = intent.anchor.staging
    if (staging === undefined) return { problem: t("staging.tick.rangeWithoutStart"), stale: false }
    const file = this.data.get()?.byKey.get(intent.key)
    if (file === undefined || !byLines(file)) return undefined
    if (this.diffIsCurrent(intent.key) !== true)
      return { problem: t("staging.tick.diffWasOld"), stale: true }
    const lines = this.linesFromAnchor(intent)
    if (lines === undefined || lines.length === 0) return undefined
    return stage([this.linesPick(file, lines)], staging)
  }

  private async readApartNow(key: string, file: UncommittedFile) {
    try {
      const read = decodeFileLines(await dispatch.stagedLines(this.checkout, file.path))
      if (read.fingerprint === file.fingerprint)
        this.apart.update((map) => new Map(map).set(key, read))
    } catch {
      // The tick then does nothing; the list read after it says how things stand.
    }
  }
}
