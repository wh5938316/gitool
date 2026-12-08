import {
  type CodeView,
  DiffHunksRenderer,
  DiffLayout,
  type FileDiffMetadata,
  type LineDecoration,
  type SplitLineDecorationProps,
  type UnifiedLineDecorationProps,
} from "@pierre/diffs"
import { WorkerPoolManager } from "@pierre/diffs/worker"

import { type FrameStats, nextFrame, recordFrames } from "@/bench/measure"
import { type ChangedLine, changedLines, everyOtherLine } from "@/features/staging/lines"

/**
 * Marks on many separate diff lines at once, for finding out whether picking single lines to
 * stage can be drawn on the virtualized diff. Measurement only: nothing in the app uses it.
 *
 * Why the row decoration and not the viewer's public options:
 *
 * - `selectedLines` holds one contiguous range per viewer, so it cannot hold every other line.
 * - Line annotations add a row under the line (with a React portal per annotation when they
 *   render something); they are not a mark on the line itself.
 * - A stylesheet alone cannot tell rows apart: rows carry their number, side and type
 *   (`data-line`, `data-line-type`, `data-line-index`), but nothing says which file they belong
 *   to, and the item elements are pooled and reused for other files. One rule per marked line
 *   would also grow with the diff (tens of thousands of attribute selectors for every row the
 *   style engine looks at).
 *
 * Each row's attributes come from its renderer's `getUnifiedLineDecoration` (or
 * `getSplitLineDecoration`), which the library's own merge-conflict renderer overrides to
 * colour conflict lines. Asked here for a marked line, it adds `MARK_ATTRIBUTE` to the row's
 * gutter and content cells; one rule in the viewer's `unsafeCSS` (`MARK_CSS`) draws it. Rows
 * built later, as the view scrolls, get the attribute as they are laid out, and a toggle only
 * has the rendered items lay out their window again: the reconciler then sets or removes one
 * attribute per changed row, keeps the rows' text and tokens, and the highlight result stays in
 * the renderer's cache. The hook is installed on the class's prototype, since the viewer makes
 * its renderers itself; this is the library's internal API and can change in any version.
 */

/** The attribute a marked line's gutter and content cells carry. */
export const MARK_ATTRIBUTE = "data-gitool-mark"

/**
 * For the viewer's `unsafeCSS`. A plain box shadow, which nothing in the library's own CSS
 * uses, so its computed value tells a marked row from an unmarked one.
 */
export const MARK_CSS = `[data-line][${MARK_ATTRIBUTE}]{box-shadow:inset 3px 0 0 0 #8b5cf6}
[data-column-number][${MARK_ATTRIBUTE}]{text-decoration:underline}`

const round = (value: number) => Number(value.toFixed(2))

type Call = (self: unknown, args: ReadonlyArray<unknown>) => unknown
type Wrapped = (this: unknown, ...args: Array<never>) => unknown

/** Puts what `wrap` makes of `owner[name]` in its place; returns the undo. */
function patchMethod(owner: object, name: string, wrap: (call: Call) => Wrapped): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(owner, name)
  const original: unknown = descriptor?.value
  if (descriptor === undefined || typeof original !== "function")
    throw new Error(`the viewer has no method "${name}" any more; its internals changed`)
  const call: Call = (self, args) => {
    const result: unknown = Reflect.apply(original, self, args)
    return result
  }
  Object.defineProperty(owner, name, { ...descriptor, value: wrap(call) })
  return () => {
    Object.defineProperty(owner, name, descriptor)
  }
}

/** Counts calls of `owner[name]` without changing them; undefined when it has no such method. */
function countCalls(owner: object, name: string, onCall: () => void): (() => void) | undefined {
  if (typeof Object.getOwnPropertyDescriptor(owner, name)?.value !== "function") return undefined
  return patchMethod(
    owner,
    name,
    (call) =>
      function (this: unknown, ...args: Array<unknown>) {
        onCall()
        return call(this, args)
      }
  )
}

/** The marks of one file, by the index the decoration hook is given and by line number. */
export type MarkedFile = {
  deletions: ReadonlySet<number>
  additions: ReadonlySet<number>
  /** The same lines by number, as rendered rows carry them in `data-line`. */
  deletionNumbers: ReadonlySet<number>
  additionNumbers: ReadonlySet<number>
}

