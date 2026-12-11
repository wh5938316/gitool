import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, mustBeDrawn, trackedChecks } from "@/bench/frames"
import { inkLeftInContent, leftInContent, looksBlank, nextFrame } from "@/bench/measure"
import { press } from "@/bench/pointer"
import { animationsEnded, pollUntil, seconds, within } from "@/bench/wait"
import { preferences, setPreference } from "@/features/appearance/preferences"
import { detailDiffView } from "@/features/branches/detail-probe"
import type { DiffViewHandle } from "@/features/diff/session"
import {
  DRAG_ATTRIBUTE,
  FIRST_ATTRIBUTE,
  MODE_ATTRIBUTE,
  NOTE_ATTRIBUTE,
  SAYS_ATTRIBUTE,
  PENDING_ATTRIBUTE,
  RUN_ATTRIBUTE,
  STAGE_ATTRIBUTE,
} from "@/features/staging/line-marks"
import { shownStaging } from "@/features/staging/UncommittedView"
import { backend } from "@/lib/backend"

/**
 * The `staging` self-test: ticking on bench/make-staging-sample.mjs, from the page. The list
 * as the core read it (every record with its own key, the whole-only files with their reason,
 * the staged change the files no longer show), its rows (type icons, the kind of change last, no
 * fraction of lines staged, edge to edge) and heading, and the tree view from the switch in the
 * heading and back; a press anywhere on a file's row but its box showing the file; in the diff's
 * gutter a run by its strip, lines dragged over (drawn as they will be while the button is down;
 * the click after a drag not a second tick), lines between by Shift on a number, drags let go elsewhere or cut short by the
 * window losing focus (nothing sent), runs between across files by Shift on a strip; two ticks
 * at once; lines read apart; a whole untracked file and a range of files from the list; a
 * permission change from its file's header; the hidden change put back; files read only whole
 * as one run in the diff (a new file ticked whole from its number and its strip); the header
 * tick of the files with no lines to click, and none on the others; a commit through its
 * dialog; the box at the head of the list (every file, then nothing); then a checkout in a merge (nothing can be ticked, said in words) and one with a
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
/** How long the first file's title is given to be drawn after the diff has loaded. */
const TITLE_MS = 5000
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
/** The box at the head of the list, its state, and where a file's type icon starts. */
const headInput = () => one("[data-stage-all] input")
const headState = () => one("[data-stage-all]")?.dataset["stageAll"]
const typeIconLeft = (key: string) =>
  one(`[data-stage-row="${attr(key)}"] img[data-file-icon]`)?.getBoundingClientRect().left ?? 0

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

async function openBranch(router: AnyRouter, id: number, search: Record<string, string>) {
  const previous = detailDiffView.get()
  await within(
    "the branch page",
    router.navigate({ to: "/repos/$repoId/branch", params: { repoId: String(id) }, search }),
    WAIT_MS
  )
  await required("the branch page", () => one('[data-state="ready"]') !== null)
  await required(
    "the Uncommitted diff",
    () => detailDiffView.get() !== null && detailDiffView.get() !== previous
  )
  await within("the diff to load", view().probe.loaded(), WAIT_MS * 2)
  await required("the staging list", () => all("[data-stage-row]").length > 0)
}

/**
 * The list's rows and heading as the owner asked for them (2026-12-08): each file's type icon
 * before its name, the kind of change as the row's last thing with the line counts before it, no
 * "n/m" of the lines staged, the ground of a row across the whole column with no corners; the
 * heading 36px high with the box that ticks everything in the column of the rows' boxes (and the
 * rows above the tabs on that column too: `rowsLineUp`).
 */
function listRows(checks: Checks, report: Report) {
  const rows = all("[data-stage-row]")
  const list = one("[data-staging-list]")
  const heading = list?.firstElementChild
  const headBox = headInput()
  const firstBox = one('[data-stage-row] input[type="checkbox"]')
  const icons = Object.fromEntries(
    rows.map((shown) => [
      shown.dataset["stageRow"] ?? "",
      shown.querySelector<HTMLElement>("img[data-file-icon]")?.dataset["fileIcon"] ?? null,
    ])
  )
  // The row's contents are in its button (the tick laid over it beside it: `pressAnywhereOnARow`).
  const lastIsLetter = rows.every(
    (shown) =>
      shown.querySelector(":scope > button")?.lastElementChild?.matches("[data-status-letter]") ===
      true
  )
  const countsBeforeLetter = rows.every((shown) => {
    const counts = shown.querySelector("[data-line-counts]")
    return counts === null || counts.nextElementSibling?.matches("[data-status-letter]") === true
  })
  const edges = rows.map((shown) => ({
    left: shown.offsetLeft,
    width: shown.offsetWidth,
    room: shown.parentElement?.clientWidth ?? -1,
    radius: getComputedStyle(shown).borderTopLeftRadius,
  }))
  const boxLeft = headBox?.getBoundingClientRect().left
  const rowBoxLeft = firstBox?.getBoundingClientRect().left
  report["listRows"] = {
    icons,
    lastIsLetter,
    countsBeforeLetter,
    edges: edges.slice(0, 2),
    heading: heading instanceof HTMLElement ? heading.offsetHeight : null,
    headBox: one("[data-stage-all]")?.dataset["stageAll"],
    headBoxLabel: headBox?.getAttribute("aria-label"),
    boxLeft: [boxLeft, rowBoxLeft],
    view: list?.dataset["stagingList"],
  }
  checks["eachFileHasItsTypeIcon"] =
    icons["lines.txt"] === "text" &&
    icons["both.sh"] === "shell" &&
    icons["logo.png"] === "image" &&
    Object.values(icons).every((icon) => icon !== null)
  checks["theKindOfChangeEndsTheRowAfterItsCounts"] = lastIsLetter && countsBeforeLetter
  checks["noFractionOfTheLinesStaged"] = one("[data-lines-staged]") === null
  checks["rowsRunEdgeToEdgeWithNoCorners"] = edges.every(
    (edge) => edge.left === 0 && edge.width === edge.room && edge.radius === "0px"
  )
  checks["theHeadingIs36pxHigh"] = heading instanceof HTMLElement && heading.offsetHeight === 36
  checks["theHeadBoxIsInTheColumnOfTheRowsBoxes"] =
    boxLeft !== undefined && rowBoxLeft !== undefined && Math.abs(boxLeft - rowBoxLeft) < 0.5
  // partly.txt and big-run.txt are partly staged, the hidden change staged: partly.
  checks["theHeadBoxSaysPartly"] =
    one("[data-stage-all]")?.dataset["stageAll"] === "mixed" &&
    headBox?.getAttribute("aria-label") === "Stage all changes"
  checks["theListIsFlatAsSet"] = list?.dataset["stagingList"] === "list"
}

