import {
  type CodeView,
  DiffHunksRenderer,
  type FileDiffMetadata,
  type LineDecoration,
  type SplitLineDecorationProps,
  type UnifiedLineDecorationProps,
} from "@pierre/diffs"

/**
 * The tick on each changed line of the Uncommitted diff, drawn through an interface of
 * `@pierre/diffs` that is NOT DOCUMENTED: `DiffHunksRenderer.prototype.getUnifiedLineDecoration`
 * and `getSplitLineDecoration` (the row decoration its own merge-conflict renderer overrides) and
 * the renderer's `diffCache` getter. They are wrapped on the class's prototype, since the viewer
 * makes its renderers itself. `package.json` pins the library to the exact version this was
 * measured on (1.7.2, see AGENTS.md: 36,000 marks toggled in about two frames, no tokenizing
 * again); BEFORE UPGRADING IT, check that these three still exist and still mean this, and run
 * the `line-marks` measurement again (with the owner's consent: it scrolls a large diff).
 *
 * Every other part of staging uses documented things only: a click on a line number
 * (`onLineNumberClick`), pointer events on the page, the viewer's `unsafeCSS`, `rerender()` of a
 * rendered item. When the hook is not there at run time, `installLineMarks` says so and nothing
 * is wrapped: the page then offers whole files only (in its list and in the files' headers) and
 * says why runs and lines are not.
 *
 * A changed line gets `STAGE_ATTRIBUTE` on its gutter cell, its run's state in `RUN_ATTRIBUTE`
 * (the first line of the run `FIRST_ATTRIBUTE` too), and `PENDING_ATTRIBUTE` while a pick that
 * includes it is on its way; `MARK_CSS` draws the line number as a switch and the run's strip.
 * Rows laid out later, as the view scrolls, get them as they are laid out; after the marks
 * change, the rendered items of the files concerned lay out their window again (`redraw`): the
 * reconciler then sets the attributes of the changed rows and keeps the rows' text and tokens.
 * No item version moves and no option changes, either of which would draw every item again.
 */

/**
 * On every changed line of a file read by lines: "staged" or "unstaged"; on every changed line of
 * a file only ticked whole (new, deleted, …): "whole", the file being one run.
 */
export const STAGE_ATTRIBUTE = "data-gitool-stage"
/** On every line of a run of changed lines: how much of the run is staged, "all", "some" or "none". */
export const RUN_ATTRIBUTE = "data-gitool-run"
/** On the first line of each run: its strip shows the run's tick (or bar) there. */
export const FIRST_ATTRIBUTE = "data-gitool-first"
export const PENDING_ATTRIBUTE = "data-gitool-pending"
/**
 * Set on drawn gutter cells while lines are dragged over ("staged" or "unstaged": what the drag
 * will make them), straight on the elements and taken off when the drag ends: nothing is laid
 * out again for it.
 */
export const DRAG_ATTRIBUTE = "data-gitool-drag"

/** A file's changed lines by their index into `deletionLines` / `additionLines`. */
export type LineSets = { deletions: ReadonlySet<number>; additions: ReadonlySet<number> }

/** Where a changed line stands in its run: the run's first line, and how much of the run is staged. */
export type RowInRun = { first: boolean; run: "all" | "some" | "none" }

/**
 * The marks of one file: which changed lines are staged, which are being picked, and each
 * changed line's run.
 */
export type FileMarks = {
  staged: LineSets
  pending: LineSets
  runs: { deletions: ReadonlyMap<number, RowInRun>; additions: ReadonlyMap<number, RowInRun> }
  /** A file only ticked whole: all its changed lines are one run, the file's. */
  whole: boolean
}

/** Finds the marks of a file object, or says it has none (not this view's, or not by lines). */
export type MarksResolver = (fileDiff: FileDiffMetadata) => FileMarks | undefined

const resolvers = new Set<MarksResolver>()

/** Lets a view's marks be found; returns the way to stop. */
export function addMarksResolver(resolver: MarksResolver): () => void {
  resolvers.add(resolver)
  return () => {
    resolvers.delete(resolver)
  }
}

function marksOf(fileDiff: FileDiffMetadata): FileMarks | undefined {
  for (const resolve of resolvers) {
    const marks = resolve(fileDiff)
    if (marks !== undefined) return marks
  }
  return undefined
}

const HOOKS = ["getUnifiedLineDecoration", "getSplitLineDecoration"] as const

/**
 * Whether `prototype` (the renderer's, by default) has what the marks need: the two decoration
 * methods and the `diffCache` getter.
 */
export function hookAvailable(prototype: object = DiffHunksRenderer.prototype): boolean {
  const cache = Object.getOwnPropertyDescriptor(prototype, "diffCache")
  return (
    cache !== undefined &&
    typeof Reflect.get(cache, "get") === "function" &&
    HOOKS.every((name) => {
      const method = Object.getOwnPropertyDescriptor(prototype, name)
      return method !== undefined && typeof Reflect.get(method, "value") === "function"
    })
  )
}

function isDecoration(value: unknown): value is LineDecoration {
  return typeof value === "object" && value !== null && "gutterLineType" in value
}

