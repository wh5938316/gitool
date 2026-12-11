import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, mustBeDrawn, trackedChecks } from "@/bench/frames"
import { playHover } from "@/bench/hover-play"
import { leftInContent, nextFrame } from "@/bench/measure"
import { hover, key, leave, press, rightClick } from "@/bench/pointer"
import {
  everyPressHappened,
  fromLeft,
  fromRight,
  hitAt,
  holdsFor,
  middleOf,
  named,
  pressAt,
  pressSpots,
} from "@/bench/row-press-probe"
import { animationsEnded, pollUntil, seconds, sleep, within } from "@/bench/wait"
import { HERE } from "@/features/machines/where"
import { replaceClipboard } from "@/features/paths/clipboard"
import { replaceOpener } from "@/features/sessions/open-folder"
import { replaceSessionOpener } from "@/features/sessions/open-session"
import { isSessionQuery } from "@/features/sessions/scan-status"
import { backend } from "@/lib/backend"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { SessionOpened } from "@/lib/bindings/SessionOpened"
import type { SessionRoot } from "@/lib/bindings/SessionRoot"

/**
 * The `sessions-ui` self-test: the session pages on screen, against synthetic agent folders
 * (bench/make-sessions-sample.mjs --bulk-sessions), with bench/sessions-ui-selftest.mjs
 * changing the sample from outside when asked (`sessions-ui-cue`). The branch list's counts and
 * leftovers, a branch's sessions in the drawer, each row's menu (open the session, copy the
 * resume command, open the folder, copy the id, move by hand and put back), the repository's
 * sessions by branch and by checkout, the counts following a scan, a renamed branch and a removed
 * worktree without a reload, Settings' folders and Scan now, and a repository with thousands of
 * sessions: how long its list takes and how much of it is in the page. Never writes the real
 * clipboard, never opens a folder or an app; never scans unless the sample's folders are the
 * ones in use.
 *
 * The app runs with a synthetic home folder whose `.claude` holds no transcript, so every
 * transcript in the sample is in "another configuration folder", and so is every rollout of the
 * sample's Codex home. "Open session" is offered for D2 (a Desktop record whose transcript was
 * never found, taken to be in `~/.claude`: Claude Desktop) and for CX, a Codex thread the runner
 * writes into the synthetic home's `.codex` (the Codex app), in lib.
 */
export type SessionsUiArgs = {
  /** The sample's root (canonical), under the system's temporary folder. */
  root: string
  /** The synthetic home folder the app runs with: where the defaults point. */
  home: string
  repos: { app: string; lib: string; other: string }
  worktrees: { inside: string; doomed: string; outside: string }
  roots: Array<SessionRoot>
  ids: Record<string, string>
  first: {
    branches: Record<string, Array<string>>
    goneBranches: Record<string, Array<string>>
    withoutBranch: Array<string>
    locations: Record<string, Array<string>>
  }
  details: Record<string, { title?: string | null; resumeCommand?: string }>
  /** A branch of app with no session, made by the runner. */
  quietBranch: string
  /** An empty folder to add as a scanned folder and take away again. */
  extraRoot: string
  bulk: {
    repo: string
    sessions: number
    biggestBranch: string
    branches: Record<string, number>
    withoutBranch: number
    goneBranches: Record<string, number>
  }
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const PHASE_MS = 420_000
const WAIT_MS = 15_000
/** A change from outside: the watcher's quiet time, the overview, then the counts. */
const OUTSIDE_MS = 20_000
const SCAN_MS = 120_000
/** How long nothing may be asked again while nothing changes. */
const IDLE_MS = 5000

let step = "starting"
/** S9's key, once `terminalChecks` has found it: Settings' checks open it in a terminal. */
let terminalSession: number | undefined
function log(next: string) {
  step = next
  void backend.selftestLog(`sessions-ui +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

/** Asks bench/sessions-ui-selftest.mjs to change the sample, and gives it a moment. */
async function cue(name: string) {
  await backend.selftestLog(`sessions-ui-cue ${name}`)
  await sleep(1500)
}

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const attr = (value: string) => CSS.escape(value)

async function waitFor(what: string, condition: () => Promise<boolean> | boolean, ms = WAIT_MS) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

async function element(what: string, selector: string): Promise<HTMLElement> {
  await waitFor(what, () => one(selector) !== null)
  const found = one(selector)
  if (found === null) throw new Error(`${what} went away`)
  return found
}

async function frames(count = 3) {
  await mustBeDrawn()
  for (let frame = 0; frame < count; frame += 1)
    await within("an animation frame", nextFrame(), 5000)
}

/** What did not match, to say why a check failed. Synthetic labels and paths only. */
const mismatches: Array<string> = []

function same(name: string, actual: unknown, expected: unknown): boolean {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok)
    mismatches.push(`${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
  return ok
}

/** `same` without the record: for controls, whose mismatch is the point. */
const equal = (actual: unknown, expected: unknown) =>
  JSON.stringify(actual) === JSON.stringify(expected)

const byText = (a: string, b: string) => a.localeCompare(b)
const sorted = (labels: ReadonlyArray<string>) => labels.toSorted(byText)

/** Closes whatever popup is open, by Escape, and waits for it to go. */
async function closePopups() {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const open = one(
      "[role=menu][data-open], [data-slot=tooltip-content], [data-slot=hover-card-content], [role=dialog], [data-drawer]"
    )
    if (open === null) return
    key("Escape", open)
    await sleep(200)
  }
  await waitFor(
    "the popups to close",
    () => one("[role=menu], [role=dialog], [data-drawer]") === null,
    5000
  )
}

/** Closes the menu open now (only it: a drawer under it stays). */
async function closeMenu() {
  const menu = one("[role=menu][data-open]")
  if (menu === null) return
  key("Escape", menu)
  await waitFor("the menu to close", () => one("[role=menu][data-open]") === null, 5000)
}

/** The actions of the menu open now, in order. */
const menuActions = () =>
  all("[role=menu][data-open] [data-action]").map((item) => item.dataset["action"] ?? "")

/** Opens a row's "…" menu and picks `action` from it. */
async function pick(row: HTMLElement, action: string) {
  const button = row.querySelector<HTMLElement>("[data-row-menu]")
  if (button === null) throw new Error("the row has no menu button")
  press(button)
  const item = await element(
    `the menu item ${action}`,
    `[role=menu][data-open] [data-action="${action}"]`
  )
  press(item)
}

/** Scrolls `scroller` to `top` as a reader's wheel would, as far as the page can tell. */
function wheelTo(scroller: HTMLElement, top: number) {
  scroller.dispatchEvent(
    new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: top - scroller.scrollTop })
  )
  scroller.scrollTop = top
}

const repoIdOf = async (path: string) => {
  const found = (await backend.repoList()).find((repository) => repository.path === path)
  if (found === undefined) throw new Error(`${path} is not registered`)
  return found.id
}

/** The sample's folders are the ones in use: the only condition under which anything scans. */
async function sampleRootsInUse(args: SessionsUiArgs): Promise<boolean> {
  const roots = await backend.sessionRoots()
  return (
    roots.custom &&
    roots.roots.length > 0 &&
    roots.roots.every((root) => root.path.startsWith(`${args.root}/`))
  )
}

async function scanned(args: SessionsUiArgs, start: () => Promise<unknown>) {
  if (!(await sampleRootsInUse(args)))
    throw new Error("the sample's folders are not in use; not scanning")
  const before = (await backend.sessionScanStatus()).completed
  await start()
  await waitFor(
    "the scan to finish",
    async () => {
      const status = await backend.sessionScanStatus()
      return status.completed > before && !status.running && !status.pending
    },
    SCAN_MS
  )
}

const branchRow = (branch: string) => one(`[data-branch-row="${attr(branch)}"]`)
const countOf = (branch: string) =>
  branchRow(branch)?.querySelector<HTMLElement>("[data-session-count]")?.dataset["sessionCount"]

/** Session rows in view now, as `label` per group, from a drawer or a page. */
function rowsInView(byId: Map<string, string>, scope = document.body) {
  return [...scope.querySelectorAll<HTMLElement>("[data-session-row]")].map((row) => ({
    label: byId.get(row.dataset["sessionRow"] ?? "") ?? row.dataset["sessionRow"] ?? "?",
    group: row.dataset["inGroup"] ?? "",
    row,
  }))
}

/**
 * Every session row of the page's list, by group: the list is scrolled through from its top
 * to its end (only the rows near the window are in the page).
 */
async function collectPage(byId: Map<string, string>) {
  const view = one("[data-page-view]")
  if (view === null) throw new Error("no page view")
  const groups = new Map<string, Set<string>>()
  wheelTo(view, 0)
  await frames(2)
  for (let guard = 0; guard < 400; guard += 1) {
    for (const { label, group } of rowsInView(byId)) {
      const set = groups.get(group) ?? new Set<string>()
      set.add(label)
      groups.set(group, set)
    }
    if (view.scrollTop + view.clientHeight >= view.scrollHeight - 1) break
    wheelTo(view, view.scrollTop + Math.floor(view.clientHeight / 2))
    await frames(2)
  }
  wheelTo(view, 0)
  await frames(2)
  return Object.fromEntries(
    [...groups]
      .map(([group, labels]) => [group, sorted([...labels])] as const)
      .toSorted((a, b) => a[0].localeCompare(b[0]))
  )
}

const expectGroups = (kind: string, record: Record<string, Array<string>>) =>
  Object.fromEntries(
    Object.entries(record)
      .map(([group, labels]) => [`${kind}:${group}`, sorted(labels)] as const)
      .toSorted((a, b) => a[0].localeCompare(b[0]))
  )

/** The sessions drawer, or the page when none is open. */
const sessionsDrawer = () => one('[data-drawer="sessions"]') ?? document.body

/** A session row's key, what the backend's session commands take. */
const keyOf = (row: HTMLElement | null) => Number(row?.dataset["sessionKey"] ?? Number.NaN)

/** How many tooltips are open. */
const tips = () => all("[data-slot=tooltip-content]").length

/** Whether the backend refuses "Open session" for `session`. */
const openRefused = (session: number) =>
  backend.sessionOpen(session).then(
    () => false,
    () => true
  )

/** The list a query holds for one repository, if it was asked for. */
function cachedList(queryClient: QueryClient, repositoryId: number) {
  const queries = queryClient.getQueryCache().findAll({
    predicate: (query) =>
      isSessionQuery(query.queryKey, HERE) &&
      query.queryKey[1] === repositoryId &&
      query.queryKey[3] === "list",
  })
  return queries.map((query) => queryClient.getQueryData<RepositorySessions>(query.queryKey))
}