/** All there, and their left edges within half a pixel of each other. */
const lined = (lefts: ReadonlyArray<number | null>) => {
  const known = lefts.filter((left) => left !== null)
  return known.length === lefts.length && Math.max(...known) - Math.min(...known) <= 0.5
}

const BACK = '[data-top-bar] [data-action="back"]'

/**
 * The rows over the Uncommitted list (the owner, 2026-12-09: the status and the tabs did not
 * line up with the boxes below, nor the back button; the status has gone since, and with it the
 * row it was in): the tabs' box and the list's head box start within half a pixel of each other,
 * and so does the top bar's back button's box (its ground on hover; the arrow is in its middle,
 * its ink only reported). The controls move the tabs' row back to 16px in and the top bar back
 * to 10px, as they were, and the same measurements must see them off the line.
 */
async function rowsLineUp(checks: Checks, report: Report) {
  log("the back button and the tabs over the list's boxes")
  await animationsEnded()
  const tabs = () => leftInContent(one('[data-slot="tabs-list"]'))
  const backButton = () => leftInContent(one(BACK))
  const headBox = leftInContent(one("[data-stage-all]"))
  const shown = { tabs: tabs(), headBox, backButton: backButton() }
  const rows = [one("[data-branch-tabs]")]
  const bar = one("[data-top-bar]")
  let control: Record<string, unknown> = { rows: rows.filter((shifted) => shifted !== null).length }
  try {
    for (const shifted of rows) shifted?.style.setProperty("padding-left", "16px")
    bar?.style.setProperty("padding-left", "10px")
    const moved = { tabs: tabs(), headBox, backButton: backButton() }
    control = {
      ...control,
      ...moved,
      lined: lined([moved.tabs, moved.headBox]),
      backLined: lined([moved.backButton, moved.headBox]),
    }
  } finally {
    for (const shifted of rows) shifted?.style.removeProperty("padding-left")
    bar?.style.removeProperty("padding-left")
  }
  await frames()
  report["rowsLineUp"] = {
    ...shown,
    arrowBox: leftInContent(one(`${BACK} svg`)),
    arrowInk: inkLeftInContent(document.querySelector<SVGSVGElement>(`${BACK} svg`)),
    control,
  }
  checks["theTabsStandOverTheListsBoxes"] = lined([shown.tabs, shown.headBox])
  checks["theBackButtonStandsOverTheListsBoxes"] = lined([shown.backButton, shown.headBox])
  checks["rowsLineUpControlSeesThemOffTheLine"] =
    control["rows"] === 1 && control["lined"] === false
  checks["backButtonControlSeesItOffTheLine"] = bar !== null && control["backLined"] === false
}

/**
 * The tree view, from the switch in the heading, and back: the sample's files are all at its
 * top, so the tree has no folders and the same files in the same order, each with the room of a
 * folder's arrow before its icon. The choice is kept (in memory, in a self-test), and the flat
 * list comes back as it was.
 */
async function treeView(checks: Checks, report: Report) {
  log("the list as a tree, and back")
  const keysOf = () => all("[data-stage-row]").map((shown) => shown.dataset["stageRow"] ?? "")
  const before = keysOf()
  const ticksBefore = ticks()
  press(await element("the tree's switch", '[data-file-list-view] [data-value="tree"]'))
  const tree = await eventually(
    "the list to show a tree",
    () => one("[data-staging-list]")?.dataset["stagingList"] === "tree"
  )
  await frames()
  const inTree = keysOf()
  const folders = all("[data-staging-list] [data-folder-row]").length
  const treeIconLeft = typeIconLeft("lines.txt")
  press(await element("the list's switch", '[data-file-list-view] [data-value="list"]'))
  const flat = await eventually(
    "the list to be flat again",
    () => one("[data-staging-list]")?.dataset["stagingList"] === "list"
  )
  await frames()
  const listIconLeft = typeIconLeft("lines.txt")
  report["treeView"] = {
    tree,
    flat,
    before,
    inTree,
    folders,
    iconLeft: [listIconLeft, treeIconLeft],
    ticks: ticks() - ticksBefore,
  }
  checks["theSwitchShowsATreeAndBack"] = tree && flat
  checks["aTreeOfTopFilesHasTheSameFilesInOrder"] =
    folders === 0 && JSON.stringify(inTree) === JSON.stringify(before)
  // The room of a folder's arrow (14px) and the step from it to the icon (4px).
  checks["treeFilesKeepRoomForAnArrow"] = Math.abs(treeIconLeft - listIconLeft - 18) < 0.5
  checks["switchingTheViewTicksNothing"] = ticks() === ticksBefore
}

