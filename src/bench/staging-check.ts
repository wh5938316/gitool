import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, mustBeDrawn, trackedChecks } from "@/bench/frames"
import { looksBlank, nextFrame } from "@/bench/measure"
import { press } from "@/bench/pointer"
import { pollUntil, seconds, within } from "@/bench/wait"
import type { DiffViewHandle } from "@/features/diff/session"
import {
  DRAG_ATTRIBUTE,
  FIRST_ATTRIBUTE,
  PENDING_ATTRIBUTE,
  RUN_ATTRIBUTE,
  STAGE_ATTRIBUTE,
} from "@/features/staging/line-marks"
import { shownStaging } from "@/features/staging/UncommittedView"
import { detailDiffView } from "@/features/tasks/detail-probe"
import { backend } from "@/lib/backend"

/**
 * The `staging` self-test: ticking on bench/make-staging-sample.mjs, from the page. The list
 * as the core read it (every record with its own key, the whole-only files with their reason,
 * the staged change the files no longer show); in the diff's gutter a run by its strip, lines
 * dragged over (drawn as they will be while the button is down; the click after a drag not a
 * second tick), lines between by Shift on a number, drags let go elsewhere or cut short by the
 * window losing focus (nothing sent), runs between across files by Shift on a strip; two ticks
 * at once; lines read apart; a whole untracked file and a range of files from the list; a
 * permission change from its file's header; the hidden change put back; files read only whole
 * as one run in the diff (a new file ticked whole from its number and its strip); the header
 * tick of the files with no lines to click, and none on the others; a commit through its
 * dialog; then a checkout in a merge (nothing can be ticked, said in words) and one with a
 * detached HEAD (ticking allowed, the commit refused, said in words).
 *
 * What the index holds after each step is not judged here: the page asks the runner
 * (bench/staging-selftest.mjs) with `staging-cue snapshot <step>`, and the runner compares the
 * index with what it works out on its own from the sample, with git. Judged here: what the
 * page shows, that a tick does not reload the diff or move the row in view, and that the boxes
 * follow the list read back.
 */