async function appChecks(
  router: AnyRouter,
  queryClient: QueryClient,
  args: SessionsUiArgs,
  checks: Checks,
  report: Report
) {
  const byId = new Map(Object.entries(args.ids).map(([label, id]) => [id, label] as const))
  const app = await repoIdOf(args.repos.app)

  log("app: the branch list")
  await within(
    "the navigation to app's branches",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(app) } }),
    WAIT_MS
  )
  await waitFor("the session counts", () => countOf("feat/login") !== undefined)
  await frames()
  const counts = Object.fromEntries(
    Object.keys(args.first.branches).map(
      (branch) => [branch, Number(countOf(branch) ?? 0)] as const
    )
  )
  checks["branchList: each branch says how many sessions worked on it"] = same(
    "counts",
    counts,
    Object.fromEntries(
      Object.entries(args.first.branches).map(
        ([branch, labels]) => [branch, labels.length] as const
      )
    )
  )
  checks["branchList: a branch with no sessions shows nothing for them"] =
    branchRow(args.quietBranch) !== null && countOf(args.quietBranch) === undefined
  const total = new Set([
    ...Object.values(args.first.branches).flat(),
    ...Object.values(args.first.goneBranches).flat(),
    ...args.first.withoutBranch,
  ]).size
  checks["branchList: the top bar leads to all of them, with their number"] = same(
    "open-sessions",
    one('[data-action="open-sessions"]')?.dataset["sessionTotal"],
    String(total)
  )
  checks["branchList: sessions with no branch and gone branches are one line under the list"] =
    same(
      "leftovers",
      one("[data-session-leftovers]")?.dataset["sessionLeftovers"],
      `${args.first.withoutBranch.length},${Object.keys(args.first.goneBranches).length}`
    )
  checks["branchList: the full list is not asked for"] = cachedList(queryClient, app).every(
    (data) => data === undefined
  )

  log("app: a count's tooltip")
  const count = await element(
    "feat/login's count",
    `[data-branch-row="feat/login"] [data-session-count]`
  )
  hover(count)
  const tip = await element("the count's tooltip", "[data-session-count-tip]")
  report["countTip"] = tip.textContent
  checks["branchList: a count's tooltip says how many and the exact time"] =
    /^3 sessions, the last active (.* ago|just now)/.test(tip.textContent) &&
    /\b20\d\d\b/.test(tip.textContent)
  leave(count)
  await closePopups()

  log("app: feat/login's sessions in the drawer")
  press(count)
  await element("the sessions drawer", '[data-drawer="sessions"] [data-session-list]')
  await frames()
  await sleep(300)
  const drawer = () => one('[data-drawer="sessions"]') ?? document.body
  // A tooltip came up on the first row's name by itself as the drawer opened: the drawer put the
  // focus there. The window of a self-test is never the key window, so a focus may not happen
  // here as it does for a person; the document's focused element is read all the same.
  const focused = document.activeElement
  report["drawerFocusOnOpen"] =
    focused === null
      ? null
      : {
          tag: focused.tagName,
          isDrawer: focused.matches('[data-drawer="sessions"]'),
          isSessionName: focused.hasAttribute("data-session-title"),
          hasFocus: document.hasFocus(),
        }
  checks["drawer: nothing pops up as it opens"] =
    all("[data-slot=tooltip-content], [data-slot=hover-card-content]").length === 0
  await focusTipChecks(drawer, checks, report)
  // Opened again, its list is there at once: the focus goes to the drawer, not its first row.
  await closePopups()
  press(count)
  await element("the sessions drawer again", '[data-drawer="sessions"] [data-session-row]')
  await frames()
  await sleep(300)
  const refocused = document.activeElement
  report["drawerFocusOnReopen"] =
    refocused === null
      ? null
      : {
          tag: refocused.tagName,
          isDrawer: refocused.matches('[data-drawer="sessions"]'),
          isSessionName: refocused.hasAttribute("data-session-title"),
        }
  checks["drawer: opened again with its rows there, the focus is on the drawer, nothing pops up"] =
    refocused?.matches('[data-drawer="sessions"]') === true &&
    all("[data-slot=tooltip-content], [data-slot=hover-card-content]").length === 0
  checks["drawer: one row per session of the branch"] = same(
    "drawer rows",
    sorted(rowsInView(byId, drawer()).map((row) => row.label)),
    sorted(args.first.branches["feat/login"] ?? [])
  )
  checks["drawer: the full list is asked for once it is opened"] = cachedList(
    queryClient,
    app
  ).some((data) => data !== undefined)
  const rowOf = (label: string) =>
    rowsInView(byId, drawer()).find((row) => row.label === label)?.row ?? null
  const titleOf = (label: string) =>
    rowOf(label)?.querySelector("[data-session-title]")?.textContent ?? ""
  report["titles"] = { S1: titleOf("S1"), C1: titleOf("C1"), S9: titleOf("S9") }
  checks["drawer: a session is named by its title, or by its source, folder and time"] =
    titleOf("S1") === args.details["S1"]?.title &&
    titleOf("C1") === args.details["C1"]?.title &&
    /^Claude Code in app, [A-Z][a-z]{2} \d+(, \d{4})?, \d\d:\d\d$/.test(titleOf("S9"))
  checks["drawer: each row is marked with its source"] = same(
    "marks",
    ["S1", "S9", "C1"].map(
      (label) =>
        rowOf(label)?.querySelector<HTMLElement>("[data-source-mark]")?.dataset["sourceMark"]
    ),
    ["claudeDesktop", "claudeCode", "codex"]
  )
  // The marks are the tools' logos: a drawing each, no letters; Codex's (black and white)
  // follows the text colour, so it is dark on light and light on dark.
  const marks = all('[data-drawer="sessions"] [data-source-mark]')
  const textColour = getComputedStyle(document.body).color
  const codexMark = marks
    .find((mark) => mark.dataset["sourceMark"] === "codex")
    ?.querySelector<SVGElement>("svg")
  report["sourceMarks"] = {
    textColour,
    marks: marks.map((mark) => {
      const svg = mark.querySelector<SVGElement>("svg")
      const path = svg?.querySelector("path")
      return {
        source: mark.dataset["sourceMark"],
        svgs: mark.querySelectorAll("svg").length,
        text: mark.textContent,
        color: svg === null ? null : getComputedStyle(svg).color,
        fill: path === null || path === undefined ? null : getComputedStyle(path).fill,
        size: `${mark.getBoundingClientRect().width}x${mark.getBoundingClientRect().height}`,
      }
    }),
  }
  checks["drawer: each source mark is one drawing and no text"] =
    marks.length >= 3 &&
    marks.every(
      (mark) =>
        mark.querySelectorAll("svg").length === 1 &&
        mark.querySelector("title") === null &&
        mark.textContent === ""
    )
  checks["drawer: Codex's mark is in the text colour"] =
    codexMark !== null &&
    codexMark !== undefined &&
    getComputedStyle(codexMark).color === textColour
  const s9 = rowOf("S9")
  if (s9 === null) throw new Error("S9 is not in feat/login's drawer")
  const time = s9.querySelector<HTMLElement>("[data-time]")
  checks["drawer: when it was last active reads as '… ago'"] = /ago$|^just now$/.test(
    time?.textContent ?? ""
  )
  if (time !== null) {
    hover(time)
    const timeTip = await element("the time's tooltip", "[data-time-tip]")
    checks["drawer: the exact time is on hover"] = /Last active .*\b20\d\d\b/.test(
      timeTip.textContent
    )
    leave(time)
    await sleep(300)
  }
  const folder = s9.querySelector<HTMLElement>("[data-path-label]")
  checks["drawer: where it ran is shown short, whole on hover"] =
    folder?.textContent === "main checkout" && folder.dataset["pathLabel"] === args.repos.app

  log("app: a row's menu, and the same on a right-click")
  press(s9.querySelector<HTMLElement>("[data-row-menu]") ?? s9)
  await element("S9's menu", "[role=menu][data-open]")
  const fromButton = menuActions()
  const s9OpensWith = one('[role=menu][data-open] [data-action="open-session"]')?.dataset[
    "opensWith"
  ]
  await closeMenu()
  rightClick(await waitForRow(byId, "S9", drawer))
  await element("S9's right-click menu", "[role=menu][data-open]")
  const fromRightClick = menuActions()
  await closeMenu()
  report["menu"] = fromButton
  checks[
    "menu: open session, copy resume command, open folder, copy id, move; the same on a right-click"
  ] =
    same("menu", fromButton, OPENABLE_MENU) && same("right-click menu", fromRightClick, fromButton)
  const c1 = rowOf("C1")
  if (c1 === null) throw new Error("C1 is not in feat/login's drawer")
  press(c1.querySelector<HTMLElement>("[data-row-menu]") ?? c1)
  await element("C1's menu", "[role=menu][data-open]")
  const codexMenu = menuActions()
  await closeMenu()
  report["codexMenu"] = codexMenu
  // S9's transcript is in a second configuration folder (CLAUDE_CONFIG_DIR): a terminal runs
  // its resume command, which names that folder. C1's rollout is in another CODEX_HOME: its
  // link would go to whichever app registered the scheme, which does not have it.
  checks[
    "open: a terminal session of another configuration folder resumes in a terminal (S9); a Codex one has no Open session (C1)"
  ] =
    same("where S9 opens", s9OpensWith, "terminal") &&
    same("C1's menu", codexMenu, ["copy-resume", "open-folder", "copy-session-id", "session-move"])
  const otherFolderKeys = [keyOf(c1)]

  const copied: Array<string> = []
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  const asked: Array<number> = []
  const opened: Array<string> = []
  replaceOpener(async (session) => {
    asked.push(session)
    // The backend looks the folder up and opens nothing in a self-test.
    const found = await backend.sessionOpenFolder(session)
    opened.push(found)
    return found
  })
  try {
    log("app: copying and opening from the menu")
    await pick(await waitForRow(byId, "S9", drawer), "copy-resume")
    await waitFor("the copy", () => copied.length === 1)
    const pill = await element("the status pill", "[data-status-pill]")
    checks["menu: copy resume command copies it, and says so"] =
      same("resume", copied[0], args.details["S9"]?.resumeCommand) &&
      /Copied the resume command/.test(pill.textContent)
    await pick(await waitForRow(byId, "S9", drawer), "copy-session-id")
    await waitFor("the copy", () => copied.length === 2)
    checks["menu: copy session id copies the id"] = same("id", copied[1], args.ids["S9"])
    const title = (await waitForRow(byId, "C1", drawer)).querySelector<HTMLElement>(
      "[data-session-title]"
    )
    title?.click()
    await waitFor("the title's copy", () => copied.length === 3)
    const feedback = await pollUntil(() => title?.dataset["copied"] === "copied", 3000)
    checks[
      "row: clicking the name of a session that cannot be opened copies its resume command (C1)"
    ] =
      same("title copy", copied[2], args.details["C1"]?.resumeCommand) &&
      feedback &&
      same("what a click on C1's name does", title?.dataset["click"], "copy")
    await sleep(300)
    await pick(await waitForRow(byId, "S9", drawer), "open-folder")
    await waitFor("the folder to be asked for", () => opened.length === 1)
    const s9Key = Number((await waitForRow(byId, "S9", drawer)).dataset["sessionKey"])
    checks["menu: open folder asks for the session (by key) and gets its folder"] =
      same("asked", asked, [s9Key]) && same("opened", opened, [args.repos.app])
    await waitFor("the status pill", () =>
      /Opened app/.test(one("[data-status-pill]")?.textContent ?? "")
    )
    checks["backend: an unknown session is refused"] = await backend.sessionOpenFolder(-1).then(
      () => false,
      () => true
    )
  } finally {
    replaceClipboard(undefined)
    replaceOpener(undefined)
  }
  await closePopups()
  await rowPressChecks(router, byId, args, checks, report)
  await rowHoverChecks(byId, checks, report)
  await openChecks(router, byId, args, checks, report, otherFolderKeys)
  terminalSession = await terminalChecks(router, byId, args, checks, report)

  log("app: moving S9 to feat/old by hand")
  await within(
    "the navigation to app's branches",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(app) } }),
    WAIT_MS
  )
  press(await element("feat/login's count", `[data-branch-row="feat/login"] [data-session-count]`))
  await pick(await waitForRow(byId, "S9", drawer), "session-move")
  const filter = await element("the move dialog's filter", "[data-move-filter]")
  filter.focus()
  document.execCommand("insertText", false, "old")
  await waitFor("the branches narrowed down", () => one('[data-move-to="feat/login"]') === null)
  checks["move: typing narrows the branches"] = one('[data-move-to="feat/old"]') !== null
  press(await element("feat/old", '[data-move-to="feat/old"]'))
  await waitFor("the dialog to close", () => one('[data-dialog="move-session"]') === null)
  await waitFor(
    "S9 to leave feat/login's drawer",
    () => one('[data-drawer="sessions"]') !== null && rowOf("S9") === null && rowOf("S1") !== null
  )
  await closePopups()
  await waitFor(
    "the counts to follow",
    () => countOf("feat/login") === "2" && countOf("feat/old") === "2"
  )
  checks["move: the session leaves its branch and the counts follow"] = true
  press(await element("feat/old's count", `[data-branch-row="feat/old"] [data-session-count]`))
  const moved = await waitForRow(byId, "S9", drawer)
  checks["move: it shows under its new branch, marked as moved"] =
    moved.dataset["bound"] === "feat/old" &&
    moved.querySelector('[data-session-flag="moved"]') !== null
  await pick(moved, "session-put-back")
  await waitFor("S9 to leave feat/old", () => rowOf("S9") === null && rowOf("S12") !== null)
  await closePopups()
  await waitFor(
    "the counts back",
    () => countOf("feat/login") === "3" && countOf("feat/old") === "1"
  )
  checks["move: put back, it is where it was found again"] = true

  log("app: every session of the repository")
  press(await element("the top bar's Sessions", '[data-action="open-sessions"]'))
  await element("the sessions page", '[data-page="sessions"][data-state="ready"]')
  // Its back button's box 12px in, where a branch page's is (the owner, 2026-12-09); the control
  // puts the top bar back to 10px, as it was, and the same measure must see it off.
  const backBox = () => leftInContent(one('[data-top-bar] [data-action="back"]'))
  const backAt = backBox()
  const bar = one("[data-top-bar]")
  bar?.style.setProperty("padding-left", "10px")
  const backAtBefore = backBox()
  bar?.style.removeProperty("padding-left")
  report["sessionsPageBack"] = { box: backAt, control: backAtBefore }
  checks["page: the back button's box is 12px in, as on a branch page"] =
    backAt !== null && Math.abs(backAt - 12) <= 0.5
  checks["page: the back button's control sees 10px off the line"] =
    backAtBefore !== null && Math.abs(backAtBefore - 12) > 0.5
  const heads = all('[data-session-group][data-group-kind="branch"]')
  checks["page: a branch's head leads to the branch's page"] =
    heads.length > 0 &&
    heads.every((head) => {
      const href = head.querySelector("a")?.getAttribute("href") ?? ""
      const [path = "", query = ""] = href.split("?")
      return (
        path.endsWith(`/repos/${app}/branch`) &&
        new URLSearchParams(query).get("branch") === head.dataset["sessionGroup"]
      )
    })
  const byBranch = await collectPage(byId)
  checks["page: by branch, every branch's sessions"] = same(
    "by branch",
    byBranch,
    expectGroups("branch", args.first.branches)
  )
  await pagePressChecks(byId, checks, report)
  press(await element("No branch", '[data-session-view] [data-value="none"]'))
  await element(
    "the no-branch view",
    '[data-page="sessions"][data-view="none"][data-state="ready"]'
  )
  checks["page: the sessions with no branch"] = same(
    "no branch",
    await collectPage(byId),
    expectGroups("none", { "": args.first.withoutBranch })
  )
  press(await element("Gone branches", '[data-session-view] [data-value="gone"]'))
  await element("the gone view", '[data-page="sessions"][data-view="gone"][data-state="ready"]')
  checks["page: the branches that are gone, with their sessions"] = same(
    "gone",
    await collectPage(byId),
    expectGroups("gone", args.first.goneBranches)
  )
  press(await element("By checkout", '[data-session-view] [data-value="locations"]'))
  await element(
    "the checkout view",
    '[data-page="sessions"][data-view="locations"][data-state="ready"]'
  )
  checks["page: by checkout, every checkout's sessions"] = same(
    "by checkout",
    await collectPage(byId),
    expectGroups("location", args.first.locations)
  )

  log("app: binding a session with no branch from the page, with Enter")
  press(await element("No branch", '[data-session-view] [data-value="none"]'))
  await element(
    "the no-branch view",
    '[data-page="sessions"][data-view="none"][data-state="ready"]'
  )
  const s4 = await waitForRow(byId, "S4", undefined, "none:")
  await pick(s4, "session-move")
  const typed = await element("the move dialog's filter", "[data-move-filter]")
  typed.focus()
  document.execCommand("insertText", false, "main")
  await waitFor("main alone", () => all("[data-move-to]").length === 1)
  key("Enter", typed)
  await waitFor("the dialog to close", () => one('[data-dialog="move-session"]') === null)
  await element(
    "an empty no-branch view",
    '[data-page="sessions"][data-view="none"][data-state="empty"]'
  )
  press(await element("By branch", '[data-session-view] [data-value="branches"]'))
  await element(
    "the branch view",
    '[data-page="sessions"][data-view="branches"][data-state="ready"]'
  )
  const withS4 = await collectPage(byId)
  checks["page: a session with no branch can be moved to one from here"] =
    withS4["branch:main"]?.includes("S4") === true
  const view = one("[data-page-view]")
  // S4 is under main now; put it back from there.
  let s4Row: HTMLElement | null = null
  if (view !== null)
    for (let guard = 0; guard < 40 && s4Row === null; guard += 1) {
      s4Row =
        rowsInView(byId).find((row) => row.label === "S4" && row.group === "branch:main")?.row ??
        null
      if (s4Row === null) {
        wheelTo(view, view.scrollTop + Math.floor(view.clientHeight / 2))
        await frames(2)
      }
    }
  if (s4Row === null) throw new Error("S4 is not under main")
  await pick(s4Row, "session-put-back")
  await waitFor(
    "S4 to leave main",
    () => !rowsInView(byId).some((row) => row.label === "S4" && row.group === "branch:main")
  )
  press(await element("No branch", '[data-session-view] [data-value="none"]'))
  await element(
    "the no-branch view",
    '[data-page="sessions"][data-view="none"][data-state="ready"]'
  )
  await waitForRow(byId, "S4", undefined, "none:")
  checks["page: put back, it has no branch again"] = true
}