/** The middle of an element's box; undefined when there is no such element. */
function middleOf(part: Element | null | undefined) {
  if (part === null || part === undefined) return undefined
  const box = part.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

/** An element as the report names it: its tag and the names of its data attributes. */
const named = (found: Element | null) =>
  found === null
    ? null
    : found.tagName.toLowerCase() +
      [...found.attributes]
        .filter((attribute) => attribute.name.startsWith("data-"))
        .map((attribute) => `[${attribute.name}]`)
        .join("")

type RowPoint = {
  x: number
  y: number
  hit: string | null
  /** What was hit is this row or in it: the point did land on the row. */
  onRow: boolean
  /** In the row's own button (`:scope > button`): a press there is the row's. */
  inRowsButton: boolean
  inAButton: boolean
}

/**
 * What a pointer meets at points of a row of the Uncommitted list (`elementFromPoint`): the
 * middles of its type icon, its name and its line counts and kind of change; the gap after the
 * icon; 4px in from each edge; and 2px under the row's top in the column of its box (above the
 * box). Null for a part the row does not have.
 */
function pointsOn(listRow: HTMLElement): Record<string, RowPoint | null> {
  const box = listRow.getBoundingClientRect()
  const across = box.top + box.height / 2
  const icon = listRow.querySelector("img[data-file-icon]")
  const iconBox = icon?.getBoundingClientRect()
  const boxMiddle = middleOf(listRow.querySelector('input[type="checkbox"]'))
  const points = {
    icon: middleOf(icon),
    // In the 6px between the icon and the name.
    gap: iconBox === undefined ? undefined : { x: iconBox.right + 3, y: across },
    // The name itself (the last of its parts), not the room its part takes after it.
    name: middleOf(listRow.querySelector("[data-file-name]")?.lastElementChild),
    counts: middleOf(listRow.querySelector("[data-line-counts]")),
    letter: middleOf(listRow.querySelector("[data-status-letter]")),
    left: { x: box.left + 4, y: across },
    right: { x: box.right - 4, y: across },
    aboveTheBox: boxMiddle === undefined ? undefined : { x: boxMiddle.x, y: box.top + 2 },
  }
  const button = listRow.querySelector(":scope > button")
  return Object.fromEntries(
    Object.entries(points).map(([part, point]): [string, RowPoint | null] => {
      if (point === undefined) return [part, null]
      const hit = document.elementFromPoint(point.x, point.y)
      const inButton = hit?.closest("button") ?? null
      return [
        part,
        {
          x: Math.round(point.x),
          y: Math.round(point.y),
          hit: named(hit),
          onRow: hit !== null && listRow.contains(hit),
          inRowsButton: button !== null && inButton === button,
          inAButton: inButton !== null,
        },
      ]
    })
  )
}

/**
 * A press anywhere on a file's row but its box shows the file (the owner, 2026-12-11: only a
 * press on the name's text did, not one on the row's padding). On big-run.txt's row (not the
 * file at the top of the diff, which nothing has scrolled yet, and one the diff can bring to the
 * top): every point `pointsOn` takes is in the row's button; the box's middle is the box, in no
 * button; a press on the icon makes the row the current one and ticks nothing. The control: the
 * same points on the row of the staged change the files no longer show (it has no file to go
 * to; no line counts, so one point fewer) land on that row and in no button, as they would have
 * on a file's row when only its name was a button. Before the bar's check, which scrolls the
 * diff to where it wants it; only read, as the runner's look after that check expects. A
 * folder's row lays its box the same way (`TICK_OVER`), but the sample has no folders: not
 * probed here.
 */
async function pressAnywhereOnARow(checks: Checks, report: Report) {
  log("a press anywhere on a file's row but its box")
  await frames()
  const target = "big-run.txt"
  const shown = row(target)
  if (shown === null) throw new Error(`${target}'s row is not drawn`)
  const points = pointsOn(shown)
  const box = shown.querySelector('input[type="checkbox"]')
  const boxMiddle = middleOf(box)
  const boxHit =
    boxMiddle === undefined ? null : document.elementFromPoint(boxMiddle.x, boxMiddle.y)
  const hidden = one('[data-stage-hidden="hidden.txt"]')
  const control = hidden === null ? undefined : pointsOn(hidden)

  const ticksBefore = ticks()
  const currentBefore = one("[data-stage-row][aria-current]")?.dataset["stageRow"]
  const iconMiddle = middleOf(shown.querySelector("img[data-file-icon]"))
  const iconHit =
    iconMiddle === undefined ? null : document.elementFromPoint(iconMiddle.x, iconMiddle.y)
  if (iconHit instanceof HTMLElement) pressWith(iconHit, {})
  const current = await eventually(
    `${target}'s row to be the current one after a press on its icon`,
    () => row(target)?.getAttribute("aria-current") === "true"
  )
  await frames()
  report["pressAnywhereOnARow"] = {
    target,
    points,
    box: { hit: named(boxHit), isTheBox: box !== null && boxHit === box },
    pressed: named(iconHit),
    current: [currentBefore, one("[data-stage-row][aria-current]")?.dataset["stageRow"]],
    ticks: ticks() - ticksBefore,
    control: control ?? null,
  }
  const probed = Object.values(points)
  checks["everyPointOfAFileRowButItsBoxIsTheRowsButton"] =
    probed.length === 8 &&
    probed.every((point) => point !== null && point.onRow && point.inRowsButton)
  checks["aFileRowsBoxIsItsOwnControlInNoButton"] =
    box !== null && boxHit === box && box.closest("button") === null
  checks["aPressOnAFileRowsIconShowsTheFile"] =
    iconHit instanceof HTMLElement &&
    currentBefore !== target &&
    current &&
    ticks() === ticksBefore &&
    staging().pending.get().size === 0
  const controlProbed =
    control === undefined ? [] : Object.values(control).filter((point) => point !== null)
  checks["rowPressControlFindsNoButtonOnAHiddenChange"] =
    control?.["counts"] === null &&
    controlProbed.length === 7 &&
    controlProbed.every((point) => point.onRow && !point.inAButton)
}

/**
 * The tree (the default view) does what the flat list does: a file's box ticks the file and
 * unticks it again (put back as it was before the runner's next look at the index), and a press
 * on a file's name brings its diff to the top and marks its row. The sample's files are all at
 * its top, so its tree has no folders: folding and a folder's box are pictured on the branches
 * sample's (shots-check.ts) and tested in the controller's tests.
 */
async function inTheTree(checks: Checks, report: Report) {
  log("a file ticked, unticked and shown from the tree")
  press(await element("the tree's switch", '[data-file-list-view] [data-value="tree"]'))
  const tree = await eventually(
    "the list to show a tree",
    () => one("[data-staging-list]")?.dataset["stagingList"] === "tree"
  )
  await frames()
  const ticks0 = ticks()
  const loadsBefore = loads()
  const newRow = '[data-stage-row="new.txt"]'
  const before = stagedOf(newRow)
  await tick("new.txt in the tree", newRow)
  const ticked = await eventually(
    "new.txt to be staged from the tree",
    () => stagedOf(newRow) === "all" && staging().pending.get().size === 0
  )
  await tick("new.txt in the tree, again", newRow)
  const unticked = await eventually(
    "new.txt to be unstaged from the tree",
    () => stagedOf(newRow) === "none" && staging().pending.get().size === 0
  )
  // The watcher's report of the index written here is waited for, so that it is not taken for
  // the report of the next section's tick.
  const reload = await notReloadedSince(loadsBefore)
  // big-run.txt: neither the file at the top now (the bar's check left the view at lines.txt's
  // end) nor one too near the end of the diff to be scrolled to the top.
  const target = "big-run.txt"
  const name = row(target)?.querySelector<HTMLElement>("button")
  if (name === null || name === undefined) throw new Error(`${target}'s row has no name to press`)
  const currentBefore = one("[data-stage-row][aria-current]")?.dataset["stageRow"]
  name.click()
  const shown = await eventually(
    `${target}'s diff to come to the top`,
    () =>
      row(target)?.getAttribute("aria-current") === "true" &&
      view()
        .probe.renderedItems()
        .some((item) => item.id === `diff:${target}`)
  )
  report["inTheTree"] = {
    tree,
    before,
    ticked,
    unticked,
    ticks: ticks() - ticks0,
    reload,
    current: [currentBefore, one("[data-stage-row][aria-current]")?.dataset["stageRow"]],
    shown,
  }
  checks["aFileIsTickedAndUntickedInTheTree"] =
    tree && before === "none" && ticked && unticked && ticks() - ticks0 === 2
  checks["aFileNameInTheTreeBringsItsDiffToTheTop"] = currentBefore !== target && shown
  press(await element("the list's switch", '[data-file-list-view] [data-value="list"]'))
  await required(
    "the list to be flat again",
    () => one("[data-staging-list]")?.dataset["stagingList"] === "list"
  )
  await frames()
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
    stagedOf('[data-stage-row="big-run.txt"]') === "partly"
  listRows(checks, report)
  checks["lineMarksHookIsThere"] = staging().lineMarks && one("[data-no-line-marks]") === null
  // Every text file's line counts come with the list, before its diff is drawn: an untracked
  // file's too (it used to have none until it was ticked), as its header in the diff says them.
  const countsOf = (key: string) => {
    const lines = staging().data.get()?.byKey.get(key)?.lines
    return lines === null || lines === undefined ? "none" : `-${lines.removed} +${lines.added}`
  }
  const counts = Object.fromEntries(
    ["new.txt", "twin.txt", "twin.txt#2", "added.txt", "logo.png"].map((key) => [
      key,
      countsOf(key),
    ])
  )
  report["listCounts"] = counts
  checks["everyTextFileComesWithItsLineCounts"] =
    sorted(counts) ===
    sorted({
      "new.txt": "-0 +1",
      "twin.txt": "-1 +0",
      "twin.txt#2": "-0 +1",
      "added.txt": "-0 +1",
      "logo.png": "none",
    })
  // Unscrolled, the first file's title is where it sticks when scrolling: at the very top. The
  // viewer draws its files a moment after the diff has loaded (twice the title was not there yet
  // when read at once), so it is waited for, at most TITLE_MS, and read once a frame has shown it.
  const scroller = view().probe.scroller()
  const firstTitleShown = () => {
    const firstId = view().probe.items()[0]?.id
    return (
      view()
        .probe.renderedItems()
        .find((item) => item.id === firstId)
        ?.element.shadowRoot?.querySelector("[data-diffs-header]") ?? null
    )
  }
  const waitFrom = performance.now()
  const drawn = await eventually(
    "the first file's title to be drawn",
    () => firstTitleShown() !== null,
    TITLE_MS
  )
  const waitedMs = Math.round(performance.now() - waitFrom)
  if (drawn) await frames()
  const titleTop = {
    scrollTop: scroller?.scrollTop,
    scroller: scroller?.getBoundingClientRect().top,
    title: firstTitleShown()?.getBoundingClientRect().top,
  }
  report["firstTitle"] = { ...titleTop, drawn, waitedMs }
  // The bar of the file at the top is as high as the list's header row: their bottoms meet.
  const barBottom = one("[data-diff-top-bar]")?.getBoundingClientRect().bottom
  const listHeaderBottom = one("[data-staging-list] > div:first-child")?.getBoundingClientRect()
    .bottom
  report["barAndListHeader"] = { barBottom, listHeaderBottom }
  checks["theTopBarLinesUpWithTheListsHeaderRow"] =
    barBottom !== undefined &&
    listHeaderBottom !== undefined &&
    Math.abs(barBottom - listHeaderBottom) <= 0.5
  checks["firstFileTitleIsAtTheTopUnscrolled"] =
    titleTop.scrollTop === 0 &&
    titleTop.scroller !== undefined &&
    titleTop.title !== undefined &&
    Math.abs(titleTop.title - titleTop.scroller) <= 1
}

/**
 * Across a file boundary (lines.txt's end, logo.png's header), at every scroll position from
 * 60px before it to just past it: the bar of the file at the top is there and names the file the
 * scroller's top edge is in, and that file's own header is not to be seen below the bar (no
 * second header of the same name at once). Read once per position, after the view has drawn it
 * (a test, not the scrolling path).
 */
async function topBarFollowsTheTop(checks: Checks, report: Report) {
  log("the bar of the file at the top across a file boundary")
  await showItem("logo.png")
  const scroller = view().probe.scroller()
  const logo = rowsOf("logo.png")?.host
  if (scroller === null || logo === undefined) throw new Error("no scroller or logo.png")
  const boundary =
    logo.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
  const wrong: Array<{ before: number; bar: string | undefined; top: string | undefined }> = []
  for (let before = 60; before >= -8; before -= 4) {
    scroller.scrollTop = boundary - before
    await frames(2)
    const edge = scroller.getBoundingClientRect().top + 1
    const bar = one("[data-diff-top-bar]")
    const barBottom = bar?.getBoundingClientRect().bottom ?? edge
    // The file the top edge is in: the last drawn file that starts at or above it (in the space
    // after a file, still that file).
    let top: string | undefined
    let topStart = Number.NEGATIVE_INFINITY
    let topHeader: DOMRect | undefined
    for (const item of view().probe.renderedItems()) {
      const start = item.element.getBoundingClientRect().top
      if (start <= edge && start > topStart) {
        top = item.id
        topStart = start
        topHeader = item.element.shadowRoot
          ?.querySelector("[data-diffs-header]")
          ?.getBoundingClientRect()
      }
    }
    const shownTwice = topHeader !== undefined && topHeader.bottom > barBottom + 1
    if (bar === null || bar.dataset["diffTopBar"] !== top || shownTwice)
      wrong.push({ before, bar: bar?.dataset["diffTopBar"], top })
  }
  report["topBar"] = { boundary, wrong }
  checks["theTopBarNamesTheFileAtTheTopAcrossABoundary"] = wrong.length === 0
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

/**
 * Every state the list draws a record's box in (`StagingController.listState`), from now until
 * `stop`, without repeats: read once the changes of one moment are in, as a render sees them.
 */
function watchListBox(key: string) {
  const controller = staging()
  const seen: Array<string> = []
  const read = () => {
    const state = controller.listState(key)
    const text = state === undefined ? "gone" : `${state.staged}${state.faint ? " faint" : ""}`
    if (seen.at(-1) !== text) seen.push(text)
  }
  let queued = false
  const note = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      read()
    })
  }
  read()
  const stops = [controller.pending.subscribe(note), controller.data.subscribe(note)]
  return {
    stop: () => {
      for (const stop of stops) stop()
      return seen
    },
  }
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
  // The list's box of lines.txt from here until the tick is through: what each moment draws.
  const boxSeen = watchListBox("lines.txt")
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
  const listBox = boxSeen.stop()
  report["listBoxWhileTicking"] = listBox
  // One change straight to the outcome: never faint (the tick was asked for in the diff), never
  // back to how it was. Two of its lines ticked leave lines.txt partly staged; when it was partly
  // staged already (a run of it is ticked above), there is nothing to change, and the box must
  // not change at all.
  const [boxAtStart, ...boxChanges] = listBox
  checks["theListsBoxChangesOnceForAPressInTheDiff"] =
    listBox.every((state) => !state.endsWith("faint")) &&
    listBox.at(-1) === "partly" &&
    boxChanges.length === (boxAtStart === "partly" ? 0 : 1)
  const others = marks("lines.txt", [
    ["additions", newSecond],
    ["additions", newLast],
  ])
  // The run now partly staged: its strip has the bar at its first line, a staged line's number
  // its tick, an unstaged one none.
  const runCell = gutter("diff:lines.txt", "deletions", old)
  // Each line's piece of the strip as that line stands: a staged and an unstaged line differ.
  const stripOf = (number: number) => {
    const cell = gutter("diff:lines.txt", "additions", number)
    return cell === null ? null : getComputedStyle(cell, "::before").backgroundColor
  }
  const partly = {
    strip: runCell?.getAttribute(RUN_ATTRIBUTE),
    glyph: runCell === null ? null : getComputedStyle(runCell, "::after").content,
    stagedStrip: stripOf(newFirst),
    unstagedStrip: stripOf(newSecond),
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
  checks["aPartlyTickedRunsStripFollowsEachLine"] =
    partly.strip === "some" &&
    // No glyph on the strip any more: its pieces say it.
    partly.glyph === "none" &&
    partly.stagedStrip !== null &&
    partly.stagedStrip !== partly.unstagedStrip &&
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
    listSays: stagedOf('[data-stage-row="big-run.txt"]'),
  }
  checks["linesReadApartShowTheirTicks"] =
    counted &&
    standing?.kind === "some" &&
    standing.lines.removed.length === 50 &&
    standing.lines.added.length === 50
}