export type LineMarker = {
  /** Whether marks are drawn. Rows already in the DOM follow at their next layout. */
  on: boolean
  /** Sets the marked lines of one file (replacing any it had). */
  mark: (fileDiff: FileDiffMetadata, lines: ReadonlyArray<ChangedLine>) => void
  marked: (fileDiff: FileDiffMetadata) => MarkedFile | undefined
  /** Decorations asked for, and marks handed out, since installing. */
  readonly counts: { decorations: number; marks: number }
  uninstall: () => void
}

function isDecoration(value: unknown): value is LineDecoration {
  return typeof value === "object" && value !== null && "gutterLineType" in value
}

/** `base` with the mark added to both cells: a new object, as the layout's row cache expects. */
function withMark(base: unknown): unknown {
  if (!isDecoration(base)) return base
  return {
    ...base,
    gutterProperties: { ...base.gutterProperties, [MARK_ATTRIBUTE]: "" },
    contentProperties: { ...base.contentProperties, [MARK_ATTRIBUTE]: "" },
  }
}

/**
 * Hooks the row decoration of every diff renderer on the page. Marks are kept per file
 * object, which is what a renderer lays out (`diffCache`); with `on` false the hook only
 * forwards, so it can stay installed for the measurements without marks.
 */
export function installLineMarker(): LineMarker {
  const files = new WeakMap<FileDiffMetadata, MarkedFile>()
  const counts = { decorations: 0, marks: 0 }
  const marker: LineMarker = {
    on: false,
    mark: (fileDiff, lines) => {
      const deletions = new Set<number>()
      const additions = new Set<number>()
      const deletionNumbers = new Set<number>()
      const additionNumbers = new Set<number>()
      for (const line of lines) {
        if (line.side === "deletions") {
          deletions.add(line.lineIndex)
          deletionNumbers.add(line.lineNumber)
        } else {
          additions.add(line.lineIndex)
          additionNumbers.add(line.lineNumber)
        }
      }
      files.set(fileDiff, { deletions, additions, deletionNumbers, additionNumbers })
    },
    marked: (fileDiff) => files.get(fileDiff),
    counts,
    uninstall: () => {
      for (const undo of undos.toReversed()) undo()
    },
  }
  const fileOf = (renderer: unknown): MarkedFile | undefined => {
    if (!(renderer instanceof DiffHunksRenderer)) return undefined
    const diff = renderer.diffCache
    return diff === undefined ? undefined : files.get(diff)
  }
  const prototype = DiffHunksRenderer.prototype
  const undos = [
    patchMethod(
      prototype,
      "getUnifiedLineDecoration",
      (call) =>
        function (this: unknown, props: UnifiedLineDecorationProps): unknown {
          const base = call(this, [props])
          counts.decorations += 1
          if (!marker.on || props.type !== "change") return base
          const file = fileOf(this)
          if (file === undefined) return base
          const deletion = props.lineType === "change-deletion"
          const index = deletion ? props.deletionLineIndex : props.additionLineIndex
          if (index === undefined || !(deletion ? file.deletions : file.additions).has(index))
            return base
          counts.marks += 1
          return withMark(base)
        }
    ),
    patchMethod(
      prototype,
      "getSplitLineDecoration",
      (call) =>
        function (this: unknown, props: SplitLineDecorationProps): unknown {
          const base = call(this, [props])
          counts.decorations += 1
          if (!marker.on || props.type !== "change" || props.lineIndex === undefined) return base
          const file = fileOf(this)
          const marks = props.side === "deletions" ? file?.deletions : file?.additions
          if (marks === undefined || !marks.has(props.lineIndex)) return base
          counts.marks += 1
          return withMark(base)
        }
    ),
  ]
  return marker
}

/** What the library did, counted at the methods that do it. */
export type LibraryWork = {
  /** Windows rendered (`DiffHunksRenderer.renderDiff`): one per item per render not skipped. */
  renders: number
  /** Row walks of a window (`DiffLayout.layout`). */
  layouts: number
  /** Highlight jobs handed to the worker pool; null when that method was not found. */
  highlightJobs: number | null
  /** Highlighting done on the main thread instead; null when that method was not found. */
  mainThreadHighlights: number | null
  /** Highlight results a renderer received. */
  highlightResults: number
  /** Plain-text windows built for a file with no highlight result: its tokens were not cached. */
  plainWindows: number
}

/**
 * Counts the library's rendering and highlighting work from now on. The two highlighting
 * methods are not part of its typings (`submitTask` is private), so they are looked up by name
 * and reported as null when missing rather than failing the measurement.
 */