/** What a session's menu should hold once "Open session" is offered for it, in order. */
const OPENABLE_MENU = [
  "open-session",
  "copy-resume",
  "open-folder",
  "copy-session-id",
  "session-move",
]

/**
 * Opens `label`'s menu (in the drawer open now) and its right-click twin; returns the actions,
 * where the first one opens and what it is called.
 */
async function openableMenu(byId: Map<string, string>, label: string) {
  const row = await waitForRow(byId, label, sessionsDrawer)
  press(row.querySelector<HTMLElement>("[data-row-menu]") ?? row)
  await element(`${label}'s menu`, "[role=menu][data-open]")
  const actions = menuActions()
  const item = one('[role=menu][data-open] [data-action="open-session"]')
  const shown = { name: item?.textContent.trim(), opensWith: item?.dataset["opensWith"] }
  await closeMenu()
  rightClick(await waitForRow(byId, label, sessionsDrawer))
  await element(`${label}'s right-click menu`, "[role=menu][data-open]")
  const fromRightClick = menuActions()
  await closeMenu()
  return { actions, fromRightClick, ...shown }
}

/**
 * What a session's name says a click does, as its tooltip shows it on hover: the line shown (the
 * others are there unseen, so the tooltip keeps one size).
 */
async function nameHint(row: HTMLElement) {
  const name = row.querySelector<HTMLElement>("[data-session-title]")
  if (name === null) throw new Error("the row has no name")
  hover(name)
  const hint = await element("the name's tooltip", "[data-resume-hint] [data-hint-shown]")
  const text = hint.textContent.trim()
  leave(name)
  await sleep(300)
  return { name, text, click: name.dataset["click"] }
}

/**
 * "Open session" for the two sessions of the defaults' folders: D2 (Claude Code Desktop,
 * `~/.claude`) in app's feat/inside, to Claude Desktop; CX (Codex, `~/.codex`) in lib's main,
 * to the Codex app. First in their menus, by that name; a click on the name does the same and
 * copies nothing; the link the backend makes for each; what the status pill says when it is
 * handed over and when `open` fails; and the backend refusing the sessions of other
 * configuration folders.
 */