async function untrackedFile(checks: Checks, report: Report) {
  log("a whole untracked file")
  // The diff at partly.txt, which comes after where new.txt would go once it is tracked, with
  // trail.txt below it so the view is not held at its end: a reload would put new.txt above
  // what is in view (none is wanted: the Uncommitted fingerprint stays as it was).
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
  // The diff is not read again: new.txt's section is the same, staged or not (the Uncommitted
  // fingerprint does not move; it stays where the diff had it, with the untracked files).
  const reload = await notReloadedSince(before)
  await frames(10)
  watching.on = false
  await within("the frame watch to stop", watched, 5000)
  report["untrackedFile"] = {
    ticked,
    reload,
    before,
    after: loads(),
    listRow: [rowBefore, listRowTop()],
    // What the diff did meanwhile (it used to be read again, new.txt moving in front of the
    // file in view): reported.
    diff: {
      top: [topBefore, atTop()],
      scrollTop: [scrollBefore, scroller?.scrollTop],
      blankFrames,
      framesAtTheTop: atZero,
    },
  }
  checks["untrackedFileTicksWhole"] = ticked
  checks["tickingAnUntrackedFileReloadsNoDiff"] = reload.kept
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

/** A file's rows in the diff (its shadow root), once its item is drawn. */
const rowsOf = (key: string) =>
  view()
    .probe.renderedItems()
    .find((item) => item.id === `diff:${key}`)?.element.shadowRoot ?? null

/** A stand-in or permission row's number cell in a file, and its text. */
function noteRow(key: string, which: "stand-in" | "mode" | "says") {
  const rows = rowsOf(key)
  const kind =
    which === "mode"
      ? `[${MODE_ATTRIBUTE}]`
      : which === "says"
        ? `[${SAYS_ATTRIBUTE}]`
        : `:not([${MODE_ATTRIBUTE}]):not([${SAYS_ATTRIBUTE}])`
  const cell = rows?.querySelector<HTMLElement>(`[data-column-number][${NOTE_ATTRIBUTE}]${kind}`)
  const text = rows?.querySelector<HTMLElement>(`[data-line][${NOTE_ATTRIBUTE}]${kind}`)
  return cell === null || cell === undefined
    ? undefined
    : { cell, run: cell.getAttribute(RUN_ATTRIBUTE), text: text?.textContent }
}

/** The list's word for a file's state, as a whole file's row (its strip) says it. */
const RUN_OF_ROW: Record<string, string> = { none: "none", partly: "some", all: "all" }

/** Whether a file's stand-in row says what its row in the list says. */
const agree = (key: string) => {
  const inList = stagedOf(`[data-stage-row="${attr(key)}"]`)
  return inList !== undefined && RUN_OF_ROW[inList] === noteRow(key, "stand-in")?.run
}

/** Where a file's header puts its icon, from the left of the window: equal for every file. */
const iconLeft = (key: string) =>
  rowsOf(key)?.querySelector("[data-change-icon]")?.getBoundingClientRect().left

async function modeAndHidden(checks: Checks, report: Report) {
  log("a permission change, apart from the lines, in a row of its own")
  await showItem("both.sh")
  await required("both.sh's permission row", () => noteRow("both.sh", "mode") !== undefined)
  const before = noteRow("both.sh", "mode")
  if (before === undefined) throw new Error("both.sh's permission row went away")
  pressWith(before.cell, {})
  const modeTicked = await eventually(
    "the permission change to be staged",
    () => noteRow("both.sh", "mode")?.run === "all" && staging().pending.get().size === 0
  )
  const after = noteRow("both.sh", "mode")
  report["mode"] = {
    before: { run: before.run, text: before.text },
    after: { run: after?.run, text: after?.text },
    file: stagedOf('[data-stage-row="both.sh"]'),
    boxes: view().probe.scroller()?.querySelectorAll('input[type="checkbox"]').length,
  }
  // both.sh has lines to click: a row above them for its permission change, no tick box.
  checks["permissionChangeTicksApartInItsRow"] =
    before.run === "none" &&
    before.text === "Permissions 100644 → 100755" &&
    modeTicked &&
    stagedOf('[data-stage-row="both.sh"]') === "partly"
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
  // Its staged content matches none of its lines: a row above them says so (no switch).
  const says = noteRow("unreproducible.txt", "says")
  report["wholeFile"] = { atRest, deleted, says: says?.text }
  checks["aFileWhoseStagedContentMatchesNoLinesSaysSo"] =
    says !== undefined &&
    says.run === null &&
    (says.text?.startsWith("What is staged here matches none of these lines") ?? false) &&
    noteRow("twin.txt", "says") === undefined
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
  // back to the untracked files; the diff is not read again), and one on its strip ticks it.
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
  await frames(6)
  pressWith(await showLine("new.txt", "additions", 1), { strip: true })
  const ticked = await eventually(
    "new.txt to be staged again",
    () =>
      stagedOf('[data-stage-row="new.txt"]') === "all" &&
      staging().data.get()?.byKey.get("new.txt")?.whole?.reason === "added" &&
      staging().pending.get().size === 0
  )
  const newFileReload = await notReloadedSince(before)
  report["newFile"] = {
    unticked,
    ticked,
    ticks: ticks() - ticksBefore,
    refused: staging().counts.refused,
    reload: newFileReload,
  }
  checks["aNewFilesNumberAndStripTickTheWholeFile"] = unticked && ticked
  checks["unstagingAndStagingANewFileReloadsNoDiff"] = newFileReload.kept
  checks["aWholeFileClickIsOneOperation"] = ticks() - ticksBefore === 2
}

/** A press on logo.png's stand-in row (its number cell). */
async function pressLogo() {
  const standIn = noteRow("logo.png", "stand-in")
  if (standIn === undefined) throw new Error("logo.png's stand-in row went away")
  pressWith(standIn.cell, {})
  await frames()
}

/**
 * Files with no lines to click: one stand-in row each under the title, its number cell the
 * file's switch (as their rows in the list say), its text what the file is; their titles in
 * line with every other file's; no tick box anywhere in the diff. logo.png is unticked and
 * ticked again from its row, so the index is as before.
 */
async function standInRows(checks: Checks, report: Report) {
  log("the stand-in row of files with no lines to click")
  const shown: Record<
    string,
    {
      run: string | null | undefined
      text: string | undefined
      agrees: boolean
      icon: number | undefined
    }
  > = {}
  for (const key of ["logo.png", "mode.sh", "partly.txt"]) {
    await showItem(key)
    if (key !== "partly.txt")
      await required(`${key}'s stand-in row`, () => noteRow(key, "stand-in") !== undefined)
    const standIn = noteRow(key, "stand-in")
    shown[key] = {
      run: standIn?.run,
      text: standIn?.text,
      agrees: agree(key),
      icon: iconLeft(key),
    }
  }
  const boxes = view().probe.scroller()?.querySelectorAll('input[type="checkbox"]').length ?? -1
  checks["filesWithNoLinesHaveAStandInRow"] =
    shown["logo.png"]?.run === "all" &&
    shown["logo.png"].text === "Binary file" &&
    shown["logo.png"].agrees &&
    shown["mode.sh"]?.run === "all" &&
    shown["mode.sh"].text === "Permissions 100644 → 100755" &&
    shown["mode.sh"].agrees &&
    shown["partly.txt"]?.run === undefined
  checks["noTickBoxInTheDiff"] = boxes === 0
  const icons = Object.values(shown).map((file) => file.icon ?? Number.NaN)
  checks["titlesLineUpWithAStandInRow"] = icons.every(
    (left) => Math.abs(left - (icons[0] ?? Number.NaN)) <= 1
  )

  await showItem("logo.png")
  const before = loads()
  const ticksBefore = ticks()
  await pressLogo()
  const unticked = await eventually(
    "logo.png to be unstaged from its row",
    () =>
      stagedOf('[data-stage-row="logo.png"]') === "none" &&
      noteRow("logo.png", "stand-in")?.run === "none" &&
      staging().pending.get().size === 0
  )
  await pressLogo()
  const ticked = await eventually(
    "logo.png to be staged again from its row",
    () =>
      stagedOf('[data-stage-row="logo.png"]') === "all" &&
      noteRow("logo.png", "stand-in")?.run === "all" &&
      staging().pending.get().size === 0
  )
  const reload = await notReloadedSince(before)
  report["standInRows"] = { shown, boxes, unticked, ticked, ticks: ticks() - ticksBefore, reload }
  checks["aStandInRowUnticksAndTicksTheFile"] = ticked && unticked && ticks() - ticksBefore === 2
  checks["aStandInRowReloadsNoDiff"] = reload.kept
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

/**
 * A key pressed on `target`, as the keyboard sends it (Return, unless `init` says). False when a
 * handler took it (`preventDefault`): the dialog does so for every ⌘↩ it takes as Commit's.
 */
function keyIn(target: HTMLElement, init: KeyboardEventInit): boolean {
  return target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
      ...init,
    })
  )
}