export type StagingArgs = {
  root: string
  app: string
  blocked: string
  detached: string
  head: string
  lineRuns: Array<{ old: Array<number>; new: Array<number> }>
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const RUN_MS = 300_000
const WAIT_MS = 15_000
/** How long the runner is given to read the index after a cue, before the next tick. */
const RUNNER_MS = 1500
const COMMIT_MESSAGE = "Tick lines, a run and files\n\nMade by the staging self-test."

let step = "starting"
let timeouts: Array<string> = []
function log(next: string) {
  step = next
  void backend.selftestLog(`staging +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

/** Asks bench/staging-selftest.mjs to look at the repository, then gives it time to. */
async function cue(name: string) {
  await backend.selftestLog(`staging-cue ${name}`)
  await backend.selftestWait(RUNNER_MS)
}

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const attr = (value: string) => CSS.escape(value)

async function eventually(what: string, condition: () => boolean, ms = WAIT_MS) {
  const held = await pollUntil(condition, ms)
  if (!held) timeouts.push(`${what} (${seconds(ms)})`)
  return held
}

async function required(what: string, condition: () => boolean, ms = WAIT_MS) {
  if (!(await eventually(what, condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

async function element(what: string, selector: string): Promise<HTMLElement> {
  await required(what, () => one(selector) !== null)
  const found = one(selector)
  if (found === null) throw new Error(`${what} went away`)
  return found
}

async function frames(count = 2) {
  await mustBeDrawn()
  for (let frame = 0; frame < count; frame += 1)
    await within("an animation frame", nextFrame(), 5000)
}

const row = (key: string) => one(`[data-stage-row="${attr(key)}"]`)
const stagedOf = (selector: string) => one(selector)?.dataset["staged"]
const boxIn = (selector: string) => one(`${selector} input[type="checkbox"]`)

function staging() {
  const controller = shownStaging.current
  if (controller === null) throw new Error("no Uncommitted view is on screen")
  return controller
}

function view(): DiffViewHandle {
  const shown = detailDiffView.get()
  if (shown === null) throw new Error("no diff on screen")
  return shown
}

/** The gutter cell of a changed line of a file in the diff, once that line is drawn. */
function gutter(itemId: string, side: "deletions" | "additions", lineNumber: number) {
  const host = view()
    .probe.renderedItems()
    .find((item) => item.id === itemId)?.element
  const lineType = side === "deletions" ? "change-deletion" : "change-addition"
  return (
    host?.shadowRoot?.querySelector<HTMLElement>(
      `[data-column-number="${lineNumber}"][data-line-type="${lineType}"]`
    ) ?? null
  )
}

const markOf = (itemId: string, side: "deletions" | "additions", lineNumber: number) =>
  gutter(itemId, side, lineNumber)?.getAttribute(STAGE_ATTRIBUTE) ?? null

/** Brings a changed line into view and waits until it is drawn with its box. */
async function showLine(
  key: string,
  side: "deletions" | "additions",
  lineNumber: number
): Promise<HTMLElement> {
  staging().revealLine(key, { side, lineNumber })
  await frames(4)
  await required(
    `line ${lineNumber} of ${key} with its box`,
    () => markOf(`diff:${key}`, side, lineNumber) !== null
  )
  const cell = gutter(`diff:${key}`, side, lineNumber)
  if (cell === null) throw new Error(`line ${lineNumber} of ${key} went away`)
  return cell
}

/**
 * What says whether the diff was read again: its loads, the fingerprint it shows, and how many
 * times it compared fingerprints after a change on disk (the watcher reporting the index).
 */
function loads() {
  const probe = view().probe
  return {
    reloads: probe.autoRefresh().reloads,
    checks: probe.autoRefresh().checks,
    endedAt: probe.lastLoad()?.endedAt ?? -1,
    fingerprint: probe.shownFingerprint() ?? "",
  }
}

const sameLoads = (before: ReturnType<typeof loads>, after: ReturnType<typeof loads>) =>
  before.reloads === after.reloads &&
  before.endedAt === after.endedAt &&
  before.fingerprint === after.fingerprint

/**
 * The diff was not read again for what happened since `before`, judged once the watcher has
 * reported the index and the diff has compared its fingerprint (else nothing would have been
 * tested): that comparison is waited for, then the loads are compared.
 */
async function notReloadedSince(before: ReturnType<typeof loads>) {
  const compared = await eventually(
    "the diff to compare its fingerprint after the change on disk",
    () => loads().checks > before.checks && view().probe.autoSettled(),
    10_000
  )
  const after = loads()
  return { compared, after, kept: compared && sameLoads(before, after) }
}

/** Clicks a box in the list, as a person does. */
async function tick(what: string, selector: string) {
  const box = boxIn(selector)
  if (box === null) throw new Error(`${what} has no box`)
  box.click()
  await frames()
}

async function openTask(router: AnyRouter, id: number, search: Record<string, string>) {
  const previous = detailDiffView.get()
  await within(
    "the task page",
    router.navigate({ to: "/repos/$repoId/task", params: { repoId: String(id) }, search }),
    WAIT_MS
  )
  await required("the task page", () => one('[data-state="ready"]') !== null)
  await required(
    "the Uncommitted diff",
    () => detailDiffView.get() !== null && detailDiffView.get() !== previous
  )
  await within("the diff to load", view().probe.loaded(), WAIT_MS * 2)
  await required("the staging list", () => all("[data-stage-row]").length > 0)
}

/** A record's entries in key order, as text: two records compare equal whatever their order. */
const sorted = (record: Record<string, string>) =>
  JSON.stringify(Object.entries(record).toSorted(([a], [b]) => (a < b ? -1 : 1)))

async function theList(checks: Checks, report: Report) {
  log("the list as the core read it")
  const keys = all("[data-stage-row]").map((shown) => shown.dataset["stageRow"] ?? "")
  // By path, the untracked files among the others; a path's second record after its first.
  const wanted = [
    "added.txt",
    "big-run.txt",
    "both.sh",
    "lines.txt",
    "logo.png",
    "mode.sh",
    "new.txt",
    "partly.txt",
    "trail.txt",
    "twin.txt",
    "twin.txt#2",
    "unreproducible.txt",
  ]
  // Why each is ticked only whole, as the row carries it (not shown: the owner asked for no hint).
  const whole = Object.fromEntries(
    all("[data-stage-row][data-whole-only]").map((shown) => [
      shown.dataset["stageRow"] ?? "",
      shown.dataset["wholeOnly"] ?? "",
    ])
  )
  report["list"] = {
    keys,
    whole,
    staged: Object.fromEntries(
      all("[data-stage-row]").map((shown): [string, string] => [
        shown.dataset["stageRow"] ?? "",
        shown.dataset["staged"] ?? "",
      ])
    ),
    hidden: all("[data-stage-hidden]").map((shown) => shown.dataset["stageHidden"]),
    summary: one("[data-staged-summary]")?.textContent,
    hiddenCount: one("[data-hidden-count]")?.textContent,
  }
  checks["everyRecordHasItsOwnRow"] = JSON.stringify(keys) === JSON.stringify(wanted)
  checks["wholeOnlyFilesAreKnownWithTheirReason"] =
    sorted(whole) ===
    sorted({
      "added.txt": "added",
      "logo.png": "binary",
      "mode.sh": "modeOnly",
      "twin.txt": "deleted",
      "unreproducible.txt": "unreproducible",
      "new.txt": "untracked",
      "twin.txt#2": "untracked",
    })
  checks["wholeOnlyFilesHaveNoHint"] = one("[data-stage-row] [data-info-tip]") === null
  checks["hiddenChangeIsListedAndCounted"] =
    one('[data-stage-hidden="hidden.txt"]') !== null &&
    (one("[data-hidden-count]")?.textContent.includes("1 staged change") ?? false)
  checks["partlyStagedFilesShowPartly"] =
    stagedOf('[data-stage-row="partly.txt"]') === "partly" &&
    stagedOf('[data-stage-row="big-run.txt"]') === "partly" &&
    one('[data-stage-row="partly.txt"] [data-lines-staged]')?.textContent === "2/4"
  checks["lineMarksHookIsThere"] = staging().lineMarks && one("[data-no-line-marks]") === null
}

/**
 * A click on an element with the keys held, as a mouse gives it (down, up, click): in its middle,
 * or, for a changed line's gutter cell, on the run's strip at its left edge.
 */
function pressWith(
  target: HTMLElement,
  keys: { metaKey?: boolean; shiftKey?: boolean; strip?: boolean }
) {
  const box = target.getBoundingClientRect()
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    clientX: keys.strip === true ? box.left + 4 : box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    metaKey: keys.metaKey ?? false,
    shiftKey: keys.shiftKey ?? false,
  }
  const asPointer = { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true }
  target.dispatchEvent(new PointerEvent("pointerdown", { ...asPointer, buttons: 1 }))
  target.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }))
  target.dispatchEvent(new PointerEvent("pointerup", asPointer))
  target.dispatchEvent(new MouseEvent("mouseup", at))
  target.dispatchEvent(new MouseEvent("click", { ...at, detail: 1 }))
}

/** One pointer event of a mouse with its button down, in the middle of `target`. */
function pointer(kind: "pointerdown" | "pointerover" | "pointerup", target: Element) {
  const box = target.getBoundingClientRect()
  target.dispatchEvent(
    new PointerEvent(kind, {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      buttons: kind === "pointerup" ? 0 : 1,
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    })
  )
}

/** The cells of a file drawn as a drag will make them, by line: what each will become. */
const dragged = (key: string) =>
  [
    ...(view()
      .probe.renderedItems()
      .find((item) => item.id === `diff:${key}`)
      ?.element.shadowRoot?.querySelectorAll<HTMLElement>(`[${DRAG_ATTRIBUTE}]`) ?? []),
  ].map((cell) =>
    [
      cell.dataset["lineType"],
      cell.dataset["columnNumber"],
      cell.getAttribute(DRAG_ATTRIBUTE),
    ].join(":")
  )

/** A changed line's own tick, before its number: "none" while it has none (not staged). */
const ownBox = (itemId: string, side: "deletions" | "additions", lineNumber: number) => {
  const number = gutter(itemId, side, lineNumber)?.querySelector("[data-line-number-content]")
  return number === null || number === undefined
    ? null
    : getComputedStyle(number, "::before").content
}

/** A drag's drawn cells as one comparable value, whatever their order. */
const drawn = (lines: ReadonlyArray<string>) => JSON.stringify(lines.toSorted())

/** Clicks a box in the list with the keys held. */
async function tickWith(what: string, selector: string, keys: { shiftKey?: boolean }) {
  const box = boxIn(selector)
  if (box === null) throw new Error(`${what} has no box`)
  pressWith(box, keys)
  await frames()
}

/** Ticks sent to the core so far: a range must be one. */
const ticks = () => staging().counts.ticks

const marks = (key: string, lines: ReadonlyArray<["deletions" | "additions", number]>) =>
  lines.map(([side, number]) => markOf(`diff:${key}`, side, number))

const all3 = (values: ReadonlyArray<string | null>, wanted: string) =>
  values.every((value) => value === wanted)

async function aRun(args: StagingArgs, checks: Checks, report: Report) {
  log("a click on a run's strip: the whole run")
  const [first] = args.lineRuns
  const old = first?.old[0] ?? 5
  const cell = await showLine("lines.txt", "deletions", old)
  const scroller = view().probe.scroller()
  const runLines: Array<["deletions" | "additions", number]> = [
    ["deletions", 5],
    ["deletions", 6],
    ["additions", 5],
    ["additions", 6],
  ]
  const before = loads()
  const marksBefore = marks("lines.txt", runLines)
  const topBefore = cell.getBoundingClientRect().top
  const scrollBefore = scroller?.scrollTop ?? -1
  pressWith(cell, { strip: true })
  const ticked = await eventually(
    "the whole run to be ticked",
    () =>
      all3(marks("lines.txt", runLines), "staged") &&
      gutter("diff:lines.txt", "deletions", old)?.hasAttribute(PENDING_ATTRIBUTE) === false
  )
  await frames(6)
  const cellAfter = gutter("diff:lines.txt", "deletions", old)
  report["block"] = {
    marksBefore,
    marksAfter: marks("lines.txt", runLines),
    ticked,
    top: [topBefore, cellAfter?.getBoundingClientRect().top],
    scrollTop: [scrollBefore, scroller?.scrollTop],
  }
  checks["runStartsUnticked"] = all3(marksBefore, "unstaged")
  checks["clickOnARunsStripTicksTheWholeRun"] = ticked
  // The strip runs along every line of the run, with the run's tick at its first line.
  const strip = runLines.map(([side, number]) => {
    const shown = gutter("diff:lines.txt", side, number)
    return [shown?.getAttribute(RUN_ATTRIBUTE), shown?.hasAttribute(FIRST_ATTRIBUTE)]
  })
  report["runStrip"] = strip
  checks["aRunsStripRunsAlongItsLinesWithItsTickAtTheFirst"] =
    JSON.stringify(strip) ===
    JSON.stringify([
      ["all", true],
      ["all", false],
      ["all", false],
      ["all", false],
    ])
  checks["tickedLineStaysWhereItWas"] =
    cellAfter !== null &&
    Math.abs(cellAfter.getBoundingClientRect().top - topBefore) <= 1 &&
    scroller?.scrollTop === scrollBefore
  await cue("snapshot block")
  const reload = await notReloadedSince(before)
  report["blockReload"] = reload
  checks["tickingARunReloadsNoDiff"] = reload.kept
  const lineCell = gutter("diff:lines.txt", "deletions", old)
  checks["tickedLineStaysWhereItWasAfterTheWatcher"] =
    lineCell !== null &&
    Math.abs(lineCell.getBoundingClientRect().top - topBefore) <= 1 &&
    scroller?.scrollTop === scrollBefore
}

async function aLineAndARange(args: StagingArgs, checks: Checks, report: Report) {
  log("a drag over line numbers: every line between")
  const second = args.lineRuns[1]
  const old = second?.old[0] ?? 15
  const [newFirst = 15, newSecond = 16, newLast = 17] = second?.new ?? []
  const before = loads()
  const ticksBefore = ticks()
  // From removed line 15 to the first of the three lines that replaced it: two lines, one drag.
  const from = await showLine("lines.txt", "deletions", old)
  const to = gutter("diff:lines.txt", "additions", newFirst)
  if (to === null) throw new Error(`line ${newFirst} of lines.txt is not drawn`)
  const third = gutter("diff:lines.txt", "additions", newSecond)
  if (third === null) throw new Error(`line ${newSecond} of lines.txt is not drawn`)
  // Pressed: the line switches at once (drawn as it will be). Over the next two lines, then
  // back: the drag shrinks again, the pressed line staying switched.
  pointer("pointerdown", from)
  await frames()
  const pressed = dragged("lines.txt")
  pointer("pointerover", to)
  pointer("pointerover", third)
  await frames()
  const further = dragged("lines.txt")
  pointer("pointerover", to)
  await frames()
  // While the button is down: the two lines drawn as the drag will make them, nothing sent.
  const whileDown = { dragged: dragged("lines.txt"), ticks: ticks() - ticksBefore }
  pointer("pointerup", to)
  // The click the browser gives where the button comes up is part of the drag, not a tick.
  to.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      detail: 1,
      clientX: to.getBoundingClientRect().left + to.getBoundingClientRect().width / 2,
      clientY: to.getBoundingClientRect().top + to.getBoundingClientRect().height / 2,
    })
  )
  const lineTicked = await eventually(
    "the lines dragged over to be ticked",
    () =>
      markOf("diff:lines.txt", "deletions", old) === "staged" &&
      markOf("diff:lines.txt", "additions", newFirst) === "staged" &&
      staging().pending.get().size === 0
  )
  // The drag's drawing gives way to the marks two frames after the tick is through.
  await frames(4)
  const others = marks("lines.txt", [
    ["additions", newSecond],
    ["additions", newLast],
  ])
  // The run now partly staged: its strip has the bar at its first line, a staged line's number
  // its tick, an unstaged one none.
  const runCell = gutter("diff:lines.txt", "deletions", old)
  const partly = {
    strip: runCell?.getAttribute(RUN_ATTRIBUTE),
    glyph: runCell === null ? null : getComputedStyle(runCell, "::after").content,
    stagedTick: ownBox("diff:lines.txt", "additions", newFirst),
    unstagedTick: ownBox("diff:lines.txt", "additions", newSecond),
    afterDrag: dragged("lines.txt"),
  }
  report["line"] = {
    pressed,
    further,
    whileDown,
    lineTicked,
    others,
    partly,
    ticks: ticks() - ticksBefore,
    drags: { ...staging().drags },
  }
  checks["aPressSwitchesTheLineAtOnce"] =
    drawn(pressed) === drawn([`change-deletion:${old}:staged`])
  checks["aDragIsDrawnAsItWillBeAndShrinksBack"] =
    drawn(further) ===
      drawn([
        `change-deletion:${old}:staged`,
        `change-addition:${newFirst}:staged`,
        `change-addition:${newSecond}:staged`,
      ]) &&
    drawn(whileDown.dragged) ===
      drawn([`change-deletion:${old}:staged`, `change-addition:${newFirst}:staged`]) &&
    whileDown.ticks === 0
  checks["aDragTicksTheLinesBetweenInOneOperation"] =
    lineTicked && all3(others, "unstaged") && ticks() - ticksBefore === 1
  checks["aPartlyTickedRunShowsItsBarAndItsTickedLines"] =
    partly.strip === "some" &&
    partly.glyph !== "none" &&
    partly.stagedTick !== "none" &&
    partly.stagedTick !== null &&
    partly.unstagedTick === "none" &&
    partly.afterDrag.length === 0
  await cue("snapshot line")

  log("Shift on a line number: the lines from where the drag ended")
  const rangeBefore = ticks()
  pressWith(await showLine("lines.txt", "additions", newLast), { shiftKey: true })
  const rangeTicked = await eventually(
    "the lines between to be ticked",
    () =>
      all3(
        marks("lines.txt", [
          ["additions", newSecond],
          ["additions", newLast],
        ]),
        "staged"
      ) && staging().pending.get().size === 0
  )
  report["lineRange"] = { rangeTicked, ticks: ticks() - rangeBefore }
  checks["shiftOnANumberTicksTheLinesBetween"] = rangeTicked
  checks["aLineRangeIsOneOperation"] = ticks() - rangeBefore === 1
  await cue("snapshot line-range")
  const reload = await notReloadedSince(before)
  report["linesReload"] = reload
  checks["tickingLinesReloadsNoDiff"] = reload.kept
}

/**
 * Drags that must send nothing, on trail.txt's second run (removed line 30, added line 30):
 * let go outside the file (on the list), and the window losing focus with the button down.
 * Nothing is left drawn as dragged either way.
 */
async function dragsDropped(checks: Checks, report: Report) {
  log("drags let go elsewhere or cut short: nothing sent")
  const ticksBefore = ticks()
  const droppedBefore = staging().drags.dropped
  const from = await showLine("trail.txt", "deletions", 30)
  const to = gutter("diff:trail.txt", "additions", 30)
  const elsewhere = one("[data-staging-list]")
  if (to === null || elsewhere === null)
    throw new Error("trail.txt's line 30 or the list is missing")
  pointer("pointerdown", from)
  pointer("pointerover", to)
  await frames()
  const outsideDown = dragged("trail.txt")
  pointer("pointerup", elsewhere)
  await frames()
  const outsideUp = dragged("trail.txt")
  pointer("pointerdown", from)
  pointer("pointerover", to)
  await frames()
  const blurDown = dragged("trail.txt")
  window.dispatchEvent(new Event("blur"))
  await frames()
  const blurred = dragged("trail.txt")
  pointer("pointerup", to)
  await frames(6)
  report["dragsDropped"] = {
    outsideDown,
    outsideUp,
    blurDown,
    blurred,
    ticks: ticks() - ticksBefore,
    dropped: staging().drags.dropped - droppedBefore,
    marks: marks("trail.txt", [
      ["deletions", 30],
      ["additions", 30],
    ]),
  }
  checks["aDragLetGoOutsideItsFileSendsNothing"] =
    outsideDown.length === 2 && outsideUp.length === 0
  checks["aDragCutShortByTheWindowLosingFocusSendsNothing"] =
    blurDown.length === 2 && blurred.length === 0
  checks["droppedDragsTickNothing"] =
    ticks() === ticksBefore &&
    staging().drags.dropped - droppedBefore === 2 &&
    staging().pending.get().size === 0
}

async function twoAtOnce(checks: Checks, report: Report) {
  // Two ticks at once, as fast clicks give them: the second waits for the list read after the
  // first (each changes its file's fingerprint), and neither is refused.
  log("two ticks at once")
  const refusedBefore = staging().counts.refused
  const before = loads()
  const cell = await showLine("both.sh", "deletions", 2)
  pressWith(cell, { strip: true })
  pressWith(boxIn('[data-stage-row="partly.txt"]') ?? cell, {})
  const both = await eventually(
    "both ticks to land",
    () =>
      markOf("diff:both.sh", "deletions", 2) === "staged" &&
      markOf("diff:both.sh", "additions", 2) === "staged" &&
      stagedOf('[data-stage-row="partly.txt"]') === "all" &&
      staging().pending.get().size === 0
  )
  await cue("snapshot two-at-once")
  const reload = await notReloadedSince(before)
  report["twoAtOnce"] = { both, refused: staging().counts.refused - refusedBefore, reload }
  checks["twoTicksAtOnceBothLand"] = both && staging().counts.refused === refusedBefore
  checks["twoTicksAtOnceReloadNoDiff"] = reload.kept
}

/** big-run.txt's changed rows 2, 4, 6 and 8 (one run each, a removed and an added line). */
const BIG_ROWS = [2, 4, 6, 8]

/** Each of those runs: its lines' marks, and its box (on its removed line). */
const bigRuns = () =>
  BIG_ROWS.map((number) => ({
    number,
    marks: marks("big-run.txt", [
      ["deletions", number],
      ["additions", number],
    ]),
    box: gutter("diff:big-run.txt", "deletions", number)?.getAttribute(RUN_ATTRIBUTE) ?? null,
  }))

async function readApart(checks: Checks, report: Report) {
  log("lines read apart")
  // More runs of staged lines than the list carries: the controller reads them apart, and the
  // diff marks them as any others. Rows 2, 4, 6 … changed; rows 4, 8 … staged: every second
  // run, from the second.
  await showLine("big-run.txt", "deletions", 2)
  const counted = await eventually("big-run.txt's runs with their ticks", () =>
    bigRuns().every(
      (run) =>
        run.box === (run.number % 4 === 0 ? "all" : "none") &&
        all3(run.marks, run.number % 4 === 0 ? "staged" : "unstaged")
    )
  )
  const standing = staging().standing("big-run.txt")
  report["readApart"] = {
    counted,
    shown: bigRuns(),
    standing: standing?.kind,
    removedRuns: standing?.kind === "some" ? standing.lines.removed.length : null,
    listSays: one('[data-stage-row="big-run.txt"] [data-lines-staged]')?.textContent,
  }
  checks["linesReadApartShowTheirTicks"] =
    counted &&
    standing?.kind === "some" &&
    standing.lines.removed.length === 50 &&
    standing.lines.added.length === 50
}

async function untrackedFile(checks: Checks, report: Report) {
  log("a whole untracked file")
  // The diff at partly.txt, which comes after where new.txt goes once it is tracked, with
  // trail.txt below it so the view is not held at its end: the reload the tick brings puts
  // new.txt above what is in view.
  staging().revealKey("partly.txt")
  await frames(6)
  const scroller = view().probe.scroller()
  const listRowTop = () => row("new.txt")?.getBoundingClientRect().top ?? Number.NaN
  /** The diff's item at the top of its view, and how far into it the view is. */
  const atTop = () => {
    if (scroller === null) return undefined
    const top = scroller.getBoundingClientRect().top
    for (const item of view().probe.renderedItems()) {
      const box = item.element.getBoundingClientRect()
      if (box.top <= top + 1 && top + 1 < box.bottom)
        return { id: item.id, into: Math.round(top - box.top) }
    }
    return undefined
  }
  const before = loads()
  const rowBefore = listRowTop()
  const topBefore = atTop()
  const scrollBefore = scroller?.scrollTop ?? -1
  let blankFrames = 0
  let atZero = 0
  const watching = { on: true }
  const watched = (async () => {
    while (watching.on) {
      await nextFrame()
      if (scroller !== null && looksBlank(scroller)) blankFrames += 1
      if (scroller !== null && scroller.scrollTop === 0) atZero += 1
    }
  })()
  await tickWith("new.txt", '[data-stage-row="new.txt"]', {})
  const ticked = await eventually(
    "new.txt to be staged",
    () => stagedOf('[data-stage-row="new.txt"]') === "all"
  )
  // The diff is read again once: new.txt leaves the untracked files for git's own list.
  const reloaded = await eventually(
    "the diff to be read again",
    () => loads().reloads > before.reloads && view().probe.autoSettled(),
    10_000
  )
  await frames(10)
  watching.on = false
  await within("the frame watch to stop", watched, 5000)
  report["untrackedFile"] = {
    ticked,
    reloaded,
    before,
    after: loads(),
    listRow: [rowBefore, listRowTop()],
    // Reported, not judged (a known issue, accepted for now): what the diff did across the
    // reload that moved new.txt in front of the file in view.
    diff: {
      top: [topBefore, atTop()],
      scrollTop: [scrollBefore, scroller?.scrollTop],
      blankFrames,
      framesAtTheTop: atZero,
    },
  }
  checks["untrackedFileTicksWhole"] = ticked
  checks["itsRowKeepsItsKey"] = row("new.txt") !== null
  checks["itsRowStaysWhereItWas"] = Math.abs(listRowTop() - rowBefore) <= 1
  await cue("snapshot file")
}

async function fileRange(checks: Checks, report: Report) {
  log("Shift on a file's box: the files from the last box")
  await tickWith("added.txt", '[data-stage-row="added.txt"]', {})
  await required(
    "added.txt to be unstaged",
    () => stagedOf('[data-stage-row="added.txt"]') === "none" && staging().pending.get().size === 0
  )
  const ticksBefore = ticks()
  await tickWith("both.sh", '[data-stage-row="both.sh"]', { shiftKey: true })
  const unticked = await eventually(
    "the files between to be unstaged",
    () =>
      stagedOf('[data-stage-row="big-run.txt"]') === "none" &&
      stagedOf('[data-stage-row="both.sh"]') === "none" &&
      staging().pending.get().size === 0
  )
  report["fileRange"] = { unticked, ticks: ticks() - ticksBefore }
  checks["shiftOnAFileBoxTakesTheFilesBetween"] = unticked
  checks["aFileRangeIsOneOperation"] = ticks() - ticksBefore === 1
  await cue("snapshot file-range")
}

async function blockRange(args: StagingArgs, checks: Checks, report: Report) {
  log("Shift on a run's strip: the runs from the last one, across files")
  const third = args.lineRuns[2]?.old[0] ?? 30
  pressWith(await showLine("lines.txt", "deletions", third), { strip: true })
  await required(
    "line 30's run to be ticked",
    () =>
      markOf("diff:lines.txt", "deletions", third) === "staged" &&
      staging().pending.get().size === 0
  )
  const ticksBefore = ticks()
  pressWith(await showLine("trail.txt", "deletions", 10), { shiftKey: true, strip: true })
  const ranged = await eventually(
    "the runs and files between to be ticked",
    () =>
      stagedOf('[data-stage-row="logo.png"]') === "all" &&
      stagedOf('[data-stage-row="mode.sh"]') === "all" &&
      markOf("diff:trail.txt", "deletions", 10) === "staged" &&
      staging().pending.get().size === 0
  )
  report["blockRange"] = {
    ranged,
    ticks: ticks() - ticksBefore,
    logo: stagedOf('[data-stage-row="logo.png"]'),
    mode: stagedOf('[data-stage-row="mode.sh"]'),
    trail: marks("trail.txt", [
      ["deletions", 10],
      ["additions", 10],
      ["deletions", 30],
    ]),
  }
  checks["shiftOnAStripTakesTheRunsBetweenAcrossFiles"] = ranged
  checks["aRunRangeIsOneOperation"] = ticks() - ticksBefore === 1
  await cue("snapshot block-range")
}

/** A file's tick in its header in the diff, once its header is drawn: its box's state. */
const headerBox = (key: string) =>
  one(`[data-stage-header="${attr(key)}"] [data-stage-box]`)?.dataset["stageBox"]

/** The list's word for a file's state, as its header's box says it. */
const BOX_OF_ROW: Record<string, string> = { none: "unchecked", partly: "mixed", all: "checked" }

/** Whether a file's header tick says what its row in the list says. */
const agree = (key: string) => {
  const inList = stagedOf(`[data-stage-row="${attr(key)}"]`)
  return inList !== undefined && BOX_OF_ROW[inList] === headerBox(key)
}

async function modeAndHidden(checks: Checks, report: Report) {
  log("a permission change, apart from the lines, in the file's header")
  staging().revealKey("both.sh")
  await frames(4)
  const mode = '[data-stage-header-mode="both.sh"]'
  await element("both.sh's permission change", mode)
  const modeBefore = stagedOf(mode)
  await tickWith("the permission change", mode, {})
  const modeTicked = await eventually(
    "the permission change to be staged",
    () => stagedOf(mode) === "checked" && staging().pending.get().size === 0
  )
  report["mode"] = {
    before: modeBefore,
    after: stagedOf(mode),
    file: stagedOf('[data-stage-row="both.sh"]'),
    header: headerBox("both.sh"),
    words: one(mode)?.textContent,
  }
  // both.sh has lines to click: its header has the permission's tick, no file tick.
  checks["permissionChangeTicksApartInTheHeader"] =
    modeBefore === "unchecked" &&
    modeTicked &&
    stagedOf('[data-stage-row="both.sh"]') === "partly" &&
    headerBox("both.sh") === undefined
  await cue("snapshot mode")

  log("the hidden change put back")
  await tickWith("hidden.txt", '[data-stage-hidden="hidden.txt"]', {})
  checks["hiddenChangeUnticks"] = await eventually(
    "hidden.txt to leave the list",
    () => one("[data-stage-hidden]") === null && one("[data-hidden-count]") === null
  )
  await cue("snapshot hidden")
}

/**
 * Files read only whole, in the diff: one run each, with one box on its first changed line, and
 * a click on any line number ticks the whole file (⌘ or not). What is clicked is put back, so
 * the index is as the runner expects at the next snapshot (the commit).
 */
async function wholeFiles(checks: Checks, report: Report) {
  log("a file read only whole: one run in the diff")
  // unreproducible.txt: staged, then changed again (partly staged, read only whole); line 2
  // removed and line 2 added, one run.
  await showLine("unreproducible.txt", "deletions", 2)
  const item = "diff:unreproducible.txt"
  const shape = () => ({
    marks: [markOf(item, "deletions", 2), markOf(item, "additions", 2)],
    strip: [
      gutter(item, "deletions", 2)?.getAttribute(RUN_ATTRIBUTE) ?? null,
      gutter(item, "additions", 2)?.getAttribute(RUN_ATTRIBUTE) ?? null,
    ],
    first: [
      gutter(item, "deletions", 2)?.hasAttribute(FIRST_ATTRIBUTE) ?? null,
      gutter(item, "additions", 2)?.hasAttribute(FIRST_ATTRIBUTE) ?? null,
    ],
    // Which of its lines are staged is not known: no line has a tick of its own.
    ticks: [ownBox(item, "deletions", 2), ownBox(item, "additions", 2)],
  })
  const atRest = shape()
  // twin.txt: its deletion staged (all), one line.
  await showLine("twin.txt", "deletions", 1)
  const deleted = {
    mark: markOf("diff:twin.txt", "deletions", 1),
    strip: gutter("diff:twin.txt", "deletions", 1)?.getAttribute(RUN_ATTRIBUTE) ?? null,
    first: gutter("diff:twin.txt", "deletions", 1)?.hasAttribute(FIRST_ATTRIBUTE) ?? null,
    tick: ownBox("diff:twin.txt", "deletions", 1),
  }
  report["wholeFile"] = { atRest, deleted }
  checks["aWholeFileIsOneRun"] =
    JSON.stringify(atRest) ===
    JSON.stringify({
      marks: ["whole", "whole"],
      strip: ["some", "some"],
      first: [true, false],
      ticks: ["none", "none"],
    })
  checks["aDeletedFileIsOneRunAllTicked"] =
    deleted.mark === "whole" &&
    deleted.strip === "all" &&
    deleted.first === true &&
    deleted.tick !== "none" &&
    deleted.tick !== null

  log("a new file's number and strip: the whole file")
  // new.txt, ticked whole earlier (all staged): a click on its number unticks it whole (it goes
  // back to the untracked files, and the diff is read again), and one on its strip ticks it.
  const before = loads()
  const ticksBefore = ticks()
  pressWith(await showLine("new.txt", "additions", 1), {})
  const unticked = await eventually(
    "new.txt to be unstaged",
    () =>
      stagedOf('[data-stage-row="new.txt"]') === "none" &&
      staging().data.get()?.byKey.get("new.txt")?.whole?.reason === "untracked" &&
      staging().pending.get().size === 0
  )
  await eventually(
    "the diff to be read again",
    () => loads().reloads > before.reloads && view().probe.autoSettled(),
    10_000
  )
  pressWith(await showLine("new.txt", "additions", 1), { strip: true })
  const ticked = await eventually(
    "new.txt to be staged again",
    () =>
      stagedOf('[data-stage-row="new.txt"]') === "all" &&
      staging().data.get()?.byKey.get("new.txt")?.whole?.reason === "added" &&
      staging().pending.get().size === 0
  )
  await eventually(
    "the diff to be read again",
    () => loads().reloads > before.reloads + 1 && view().probe.autoSettled(),
    10_000
  )
  report["newFile"] = {
    unticked,
    ticked,
    ticks: ticks() - ticksBefore,
    refused: staging().counts.refused,
  }
  checks["aNewFilesNumberAndStripTickTheWholeFile"] = unticked && ticked
  checks["aWholeFileClickIsOneOperation"] = ticks() - ticksBefore === 2
}

/** Scrolls the diff to a file and waits until its item is drawn (its header with it). */
async function showItem(key: string) {
  staging().revealKey(key)
  await frames(4)
  await required(`${key} drawn in the diff`, () =>
    view()
      .probe.renderedItems()
      .some((item) => item.id === `diff:${key}`)
  )
  await frames(2)
}

/**
 * The header tick: only on files with no lines to click (a binary file, one whose permissions
 * alone changed), the same as their rows; none on files with lines (a file read by lines, a new
 * file). logo.png is unticked and ticked again from its header, so the index is as before.
 */
async function headerTicks(checks: Checks, report: Report) {
  log("the header tick of files with no lines to click")
  const shown: Record<string, { header: string | undefined; agrees: boolean; mode: boolean }> = {}
  for (const key of ["logo.png", "mode.sh", "trail.txt", "big-run.txt", "new.txt"]) {
    await showItem(key)
    // The two with no lines to click: their tick comes with the header (a portal, a frame on).
    if (key === "logo.png" || key === "mode.sh")
      await required(`${key}'s header tick`, () => headerBox(key) !== undefined)
    shown[key] = {
      header: headerBox(key),
      agrees: agree(key),
      // A permission change's own tick only beside lines: mode.sh has its file tick alone.
      mode: one(`[data-stage-header-mode="${attr(key)}"]`) !== null,
    }
  }
  checks["binaryAndPermissionOnlyFilesHaveAHeaderTick"] =
    shown["logo.png"]?.header === "checked" &&
    shown["mode.sh"]?.header === "checked" &&
    !shown["mode.sh"].mode &&
    shown["logo.png"].agrees &&
    shown["mode.sh"].agrees
  checks["filesWithLinesHaveNoHeaderTick"] = ["trail.txt", "big-run.txt", "new.txt"].every(
    (key) => shown[key] !== undefined && shown[key].header === undefined
  )

  await showItem("logo.png")
  const before = loads()
  const ticksBefore = ticks()
  await tickWith("logo.png's header", '[data-stage-header="logo.png"]', {})
  const unticked = await eventually(
    "logo.png to be unstaged from its header",
    () =>
      stagedOf('[data-stage-row="logo.png"]') === "none" &&
      headerBox("logo.png") === "unchecked" &&
      staging().pending.get().size === 0
  )
  await tickWith("logo.png's header", '[data-stage-header="logo.png"]', {})
  const ticked = await eventually(
    "logo.png to be staged again from its header",
    () =>
      stagedOf('[data-stage-row="logo.png"]') === "all" &&
      headerBox("logo.png") === "checked" &&
      staging().pending.get().size === 0
  )
  const reload = await notReloadedSince(before)
  report["headerTicks"] = { shown, unticked, ticked, ticks: ticks() - ticksBefore, reload }
  checks["aHeaderTickUnticksAndTicksTheFile"] = ticked && unticked && ticks() - ticksBefore === 2
  checks["aHeaderTickReloadsNoDiff"] = reload.kept
}

function type(input: HTMLTextAreaElement, value: string) {
  input.focus()
  input.select()
  document.execCommand("insertText", false, value)
  if (input.value !== value) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
}

async function commit(checks: Checks, report: Report) {
  log("a commit through its dialog")
  const summary = one("[data-staged-summary]")?.textContent
  press(await element("Commit…", '[data-action="commit"]'))
  await element("the commit's dialog", '[data-dialog="operation"][data-operation="commit"]')
  await required(
    "the commit's preview",
    () => one('[data-dialog="operation"]')?.dataset["reading"] === "false"
  )
  const confirm = () => one('[data-action="operation-confirm"]')
  const emptyRefused = confirm()?.hasAttribute("disabled") === true
  const field = one('[data-field="message"]')
  if (!(field instanceof HTMLTextAreaElement)) throw new Error("the commit's dialog has no message")
  type(field, COMMIT_MESSAGE)
  const enabled = await eventually(
    "Commit to be offered",
    () => confirm()?.hasAttribute("disabled") === false
  )
  const listed = all("[data-staged-file]").map((shown) => shown.dataset["stagedFile"])
  report["commitDialog"] = {
    summary,
    title: one("[data-operation-title]")?.textContent,
    lines: all("[data-summary] li").map((line) => line.textContent),
    listed,
    blockers: all("[data-blocker]").map((line) => line.textContent),
  }
  checks["commitNeedsAMessage"] = emptyRefused && enabled
  checks["commitDialogNamesTheBranchAndFolder"] =
    one("[data-operation-title]")?.textContent === "Commit to main, in app"
  const confirmButton = confirm()
  if (confirmButton === null) throw new Error("the commit's dialog has no Commit button")
  press(confirmButton)
  const closed = await eventually(
    "the commit to be made",
    () => one('[data-dialog="operation"]') === null,
    30_000
  )
  const pill = one("[data-status-pill]")?.textContent ?? ""
  report["commit"] = { closed, pill }
  checks["commitIsMadeAndSaid"] = closed && /^Committed [0-9a-f]{7} to main/.test(pill)
  await cue("snapshot commit")
  // Wholly staged and committed: gone. Partly staged: the rest stays, nothing staged. Judged
  // from the list read back (the rows are virtual).
  checks["listFollowsTheCommit"] = await eventually("the list to follow the commit", () => {
    const records = staging().data.get()?.byKey
    return (
      records !== undefined &&
      ["lines.txt", "new.txt", "partly.txt", "logo.png", "mode.sh"].every(
        (key) => !records.has(key)
      ) &&
      ["both.sh", "trail.txt", "big-run.txt"].every((key) => records.get(key)?.staged === "none")
    )
  })
}

async function blocked(router: AnyRouter, id: number, checks: Checks, report: Report) {
  log("a checkout in a merge")
  await openTask(router, id, { branch: "fix/merge" })
  await element("what stands in the way", "[data-stage-blockers]")
  const said = all("[data-stage-blocker]").map((line) => line.textContent)
  const boxes = all('[data-staging-list] input[type="checkbox"]')
  // Only files with no lines to click have a header tick; the merge's conflicted file has lines.
  const headerBoxes = () => all('[data-stage-header] input[type="checkbox"]')
  report["blocked"] = {
    said,
    boxes: boxes.length,
    disabled: boxes.filter((box) => box.hasAttribute("disabled")).length,
    headerBoxes: headerBoxes().length,
    headerBoxesDisabled: headerBoxes().filter((box) => box.hasAttribute("disabled")).length,
  }
  checks["mergeUnderWayIsSaidInWords"] =
    said.some((line) => line.includes("a merge is under way in this folder")) &&
    said.some((line) => line.includes("1 file has unresolved conflicts"))
  checks["nothingCanBeTickedInAMerge"] =
    boxes.length > 0 &&
    boxes.every((box) => box.hasAttribute("disabled")) &&
    headerBoxes().every((box) => box.hasAttribute("disabled"))
  checks["noCommitInAMerge"] = one('[data-action="commit"]')?.hasAttribute("disabled") === true
}

async function detached(
  router: AnyRouter,
  id: number,
  args: StagingArgs,
  checks: Checks,
  report: Report
) {
  log("a detached HEAD: ticking allowed, the commit refused")
  await openTask(router, id, { location: args.detached })
  await element("detached.txt", '[data-stage-row="detached.txt"]')
  await tick("detached.txt", '[data-stage-row="detached.txt"]')
  checks["tickingWorksOnADetachedHead"] = await eventually(
    "detached.txt to be staged",
    () => stagedOf('[data-stage-row="detached.txt"]') === "all"
  )
  await cue("snapshot detached")
  press(await element("Commit…", '[data-action="commit"]'))
  await required(
    "the commit's preview",
    () => one('[data-dialog="operation"]')?.dataset["reading"] === "false"
  )
  const blockers = all("[data-blocker]").map((line) => line.textContent)
  report["detached"] = { blockers }
  checks["detachedHeadCommitIsRefusedInWords"] =
    blockers.some((line) => line.startsWith("HEAD is detached")) &&
    one('[data-action="operation-confirm"]')?.hasAttribute("disabled") === true
  press(await element("Cancel", '[data-action="operation-cancel"]'))
  await required("the dialog to close", () => one('[data-dialog="operation"]') === null)
}

export async function runStagingCheck(
  router: AnyRouter,
  _queryClient: QueryClient,
  args: StagingArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "staging", visibility: document.visibilityState, checks }
  step = "starting"
  timeouts = []
  const run = async () => {
    const id = (await within("adding the sample", backend.repoAdd(args.app), WAIT_MS)).repository.id
    await openTask(router, id, { branch: "main" })
    checks["opensOnUncommitted"] =
      one('[data-tab="uncommitted"]')?.getAttribute("aria-selected") === "true"
    await theList(checks, report)
    // Everything so far only read: the runner checks that the index was not written.
    await cue("read-only")
    await aRun(args, checks, report)
    await aLineAndARange(args, checks, report)
    await dragsDropped(checks, report)
    await twoAtOnce(checks, report)
    await readApart(checks, report)
    await untrackedFile(checks, report)
    await fileRange(checks, report)
    await blockRange(args, checks, report)
    await modeAndHidden(checks, report)
    await wholeFiles(checks, report)
    await headerTicks(checks, report)
    await commit(checks, report)
    await blocked(router, id, checks, report)
    await detached(router, id, args, checks, report)
    report["counts"] = { ...staging().counts }
  }
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run,
    what: "the staging check to finish",
    limitMs: RUN_MS,
  })
  if (timeouts.length > 0) report["timeouts"] = timeouts
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  return report
}