async function openChecks(
  router: AnyRouter,
  byId: Map<string, string>,
  args: SessionsUiArgs,
  checks: Checks,
  report: Report,
  otherFolderKeys: ReadonlyArray<number>
) {
  log("app: D2 opens in Claude Desktop, first in its menu")
  const d2Id = args.ids["D2"] ?? "?"
  const cxId = args.ids["CX"] ?? "?"
  press(
    await element("feat/inside's count", `[data-branch-row="feat/inside"] [data-session-count]`)
  )
  await element("the sessions drawer", '[data-drawer="sessions"] [data-session-list]')
  const d2Menu = await openableMenu(byId, "D2")
  const menus: Record<string, unknown> = { D2: d2Menu }
  report["openMenus"] = menus
  checks[
    "open: Open session comes first for a Desktop session of ~/.claude; the same on a right-click"
  ] =
    same("D2's menu", d2Menu.actions, OPENABLE_MENU) &&
    same("D2's right-click menu", d2Menu.fromRightClick, OPENABLE_MENU) &&
    same("its name", d2Menu.name, "Open session") &&
    same("where it opens", d2Menu.opensWith, "claudeDesktop")

  const d2Key = keyOf(await waitForRow(byId, "D2", sessionsDrawer))
  const asked: Array<number> = []
  const links: Array<string> = []
  const copied: Array<string> = []
  const handOver = async (session: number) => {
    asked.push(session)
    // The backend makes the link and opens nothing in a self-test.
    const opened = await backend.sessionOpen(session)
    links.push(opened.unopened ?? "")
    return opened
  }
  replaceSessionOpener(handOver)
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  try {
    await pick(await waitForRow(byId, "D2", sessionsDrawer), "open-session")
    await waitFor("the link to be asked for", () => links.length === 1)
    checks["open: it asks for the session by key and gets its claude:// link"] =
      same("asked", asked, [d2Key]) && same("link", links[0], `claude://resume?session=${d2Id}`)
    await waitFor("the status pill", () =>
      /Handed the session to Claude Desktop/.test(one('[data-status-pill="ok"]')?.textContent ?? "")
    )
    checks["open: the status pill says it was handed to Claude Desktop, and shows no id"] = !(
      one("[data-status-pill]")?.textContent ?? ""
    ).includes(d2Id)
    await sleep(300)

    log("app: a click on D2's name opens it too")
    const d2Hint = await nameHint(await waitForRow(byId, "D2", sessionsDrawer))
    d2Hint.name.click()
    await waitFor("the link to be asked for by the name", () => links.length === 2)
    report["nameHints"] = { D2: d2Hint.text }
    checks[
      "row: a click on the name of a Desktop session opens it in Claude Desktop, copying nothing"
    ] =
      same("D2's hint", d2Hint.text, "Click to open in Claude Desktop") &&
      same("what a click on D2's name does", d2Hint.click, "open") &&
      same("link", links[1], `claude://resume?session=${d2Id}`) &&
      same("copied", copied, [])
    await sleep(300)

    log("app: a failed open says why")
    // The core's words for open's error -10814 (opener.rs), as the backend would reject.
    const reason = "no app opens claude:// links (not installed?)"
    replaceSessionOpener(() => Promise.reject(reason))
    await pick(await waitForRow(byId, "D2", sessionsDrawer), "open-session")
    await waitFor("the failure in the status pill", () =>
      (one('[data-status-pill="failed"]')?.textContent ?? "").includes(reason)
    )
    // The pill cuts what does not fit with an ellipsis; this one has to be read whole.
    const text = one('[data-status-pill="failed"] .truncate')
    report["openFailurePill"] = {
      text: text?.textContent,
      width: text?.clientWidth,
      needs: text?.scrollWidth,
    }
    checks["open: a failed open is said in the status pill, with why, not cut short"] =
      text !== null &&
      text.scrollWidth <= text.clientWidth &&
      text.textContent.startsWith("Could not open in Claude Desktop: ")
    await sleep(300)
    await closePopups()

    log("app: CX opens in the Codex app, first in its menu")
    replaceSessionOpener(handOver)
    const lib = await repoIdOf(args.repos.lib)
    await within(
      "the navigation to lib's branches",
      router.navigate({ to: "/repos/$repoId", params: { repoId: String(lib) } }),
      WAIT_MS
    )
    // app has a main too (three sessions): wait for lib's own list (S6 and CX) first.
    await waitFor(
      "lib's branch list",
      () => branchRow("feat/login") === null && countOf("main") === "2"
    )
    press(await element("lib's main count", `[data-branch-row="main"] [data-session-count]`))
    await element("the sessions drawer", '[data-drawer="sessions"] [data-session-list]')
    const cxMenu = await openableMenu(byId, "CX")
    menus["CX"] = cxMenu
    checks[
      "open: Open session comes first for a Codex session of ~/.codex; the same on a right-click"
    ] =
      same("CX's menu", cxMenu.actions, OPENABLE_MENU) &&
      same("CX's right-click menu", cxMenu.fromRightClick, OPENABLE_MENU) &&
      same("its name", cxMenu.name, "Open session") &&
      same("where it opens", cxMenu.opensWith, "codexApp")
    const cxKey = keyOf(await waitForRow(byId, "CX", sessionsDrawer))
    await pick(await waitForRow(byId, "CX", sessionsDrawer), "open-session")
    await waitFor("the Codex link to be asked for", () => links.length === 3)
    checks["open: it asks for the Codex session by key and gets its codex:// link"] =
      same("asked", asked, [d2Key, d2Key, cxKey]) &&
      same("link", links[2], `codex://threads/${cxId}`)
    await waitFor("the status pill", () =>
      /Handed the session to the Codex app/.test(one('[data-status-pill="ok"]')?.textContent ?? "")
    )
    checks["open: the status pill says it was handed to the Codex app, and shows no id"] = !(
      one("[data-status-pill]")?.textContent ?? ""
    ).includes(cxId)
    await sleep(300)

    log("app: a click on CX's name opens it too")
    const cxHint = await nameHint(await waitForRow(byId, "CX", sessionsDrawer))
    cxHint.name.click()
    await waitFor("the Codex link to be asked for by the name", () => links.length === 4)
    report["nameHints"] = { D2: d2Hint.text, CX: cxHint.text }
    checks[
      "row: a click on the name of a Codex session opens it in the Codex app, copying nothing"
    ] =
      same("CX's hint", cxHint.text, "Click to open in the Codex app") &&
      same("what a click on CX's name does", cxHint.click, "open") &&
      same("link", links[3], `codex://threads/${cxId}`) &&
      same("copied", copied, [])
  } finally {
    replaceSessionOpener(undefined)
    replaceClipboard(undefined)
  }
  const refusals = await Promise.all([...otherFolderKeys, -1].map(openRefused))
  checks[
    "backend: Open session is refused for a Codex session of another configuration folder, an unknown session"
  ] =
    otherFolderKeys.length === 1 &&
    otherFolderKeys.every((session) => Number.isFinite(session)) &&
    refusals.every(Boolean)
  await closePopups()
}

/**
 * A session row's spots where nothing of its own is: its padding at both ends, its source mark,
 * the room on its second line (after where it ran and its flags), its time and the room between
 * that and its "…". The time and the mark only have tooltips.
 */
function sessionSpots(row: HTMLElement) {
  const time = row.querySelector("[data-time]")
  return {
    leftPadding: fromLeft(row, 4),
    rightPadding: fromRight(row, 4),
    sourceMark: middleOf(row.querySelector("[data-source-mark]")),
    secondLineRoom: fromRight(
      row.querySelector("[data-session-title]")?.parentElement?.lastElementChild,
      4
    ),
    time: middleOf(time),
    // 6px to the right of the time: in the 12px between it and the "…".
    afterTheTime: fromRight(time, -6),
  }
}

/**
 * A press anywhere on a session's row but its controls is a press on its name where the name
 * opens the session (row-press.ts). In feat/login's drawer: each spot of S9's row resumes S9 in a
 * terminal (the request is taken here; the backend writes and opens nothing in a self-test
 * either), copying nothing. Its controls do their own thing and open nothing: its folder copies
 * the path, its "…" opens the menu, whose "Copy session ID" copies the id; and the count on
 * feat/login's row opened the drawer, not the branch. The control is C1, whose name copies (it
 * cannot be opened): the same presses on its row do nothing at all.
 */
async function rowPressChecks(
  router: AnyRouter,
  byId: Map<string, string>,
  args: SessionsUiArgs,
  checks: Checks,
  report: Report
) {
  log("app: a press on a session's row, beside its controls, opens it")
  await waitFor("app's branch list", () => countOf("feat/login") === "3")
  const listPath = router.state.location.pathname
  const onTheList = () => router.state.location.pathname === listPath
  press(await element("feat/login's count", `[data-branch-row="feat/login"] [data-session-count]`))
  await element("the sessions drawer", '[data-drawer="sessions"] [data-session-row]')
  const countOpensTheDrawer = await holdsFor(onTheList)
  const rowOf = (label: string) =>
    rowsInView(byId, sessionsDrawer()).find((row) => row.label === label)?.row ?? null
  const s9Key = keyOf(await waitForRow(byId, "S9", sessionsDrawer))
  const opened: Array<number> = []
  const copied: Array<string> = []
  replaceSessionOpener(async (session) => {
    opened.push(session)
    return backend.sessionOpen(session)
  })
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  try {
    let seen = 0
    const presses = await pressSpots({
      row: () => rowOf("S9"),
      spots: sessionSpots,
      happened: () => opened.length > seen && opened.at(-1) === s9Key,
      restore: async () => {
        seen = opened.length
        await sleep(300)
      },
    })
    report["rowPresses"] = { presses, opened: opened.length, copied: copied.length }
    checks["row: a press anywhere on a session's row but its controls opens it, copying nothing"] =
      everyPressHappened(presses) && opened.length === presses.length && copied.length === 0

    // The control before the folder's press: its "Copied" tooltip stays up after it, and could be
    // what a press on C1's row meets.
    log("app: the control, C1, whose name cannot open: a press on its row does nothing")
    const quiet = { opened: opened.length, copied: copied.length }
    const c1 = rowOf("C1")
    const spots = c1 === null ? [] : Object.values(sessionSpots(c1))
    const hits = spots.map((spot) => (spot === undefined ? null : pressAt(spot)))
    const stillQuiet = await holdsFor(
      () => opened.length === quiet.opened && copied.length === quiet.copied
    )
    report["rowPressControl"] = {
      hits: hits.map(named),
      primary: c1 === null ? null : c1.querySelector("[data-row-primary]") !== null,
    }
    checks[
      "row: the control, a row whose name cannot open (C1), does nothing on the same presses"
    ] =
      c1 !== null &&
      hits.length > 0 &&
      hits.every((hit) => hit !== null && c1.contains(hit)) &&
      stillQuiet

    log("app: a session row's controls do their own thing, and do not open it")
    const before = opened.length
    const folder = rowOf("S9")?.querySelector<HTMLElement>("[data-path-label]") ?? null
    if (folder !== null) press(folder)
    const folderCopies = await pollUntil(() => copied.at(-1) === args.repos.app, 3000)
    const folderStays = await holdsFor(() => opened.length === before)
    const menuButton = rowOf("S9")?.querySelector<HTMLElement>("[data-row-menu]") ?? null
    if (menuButton !== null) press(menuButton)
    const menuOpens = await pollUntil(
      () => one('[role=menu][data-open] [data-action="copy-session-id"]') !== null,
      3000
    )
    const menuStays = await holdsFor(() => opened.length === before)
    const item = one('[role=menu][data-open] [data-action="copy-session-id"]')
    if (item !== null) press(item)
    const itemCopies = await pollUntil(() => copied.at(-1) === args.ids["S9"], 3000)
    const itemStays = await holdsFor(() => opened.length === before)
    await closeMenu()
    report["rowOwnControls"] = {
      countOpensTheDrawer,
      folder: { folderCopies, folderStays },
      menu: { menuOpens, menuStays, itemCopies, itemStays },
    }
    checks["branchList: a session count opens the drawer, not the branch"] = countOpensTheDrawer
    checks["row: a session's folder copies its path and does not open the session"] =
      folderCopies && folderStays
    checks["row: a session's menu and its item do their own thing, not the row's"] =
      menuOpens && menuStays && itemCopies && itemStays
  } finally {
    replaceSessionOpener(undefined)
    replaceClipboard(undefined)
  }
  await closePopups()
}