export function watchLibraryWork(): { read: () => LibraryWork; stop: () => void } {
  const work = {
    renders: 0,
    layouts: 0,
    highlightJobs: 0,
    mainThreadHighlights: 0,
    highlightResults: 0,
    plainWindows: 0,
  }
  const undoJobs = countCalls(WorkerPoolManager.prototype, "submitTask", () => {
    work.highlightJobs += 1
  })
  const undoMainThread = countCalls(
    DiffHunksRenderer.prototype,
    "renderDiffWithHighlighter",
    () => {
      work.mainThreadHighlights += 1
    }
  )
  const undos = [
    countCalls(DiffHunksRenderer.prototype, "renderDiff", () => {
      work.renders += 1
    }),
    countCalls(DiffLayout.prototype, "layout", () => {
      work.layouts += 1
    }),
    countCalls(DiffHunksRenderer.prototype, "onHighlightSuccess", () => {
      work.highlightResults += 1
    }),
    countCalls(WorkerPoolManager.prototype, "getPlainDiffAST", () => {
      work.plainWindows += 1
    }),
    undoJobs,
    undoMainThread,
  ]
  return {
    read: () => ({
      ...work,
      highlightJobs: undoJobs === undefined ? null : work.highlightJobs,
      mainThreadHighlights: undoMainThread === undefined ? null : work.mainThreadHighlights,
    }),
    stop: () => {
      for (const undo of undos.toReversed()) undo?.()
    },
  }
}

const minus = (after: number | null, before: number | null) =>
  after === null || before === null ? null : after - before

/** What the library did between two readings. */
export function workSince(after: LibraryWork, before: LibraryWork): LibraryWork {
  return {
    renders: after.renders - before.renders,
    layouts: after.layouts - before.layouts,
    highlightJobs: minus(after.highlightJobs, before.highlightJobs),
    mainThreadHighlights: minus(after.mainThreadHighlights, before.mainThreadHighlights),
    highlightResults: after.highlightResults - before.highlightResults,
    plainWindows: after.plainWindows - before.plainWindows,
  }
}

/**
 * Whether `work` started tokenizing (a job for the pool, highlighting on the main thread) or drew
 * plain text for want of tokens: what a toggle itself would cause. Highlight results that arrive
 * are left out: one can be a straggler for an item next to the view, asked for before.
 */
export function startedTokenizing(work: LibraryWork): boolean {
  return (
    (work.highlightJobs ?? 0) > 0 || (work.mainThreadHighlights ?? 0) > 0 || work.plainWindows > 0
  )
}

/**
 * Marks every other changed line of every diff item, in the order the unified view shows them,
 * so no two marks are neighbours. Sets the marks only; `on` and a relayout show them.
 */
export function markEveryOtherChangedLine(
  viewer: CodeView,
  marker: LineMarker,
  itemIds: ReadonlyArray<string>
): { files: number; changedLines: number; markedLines: number; ms: number } {
  const started = performance.now()
  let files = 0
  let changed = 0
  let marked = 0
  for (const id of itemIds) {
    const item = viewer.getItem(id)
    if (item?.type !== "diff") continue
    const lines = changedLines(item.fileDiff)
    const picked = everyOtherLine(lines)
    marker.mark(item.fileDiff, picked)
    files += 1
    changed += lines.length
    marked += picked.length
  }
  return {
    files,
    changedLines: changed,
    markedLines: marked,
    ms: round(performance.now() - started),
  }
}

/**
 * How the viewer is asked to lay out again what the marks changed:
 *
 * - `rerender`: each diff item in the DOM lays out its window again
 *   (`VirtualizedFileDiff.rerender`); items out of view pick the marks up when they render.
 * - `version`: every item is handed back with its version raised (`CodeView.updateItem`), the
 *   path the library documents for a changed item. It also re-measures the layout from the
 *   first item on. In the app this would have to go through whoever owns the items (the
 *   session), or its next update with an equal version would be ignored.
 */
export type Trigger = "rerender" | "version"

/** Asks the viewer to lay out again; returns how many items were asked. */
export function relayout(
  viewer: CodeView,
  trigger: Trigger,
  itemIds: ReadonlyArray<string>
): number {
  let asked = 0
  if (trigger === "rerender") {
    for (const rendered of viewer.getRenderedItems()) {
      if (rendered.type !== "diff") continue
      rendered.instance.rerender()
      asked += 1
    }
    return asked
  }
  for (const id of itemIds) {
    const item = viewer.getItem(id)
    if (item === undefined) continue
    viewer.updateItem({ ...item, version: (item.version ?? 0) + 1 })
    asked += 1
  }
  return asked
}