/** The file a renderer lays out, read through its `diffCache` getter. */
function fileOf(renderer: object): FileDiffMetadata | undefined {
  const file: unknown = Reflect.get(renderer, "diffCache")
  return typeof file === "object" && file !== null && "hunks" in file
    ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the renderer's own file object, checked to be one above
      (file as FileDiffMetadata)
    : undefined
}

/** `base` with the marks of one line on its gutter cell: a new object, as the row cache expects. */
function marked(
  base: unknown,
  renderer: unknown,
  side: "deletions" | "additions",
  index: number | undefined
): unknown {
  if (
    index === undefined ||
    !isDecoration(base) ||
    typeof renderer !== "object" ||
    renderer === null
  )
    return base
  const fileDiff = fileOf(renderer)
  const marks = fileDiff === undefined ? undefined : marksOf(fileDiff)
  if (marks === undefined) return base
  const staged = marks.staged[side].has(index)
  const pending = marks.pending[side].has(index)
  const row = marks.runs[side].get(index)
  return {
    ...base,
    gutterProperties: {
      ...base.gutterProperties,
      [STAGE_ATTRIBUTE]: marks.whole ? "whole" : staged ? "staged" : "unstaged",
      ...(row === undefined ? {} : { [RUN_ATTRIBUTE]: row.run }),
      ...(row?.first === true ? { [FIRST_ATTRIBUTE]: "" } : {}),
      ...(pending ? { [PENDING_ATTRIBUTE]: "" } : {}),
    },
  }
}

let installed: boolean | undefined

/**
 * Wraps the row decoration of every diff renderer, once (later calls say how the first went).
 * Returns false, wrapping nothing, when the hook is not there. While no view has marks, the
 * wrapper only forwards, after one look-up per row.
 */
export function installLineMarks(): boolean {
  if (installed !== undefined) return installed
  const prototype: object = DiffHunksRenderer.prototype
  const unified = Object.getOwnPropertyDescriptor(prototype, "getUnifiedLineDecoration")
  const split = Object.getOwnPropertyDescriptor(prototype, "getSplitLineDecoration")
  const unifiedOriginal: unknown = unified === undefined ? undefined : Reflect.get(unified, "value")
  const splitOriginal: unknown = split === undefined ? undefined : Reflect.get(split, "value")
  if (
    !hookAvailable(prototype) ||
    unified === undefined ||
    split === undefined ||
    typeof unifiedOriginal !== "function" ||
    typeof splitOriginal !== "function"
  ) {
    installed = false
    return false
  }
  Object.defineProperty(prototype, "getUnifiedLineDecoration", {
    ...unified,
    value(this: unknown, props: UnifiedLineDecorationProps): unknown {
      const base: unknown = Reflect.apply(unifiedOriginal, this, [props])
      if (props.type !== "change") return base
      const deletion = props.lineType === "change-deletion"
      return marked(
        base,
        this,
        deletion ? "deletions" : "additions",
        deletion ? props.deletionLineIndex : props.additionLineIndex
      )
    },
  })
  Object.defineProperty(prototype, "getSplitLineDecoration", {
    ...split,
    value(this: unknown, props: SplitLineDecorationProps): unknown {
      const base: unknown = Reflect.apply(splitOriginal, this, [props])
      if (props.type !== "change") return base
      return marked(base, this, props.side, props.lineIndex)
    },
  })
  installed = true
  return true
}

/** Whether the marks can be drawn (after `installLineMarks`). */
export const lineMarksAvailable = () => installed === true

/**
 * Lays out again the rendered items of the files `changed` says moved, so that their rows pick
 * up the marks as they are now. Items out of view pick them up when they are drawn.
 */
export function redraw(viewer: CodeView, changed: (fileDiff: FileDiffMetadata) => boolean): number {
  let asked = 0
  for (const rendered of viewer.getRenderedItems()) {
    if (rendered.type !== "diff" || !changed(rendered.item.fileDiff)) continue
    rendered.instance.rerender()
    asked += 1
  }
  return asked
}

/**
 * The Nucleo micro `check` icon (its polyline as the icon has it; black, as a mask takes only
 * its shape), for the shadow root: the viewer's rows are not React, so the icon component
 * cannot go there. THE ONLY EXCEPTION to "icons only as the components in
 * `src/components/icons.tsx`" (the owner's coordinator accepted it on 2026-12-07): the path data
 * is Nucleo micro's `check`, copied and checked against the Nucleo data by a script; nothing
 * else is drawn this way.
 */
const CHECK =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpolyline points='4 11 8 15 16 5' fill='none' stroke='black' stroke-linecap='round' stroke-linejoin='round' stroke-width='2'/%3E%3C/svg%3E"

/** The Nucleo micro `minus` icon (its line as the icon has it), for a run partly staged. */
const MINUS =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cline x1='3.5' y1='10' x2='16.5' y2='10' fill='none' stroke='black' stroke-linecap='round' stroke-linejoin='round' stroke-width='2'/%3E%3C/svg%3E"