/** How a row is drawn, as far as a hover could change it, and what of it should not move. */
function rowLook(row: HTMLElement) {
  const style = getComputedStyle(row)
  const box = row.getBoundingClientRect()
  const title = row.querySelector("[data-session-title]")?.getBoundingClientRect()
  const menu = row.querySelector("[data-row-menu]")
  return {
    ground: style.backgroundColor,
    cursor: style.cursor,
    menu: menu === null ? null : getComputedStyle(menu).opacity,
    box: [box.x, box.y, box.width, box.height],
    title: title === undefined ? null : [title.x, title.y, title.width, title.height],
  }
}

/** A row at rest, under the pointer in its left padding (played: hover-play.ts), and after. */
async function hoverLook(row: HTMLElement) {
  // The drawer slides in: at rest is once it has come.
  await frames(2)
  await animationsEnded()
  const spot = fromLeft(row, 4)
  const hit = spot === undefined ? null : hitAt(spot)
  // The real pointer, when it is over the window, can light a row by itself.
  const reallyHovered = row.matches(":hover")
  const rest = rowLook(row)
  const stop = playHover(hit !== null && row.contains(hit) ? hit : row)
  let hovered: ReturnType<typeof rowLook>
  try {
    await frames(2)
    await animationsEnded()
    hovered = rowLook(row)
  } finally {
    stop()
  }
  await frames(2)
  await animationsEnded()
  const after = rowLook(row)
  const style = getComputedStyle(row)
  return {
    spot: named(hit),
    onTheRow: hit !== null && row.contains(hit),
    reallyHovered,
    transition: `${style.transitionProperty} ${style.transitionDuration}`,
    rest,
    hovered,
    after,
  }
}

/** Nothing of the row moved under the hover, its cursor included: only its ground may change. */
const still = (look: Awaited<ReturnType<typeof hoverLook>>) =>
  equal(look.hovered.box, look.rest.box) &&
  equal(look.hovered.title, look.rest.title) &&
  look.hovered.cursor === look.rest.cursor

/**
 * A row that a press opens (S9, in feat/login's drawer) takes a faint ground under the pointer
 * (row-menu.tsx's `PRIMARY_ROW_HOVER`), and gives it back; nothing else of it moves, its cursor
 * included. The control is C1, whose name cannot open it: under the same hover it keeps no
 * ground, while its "…" shows, which says the hover reached it. The page cannot hover: the
 * hover is played from the stylesheets (hover-play.ts), the pointer in the row's left padding.
 */
async function rowHoverChecks(byId: Map<string, string>, checks: Checks, report: Report) {
  log("app: a row that opens lights under the pointer, one that cannot does not")
  await waitFor("app's branch list", () => countOf("feat/login") === "3")
  press(await element("feat/login's count", `[data-branch-row="feat/login"] [data-session-count]`))
  await element("the sessions drawer", '[data-drawer="sessions"] [data-session-row]')
  const s9 = await hoverLook(await waitForRow(byId, "S9", sessionsDrawer))
  const c1 = await hoverLook(await waitForRow(byId, "C1", sessionsDrawer))
  report["rowHover"] = { S9: s9, C1: c1 }
  checks[
    "row: under the pointer a row that opens takes a ground, gives it back, and moves nothing"
  ] =
    s9.onTheRow &&
    s9.rest.ground === "rgba(0, 0, 0, 0)" &&
    s9.hovered.ground !== s9.rest.ground &&
    equal(s9.after, s9.rest) &&
    still(s9)
  checks[
    "row: the control, a row whose name cannot open (C1), keeps no ground under the same hover, which reached it (its … shows)"
  ] =
    c1.onTheRow &&
    c1.hovered.ground === c1.rest.ground &&
    c1.rest.menu === "0" &&
    c1.hovered.menu === "1" &&
    equal(c1.after, c1.rest) &&
    still(c1)
  await closePopups()
}

/**
 * On the repository's sessions page, by branch, a press beside S9's name opens it too, as in the
 * drawer (one row for both): its padding, the source's name on its second line, the room in its
 * column of where it ran.
 */
async function pagePressChecks(byId: Map<string, string>, checks: Checks, report: Report) {
  log("app: a press beside a session's name on the page opens it, as in the drawer")
  const s9 = () =>
    rowsInView(byId).find((row) => row.label === "S9" && row.group === "branch:feat/login")?.row ??
    null
  const found = await pollUntil(() => s9() !== null, 5000)
  const s9Key = keyOf(s9())
  const opened: Array<number> = []
  replaceSessionOpener(async (session) => {
    opened.push(session)
    return backend.sessionOpen(session)
  })
  try {
    let seen = 0
    const presses = found
      ? await pressSpots({
          row: s9,
          spots: (row) => ({
            leftPadding: fromLeft(row, 4),
            sourceName: middleOf(
              row.querySelector("[data-session-title]")?.parentElement?.lastElementChild
                ?.firstElementChild
            ),
            besideWhereItRan: fromRight(
              row.querySelector("[data-time]")?.previousElementSibling,
              4
            ),
          }),
          happened: () => opened.length > seen && opened.at(-1) === s9Key,
          restore: async () => {
            seen = opened.length
            await sleep(300)
          },
        })
      : []
    report["pageRowPresses"] = { found, presses }
    checks["page: a press beside a session's name opens it, as in the drawer"] =
      everyPressHappened(presses)
  } finally {
    replaceSessionOpener(undefined)
  }
}

/** The status pill's failure, as shown, and whether it is shown whole (the pill cuts it). */
function failurePill() {
  const text = one('[data-status-pill="failed"] .truncate')
  return {
    text: text?.textContent ?? "",
    whole: text !== null && text.scrollWidth <= text.clientWidth,
    width: text?.clientWidth,
    needs: text?.scrollWidth,
  }
}

/**
 * "Open session" for a session started in a terminal: S9 (Claude Code, in a second
 * configuration folder) in app's feat/login resumes in the terminal chosen in Settings
 * (Terminal by default). First in its menu, by that name; a click on its name does the same
 * and copies nothing; the backend answers with the terminal and S9's own resume command (its
 * `CLAUDE_CONFIG_DIR` included) and, in a self-test, writes and opens nothing. A chosen
 * terminal that is not installed (Ghostty, in the self-test's fixed list) is refused, and no
 * other is used. Returns S9's key.
 */
async function terminalChecks(
  router: AnyRouter,
  byId: Map<string, string>,
  args: SessionsUiArgs,
  checks: Checks,
  report: Report
): Promise<number> {
  log("app: S9 resumes in a terminal, first in its menu")
  const app = await repoIdOf(args.repos.app)
  await within(
    "the navigation to app's branches",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(app) } }),
    WAIT_MS
  )
  await waitFor("app's branch list", () => countOf("feat/login") === "3")
  press(await element("feat/login's count", `[data-branch-row="feat/login"] [data-session-count]`))
  await element("the sessions drawer", '[data-drawer="sessions"] [data-session-list]')
  const menu = await openableMenu(byId, "S9")
  report["terminalMenu"] = menu
  checks[
    "open: Open session comes first for a terminal session, of another configuration folder too; the same on a right-click"
  ] =
    same("S9's menu", menu.actions, OPENABLE_MENU) &&
    same("S9's right-click menu", menu.fromRightClick, OPENABLE_MENU) &&
    same("its name", menu.name, "Open session") &&
    same("where it opens", menu.opensWith, "terminal")
  const s9Id = args.ids["S9"] ?? "?"
  const s9Key = keyOf(await waitForRow(byId, "S9", sessionsDrawer))
  const opened: Array<SessionOpened> = []
  const copied: Array<string> = []
  replaceSessionOpener(async (session) => {
    // The backend decides the terminal and the command, and writes and opens nothing here.
    const answer = await backend.sessionOpen(session)
    opened.push(answer)
    return answer
  })
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  try {
    const hint = await nameHint(await waitForRow(byId, "S9", sessionsDrawer))
    hint.name.click()
    await waitFor("the terminal to be asked for", () => opened.length === 1)
    report["terminalOpened"] = opened[0]
    checks[
      "row: a click on a terminal session's name resumes it in the chosen terminal, with its own command, copying nothing"
    ] =
      same("S9's hint", hint.text, "Click to resume in a terminal") &&
      same("what a click on S9's name does", hint.click, "open") &&
      same("where", opened[0]?.opensWith, "terminal") &&
      same("terminal", opened[0]?.terminal, "terminal") &&
      same("command", opened[0]?.unopened, args.details["S9"]?.resumeCommand) &&
      same("copied", copied, [])
    await waitFor("the status pill", () =>
      (one('[data-status-pill="ok"]')?.textContent ?? "").includes("Handed the session to Terminal")
    )
    const said = one("[data-status-pill]")?.textContent ?? ""
    checks["open: the status pill names the terminal, and shows no id or folder"] =
      !said.includes(s9Id) && !said.includes(args.repos.app)
    await sleep(300)

    log("app: a chosen terminal that is not installed is refused")
    await backend.terminalSet("ghostty")
    await pick(await waitForRow(byId, "S9", sessionsDrawer), "open-session")
    await waitFor("the refusal in the status pill", () =>
      failurePill().text.includes("Ghostty is not installed")
    )
    const failure = failurePill()
    report["terminalRefusal"] = failure
    checks[
      "open: a chosen terminal that is not installed is refused, whole in the status pill, and no other is used"
    ] =
      failure.whole &&
      same(
        "the refusal",
        failure.text,
        "Could not open in a terminal: Ghostty is not installed; pick another in Settings"
      ) &&
      same("handed over", opened.length, 1)
  } finally {
    replaceSessionOpener(undefined)
    replaceClipboard(undefined)
    await backend.terminalSet("terminal")
  }
  await sleep(300)
  await closePopups()
  return s9Key
}