/** What changed inside the rendered items' shadow trees. */
export type Mutations = {
  /** The mark attribute set or removed: expected, two per toggled row (gutter and content). */
  markAttributes: number
  /** Any other attribute: the library rewriting something besides the mark. */
  otherAttributes: number
  /** Nodes added and removed: rows or cells rebuilt rather than patched. */
  addedNodes: number
  removedNodes: number
}

function watchMutations(viewer: CodeView): { stop: () => Mutations } {
  const counts: Mutations = {
    markAttributes: 0,
    otherAttributes: 0,
    addedNodes: 0,
    removedNodes: 0,
  }
  const tally = (records: Array<MutationRecord>) => {
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.attributeName === MARK_ATTRIBUTE) counts.markAttributes += 1
        else counts.otherAttributes += 1
      } else if (record.type === "childList") {
        counts.addedNodes += record.addedNodes.length
        counts.removedNodes += record.removedNodes.length
      }
    }
  }
  const observer = new MutationObserver(tally)
  for (const rendered of viewer.getRenderedItems()) {
    const root = rendered.element.shadowRoot
    if (root !== null) observer.observe(root, { subtree: true, childList: true, attributes: true })
  }
  return {
    stop: () => {
      tally(observer.takeRecords())
      observer.disconnect()
      return counts
    },
  }
}

export type ToggleSample = {
  on: boolean
  trigger: Trigger
  /** Diff items in the DOM when the toggle started. */
  renderedItems: number
  /** Items handed to the trigger. */
  itemsAsked: number
  /** Setting the marks and calling the trigger: synchronous script only. */
  callMs: number
  /**
   * Until a frame callback queued after the trigger ran: the viewer's own frame callback, its
   * layout and DOM patching, ran before it.
   */
  laidOutMs: number
  /**
   * From the start of that frame to the same moment: the script the frame ran before it, which
   * is the viewer's render pass (layout, DOM patching, measuring). `laidOutMs` also holds the
   * wait for the frame to come, which says nothing about the work.
   */
  scriptInFrameMs: number
  /** Until the next frame began: the changed rows had been styled and painted. */
  drawnMs: number
  /** The frame that carried the toggle, from its start to the next one's. */
  frameMs: number
  work: LibraryWork
  /** Whether the toggle had the library tokenize, or draw plain text for want of tokens. */
  startedTokenizing: boolean
  /**
   * Highlight results that arrived meanwhile: possibly stragglers for items beside the view,
   * which the settling (it looks at visible lines only) did not wait for.
   */
  highlightResultsArrived: number
  mutations: Mutations
}

/**
 * Turns the marks on or off and times it until the result is on screen, counting what the
 * library did meanwhile. Call it with the view at rest: a highlight still on its way would be
 * counted against the toggle.
 */
export async function timeToggle(
  viewer: CodeView,
  marker: LineMarker,
  on: boolean,
  trigger: Trigger,
  itemIds: ReadonlyArray<string>,
  library: { read: () => LibraryWork }
): Promise<ToggleSample> {
  const before = library.read()
  const renderedItems = viewer.getRenderedItems().length
  const mutations = watchMutations(viewer)
  const started = performance.now()
  marker.on = on
  const itemsAsked = relayout(viewer, trigger, itemIds)
  const callMs = performance.now() - started
  // Queued after the viewer's own frame callback (the trigger queued it), so it runs once the
  // viewer has laid out and patched the DOM in this frame.
  const laidOutFrame = await nextFrame()
  const laidOutAt = performance.now()
  const laidOutMs = laidOutAt - started
  const drawnFrame = await nextFrame()
  const drawnMs = performance.now() - started
  const work = workSince(library.read(), before)
  return {
    on,
    trigger,
    renderedItems,
    itemsAsked,
    callMs: round(callMs),
    laidOutMs: round(laidOutMs),
    scriptInFrameMs: round(laidOutAt - laidOutFrame),
    drawnMs: round(drawnMs),
    frameMs: round(drawnFrame - laidOutFrame),
    work,
    startedTokenizing: startedTokenizing(work),
    highlightResultsArrived: work.highlightResults,
    mutations: mutations.stop(),
  }
}