const CELL = "[data-column-number]"
const NUMBER = "[data-line-number-content]"
const mask = (url: string, size: number) =>
  `-webkit-mask:url("${url}") center/${size}px ${size}px no-repeat;mask:url("${url}") center/${size}px ${size}px no-repeat`

/** The strip's width at the cell's left edge; a press closer than this to the edge is the strip's. */
export const STRIP_WIDTH = 10
/** How far into the cell a press still counts as the strip's (a little wider than drawn). */
export const STRIP_HIT = 14

/** Whether a press `offset` px from the gutter cell's left edge is on the run's strip. */
export const onStrip = (offset: number) => offset >= 0 && offset < STRIP_HIT

/** A staged line's number: the accent, with the text in the accent's own text colour. */
const STAGED = "background:var(--mp-accent);color:var(--mp-accent-fg)"
/** An unstaged line's number: grey (the owner asked for grey, not the diff's green or red). */
const UNSTAGED = "background:var(--mp-pill);color:var(--mp-muted)"
/** The tick before a staged line's number, hung off the number's span (its width is the file's). */
const LINE_TICK = `content:'';position:absolute;right:calc(100% + 5px);top:50%;width:11px;height:11px;margin-top:-5.5px;background:var(--mp-accent-fg);pointer-events:none;${mask(CHECK, 11)}`
/** The strip of a run all or partly staged: the accent, set off from the staged numbers beside it. */
const STRIP_ON = "color-mix(in srgb, var(--mp-accent) 70%, var(--mp-card))"
/** The strip of a run with nothing staged: a grey a step darker than the unstaged numbers. */
const STRIP_OFF = "color-mix(in srgb, var(--mp-faint) 45%, var(--mp-pill))"
/** The run's tick or bar on its strip, at its first line. */
const STRIP_GLYPH = `content:'';position:absolute;left:0;top:50%;width:${STRIP_WIDTH}px;height:10px;margin-top:-5px;background:var(--mp-accent-fg);pointer-events:none`

/**
 * For the viewer's `unsafeCSS` in the Uncommitted diff, as GitHub Desktop draws it (the owner's
 * reference). Room at the start of every line number (so numbers line up whether a row is
 * changed or not), then, on the changed lines:
 *
 * - the line number is a switch: the accent with a tick when the line is staged, grey when not
 *   (a file only ticked whole: all its lines as the file stands, a pale accent when partly);
 * - a strip at the cell's left edge, along every line of a run, standing for the whole run: the
 *   accent when all or part of the run is staged, with the Nucleo tick (all) or minus (part) at
 *   its first line, grey when none. It takes the place of the library's change bar there (the
 *   cell's `::before`); the glyph is the cell's `::after`;
 * - while lines are dragged over, the lines the drag will change drawn as they will be;
 * - faint while a tick is on its way.
 *
 * The code beside keeps the diff's own green and red. Context lines keep the plain cursor: a
 * press there does nothing.
 */
export const MARK_CSS = `${CELL}{position:relative;padding-inline-start:34px}
${CELL}[${STAGE_ATTRIBUTE}]{${UNSTAGED};cursor:pointer}
${CELL}[${STAGE_ATTRIBUTE}="staged"],${CELL}[${STAGE_ATTRIBUTE}="whole"][${RUN_ATTRIBUTE}="all"]{${STAGED}}
${CELL}[${STAGE_ATTRIBUTE}="whole"][${RUN_ATTRIBUTE}="some"]{background:var(--mp-accent-soft)}
${CELL}[${STAGE_ATTRIBUTE}="staged"] > ${NUMBER}::before,${CELL}[${STAGE_ATTRIBUTE}="whole"][${RUN_ATTRIBUTE}="all"] > ${NUMBER}::before{${LINE_TICK}}
${CELL}[${RUN_ATTRIBUTE}]::before{content:'';display:block;position:absolute;top:0;left:0;width:${STRIP_WIDTH}px;height:100%;background:${STRIP_OFF};background-image:none}
${CELL}[${RUN_ATTRIBUTE}="all"]::before,${CELL}[${RUN_ATTRIBUTE}="some"]::before{background:${STRIP_ON}}
${CELL}[${FIRST_ATTRIBUTE}][${RUN_ATTRIBUTE}="all"]::after{${STRIP_GLYPH};${mask(CHECK, 9)}}
${CELL}[${FIRST_ATTRIBUTE}][${RUN_ATTRIBUTE}="some"]::after{${STRIP_GLYPH};${mask(MINUS, 9)}}
${CELL}[${DRAG_ATTRIBUTE}="staged"]{${STAGED}}
${CELL}[${DRAG_ATTRIBUTE}="staged"] > ${NUMBER}::before{${LINE_TICK}}
${CELL}[${DRAG_ATTRIBUTE}="unstaged"]{${UNSTAGED}}
${CELL}[${DRAG_ATTRIBUTE}="unstaged"] > ${NUMBER}::before{content:none}
${CELL}[${PENDING_ATTRIBUTE}]{opacity:.5}
${CELL}:not([${STAGE_ATTRIBUTE}]){cursor:default}`