/**
 * A tooltip opens on keyboard focus and never on a focus that follows a click. WebKit gives a
 * focus moved by a drawer or dialog no element it came from; such a focus is sent here by hand
 * to the first row's name (the self-test window cannot be given a real one), once after the
 * click that opened the drawer and once after a key.
 */
async function focusTipChecks(drawer: () => HTMLElement, checks: Checks, report: Report) {
  log("app: a focus after a click opens no tooltip, a focus after a key does")
  const name = drawer().querySelector<HTMLElement>("[data-session-title]")
  if (name === null) throw new Error("the drawer has no session name")
  name.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
  await sleep(300)
  const afterClick = tips()
  name.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
  await sleep(200)
  key("Tab", name)
  name.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
  const afterKey = await pollUntil(() => one("[data-title-tip]") !== null, 2000)
  name.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
  leave(name)
  report["focusTips"] = { afterClick, afterKey }
  await waitFor("the name's tooltip to close", () => tips() === 0, 5000)
  checks["tooltip: a focus that follows a click opens none, one that follows a key opens it"] =
    afterClick === 0 && afterKey
}

/**
 * After D2's Desktop record was deleted (`remove-desktop-record`) and a scan: its menu still
 * has "Open session", greyed out, and the backend refuses it.
 */
async function recordGoneChecks(byId: Map<string, string>, checks: Checks) {
  log("live: D2's record gone, Open session greyed out")
  press(
    await element("feat/inside's count", `[data-branch-row="feat/inside"] [data-session-count]`)
  )
  await waitFor("D2 to be marked record gone", () => {
    const row = rowsInView(byId, sessionsDrawer()).find((entry) => entry.label === "D2")?.row
    return (row?.querySelector('[data-session-flag="record-gone"]') ?? null) !== null
  })
  const d2 = await waitForRow(byId, "D2", sessionsDrawer)
  press(d2.querySelector<HTMLElement>("[data-row-menu]") ?? d2)
  const item = await element("Open session", '[role=menu][data-open] [data-action="open-session"]')
  checks["live: a session whose record is gone cannot be opened; a click on its name copies"] =
    item.hasAttribute("data-disabled") &&
    menuActions()[0] === "open-session" &&
    same(
      "what a click on D2's name does",
      d2.querySelector<HTMLElement>("[data-session-title]")?.dataset["click"],
      "copy"
    ) &&
    (await openRefused(keyOf(d2)))
  await closePopups()
}

/** A session's row in view (in `scope`, the drawer or the page), once it is there. */
async function waitForRow(
  byId: Map<string, string>,
  label: string,
  scope: () => HTMLElement = () => document.body,
  group?: string
): Promise<HTMLElement> {
  let found: HTMLElement | undefined
  await waitFor(`${label}'s row`, () => {
    found = rowsInView(byId, scope()).find(
      (row) => row.label === label && (group === undefined || row.group === group)
    )?.row
    return found !== undefined
  })
  if (found === undefined) throw new Error(`${label}'s row went away`)
  return found
}

/**
 * A branch page's Sessions tab: the list the branch's drawer shows (the same rows, in the same
 * group, each with its menu), the tab's count (the list's), the way to all of the repository's
 * sessions; and for a branch with no sessions, the empty state and a count of 0.
 */
async function sessionsTabChecks(
  router: AnyRouter,
  args: SessionsUiArgs,
  checks: Checks,
  report: Report
) {
  const byId = new Map(Object.entries(args.ids).map(([label, id]) => [id, label] as const))
  const app = String(await repoIdOf(args.repos.app))
  const labelled = (scope: HTMLElement) =>
    sorted(rowsInView(byId, scope).map((row) => `${row.group} ${row.label}`))

  log("app: feat/login's Sessions tab, against its drawer")
  await within(
    "the navigation to app's branches",
    router.navigate({ to: "/repos/$repoId", params: { repoId: app } }),
    WAIT_MS
  )
  await waitFor("the session counts", () => countOf("feat/login") !== undefined)
  const listed = countOf("feat/login")
  await closePopups()
  // Its hover card names its sessions (a count and when last active); the Info tab, checked
  // below, does not (the Sessions tab beside it counts them).
  const branchLink = await element("feat/login's link", '[data-branch-link="feat/login"]')
  hover(branchLink)
  const inCard = await pollUntil(
    () => one('[data-branch-card="feat/login"] [data-sessions-fact]') !== null,
    5000
  )
  leave(branchLink)
  await closePopups()
  await waitFor("the hover card to close", () => one("[data-branch-card]") === null, 5000)
  press(await element("feat/login's count", `[data-branch-row="feat/login"] [data-session-count]`))
  await element("the sessions drawer", '[data-drawer="sessions"] [data-session-row]')
  await frames()
  const inDrawer = labelled(sessionsDrawer())
  await closePopups()
  await within(
    "the navigation to feat/login's Sessions tab",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: app },
      search: { branch: "feat/login", tab: "sessions" },
    }),
    WAIT_MS
  )
  const tab = '[data-branch-sessions="feat/login"]'
  await element("the tab's rows", `${tab} [data-session-row]`)
  await frames()
  const inTab = labelled(one(tab) ?? document.body)
  const tabCount = one('[data-tab="sessions"] .tabular-nums')?.textContent
  const menus = all(`${tab} [data-session-row]`).every(
    (row) => row.querySelector("[data-row-menu]") !== null
  )
  report["sessionsTab"] = { inDrawer, inTab, listed, tabCount, menus }
  checks["sessionsTab: the same sessions as the branch's drawer, each with its menu"] =
    inDrawer.length > 0 && same("sessions tab rows", inTab, inDrawer) && menus
  checks["sessionsTab: its count is the branch's"] =
    listed !== undefined && same("sessions tab count", tabCount, listed)
  const allLink = () => one(`${tab} [data-action="all-sessions"]`)
  checks["sessionsTab: it leads to all of the repository's sessions"] = allLink() !== null
  // Controls: one row dropped, a count one off, the link's mark off for a moment: each judged
  // wrong by the same comparisons.
  checks["sessionsTab: its rows' control sees one row dropped"] =
    inTab.length > 0 && !equal(inTab.slice(1), inDrawer)
  checks["sessionsTab: its count's control sees a count one off"] =
    listed !== undefined && !equal(tabCount, String(Number(listed) + 1))
  const link = allLink()
  if (link !== null) link.dataset["action"] = "elsewhere"
  checks["sessionsTab: its link's control sees it gone"] = link !== null && allLink() === null
  if (link !== null) link.dataset["action"] = "all-sessions"
  const saysNone = (scope: string) =>
    one('[data-tab="sessions"] .tabular-nums')?.textContent === "0" &&
    all(`${scope} [data-session-row]`).length === 0 &&
    one(`${scope} [data-state="empty"]`) !== null
  // Control for the quiet branch's check below: the same judgement here, on a branch with sessions.
  checks["sessionsTab: the 'none' judgement sees feat/login's sessions"] = !saysNone(tab)

  // A press beside a name in the tab is the drawer's too (one row for both).
  const tabPress = await tabRowPresses(byId, tab)
  await sleep(300)
  report["sessionsTabRowPresses"] = tabPress
  checks[
    "sessionsTab: a press beside a session's name opens it, as in the drawer; beside a name that copies, nothing"
  ] = tabPress.opens && tabPress.otherStays

  log("app: feat/login's Info tab, with no sessions line")
  press(await element("the Info tab", '[data-tab="info"]'))
  await element("its details", '[data-branch-info="feat/login"] [data-info-part="facts"] dt')
  const inInfo = one("[data-branch-info] [data-sessions-fact]") !== null
  report["sessionsFact"] = { inCard, inInfo }
  checks["infoTab: no sessions line among the details (the tab beside counts them)"] = !inInfo
  // Control: the same look, in the branch's hover card, finds the line.
  checks["infoTab: the sessions line's control finds it in the hover card"] = inCard

  log("app: a branch with no sessions, its Sessions tab")
  await within(
    "the navigation to a quiet branch's Sessions tab",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: app },
      search: { branch: args.quietBranch, tab: "sessions" },
    }),
    WAIT_MS
  )
  const quiet = `[data-branch-sessions="${attr(args.quietBranch)}"]`
  await element("the empty state", `${quiet} [data-state="empty"]`)
  const counted = await pollUntil(
    () => one('[data-tab="sessions"] .tabular-nums')?.textContent === "0",
    5000
  )
  report["sessionsTabQuiet"] = {
    count: one('[data-tab="sessions"] .tabular-nums')?.textContent,
    rows: all(`${quiet} [data-session-row]`).length,
  }
  checks["sessionsTab: a branch with none says so, and counts 0"] = counted && saysNone(quiet)
}

/** In a branch page's Sessions tab (`tab`): a press on S9's padding opens it; on C1's, nothing. */
async function tabRowPresses(byId: Map<string, string>, tab: string) {
  const inTheTab = (label: string) =>
    rowsInView(byId, one(tab) ?? document.body).find((row) => row.label === label)?.row ?? null
  const opened: Array<number> = []
  replaceSessionOpener(async (session) => {
    opened.push(session)
    return backend.sessionOpen(session)
  })
  try {
    const s9 = inTheTab("S9")
    const at = fromLeft(s9, 4)
    const hit = at === undefined ? null : pressAt(at)
    const opens = await pollUntil(() => opened.length === 1 && opened[0] === keyOf(s9), 3000)
    const otherAt = fromLeft(inTheTab("C1"), 4)
    const otherHit = otherAt === undefined ? null : pressAt(otherAt)
    const otherStays = otherHit !== null && (await holdsFor(() => opened.length === 1))
    return { hit: named(hit), opens, otherHit: named(otherHit), otherStays }
  } finally {
    replaceSessionOpener(undefined)
  }
}