/** Where the commit dialog's parts are (the title, the label, the box, the fold, the buttons). */
function commitDialogPlaces() {
  return [
    "[data-operation-title]",
    "[data-commit-form] label",
    '[data-field="message"]',
    '[data-fold-toggle="staged-files"]',
    '[data-action="operation-cancel"]',
    '[data-action="operation-confirm"]',
  ].map((selector) => {
    const box = one(selector)?.getBoundingClientRect()
    return box === undefined ? null : [box.x, box.y, box.width, box.height]
  })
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
  const phase = () => one('[data-dialog="operation"]')?.dataset["phase"]
  const emptyRefused = confirm()?.hasAttribute("disabled") === true
  const field = one('[data-field="message"]')
  if (!(field instanceof HTMLTextAreaElement)) throw new Error("the commit's dialog has no message")

  // ⌘↩ in the box presses Commit, under Commit's own conditions: with no message, nothing. The
  // same with the focus on no control, the dialog itself or the page's body (after a click on a
  // fold): taken, nothing runs.
  const dialog = one('[data-dialog="operation"]')
  if (dialog === null) throw new Error("the commit's dialog went away")
  const taken = {
    box: !keyIn(field, { metaKey: true }),
    dialog: !keyIn(dialog, { metaKey: true }),
    body: !keyIn(document.body, { metaKey: true }),
  }
  await frames()
  report["commitShortcutTaken"] = taken
  const shortcutWaitsForAMessage = taken.box && taken.dialog && taken.body && phase() === "preview"

  // A first line past 72 characters is counted on the label's line; nothing else moves. Narrow
  // letters, so the box does not wrap the line and grow (which is not the count's doing).
  type(field, "i".repeat(72))
  await frames()
  // Measured once the dialog's entrance has ended: during it the places are still moving by
  // fractions of a pixel.
  const restedAt72 = await animationsEnded()
  await frames()
  const at72 = { counted: one("[data-summary-length]") !== null, places: commitDialogPlaces() }
  type(field, "i".repeat(73))
  const counted = await eventually(
    "the first line's count",
    () => one("[data-summary-length] [aria-hidden]")?.textContent === "73/72"
  )
  await frames()
  const count = one("[data-summary-length]")?.getBoundingClientRect()
  const label = one("[data-commit-form] label")?.getBoundingClientRect()
  const at73 = {
    places: commitDialogPlaces(),
    count: count === undefined ? null : [count.x, count.y, count.width, count.height],
    describedBy: field.getAttribute("aria-describedby"),
    countId: one("[data-summary-length] .sr-only")?.id,
  }
  report["summaryLength"] = { at72, at73, restedAt72 }
  checks["summaryCountShowsPast72WithoutMoving"] =
    !at72.counted &&
    counted &&
    restedAt72 &&
    JSON.stringify(at72.places) === JSON.stringify(at73.places) &&
    count !== undefined &&
    label !== undefined &&
    Math.abs(count.top - label.top) < 1 &&
    Math.abs(count.right - field.getBoundingClientRect().right) < 1 &&
    at73.describedBy !== null &&
    at73.describedBy === at73.countId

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
  report["commitShortcut"] = { keys: confirmButton.getAttribute("aria-keyshortcuts") }

  // Not the shortcut: an input method composing, a key held down, other modifiers, plain Return.
  for (const init of [
    { metaKey: true, isComposing: true },
    { metaKey: true, repeat: true },
    { metaKey: true, shiftKey: true },
    { metaKey: true, altKey: true },
    { ctrlKey: true },
    {},
  ])
    keyIn(field, init)
  await frames()
  const othersIgnored = phase() === "preview" && field.value === COMMIT_MESSAGE
  checks["commitShortcutOnlyWhenCommitCanBePressed"] = shortcutWaitsForAMessage && othersIgnored

  // ⌘↩ with the focus on another control (a fold's toggle, Cancel): left to it, nothing runs.
  const controls = [
    one('[data-fold-toggle="staged-files"]'),
    one('[data-action="operation-cancel"]'),
  ]
  const leftToControls = controls.map((control) =>
    control === null ? null : keyIn(control, { metaKey: true })
  )
  await frames()
  report["commitShortcutOnControls"] = { leftToControls }
  checks["commitShortcutLeavesOtherControlsTheirKeys"] =
    leftToControls.every((left) => left === true) && phase() === "preview"

  // ⌘↩ now: the commit runs as Commit's click runs it (`pressConfirm`) and is made the same way.
  keyIn(field, { metaKey: true })
  const ran = await eventually(
    "⌘↩ to run the commit",
    () => phase() === "running" || one('[data-dialog="operation"]') === null
  )
  checks["commitShortcutPressesCommit"] =
    ran && confirmButton.getAttribute("aria-keyshortcuts") === "Meta+Enter"
  const closed = await eventually(
    "the commit to be made",
    () => one('[data-dialog="operation"]') === null,
    30_000
  )
  const pill = one("[data-status-pill]")?.textContent ?? ""
  // The dialog closed, nothing of it listens: ⌘↩ on the page is left alone.
  const leftAfterClosing = keyIn(document.body, { metaKey: true })
  checks["commitShortcutGoesWithTheDialog"] = closed && leftAfterClosing
  report["commit"] = { closed, pill, leftAfterClosing }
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

/**
 * The box at the head of the list, after the commit (the runner looks at the main checkout's
 * index no more): one file ticked makes it partly; a press stages every file in one operation
 * and ticks it, a second unstages everything in one operation and unticks it. Each drawn from the
 * list read back, faint meanwhile.
 */
async function headBoxTicksEverything(checks: Checks, report: Report) {
  log("the box at the head of the list")
  const settled = () => staging().pending.get().size === 0
  await required("the list after the commit", () => headState() !== undefined && settled())
  const start = headState()
  const firstKey = staging().data.get()?.records[0]?.key
  if (start === "unchecked" && firstKey !== undefined) {
    await tickWith(firstKey, `[data-stage-row="${attr(firstKey)}"]`, {})
    await required("one file ticked", () => headState() === "mixed" && settled())
  }
  const partly = headState()
  let ticksBefore = ticks()
  const box = headInput()
  if (box === null) throw new Error("the head box went away")
  box.click()
  const faint = await eventually(
    "the head box to go faint",
    () => one("[data-stage-all] [data-pending]") !== null,
    2000
  )
  const ticked = await eventually(
    "every file to be staged",
    () => headState() === "checked" && settled()
  )
  const stagedAll =
    staging()
      .data.get()
      ?.records.every(({ file }) => file.staged === "all") === true
  const oneToStage = ticks() - ticksBefore
  const labelThen = headInput()?.getAttribute("aria-label")
  ticksBefore = ticks()
  headInput()?.click()
  const unticked = await eventually(
    "everything to be unstaged",
    () => headState() === "unchecked" && settled()
  )
  const data = staging().data.get()
  const nothingStaged =
    data !== undefined &&
    data.records.every(({ file }) => file.staged === "none") &&
    data.uncommitted.hidden.length === 0
  const oneToUnstage = ticks() - ticksBefore
  report["headBox"] = {
    start,
    partly,
    faint,
    ticked,
    stagedAll,
    labelThen,
    unticked,
    nothingStaged,
    operations: [oneToStage, oneToUnstage],
    labelNow: headInput()?.getAttribute("aria-label"),
  }
  checks["oneFileTickedMakesTheHeadBoxPartly"] = partly === "mixed"
  checks["theHeadBoxIsFaintWhileItsTickIsOnItsWay"] = faint
  checks["theHeadBoxStagesEveryFileInOneOperation"] = ticked && stagedAll && oneToStage === 1
  checks["theHeadBoxUnstagesEverythingInOneOperation"] =
    unticked && nothingStaged && oneToUnstage === 1
  checks["theHeadBoxSaysWhatItWillDo"] =
    labelThen === "Unstage all changes" &&
    headInput()?.getAttribute("aria-label") === "Stage all changes"
}

async function blocked(router: AnyRouter, id: number, checks: Checks, report: Report) {
  log("a checkout in a merge")
  await openBranch(router, id, { branch: "fix/merge" })
  await element("what stands in the way", "[data-stage-blockers]")
  const said = all("[data-stage-blocker]").map((line) => line.textContent)
  const boxes = all('[data-staging-list] input[type="checkbox"]')
  // The conflicted file: its conflict's mark in the list, not a tick, not counted as staged; the
  // diff a plain diff, no switch on any line.
  await showItem("conflict.txt")
  const marked = rowsOf("conflict.txt")?.querySelectorAll(`[${STAGE_ATTRIBUTE}]`).length ?? -1
  // The line naming the conflicts starts where the tabs and the list's boxes do.
  await eventually("the conflicts line", () => one("[data-conflicts]") !== null)
  const lefts = [
    leftInContent(one("[data-conflicts]")),
    leftInContent(one('[data-slot="tabs-list"]')),
    leftInContent(one("[data-stage-all]")),
  ]
  report["blocked"] = {
    said,
    boxes: boxes.length,
    disabled: boxes.filter((box) => box.hasAttribute("disabled")).length,
    conflict: one('[data-stage-conflict="conflict.txt"]') !== null,
    summary: one("[data-staged-summary]")?.textContent,
    marked,
    lefts,
  }
  checks["theConflictsLineStandsOverTheListsBoxes"] = lined(lefts)
  checks["mergeUnderWayIsSaidInWords"] =
    said.some((line) => line.includes("a merge is under way in this folder")) &&
    said.some((line) => line.includes("1 file has unresolved conflicts"))
  checks["nothingCanBeTickedInAMerge"] =
    boxes.every((box) => box.hasAttribute("disabled")) && marked === 0
  checks["theHeadBoxCannotTickInAMerge"] =
    one("[data-stage-all] input")?.hasAttribute("disabled") === true
  checks["aConflictedFileHasItsMarkNotATick"] =
    one('[data-stage-conflict="conflict.txt"]') !== null &&
    one('[data-stage-row="conflict.txt"] input[type="checkbox"]') === null &&
    one("[data-staged-summary]")?.textContent === "Nothing staged"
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
  await openBranch(router, id, { location: args.detached })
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
    // The lists' view the self-test starts with (the default, kept in memory): reported, not
    // judged. The checks read the rows in the flat list's order, so it is set first; the tree
    // is set where it is looked at (`treeView`, `inTheTree`).
    report["startedAs"] = preferences().fileList
    setPreference("fileList", "list")
    const id = (await within("adding the sample", backend.repoAdd(args.app), WAIT_MS)).repository.id
    await openBranch(router, id, { branch: "main" })
    checks["opensOnUncommitted"] =
      one('[data-tab="uncommitted"]')?.getAttribute("aria-selected") === "true"
    await theList(checks, report)
    await rowsLineUp(checks, report)
    await treeView(checks, report)
    await pressAnywhereOnARow(checks, report)
    await topBarFollowsTheTop(checks, report)
    // Everything so far only read: the runner checks that the index was not written.
    await cue("read-only")
    await inTheTree(checks, report)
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
    await standInRows(checks, report)
    await commit(checks, report)
    await headBoxTicksEverything(checks, report)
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