/** What the rendered rows show about the marks right now. Reads styles: never inside timing. */
export type MarkInspection = {
  /** Diff items in the DOM. */
  items: number
  /** Added and deleted lines in the DOM. */
  changeRows: number
  markedRows: number
  markedGutters: number
  /** Change rows whose mark disagrees with the marks set for their file. */
  wrong: number
  /** Marked rows that are not added or deleted lines. */
  markedOther: number
  /**
   * Neighbouring change rows (in DOM order, context between them skipped) that are both marked
   * or both not, while marks are on. Every other line is marked, so this should be 0; it is
   * read off the DOM alone, independent of the marks the measurement set.
   */
  alternationBreaks: number
  /** Computed `box-shadow` of the first marked row and of the first unmarked change row. */
  markedStyle: string | null
  plainStyle: string | null
}

const CHANGE_ROWS =
  '[data-line][data-line-type="change-deletion"],[data-line][data-line-type="change-addition"]'

export function inspectMarks(viewer: CodeView, marker: LineMarker): MarkInspection {
  const seen: MarkInspection = {
    items: 0,
    changeRows: 0,
    markedRows: 0,
    markedGutters: 0,
    wrong: 0,
    markedOther: 0,
    alternationBreaks: 0,
    markedStyle: null,
    plainStyle: null,
  }
  for (const rendered of viewer.getRenderedItems()) {
    if (rendered.type !== "diff") continue
    const root = rendered.element.shadowRoot
    if (root === null) continue
    seen.items += 1
    const file = marker.marked(rendered.item.fileDiff)
    let previous: boolean | undefined
    for (const row of root.querySelectorAll<HTMLElement>(CHANGE_ROWS)) {
      seen.changeRows += 1
      const deletion = row.dataset["lineType"] === "change-deletion"
      const number = Number(row.dataset["line"])
      const expected =
        marker.on &&
        file !== undefined &&
        (deletion ? file.deletionNumbers : file.additionNumbers).has(number)
      const marked = row.hasAttribute(MARK_ATTRIBUTE)
      if (marked) seen.markedRows += 1
      if (marked !== expected) seen.wrong += 1
      if (marker.on && previous === marked) seen.alternationBreaks += 1
      previous = marked
      if (marked) seen.markedStyle ??= getComputedStyle(row).boxShadow
      else seen.plainStyle ??= getComputedStyle(row).boxShadow
    }
    seen.markedOther += root.querySelectorAll(
      `[data-line][${MARK_ATTRIBUTE}]:not([data-line-type="change-deletion"]):not([data-line-type="change-addition"])`
    ).length
    seen.markedGutters += root.querySelectorAll(`[data-column-number][${MARK_ATTRIBUTE}]`).length
  }
  return seen
}

/** Marks are on screen, exactly where they were set, and drawn. */
export function marksShown(seen: MarkInspection): boolean {
  return (
    seen.markedRows > 0 &&
    seen.markedGutters === seen.markedRows &&
    seen.wrong === 0 &&
    seen.markedOther === 0 &&
    seen.alternationBreaks === 0 &&
    (seen.markedStyle ?? "").includes("inset") &&
    seen.plainStyle === "none"
  )
}

/** No mark is left on screen. */
export function marksCleared(seen: MarkInspection): boolean {
  return seen.markedRows === 0 && seen.markedGutters === 0 && seen.wrong === 0
}

/** Pixels per frame of a steady wheel scroll and of a fling, as the diff benchmark's. */
export const WHEEL_STEP_PX = 60
export const FLING_STEP_PX = 400
export const SEGMENT_FRAMES = 180

/**
 * The diff benchmark's scroll segments at one place: a wheel scroll and a fling of
 * SEGMENT_FRAMES frames each, setting `scrollTop` once per frame. `settle` runs before each.
 */
export async function scrollSegments(
  scroller: HTMLElement,
  name: string,
  settle: () => Promise<void>
): Promise<Record<string, FrameStats>> {
  const segments: Record<string, FrameStats> = {}
  for (const [kind, step] of [
    ["Wheel", WHEEL_STEP_PX],
    ["Fling", FLING_STEP_PX],
  ] as const) {
    await settle()
    segments[`${name}${kind}`] = await recordFrames(SEGMENT_FRAMES, () => {
      scroller.scrollTop += step
    })
  }
  return segments
}