async function liveChecks(router: AnyRouter, args: SessionsUiArgs, checks: Checks, report: Report) {
  const byId = new Map(Object.entries(args.ids).map(([label, id]) => [id, label] as const))
  const app = await repoIdOf(args.repos.app)
  await within(
    "the navigation to app's branches",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(app) } }),
    WAIT_MS
  )
  await waitFor("the session counts", () => countOf("feat/login") === "3")
  const timings: Record<string, number> = {}
  report["live"] = timings

  log("live: a new session, a scan, no reload")
  await cue("add-session")
  // Read by the same scan; looked at once the rest of this part is done.
  await cue("remove-desktop-record")
  let from = performance.now()
  await scanned(args, () => backend.sessionScan())
  await waitFor(
    "feat/login's count to follow the scan",
    () => countOf("feat/login") === "4",
    OUTSIDE_MS
  )
  timings["scanToCountMs"] = Math.round(performance.now() - from)
  checks["live: a finished scan shows on the branch list by itself"] = true

  log("live: a branch renamed from outside")
  from = performance.now()
  await cue("rename-branch")
  await waitFor(
    "the renamed branch and its session among the gone ones",
    () =>
      branchRow("feat/old-renamed") !== null &&
      branchRow("feat/old") === null &&
      one("[data-session-leftovers]")?.dataset["sessionLeftovers"] ===
        `${args.first.withoutBranch.length},${Object.keys(args.first.goneBranches).length + 1}`,
    OUTSIDE_MS
  )
  timings["renameToCountsMs"] = Math.round(performance.now() - from)
  checks["live: a renamed branch moves its sessions to the gone ones by itself"] =
    countOf("feat/old-renamed") === undefined

  log("live: a worktree removed from outside")
  from = performance.now()
  await cue("remove-worktree")
  await waitFor(
    "feat/doomed-wt to be checked out nowhere",
    () => branchRow("feat/doomed-wt")?.dataset["locationPath"] === "",
    OUTSIDE_MS
  )
  timings["worktreeToListMs"] = Math.round(performance.now() - from)
  press(
    await element(
      "feat/doomed-wt's count",
      `[data-branch-row="feat/doomed-wt"] [data-session-count]`
    )
  )
  const drawer = () => one('[data-drawer="sessions"]') ?? document.body
  const s8 = await waitForRow(byId, "S8", drawer)
  await waitFor(
    "S8's folder to be gone",
    () =>
      rowsInView(byId, drawer()).find((r) => r.label === "S8")?.row.dataset["folderExists"] ===
      "false"
  )
  const s8Now = await waitForRow(byId, "S8", drawer)
  checks["live: a session whose folder is gone says so"] =
    s8Now.querySelector('[data-badge="folder-missing"]') !== null
  press(s8Now.querySelector<HTMLElement>("[data-row-menu]") ?? s8)
  const openItem = await element(
    "Open folder",
    '[role=menu][data-open] [data-action="open-folder"]'
  )
  checks["live: its folder cannot be opened, its resume command can still be copied"] =
    openItem.hasAttribute("data-disabled") &&
    one('[role=menu][data-open] [data-action="copy-resume"]') !== null &&
    (await backend.sessionOpenFolder(Number(s8Now.dataset["sessionKey"])).then(
      () => false,
      () => true
    ))
  // S8 was started in a terminal: with its folder gone it cannot be resumed there either.
  const resumeItem = one('[role=menu][data-open] [data-action="open-session"]')
  const refusal = await backend.sessionOpen(Number(s8Now.dataset["sessionKey"])).then(
    () => "opened",
    (error: unknown) => String(error)
  )
  report["folderGoneRefusal"] = refusal
  checks[
    "live: a terminal session whose folder is gone cannot be resumed (greyed out, refused); its name copies"
  ] =
    resumeItem !== null &&
    resumeItem.hasAttribute("data-disabled") &&
    same("where", resumeItem.dataset["opensWith"], "terminal") &&
    same(
      "what a click on S8's name does",
      s8Now.querySelector<HTMLElement>("[data-session-title]")?.dataset["click"],
      "copy"
    ) &&
    same("refusal", refusal, "the session's folder is gone")
  await closePopups()
  await recordGoneChecks(byId, checks)
}

async function settingsChecks(router: AnyRouter, args: SessionsUiArgs, checks: Checks) {
  log("settings: the folders scanned")
  await within("the navigation to /settings", router.navigate({ to: "/settings" }), WAIT_MS)
  await element("the session settings", "[data-session-settings] [data-session-root]")
  await frames()
  checks["settings: the folders scanned, each found"] =
    same(
      "roots",
      rootRows().map((row) => [
        row.dataset["rootSource"],
        row.dataset["sessionRoot"],
        row.dataset["rootExists"],
      ]),
      args.roots.map((root) => [root.source, root.path, "true"])
    ) && one('[data-session-roots="custom"]') !== null
  const text = one("[data-session-settings]")?.innerText ?? ""
  checks["settings: a folder is shown by its last part only"] =
    args.roots.every((root) => !text.includes(root.path)) &&
    same(
      "root labels",
      rootRows().map((row) => row.querySelector("[data-path-label]")?.textContent),
      args.roots.map((root) => root.path.split("/").at(-1))
    )
  const scanRow = await element("the scan's row", "[data-scan-state]")
  const completed = Number(scanRow.dataset["scanCompleted"] ?? "0")
  checks["settings: the last scan's counts"] =
    scanRow.dataset["scanState"] === "idle" &&
    completed >= 2 &&
    /sessions? in the index/.test(one("[data-scan-says]")?.textContent ?? "")
  press(await element("the scan's fold", "[data-scan-fold] [data-fold-toggle]"))
  await waitFor("the per-source lines", () => all("[data-scan-source]").length === 3)
  checks["settings: what the last scan read, per source"] = true

  log("settings: Scan now")
  if (!(await sampleRootsInUse(args)))
    throw new Error("the sample's folders are not in use; not scanning")
  press(await element("Scan now", '[data-action="scan-now"]'))
  await waitFor(
    "the scan to finish",
    () =>
      Number(one("[data-scan-state]")?.dataset["scanCompleted"] ?? "0") > completed &&
      one("[data-scan-state]")?.dataset["scanState"] === "idle",
    SCAN_MS
  )
  checks["settings: Scan now scans, and the row follows"] = true

  log("settings: adding a folder and taking it away")
  press(await element("Add a folder", "[data-root-add] [data-fold-toggle]"))
  press(await element("Codex", '[data-root-source-choice] [data-value="codex"]'))
  const input = await element("the folder field", "[data-root-input]")
  if (!(input instanceof HTMLInputElement)) throw new Error("the folder field is not an input")
  input.focus()
  document.execCommand("insertText", false, "relative/folder")
  await sleep(150)
  input.form?.requestSubmit()
  await element("the refusal", "[data-root-error]")
  checks["settings: a relative folder is refused"] = rootRows().length === args.roots.length
  input.select()
  document.execCommand("insertText", false, args.extraRoot)
  await sleep(150)
  input.form?.requestSubmit()
  await waitFor("the added folder", () => rootRows().length === args.roots.length + 1)
  const added = one(`[data-session-root="${attr(args.extraRoot)}"]`)
  checks["settings: a folder added by hand, with its source"] =
    added?.dataset["rootSource"] === "codex"
  if (added === null) throw new Error("the added folder is not listed")
  await pick(added, "root-remove")
  await waitFor("the folder taken away", () => rootRows().length === args.roots.length)
  checks["settings: a folder taken away"] =
    one(`[data-session-root="${attr(args.extraRoot)}"]`) === null

  log("settings: back to the defaults (and at once the sample's again; nothing scans between)")
  press(await element("Use the defaults", '[data-action="roots-defaults"]'))
  await element("the defaults", '[data-session-roots="defaults"]')
  const defaults = await backend.sessionRoots()
  await backend.sessionRootsSet(args.roots)
  checks["settings: back to the defaults"] =
    !defaults.custom &&
    defaults.roots.length > 0 &&
    defaults.roots.every((root) => root.path.startsWith(`${args.home}/`))
  checks["settings: the sample's folders are in use again"] = await sampleRootsInUse(args)
}

/**
 * The terminals the open select lists: which, whether installed, whether it can be picked. A
 * closed list may stay in the page: only the open one counts.
 */
const terminalOptions = () =>
  all('[data-slot="select-content"][data-open] [role=option][data-terminal-option]').map(
    (option) => [
      option.dataset["terminalOption"],
      option.dataset["installed"],
      option.hasAttribute("data-disabled") ? "disabled" : "enabled",
    ]
  )

/**
 * Settings' terminal, against the self-test's fixed list (Terminal, Warp and iTerm2
 * installed, Ghostty not): Ghostty chosen before it was removed says so; Warp picked in the
 * select has S9 handed to Warp; Ghostty then cannot be picked; back to Terminal.
 */
async function terminalSettingsChecks(router: AnyRouter, checks: Checks, report: Report) {
  log("settings: a terminal chosen before it was removed")
  const session = terminalSession
  if (session === undefined) throw new Error("no terminal session to open")
  await backend.terminalSet("ghostty")
  // Looked for again each time Settings shows it.
  await within("the navigation to /", router.navigate({ to: "/" }), WAIT_MS)
  await within("the navigation to /settings", router.navigate({ to: "/settings" }), WAIT_MS)
  await element("the terminal's row", '[data-terminal-setting="ghostty"]')
  const select = await element("the terminal select", "[data-terminal-select]")
  checks["settings: a chosen terminal that is not installed says so"] =
    same(
      "what it says",
      one("[data-terminal-missing]")?.textContent,
      "Ghostty is not installed: sessions will not open."
    ) && same("the select", select.getAttribute("aria-invalid"), "true")

  log("settings: picking Warp")
  press(select)
  await waitFor("the terminals", () => terminalOptions().length > 0)
  const listed = terminalOptions()
  press(
    await element("Warp", '[data-slot="select-content"][data-open] [data-terminal-option="warp"]')
  )
  await element("Warp chosen", '[data-terminal-setting="warp"]')
  await waitFor("the list to close", () => terminalOptions().length === 0)
  const opened = await backend.sessionOpen(session)
  report["terminalSettings"] = { listed, opened }
  checks["settings: every terminal is listed, with whether it is installed"] = same(
    "terminals",
    listed,
    [
      ["terminal", "true", "enabled"],
      ["warp", "true", "enabled"],
      ["iterm", "true", "enabled"],
      // Chosen: still there to be seen.
      ["ghostty", "false", "enabled"],
    ]
  )
  checks["settings: picking Warp has a terminal session handed to Warp"] =
    one("[data-terminal-missing]") === null &&
    same("terminal", opened.terminal, "warp") &&
    same("its name", opened.terminalName, "Warp")

  log("settings: a terminal not installed cannot be picked; back to Terminal")
  press(await element("the terminal select", "[data-terminal-select]"))
  await waitFor("the terminals", () => terminalOptions().length > 0)
  const again = terminalOptions()
  press(
    await element(
      "Terminal",
      '[data-slot="select-content"][data-open] [data-terminal-option="terminal"]'
    )
  )
  await element("Terminal chosen", '[data-terminal-setting="terminal"]')
  await waitFor("the list to close", () => terminalOptions().length === 0)
  checks["settings: a terminal that is not installed cannot be picked; Terminal again"] =
    same("Ghostty", again[3], ["ghostty", "false", "disabled"]) &&
    same("chosen", (await backend.terminalInfo()).chosen, "terminal")
}

const rootRows = () => all("[data-session-root]")

/** How much of the page there is: elements in it, and session rows among them. */
function domNow() {
  const view = one("[data-page-view]")
  return {
    sessionRows: all("[data-session-row]").length,
    groupRows: all("[data-session-group]").length,
    elementsInView: view === null ? 0 : view.querySelectorAll("*").length,
    elementsInPage: document.querySelectorAll("*").length,
    scrollTop: view === null ? 0 : Math.round(view.scrollTop),
    scrollHeight: view === null ? 0 : view.scrollHeight,
  }
}

async function bulkChecks(
  router: AnyRouter,
  queryClient: QueryClient,
  args: SessionsUiArgs,
  checks: Checks,
  report: Report
) {
  const big = await repoIdOf(args.bulk.repo)
  const numbers: Record<string, unknown> = { sessions: args.bulk.sessions }
  report["bulk"] = numbers

  log(`bulk: the branch list of a repository with ${args.bulk.sessions} sessions`)
  let from = performance.now()
  await within(
    "the navigation to the big repository",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(big) } }),
    WAIT_MS
  )
  await waitFor("its session counts", () => countOf(args.bulk.biggestBranch) !== undefined, 60_000)
  numbers["branchListCountsMs"] = Math.round(performance.now() - from)
  checks["bulk: the branch list's counts"] =
    same(
      "biggest",
      Number(countOf(args.bulk.biggestBranch)),
      args.bulk.branches[args.bulk.biggestBranch]
    ) &&
    same(
      "big total",
      one('[data-action="open-sessions"]')?.dataset["sessionTotal"],
      String(args.bulk.sessions)
    ) &&
    cachedList(queryClient, big).every((data) => data === undefined)

  log("bulk: the biggest branch's drawer")
  from = performance.now()
  press(
    await element(
      "the biggest branch's count",
      `[data-branch-row="${attr(args.bulk.biggestBranch)}"] [data-session-count]`
    )
  )
  await element("its rows", '[data-drawer="sessions"] [data-session-row]')
  numbers["drawerFirstRowsMs"] = Math.round(performance.now() - from)
  await frames()
  const body = one('[data-drawer="sessions"] [data-list-scroller]')
  if (body === null) throw new Error("the drawer has no list")
  const drawerTop = all('[data-drawer="sessions"] [data-session-row]').length
  wheelTo(body, body.scrollHeight)
  await frames(3)
  const drawerEnd = all('[data-drawer="sessions"] [data-session-row]').length
  const listTotal = Number(
    one('[data-drawer="sessions"] [data-session-list]')?.dataset["sessionTotal"] ?? "0"
  )
  numbers["drawer"] = {
    rowsInList: listTotal,
    rowsInPageAtTop: drawerTop,
    rowsInPageAtEnd: drawerEnd,
    elementsInDrawer: one('[data-drawer="sessions"]')?.querySelectorAll("*").length,
  }
  checks["bulk: the drawer of a branch with hundreds of sessions keeps few rows in the page"] =
    listTotal === args.bulk.branches[args.bulk.biggestBranch] && drawerTop <= 40 && drawerEnd <= 40
  await closePopups()

  log("bulk: every session of it, by branch (asked for afresh)")
  // The drawer asked for the list already: drop it, so the page's time includes asking.
  queryClient.removeQueries({
    predicate: (query) =>
      isSessionQuery(query.queryKey, HERE) &&
      query.queryKey[1] === big &&
      query.queryKey[3] === "list",
  })
  from = performance.now()
  await within(
    "the navigation to its sessions",
    router.navigate({
      to: "/repos/$repoId/sessions",
      params: { repoId: String(big) },
      search: { view: "branches" },
    }),
    WAIT_MS
  )
  await element("its first rows", '[data-page="sessions"][data-state="ready"] [data-session-row]')
  numbers["pageFirstRowsMs"] = Math.round(performance.now() - from)
  await frames()
  const data = cachedList(queryClient, big).find((entry) => entry !== undefined)
  numbers["list"] =
    data === undefined
      ? null
      : {
          total: data.total,
          queryMs: Math.round(data.queryMs * 10) / 10,
          gitMs: Math.round(data.gitMs * 10) / 10,
          jsonBytes: JSON.stringify(data).length,
        }
  const view = one("[data-page-view]")
  if (view === null) throw new Error("no page view")
  const listRows = Number(one("[data-session-list]")?.dataset["sessionTotal"] ?? "0")
  const top = domNow()
  wheelTo(view, Math.round(view.scrollHeight / 2))
  await frames(3)
  const middle = domNow()
  wheelTo(view, view.scrollHeight)
  await frames(3)
  const end = domNow()
  const list = one("[data-session-list]")
  const drawnTo = Math.max(
    ...all("[data-session-list] > *").map((row) => row.offsetTop + row.offsetHeight)
  )
  const lastGroupShown = list !== null && drawnTo >= list.offsetHeight - 1
  numbers["dom"] = { rowsInList: listRows, top, middle, end }
  checks["bulk: the page keeps few rows in the page wherever it is scrolled"] =
    data?.total === args.bulk.sessions &&
    [top, middle, end].every((at) => at.sessionRows + at.groupRows <= 50) &&
    lastGroupShown &&
    end.scrollTop > middle.scrollTop

  log("bulk: to a branch and back, the list where it was")
  wheelTo(view, Math.round(view.scrollHeight / 3))
  await frames(4)
  // Measured after a reader's scroll has settled: where the keeper has the reader now.
  await sleep(400)
  const anchor = all("[data-session-row]").find(
    (row) => row.getBoundingClientRect().top >= view.getBoundingClientRect().top + 20
  )
  if (anchor === undefined) throw new Error("no row in view")
  const anchorKey = anchor.dataset["scrollKey"] ?? ""
  const anchorTop = anchor.getBoundingClientRect().top
  // To a branch's page (a group's head links there; which heads are in view depends on where
  // the list is), then back the way a person would come.
  await within(
    "the navigation to a branch",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(big) },
      search: { branch: args.bulk.biggestBranch },
    }),
    WAIT_MS
  )
  await element("the branch's page", '[data-state="ready"] [data-action="back"]')
  await frames(3)
  // The branch's back arrow goes to the branch list; its top bar leads to the sessions again.
  press(await element("the way back", "[data-back]"))
  press(await element("the branch list's Sessions", '[data-action="open-sessions"]'))
  await waitFor(
    "the same row back where it was",
    () => {
      const again = one(`[data-scroll-key="${attr(anchorKey)}"]`)
      return again !== null && Math.abs(again.getBoundingClientRect().top - anchorTop) <= 2
    },
    12_000
  ).catch(() => undefined)
  const again = one(`[data-scroll-key="${attr(anchorKey)}"]`)
  numbers["comingBack"] = {
    before: Math.round(anchorTop),
    after: again === null ? null : Math.round(again.getBoundingClientRect().top),
  }
  checks["bulk: coming back to the list finds it where it was left"] =
    again !== null && Math.abs(again.getBoundingClientRect().top - anchorTop) <= 2

  log(`bulk: ${seconds(IDLE_MS)} with nothing changing, nothing asked again`)
  const fetched: Array<string> = []
  const stop = queryClient.getQueryCache().subscribe((event) => {
    const hash: string = event.query.queryHash
    // A session query's hash: `["repository",<id>,"sessions",…]`.
    if (event.type === "updated" && event.action.type === "fetch" && hash.includes(',"sessions",'))
      fetched.push(hash)
  })
  await sleep(IDLE_MS)
  stop()
  numbers["idleFetches"] = fetched.length
  checks["bulk: nothing is asked again while nothing changes"] = fetched.length === 0
}

async function run(
  router: AnyRouter,
  queryClient: QueryClient,
  args: SessionsUiArgs,
  checks: Checks,
  report: Report
) {
  log("roots: the sample's folders, never the defaults")
  const chosen = await within("choosing the roots", backend.sessionRootsSet(args.roots), WAIT_MS)
  if (!chosen.custom || !(await sampleRootsInUse(args)))
    throw new Error("the sample's folders are not in use; not scanning")
  log("adding the repositories")
  for (const path of [args.repos.app, args.repos.lib, args.bulk.repo])
    await within(`adding ${path}`, backend.repoAdd(path), WAIT_MS)
  await queryClient.invalidateQueries()
  log("the first scan")
  await scanned(args, () => backend.sessionScan())
  await appChecks(router, queryClient, args, checks, report)
  await sessionsTabChecks(router, args, checks, report)
  await liveChecks(router, args, checks, report)
  await settingsChecks(router, args, checks)
  await terminalSettingsChecks(router, checks, report)
  await bulkChecks(router, queryClient, args, checks, report)
}

export async function runSessionsUiCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: SessionsUiArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "sessions-ui", checks }
  step = "starting"
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run: () => run(router, queryClient, args, checks, report),
    what: "the sessions-ui check to finish",
    limitMs: PHASE_MS,
  })
  report["mismatches"] = mismatches
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  report["hasFocus"] = document.hasFocus()
  return report
}
