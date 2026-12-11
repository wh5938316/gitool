import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import type { CommitsArgs } from "@/bench/commits-check"
import { judgeRun, trackedChecks } from "@/bench/frames"
import { holdMachineAsks, holdPreviews, watchCommitReads } from "@/bench/hold-still"
import { playHover } from "@/bench/hover-play"
import { hover, key, leave, press, rightClick } from "@/bench/pointer"
import { playPress, pressRules } from "@/bench/press-check"
import {
  type ListedPhase,
  SHOT_SCHEMES,
  type ShotsPhase,
  listedPhase,
  shotFile,
} from "@/bench/shots-states"
import { animationsEnded, pollUntil, seconds, sleep, within } from "@/bench/wait"
import { setPreference } from "@/features/appearance/preferences"
import { detailDiffView } from "@/features/branches/detail-probe"
import * as dispatch from "@/features/machines/dispatch"
import { thereOf } from "@/features/machines/list"
import { HERE, type There, localRepo } from "@/features/machines/where"
import { replaceClipboard } from "@/features/paths/clipboard"
import { queryKeys } from "@/features/repos/query"
import { replaceSessionOpener } from "@/features/sessions/open-session"
import type { StagingController } from "@/features/staging/controller"
import { shownStaging } from "@/features/staging/UncommittedView"
import { backend } from "@/lib/backend"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { RepositoryPullRequests } from "@/lib/bindings/RepositoryPullRequests"
import type { SessionRoot } from "@/lib/bindings/SessionRoot"
import type { UpdateState } from "@/lib/bindings/UpdateState"

/**
 * The `shots` self-test: walks the pages on a synthetic sample and saves a picture of the
 * window's own web view for each page and each state shown on demand, in both colour
 * schemes. Run by bench/shots.mjs, in three launches on one database (`phase`). The pictures,
 * their order and their numbers are listed in src/bench/shots-states.ts; a picture taken out
 * of that order stops the walk.
 */
export type ShotsArgs = {
  /**
   * `main`: an empty database: the home page, then every page with the sample registered.
   * `states`: the runner moved one repository away and broke another: missing, error,
   * archive. Ends by choosing a git that the runner then deletes. `git-missing`: the page
   * that says so, and Settings with the problem. `sessions`: a database of its own and
   * bench/make-sessions-sample.mjs: the session pages. `operations`: a database of its own
   * and bench/make-operations-sample.mjs: the actions' menus, dialogs and marks. `commits`:
   * a database of its own and bench/make-commits-sample.mjs: the Commits tab.
   */
  phase: ShotsPhase
  /**
   * The pictures to save (file names before any language, `light-85-sessions-drawer.png`),
   * from bench/shots.mjs --shot or --scheme; every picture when not given. The walk goes
   * through every step up to the last of them as it always does, only without saving the
   * others, and stops there. Empty: a phase that only a later one needs, which does what that
   * one builds on (`handOff`) and nothing else.
   */
  targets?: Array<string>
  /** Empty synthetic session folders, in use from the start of the first three phases. */
  sessionRoots: Array<SessionRoot>
  /** `sessions`: bench/make-sessions-sample.mjs's manifest, and the synthetic home folder. */
  sessions?: {
    root: string
    home: string
    repos: { app: string; lib: string }
    roots: Array<SessionRoot>
    /** A Codex thread of the synthetic home's own `.codex` (in lib, on main): "Open session". */
    cx: string
  }
  /** bench/make-branches-sample.mjs --long's manifest. */
  repo: string
  doomed: string
  notARepository: string
  long: { branch: string; worktree: string; repository: string }
  /** A repository with no commits, and one the runner breaks before `states`. */
  emptyRepository: string
  brokenRepository: string
  /** A git wrapper chosen at the end of `states`, deleted before `git-missing`. */
  wrapper: string
  /** A fake gh under the temporary folder (bench/fake-gh.mjs): Settings shows gh working. */
  fakeGh: string
  /** `operations`: the sample's repositories and its fake gh, and one whose list is broken. */
  operations?: { app: string; hub: string; gh: string; brokenGh: string }
  /** `commits`: bench/make-commits-sample.mjs's manifest. */
  commits?: CommitsArgs
  /**
   * `staging`: two copies of bench/make-staging-sample.mjs's sample, one per scheme (the
   * pictures tick, commit and so change it).
   */
  staging?: { light: StagingSample; dark: StagingSample }
  /** `machines`: bench/make-machines-sample.mjs's manifest (alpha, beta and gamma are set up). */
  machines?: { repo: string; branch: string; session: string }
}

type StagingSample = { app: string; detached: string }

type Shot = { file: string; scheme: string; page: string; state: string }
type Report = Record<string, unknown>

const PHASE_MS = 600_000
const WAIT_MS = 10_000

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`shots +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const attr = (value: string) => CSS.escape(value)

async function waitFor(what: string, condition: () => boolean, ms = WAIT_MS) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

async function element(what: string, selector: string): Promise<HTMLElement> {
  await waitFor(what, () => one(selector) !== null)
  const found = one(selector)
  if (found === null) throw new Error(`${what} went away`)
  return found
}

/** Two animation frames and a little more: what was asked for is drawn. */
async function settle(ms = 250) {
  for (let frame = 0; frame < 2; frame += 1)
    await within(
      "an animation frame (is the window drawn?)",
      new Promise((done) => requestAnimationFrame(done)),
      3000
    )
  await document.fonts.ready
  await sleep(ms)
  // A popover caught mid-fade shows the page through it.
  await animationsEnded()
}

/**
 * The scheme to draw in, set on the document the way the ThemeProvider sets it (it only
 * changes the class when the system's setting changes, which it does not during the run),
 * and not stored: the app's saved theme is the person's.
 */
async function drawIn(next: "light" | "dark") {
  // The ThemeProvider applies the saved theme once it has mounted, which may be after the
  // check started: wait for that before changing it.
  await waitFor("the theme to be applied", () =>
    /\b(light|dark)\b/.test(document.documentElement.className)
  )
  scheme = next
  applyScheme()
  await settle(400)
}

function applyScheme() {
  const root = document.documentElement
  if (root.classList.contains(scheme)) return
  root.classList.remove("light", "dark")
  root.classList.add(scheme)
}

const shots: Array<Shot> = []
/** What the pictures cannot show, read from the styles instead. */
const findings: Record<string, unknown> = {}
let scheme: "light" | "dark" = "light"
/** The pictures of each scheme so far, so a state has the same number in both. */
const counters = { light: 0, dark: 0 }

/** The phase's pictures as listed, which of them to save, and where the time went. */
type Walk = {
  listed: ListedPhase
  /** Undefined: save every picture. */
  targets: ReadonlySet<string> | undefined
  /** The targets not saved yet. */
  left: Set<string>
  settleMs: number
  snapshotMs: number
  /** Pictures walked to but not saved (not targets). */
  passedOver: number
}
const walk: Walk = {
  listed: listedPhase("main"),
  targets: undefined,
  left: new Set(),
  settleMs: 0,
  snapshotMs: 0,
  passedOver: 0,
}

/** Thrown once the last target has been saved: nothing after it needs to be walked. */
class LastTargetTaken extends Error {
  constructor() {
    super("the last picture asked for has been taken")
  }
}

/**
 * Saves a picture of the page as it is now, named after the page and the state and numbered
 * from the list (src/bench/shots-states.ts), which it must be the next one in. A picture that
 * is not a target is waited for as it would be (the steps after it keep their timing) and not
 * saved.
 */
async function snap(page: string, state: string) {
  const at = counters[scheme]
  const listed = walk.listed.shots[at]
  if (listed?.page !== page || listed.state !== state)
    throw new Error(
      `${scheme}: ${page}-${state} is not the next picture src/bench/shots-states.ts lists for ${walk.listed.phase} (${listed === undefined ? "it lists no more" : `${listed.page}-${listed.state} is`}): change the list with the walk`
    )
  counters[scheme] = at + 1
  const file = shotFile(scheme, walk.listed.first + at + 1, page, state)
  applyScheme()
  const settling = performance.now()
  await settle()
  walk.settleMs += performance.now() - settling
  if (walk.targets !== undefined && !walk.targets.has(file)) {
    walk.passedOver += 1
    log(`passed over ${file}`)
    return
  }
  const taking = performance.now()
  await within(`the snapshot ${file}`, backend.selftestSnapshot(file), 30_000)
  walk.snapshotMs += performance.now() - taking
  shots.push({ file, scheme, page, state })
  log(`saved ${file}`)
  walk.left.delete(file)
  if (walk.targets !== undefined && walk.left.size === 0) throw new LastTargetTaken()
}

/** After a walk to its end: every listed picture was walked to, or every target saved. */
function walkedToTheEnd() {
  if (walk.targets !== undefined) {
    if (walk.left.size > 0) throw new Error(`the walk ended before ${[...walk.left].join(", ")}`)
    return
  }
  for (const each of SHOT_SCHEMES) {
    const next = walk.listed.shots[counters[each]]
    if (next !== undefined)
      throw new Error(
        `${each}: the walk ended after ${counters[each]} of the ${walk.listed.shots.length} pictures src/bench/shots-states.ts lists for ${walk.listed.phase}, before ${next.page}-${next.state}`
      )
  }
}

/**
 * `inside`'s page scrolled to its top, as the reader's own scroll (a wheel first): the page puts
 * back any other.
 */
async function scrolledToTop(inside: HTMLElement) {
  const view = inside.closest<HTMLElement>("[data-page-view]")
  view?.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  view?.scrollTo({ top: 0 })
  await waitFor("the page at its top", () => (view?.scrollTop ?? 0) === 0)
}

/**
 * Takes `picture` with the pointer in `row`'s left padding, played from the stylesheets
 * (hover-play.ts: the page cannot hover). What the hover gives the row is noted beside the
 * pictures, and whether the real pointer was on it. (The picture's names stay at the call:
 * tests/shots-states.test.ts reads them there.)
 */
async function whileHovered(row: HTMLElement, picture: () => Promise<void>) {
  const next = walk.listed.shots[counters[scheme]]
  const name = next === undefined ? "?" : `${next.page}-${next.state}`
  const box = row.getBoundingClientRect()
  const under = document.elementFromPoint(box.left + 4, box.top + box.height / 2)
  if (under === null || !row.contains(under))
    throw new Error(
      `${name}: the row's padding is under ${under === null ? "nothing" : under.tagName}, not the row`
    )
  const reallyHovered = row.matches(":hover")
  const stop = playHover(under)
  try {
    findings[`${scheme}RowHover:${name}`] = {
      ground: getComputedStyle(row).backgroundColor,
      reallyHovered,
    }
    await picture()
  } finally {
    stop()
  }
}

/** Closes whatever popup is open, by Escape, and waits for it to go. */
async function closePopups() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const open = one(
      "[role=menu][data-open], [role=listbox], [data-slot=hover-card-content], [data-slot=tooltip-content]"
    )
    if (open === null && one("[data-drawer], [role=alertdialog], [role=dialog]") === null) return
    key("Escape", open ?? document.activeElement ?? document.body)
    await sleep(150)
  }
}

async function go(
  router: AnyRouter,
  to: string,
  params?: Record<string, string>,
  search?: Record<string, string>
) {
  await within(`the navigation to ${to}`, router.navigate({ to, params, search }), WAIT_MS)
}

async function repositoryId(path: string): Promise<number> {
  const found = (await backend.repoList()).find((repository) => repository.path === path)
  if (found === undefined) throw new Error(`${path} is not registered`)
  return found.id
}

/** The notes that make the list look lived in. */
const NOTES: ReadonlyArray<[string, string]> = [
  // Two lines: the Info tab's box shows both, the hover card the first.
  [
    "feat/login",
    "Login form, first pass; waiting on the design review for the error states\nNext: the password reset link",
  ],
  ["fix/conflict", "Blocked on the README wording"],
]

/**
 * What a phase leaves for the launches after it on the same database, done by itself when the
 * walk stops early (its last target taken, or none asked for): main's sample and choices,
 * states' archived repositories and the git chosen for git-missing. Each part once.
 */
const handedOff = { sampleAdded: false, archived: false, gitChosen: false }

async function mainPhase(router: AnyRouter, queryClient: QueryClient, args: ShotsArgs) {
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    log(`${scheme}: home, nothing added`)
    await go(router, "/")
    await element("the empty home page", '[data-state="home"]')
    await snap("home", "empty")
  }

  const sample = await addTheSample(queryClient, args)
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    await branchesPages(router, args, sample)
    await detailPages(router, args, sample)
    await otherPages(router, args, sample)
    // Last, so that the numbers of the others stay as they were.
    log(`${scheme}: a branch's row under the pointer`)
    await go(router, "/repos/$repoId", { repoId: String(sample) })
    await element("the branch list", branchRow("feat/login"))
    // The list's first row, at the top: the ground meets the card's top corners.
    const firstRow = await element("the first row", "[data-branch-row]")
    await scrolledToTop(firstRow)
    await whileHovered(firstRow, () => snap("branches", "row-hover"))
    // Each pass ends where it always did: the next one arrives at the list from elsewhere.
    await go(router, "/archive")
    await element("the empty archive", '[data-state="empty"]')
  }
}

/** main's sample, its notes and gh, added behind the pages' backs; the sample's id. */
async function addTheSample(queryClient: QueryClient, args: ShotsArgs): Promise<number> {
  log("adding the sample")
  for (const path of [
    args.repo,
    args.doomed,
    args.long.repository,
    args.emptyRepository,
    args.brokenRepository,
  ])
    await within(`adding ${path}`, backend.repoAdd(path), WAIT_MS)
  const sample = await repositoryId(args.repo)
  for (const [branch, description] of NOTES)
    await backend.branchNoteSet(sample, branch, description)
  await backend.branchNoteSet(
    await repositoryId(args.long.repository),
    args.long.branch,
    "A note as long as the name, to see it wrap in the card and the drawer without pushing anything out of the window"
  )
  // Settings shows gh working: a fake one under the temporary folder (the real one is
  // refused offline).
  await within("choosing gh", backend.toolPathSet("gh", args.fakeGh), WAIT_MS)
  // Added behind the pages' backs: what they read is read again.
  await queryClient.invalidateQueries()
  handedOff.sampleAdded = true
  return sample
}

const branchRow = (branch: string) => `[data-branch-row="${attr(branch)}"]`

/** The open menu's actions know what they would do (none is "Checking…" any more). */
async function actionsAsked() {
  await waitFor(
    "the menu's actions to be asked",
    () => one('[role=menu][data-open] [data-action^="operation-"][data-available=""]') === null
  )
}

async function branchesPages(router: AnyRouter, args: ShotsArgs, sample: number) {
  log(`${scheme}: branch list`)
  await go(router, "/repos/$repoId", { repoId: String(sample) })
  await element("the branch list", branchRow("feat/login"))
  await snap("branches", "default")

  log(`${scheme}: a row's menu`)
  press(await element("the row's menu button", `${branchRow("feat/login")} [data-row-menu]`))
  await element("the row's menu", "[role=menu][data-open]")
  await actionsAsked()
  await snap("branches", "row-menu")
  await closePopups()

  log(`${scheme}: a right-click`)
  rightClick(await element("a row", branchRow("fix/conflict")))
  await element("the row's context menu", "[role=menu][data-open]")
  await actionsAsked()
  await snap("branches", "context-menu")
  await closePopups()

  log(`${scheme}: a path's tooltip, and copying it`)
  const label = await element(
    "the location's path label",
    `${branchRow("feat/login")} [data-path-label]`
  )
  hover(label)
  await element("the path tooltip", "[data-path-full]")
  await snap("branches", "path-tooltip")
  replaceClipboard(async () => {})
  try {
    label.click()
    await waitFor("the copy feedback", () => label.dataset["copied"] === "copied")
    await snap("branches", "path-copied")
  } finally {
    replaceClipboard(undefined)
  }
  leave(label)
  await waitFor(
    "the tooltip to close",
    () => one("[data-path-full]") === null && label.dataset["copied"] === "",
    5000
  )

  log(`${scheme}: a branch's hover card`)
  const link = await element("the branch link", '[data-branch-link="feat/login"]')
  hover(link)
  const card = await element("the hover card", '[data-branch-card="feat/login"]')
  await snap("branches", "hover-card")
  // A snapshot shows no backdrop blur: record whether the card asks for one.
  findings[`${scheme}PopoverBackdrop`] = {
    backdropFilter: getComputedStyle(card).backdropFilter,
    webkitBackdropFilter: getComputedStyle(card).getPropertyValue("-webkit-backdrop-filter"),
    background: getComputedStyle(card).backgroundColor,
  }
  leave(link)
  await closePopups()
  await waitFor("the hover card to close", () => one("[data-branch-card]") === null, 5000)

  log(`${scheme}: the details drawer`)
  press(await element("the row's menu button", `${branchRow("feat/login")} [data-row-menu]`))
  press(await element("the details item", '[role=menu][data-open] [data-action="branch-details"]'))
  await element("the drawer", '[data-drawer="branch"]')
  await snap("branches", "drawer")
  await closePopups()
  await waitFor("the drawer to close", () => one("[data-drawer]") === null, 5000)

  log(`${scheme}: checkouts on no branch of the list, at its foot`)
  // Scrolled to: the sample's 50 branches put the section below the window, and the (i)'s tooltip
  // with it, out of the picture. As the reader's own scroll (a wheel first): the page puts back
  // any other.
  const info = await element("the (i) of other checkouts", "[data-info-tip]")
  const listView = info.closest<HTMLElement>("[data-page-view]")
  info.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  info.scrollIntoView({ block: "center" })
  await element("a checkout on no branch", "[data-location-row]")
  await snap("branches", "other-checkouts")

  log(`${scheme}: an explanation behind (i)`)
  hover(info)
  await element("its tooltip", "[data-slot=tooltip-content]")
  await snap("branches", "info-tip")
  leave(info)
  await closePopups()
  // Back to the top, where the pictures after these were always taken.
  info.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  listView?.scrollTo({ top: 0 })
  await waitFor("the list back at its top", () => (listView?.scrollTop ?? 0) === 0)

  log(`${scheme}: long names`)
  await go(router, "/repos/$repoId", { repoId: String(sample) })
  const longRow = await element("the long branch's row", branchRow(args.long.branch))
  // As the reader's own scroll (a wheel first): the page puts back any other.
  longRow.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  longRow.scrollIntoView({ block: "center" })
  const longLink = await element(
    "the long branch's link",
    `[data-branch-link="${attr(args.long.branch)}"]`
  )
  hover(longLink)
  await element("the long branch's hover card", "[data-branch-card]")
  await snap("branches", "long-hover-card")
  leave(longLink)
  await closePopups()
  await go(router, "/repos/$repoId", { repoId: String(await repositoryId(args.long.repository)) })
  await element("the long repository's list", "[data-branch-row]")
  await snap("branches", "long-repository")

  log(`${scheme}: scrolled past a screen, the capsule`)
  await go(router, "/repos/$repoId", { repoId: String(sample) })
  await element("the branch list", branchRow("feat/login"))
  const list = await element("the list's view", "[data-page-view]")
  // As the reader's own scroll: a wheel first.
  list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  list.scrollTop = Math.round(list.clientHeight * 1.5)
  await element("the capsule", '[data-scroll-ends][data-on="true"]')
  await snap("branches", "scroll-capsule")
  list.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  list.scrollTop = 0

  log(`${scheme}: a repository with no commits`)
  await go(router, "/repos/$repoId", { repoId: String(await repositoryId(args.emptyRepository)) })
  await element("the empty list", '[data-state="empty"]')
  await snap("branches", "empty")

  log(`${scheme}: the sidebar's menu, and copying from it`)
  const sidebarMenu = await element(
    "the sidebar row's menu button",
    `aside [data-repository-path="${attr(args.repo)}"] [data-row-menu]`
  )
  press(sidebarMenu)
  await element("the sidebar row's menu", "[role=menu][data-open]")
  await snap("sidebar", "row-menu")
  replaceClipboard(async () => {})
  try {
    press(await element("Copy path", '[role=menu][data-open] [data-action="copy-repository-path"]'))
    await element("the status pill", "[data-status-pill]")
    await snap("sidebar", "copied-status")
  } finally {
    replaceClipboard(undefined)
  }
  await waitFor("the status pill to go", () => one("[data-status-pill]") === null, 5000)
}

/**
 * The changed-file lists as a flat list or a tree, from the switch in a list's heading (one
 * choice for both lists, kept in memory in a self-test).
 */
async function showFilesAs(view: "list" | "tree") {
  press(await element(`the ${view} switch`, `[data-file-list-view] [data-value="${view}"]`))
  await waitFor(
    `the files as a ${view}`,
    () => one("[data-file-list-view]")?.dataset["fileListView"] === view
  )
  await sleep(300)
}

/** A folder's box in the Uncommitted tree, and its state. */
const folderInput = (folder: string) =>
  one(`[data-staging-list] [data-folder-box="${attr(folder)}"] input`)
const folderBoxState = (folder: string) =>
  one(`[data-staging-list] [data-folder-box="${attr(folder)}"] [data-stage-box]`)?.dataset[
    "stageBox"
  ]
const stagedRow = (path: string) => one(`[data-stage-row="${attr(path)}"]`)?.dataset["staged"]
/** No tick on its way. */
const ticksSettled = () => shownStaging.current?.pending.get().size === 0

/**
 * src/login's box in the Uncommitted tree: its two untracked files staged in one press (src
 * staying partly ticked: src/app.ts is not staged, src/login.ts is), pictured, then unstaged
 * again, so the sample is as it was for the pictures after.
 */
async function folderTicked() {
  const files = ["src/login/form.tsx", "src/login/style.css"]
  await waitFor(
    "src/login's box",
    () => folderBoxState("src/login") === "unchecked" && folderInput("src/login") !== null
  )
  folderInput("src/login")?.click()
  await waitFor(
    "src/login's files to be staged",
    () =>
      ticksSettled() &&
      folderBoxState("src/login") === "checked" &&
      folderBoxState("src") === "mixed" &&
      files.every((path) => stagedRow(path) === "all")
  )
  await sleep(300)
  await snap("detail", "uncommitted-tree-folder-ticked")
  folderInput("src/login")?.click()
  await waitFor(
    "src/login's files to be unstaged again",
    () =>
      ticksSettled() &&
      folderBoxState("src/login") === "unchecked" &&
      files.every((path) => stagedRow(path) === "none")
  )
}

async function detailPages(router: AnyRouter, _args: ShotsArgs, sample: number) {
  log(`${scheme}: a branch's changes`)
  const previous = detailDiffView.get()
  await go(router, "/repos/$repoId/branch", { repoId: String(sample) }, { branch: "feat/login" })
  await waitFor(
    "the diff view",
    () => detailDiffView.get() !== null && detailDiffView.get() !== previous
  )
  await within(
    "the diff to load",
    detailDiffView.get()?.probe.loaded() ?? Promise.resolve(),
    30_000
  )
  await waitFor("the staging list", () => one("[data-stage-row]") !== null)
  await showFilesAs("list")
  await sleep(800)
  await snap("detail", "uncommitted")

  // The sample's tree: assets/ and src/ at the top, src/login/ inside src/ (beside src/login.ts,
  // which is not in it). No folder of it holds a lone folder, so no joined row (`a/b`) is
  // pictured.
  log(`${scheme}: the Uncommitted list as a tree, a folder ticked, then folded`)
  await showFilesAs("tree")
  await snap("detail", "uncommitted-tree")
  await folderTicked()
  const folder = '[data-staging-list] [data-folder-row="src/login"]'
  press(await element("the src/login folder", folder))
  await waitFor("src/login to fold", () => one(folder)?.getAttribute("aria-expanded") === "false")
  await sleep(300)
  await snap("detail", "uncommitted-tree-folded")
  press(await element("the src/login folder", folder))
  await waitFor("src/login to unfold", () => one(folder)?.getAttribute("aria-expanded") === "true")
  await showFilesAs("list")

  log(`${scheme}: the committed tab (the segmented control's thumb under its middle option)`)
  const before = detailDiffView.get()
  press(await element("the committed tab", '[data-tab="committed"]'))
  await waitFor(
    "the committed diff",
    () => detailDiffView.get() !== before && detailDiffView.get() !== null
  )
  await within(
    "the committed diff to load",
    detailDiffView.get()?.probe.loaded() ?? Promise.resolve(),
    30_000
  )
  await sleep(800)
  await snap("detail", "committed")
  log(`${scheme}: the committed files as a tree`)
  // The tree from here on, as the phase started (`runShotsCheck`).
  await showFilesAs("tree")
  await snap("detail", "committed-tree")

  log(`${scheme}: the Sessions tab, with no sessions (none scanned in this phase)`)
  press(await element("the Sessions tab", '[data-tab="sessions"]'))
  await element("its empty state", '[data-branch-sessions="feat/login"] [data-state="empty"]')
  await snap("detail", "sessions-empty")

  log(`${scheme}: the Info tab, with a note`)
  press(await element("the Info tab", '[data-tab="info"]'))
  await element("the note", '[data-branch-info="feat/login"] [data-note-description="feat/login"]')
  await snap("detail", "info")

  // The tab's panel held to a narrow window's width (no script can resize the window): the
  // details go under the note, by the columns' own wrapping.
  log(`${scheme}: the Info tab, narrow`)
  const infoPanel = one("[data-branch-info]")?.closest<HTMLElement>('[role="tabpanel"]') ?? null
  if (infoPanel === null) throw new Error("the Info tab has no panel")
  infoPanel.style.maxWidth = "620px"
  try {
    await snap("detail", "info-narrow")
  } finally {
    infoPanel.style.maxWidth = ""
  }

  log(`${scheme}: the page's menu`)
  const pageMenuButton = await element("the page's menu button", "[data-top-bar] [data-row-menu]")
  press(pageMenuButton)
  await element("the page's menu", "[role=menu][data-open]")
  await snap("detail", "menu")
  // A press drawn from the stylesheets' `:active` rules (press-check.tsx): the pill and dots
  // give, the menu stays where it was placed.
  log(`${scheme}: the page's menu with its button drawn pressed`)
  await animationsEnded()
  const unpressMenu = playPress(pageMenuButton, pressRules())
  window.dispatchEvent(new Event("resize"))
  try {
    await snap("detail", "menu-pressed")
  } finally {
    unpressMenu()
  }
  await closePopups()

  log(`${scheme}: the Info tab of a branch with no note`)
  await go(
    router,
    "/repos/$repoId/branch",
    { repoId: String(sample) },
    { branch: "agent/a", tab: "info" }
  )
  const empty = await element("the empty note", '[data-note-description="agent/a"]')
  if (!(empty instanceof HTMLTextAreaElement) || empty.value !== "")
    throw new Error("agent/a has a note in this sample")
  await snap("detail", "info-no-note")

  log(`${scheme}: the Info tab of a checkout on no branch`)
  const detached = (await backend.repoOverview(sample)).locations.find(
    (entry) => entry.location.detached
  )
  if (detached === undefined) throw new Error("the sample has no detached checkout")
  await go(
    router,
    "/repos/$repoId/branch",
    { repoId: String(sample) },
    { location: detached.location.path, tab: "info" }
  )
  await element("where it is and its commit", "[data-branch-info] [data-detached-at]")
  await snap("detail", "info-detached")

  log(`${scheme}: a branch that is not there any more`)
  await go(router, "/repos/$repoId/branch", { repoId: String(sample) }, { branch: "gone/away" })
  await element("the not-found state", '[data-state="not-found"]')
  await snap("detail", "not-found")

  log(`${scheme}: a branch with conflicts`)
  const conflictBefore = detailDiffView.get()
  await go(router, "/repos/$repoId/branch", { repoId: String(sample) }, { branch: "fix/conflict" })
  await waitFor(
    "the conflict's diff",
    () => detailDiffView.get() !== conflictBefore && detailDiffView.get() !== null
  )
  await within(
    "the conflict's diff to load",
    detailDiffView.get()?.probe.loaded() ?? Promise.resolve(),
    30_000
  )
  await element("the conflicts line", "[data-conflicts]")
  await sleep(800)
  await snap("detail", "conflict")
}

/** Sets the update state whole and waits for About to show it. */
async function showUpdate(state: UpdateState) {
  await backend.selftestUpdateSet({ state, repository: "someone/something" })
  await waitFor(
    `the About line to say ${state.state}`,
    () => one(`[data-about] [data-update-line="${state.state}"]`) !== null
  )
}

/**
 * Settings › About, the sidebar's pill and the update dialog, in states set whole (a self-test
 * asks no network; `update` checks the states as they follow each other). Ends with updates
 * off again, as a self-test starts.
 */
async function aboutStates() {
  log(`${scheme}: About`)
  const release = {
    version: "0.2.0",
    notes:
      "Changes since v0.1.0:\n\n- Restart to update from Settings or the sidebar\n- Stage a folder from the file tree\n- Fix the file name at the top of the diff",
    date: "2026-12-01T10:00:00.000Z",
  }
  // Set before scrolling: a build that updates itself has one row more than a self-test.
  await showUpdate({ state: "upToDate", checkedAt: new Date(2026, 11, 8, 14, 5).getTime() })
  const about = await element("the About section", "[data-about]")
  // A wheel first, as a person scrolls: the page keeps its place otherwise (src/features/scroll).
  about.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  about.scrollIntoView({ block: "end" })
  await snap("settings", "about-up-to-date")
  await showUpdate({ state: "ready", release })
  await element("the sidebar's pill", '[data-update-pill="ready"]')
  await snap("settings", "about-ready")
  press(await element("the sidebar's pill", '[data-update-pill="ready"]'))
  await element("the update dialog", '[data-dialog="update"]')
  await snap("update", "dialog")
  await closePopups()
  await showUpdate({ state: "disabled", reason: "localBuild" })
  await snap("settings", "about-local-build")
  await showUpdate({ state: "disabled", reason: "offline" })
}

async function otherPages(router: AnyRouter, args: ShotsArgs, _sample: number) {
  log(`${scheme}: a diff git cannot read`)
  await go(router, "/diff", undefined, { repo: args.notARepository })
  await element("the failure", '[data-diff-state="failed"] [data-error-notice]')
  await snap("diff", "error")
  press(
    await element("its details toggle", '[data-diff-state="failed"] [data-error-details-toggle]')
  )
  await sleep(300)
  await snap("diff", "error-details")

  log(`${scheme}: Settings`)
  await go(router, "/settings")
  await element("git's row", '[data-tool="git"] [data-tool-state="ok"]')
  await snap("settings", "default")
  press(await element("PATH's fold", "[data-path-details] [data-fold-toggle]"))
  await sleep(400)
  await snap("settings", "path-folders")
  press(await element("PATH's fold", "[data-path-details] [data-fold-toggle]"))
  press(await element("git's fold", '[data-tool-choose="git"] [data-fold-toggle]'))
  const input = await element("git's path field", '[data-tool-input="git"]')
  if (!(input instanceof HTMLInputElement)) throw new Error("git's path field is not an input")
  input.focus()
  document.execCommand("insertText", false, "/nonexistent/tools/git")
  await sleep(100)
  input.form?.requestSubmit()
  await element("the refusal", '[data-tool-error="git"]')
  await snap("settings", "choose-git-refused")

  log(`${scheme}: Appearance`)
  const appearance = await element("the Appearance group", "[data-appearance]")
  appearance.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
  appearance.scrollIntoView({ block: "end" })
  await snap("settings", "appearance")
  // Chosen here in memory only (self-tests never keep a preference).
  setPreference("motion", "reduce")
  await snap("settings", "appearance-motion-reduced")
  setPreference("motion", "system")
  // The provider takes the attribute away a render later; then pictures go on with motion
  // off whatever the preference says.
  await pollUntil(() => document.documentElement.dataset["motion"] === undefined, 2000)
  document.documentElement.dataset["motion"] = "reduce"

  await aboutStates()

  log(`${scheme}: an empty archive`)
  await go(router, "/archive")
  await element("the empty archive", '[data-state="empty"]')
  await snap("archive", "empty")
  // Every picture of this scheme was taken with motion off.
  findings[`${scheme}MotionOffToTheEnd`] = document.documentElement.dataset["motion"] === "reduce"
}

/** states: the long repository and the doomed one archived, a second apart (the archive's order). */
async function archiveTwo(queryClient: QueryClient, long: number, doomed: number) {
  log("archiving two repositories")
  await backend.repoArchive(long)
  await sleep(1100)
  await backend.repoArchive(doomed)
  await queryClient.invalidateQueries()
  handedOff.archived = true
}

/** The end of states: a git chosen that the runner deletes before git-missing. */
async function chooseDoomedGit(args: ShotsArgs) {
  log("choosing a git that will be gone at the next launch")
  await backend.toolPathSet("git", args.wrapper)
  handedOff.gitChosen = true
}

/** What the launches after this phase build on, when its walk stopped before doing it. */
async function handOff(queryClient: QueryClient, args: ShotsArgs) {
  if (args.phase === "main" && !handedOff.sampleAdded) await addTheSample(queryClient, args)
  if (args.phase !== "states") return
  if (!handedOff.archived)
    await archiveTwo(
      queryClient,
      await repositoryId(args.long.repository),
      await repositoryId(args.doomed)
    )
  if (!handedOff.gitChosen) await chooseDoomedGit(args)
}

async function statesPhase(router: AnyRouter, queryClient: QueryClient, args: ShotsArgs) {
  // Their ids, read while both are in the list: archived ones leave it.
  const doomed = await repositoryId(args.doomed)
  const broken = await repositoryId(args.brokenRepository)
  const long = await repositoryId(args.long.repository)
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    log(`${scheme}: a missing repository`)
    await go(router, "/repos/$repoId", { repoId: String(doomed) })
    await element("the missing page", '[data-state="missing"]')
    await snap("branches", "missing")

    log(`${scheme}: a repository git cannot read`)
    await go(router, "/repos/$repoId", { repoId: String(broken) })
    await element("the error page", '[data-state="error"] [data-error-notice]')
    await snap("branches", "error")
    press(await element("its details toggle", '[data-state="error"] [data-error-details-toggle]'))
    await sleep(300)
    await snap("branches", "error-details")

    if (!handedOff.archived) await archiveTwo(queryClient, long, doomed)
    log(`${scheme}: the archive`)
    await go(router, "/archive")
    await element("the archive", "[data-archived-row]")
    await snap("archive", "default")
    press(
      await element(
        "a row's menu button",
        `[data-archived-row="${attr(args.doomed)}"] [data-row-menu]`
      )
    )
    await element("the row's menu", "[role=menu][data-open]")
    await snap("archive", "row-menu")
    press(
      await element(
        "Delete permanently",
        '[role=menu][data-open] [data-action="delete-repository"]'
      )
    )
    await element("the confirmation", '[data-dialog="delete-repository"]')
    await snap("archive", "delete-dialog")
    await closePopups()
    await waitFor(
      "the confirmation to close",
      () => one('[data-dialog="delete-repository"]') === null,
      5000
    )
  }
  await chooseDoomedGit(args)
}

async function gitMissingPhase(router: AnyRouter, args: ShotsArgs) {
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    log(`${scheme}: git is missing`)
    await go(router, "/repos/$repoId", { repoId: String(await repositoryId(args.repo)) })
    await element("the git-missing page", '[data-state="git-missing"]')
    await snap("git-missing", "default")
    await go(router, "/settings")
    await element("git's problem", '[data-tool="git"] [data-tool-state="problem"]')
    await snap("settings", "git-problem")
    log(`${scheme}: the watcher's problems`)
    const problems = await element("the watcher's problems", "[data-watch-problems]")
    press(await element("their toggle", "[data-watch-problems] [data-fold-toggle]"))
    await waitFor("the problems to open", () => problems.getBoundingClientRect().height > 40)
    // Their paths are shown short like every path: none of the missing folders whole.
    findings[`${scheme}WatchProblemsShowWholePaths`] = [
      args.repo,
      args.doomed,
      args.emptyRepository,
      args.brokenRepository,
    ].filter((path) => document.body.innerText.includes(path))
    // Each path short by its kind: the repository by its name, the program by its folders.
    findings[`${scheme}WatchProblemPaths`] = [
      ...problems.querySelectorAll<HTMLElement>("[data-path-label]"),
    ].map((label) => label.textContent)
    await snap("settings", "watch-problems")
  }
}

const drawerRow = (session: string) =>
  `[data-drawer="sessions"] [data-session-row="${attr(session)}"]`
/** The sample's session ids (bench/make-sessions-sample.mjs). */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

/** Opens a session row's "…" menu (in the drawer or on the page). */
async function sessionMenu(label: string, selector: string) {
  const row = await element(label, selector)
  press(row.querySelector<HTMLElement>("[data-row-menu]") ?? row)
  await element(`${label}'s menu`, "[role=menu][data-open]")
  return row
}

/** Closes the menu open now, and only it. */
async function closeMenu() {
  const menu = one("[role=menu][data-open]")
  if (menu === null) return
  key("Escape", menu)
  await waitFor("the menu to close", () => one("[role=menu][data-open]") === null, 5000)
}

/** The session pages on bench/make-sessions-sample.mjs's sample (its doomed worktree removed). */
/** A machine of the list connected (`there`), or down (`null`), by its name. */
async function machineNamed(name: string, state: "connected" | "down"): Promise<There | null> {
  const found: { there?: There | null } = {}
  const reached = await pollUntil(async () => {
    const status = (await backend.machineList()).machines.find((each) => each.entry.name === name)
    if (status?.state.state !== state) return false
    found.there = thereOf(status)
    return true
  }, 30_000)
  if (!reached) throw new Error(`timed out after 30 s waiting for ${name} to be ${state}`)
  return found.there ?? null
}

/** Chooses `option` (`here` or a machine's name) in the sidebar's switcher. */
async function chooseMachine(option: string) {
  press(await element("the switcher", "[data-machine-switcher] [data-machine-select]"))
  press(
    await element(
      `${option} in the switcher`,
      `${OPEN_LIST} [data-machine-option="${attr(option)}"]`
    )
  )
  // The select's list stays in the page while closed: closed is its open mark gone.
  await waitFor("the switcher to close", () => one(OPEN_LIST) === null)
  await element(`${option} chosen`, `[data-machine-select="${attr(option)}"]`)
}

/** The select's list while it is open (Base UI keeps it in the page while closed). */
const OPEN_LIST = '[data-slot="select-content"][data-open]'

/**
 * Other machines: the sidebar's switcher, alpha's pages, gamma's card, alpha's drawer, and
 * Settings › Machines. Set up behind the pages' backs: the three machines (no system dialog in
 * a self-test), the sample's repository on this Mac and on alpha, alpha's sessions scanned.
 */
async function machinesPhase(router: AnyRouter, queryClient: QueryClient, args: ShotsArgs) {
  const sample = args.machines
  if (sample === undefined) throw new Error("machines: no sample")
  log("adding the machines and the repository")
  for (const target of ["alpha", "beta", "gamma"])
    await within(`adding ${target}`, backend.machineAdd(target, null, null), WAIT_MS)
  const alpha = await machineNamed("alpha", "connected")
  await machineNamed("beta", "connected")
  await machineNamed("gamma", "down")
  if (alpha === null) throw new Error("alpha is not connected")
  await within("adding the repository here", backend.repoAdd(sample.repo), WAIT_MS)
  const added = await within(
    "adding the repository on alpha",
    dispatch.addRepository(alpha, sample.repo),
    WAIT_MS
  )
  await within("a scan on alpha", dispatch.scanSessions(alpha), 30_000)
  await queryClient.invalidateQueries()
  const machineId = alpha.machine
  const repoId = String(added.repository.id)
  const branchPage = async (tab: string) => {
    await go(
      router,
      "/machines/$machineId/repos/$repoId/branch",
      { machineId, repoId },
      {
        branch: sample.branch,
        tab,
      }
    )
  }

  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    log(`${scheme}: the sidebar's switcher`)
    await go(router, "/")
    await element("the switcher", "[data-machine-switcher]")
    await snap("machines", "sidebar")
    press(await element("the switcher", "[data-machine-switcher] [data-machine-select]"))
    await element("its list", `${OPEN_LIST} [data-machine-option="gamma"]`)
    await snap("machines", "switcher-open")
    await closePopups()

    log(`${scheme}: alpha's page and menu`)
    await chooseMachine("alpha")
    await element("alpha's page", '[data-state="machine-home"]')
    await snap("machines", "home")
    press(await element("the switcher's menu", "[data-machine-switcher] [data-row-menu]"))
    await element("its menu", '[role=menu][data-open] [data-action="machine-details"]')
    await snap("machines", "machine-menu")
    await closePopups()
    press(await element("the add button", '[data-action="add-repository"]'))
    // Alpha's folders, from the folder its repository is in: a plain one and the repository.
    await element("the folder read", `${ADD_DIALOG} [data-folder-browser][data-reading="false"]`)
    await element("the repository's row", `${ADD_DIALOG} [data-folder-row="shared"]`)
    await snap("machines", "add-repository")
    await closePopups()
    await waitFor("the dialog to close", () => one(ADD_DIALOG) === null)

    log(`${scheme}: alpha's repository`)
    await go(router, "/machines/$machineId/repos/$repoId", { machineId, repoId })
    await element("alpha's branch list", `[data-branch-row="${attr(sample.branch)}"]`)
    await snap("machines", "branches")
    await branchPage("uncommitted")
    await element("the read-only line", "[data-read-only]")
    await snap("machines", "uncommitted")
    await branchPage("sessions")
    const row = await element("the session", `[data-session-row="${attr(sample.session)}"]`)
    press(row.querySelector<HTMLElement>("[data-row-menu]") ?? row)
    await element("its menu", "[role=menu][data-open]")
    await snap("machines", "sessions-menu")
    await closePopups()

    log(`${scheme}: gamma, never reached`)
    await chooseMachine("gamma")
    await element("gamma's card", '[data-state="machine-not-reached"]')
    await snap("machines", "not-reached")

    log(`${scheme}: alpha's details`)
    await chooseMachine("alpha")
    press(await element("the switcher's menu", "[data-machine-switcher] [data-row-menu]"))
    press(await element("Details…", '[role=menu][data-open] [data-action="machine-details"]'))
    await element("the drawer's tools", '[data-drawer="machine"] [data-machine-tool="git"]')
    await snap("machines", "details")
    await closePopups()
    await waitFor("the drawer to close", () => one("[data-drawer]") === null)

    log(`${scheme}: Settings › Machines`)
    await go(router, "/settings")
    const section = await element("the machines section", "[data-machine-settings]")
    // As the reader's own scroll (a wheel first): the page puts back any other.
    section.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
    section.scrollIntoView({ block: "start" })
    await snap("machines", "settings")
    press(await element("the add fold", "[data-machine-add] [data-fold-toggle]"))
    const target = await element(
      "the target",
      '[data-machine-add] [data-machine-field="target"] input'
    )
    if (!(target instanceof HTMLInputElement)) throw new Error("the target is not a field")
    typeIntoField(target, "-x")
    press(await element("Add", '[data-machine-add] [data-action="machine-add"]'))
    await element("the target's problem", '[data-machine-field-problem="target"]')
    await snap("machines", "settings-form-error")
    typeIntoField(target, "")
    const gamma = await element("gamma's row", '[data-machine-row="gamma"]')
    press(gamma.querySelector<HTMLElement>("[data-row-menu]") ?? gamma)
    press(await element("Remove…", '[role=menu][data-open] [data-action="machine-remove"]'))
    await element("the confirmation", '[data-dialog="remove-machine"]')
    await snap("machines", "settings-remove")
    await closePopups()
    await waitFor("the confirmation to close", () => one('[data-dialog="remove-machine"]') === null)

    log(`${scheme}: adding on alpha while its folder is read`)
    // Alpha is still the machine chosen in the sidebar.
    const held = holdMachineAsks("folders")
    try {
      press(await element("the add button", '[data-action="add-repository"]'))
      await element("the placeholders", `${ADD_DIALOG} [data-folder-placeholder]`)
      await snap("machines", "add-repository-reading")
    } finally {
      held.release()
    }
    await element("the folder read", `${ADD_DIALOG} [data-folder-browser][data-reading="false"]`)
    await closePopups()
    await waitFor("the dialog to close", () => one(ADD_DIALOG) === null)
  }
}

const ADD_DIALOG = '[data-dialog="add-on-machine"]'

/** Types into a one-line field so that React hears it. */
function typeIntoField(input: HTMLInputElement, value: string) {
  input.focus()
  input.select()
  document.execCommand("insertText", false, value)
  if (input.value !== value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
}

async function sessionsPhase(router: AnyRouter, queryClient: QueryClient, args: ShotsArgs) {
  const sample = args.sessions
  if (sample === undefined) throw new Error("no sessions sample")
  const ids = (await backend.sessionRootsSet(sample.roots)).roots.map((root) => root.path)
  // Never scan anything but the sample's folders: the defaults are a person's.
  const inUse = async () => {
    const roots = await backend.sessionRoots()
    return (
      roots.custom &&
      roots.roots.every(
        (root) => root.path.startsWith(`${sample.root}/`) || root.path.startsWith(`${sample.home}/`)
      )
    )
  }
  if (ids.length === 0 || !(await inUse())) throw new Error("the sample's folders are not in use")
  for (const path of [sample.repos.app, sample.repos.lib])
    await within(`adding ${path}`, backend.repoAdd(path), WAIT_MS)
  await backend.sessionScan()
  const scanned = await pollUntil(async () => {
    const status = await backend.sessionScanStatus()
    return status.completed > 0 && !status.running && !status.pending
  }, 60_000)
  if (!scanned) throw new Error("timed out after 60 s waiting for the scan")
  await queryClient.invalidateQueries()
  const app = String(await repositoryId(sample.repos.app))

  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    log(`${scheme}: sessions on the branch list`)
    await go(router, "/repos/$repoId", { repoId: app })
    const count = await element("a count", `${branchRow("feat/login")} [data-session-count]`)
    await snap("sessions", "branch-list")
    hover(count)
    await element("the count's tooltip", "[data-session-count-tip]")
    await snap("sessions", "count-tooltip")
    leave(count)
    await closePopups()
    press(await element("the row's menu button", `${branchRow("feat/login")} [data-row-menu]`))
    await element("the row's menu", '[role=menu][data-open] [data-action="branch-sessions"]')
    await snap("sessions", "branch-row-menu")
    await closePopups()
    const link = await element("the branch link", '[data-branch-link="feat/login"]')
    hover(link)
    await element("the hover card's sessions", "[data-branch-card] [data-sessions-fact]")
    await snap("sessions", "hover-card")
    leave(link)
    await closePopups()
    await waitFor("the hover card to close", () => one("[data-branch-card]") === null, 5000)

    log(`${scheme}: a branch's sessions in the drawer`)
    press(count)
    const title = await element("a title", `${drawerRow(id(1))} [data-session-title]`)
    await snap("sessions", "drawer")
    hover(title)
    await element("the resume command", "[data-resume-hint]")
    await snap("sessions", "resume-tooltip")
    leave(title)
    await sleep(400)
    await sessionMenu("S9", drawerRow(id(9)))
    await snap("sessions", "row-menu")
    await closeMenu()
    rightClick(await element("S1", drawerRow(id(1))))
    await element("the right-click menu", "[role=menu][data-open]")
    await snap("sessions", "context-menu")
    await closeMenu()
    await sessionMenu("S9", drawerRow(id(9)))
    press(await element("Move", '[role=menu][data-open] [data-action="session-move"]'))
    const filter = await element("the move filter", "[data-move-filter]")
    filter.focus()
    document.execCommand("insertText", false, "feat/")
    await sleep(200)
    await snap("sessions", "move-dialog")
    press(await element("feat/old", '[data-move-to="feat/old"]'))
    await waitFor("the dialog to close", () => one('[data-dialog="move-session"]') === null)
    await waitFor("S9 to leave the drawer", () => one(drawerRow(id(9))) === null)
    await closePopups()
    press(await element("feat/old's count", `${branchRow("feat/old")} [data-session-count]`))
    await element("S9 moved", `${drawerRow(id(9))} [data-session-flag="moved"]`)
    await snap("sessions", "drawer-moved")
    await sessionMenu("S9", drawerRow(id(9)))
    press(await element("Put back", '[role=menu][data-open] [data-action="session-put-back"]'))
    await waitFor("S9 put back", () => one(drawerRow(id(9))) === null)
    await closePopups()
    press(
      await element("feat/doomed-wt's count", `${branchRow("feat/doomed-wt")} [data-session-count]`)
    )
    await element("S8's folder gone", `${drawerRow(id(8))} [data-badge="folder-missing"]`)
    await sessionMenu("S8", drawerRow(id(8)))
    await snap("sessions", "folder-gone-menu")
    await closePopups()

    // D2 is the sample's one session of `~/.claude` (the home folder is synthetic: every
    // transcript is in another configuration folder), so the one with "Open session" (Claude
    // Desktop).
    log(`${scheme}: opening a session`)
    // The pill of putting S9 back would still be in the picture.
    await waitFor("the status pill to go", () => one("[data-status-pill]") === null, 5000)
    press(await element("feat/inside's count", `${branchRow("feat/inside")} [data-session-count]`))
    // Its name opens it too, and its tooltip says so.
    const d2Name = await element("D2's name", `${drawerRow(id(20))} [data-session-title]`)
    hover(d2Name)
    await element("what a click does", "[data-resume-hint] [data-hint-shown]")
    await snap("sessions", "open-tooltip")
    leave(d2Name)
    await sleep(400)
    await sessionMenu("D2", drawerRow(id(20)))
    await snap("sessions", "open-menu")
    // `open` failing as it does without Desktop: the core's words for its error -10814.
    replaceSessionOpener(() => Promise.reject("no app opens claude:// links (not installed?)"))
    try {
      press(await element("Open session", '[role=menu][data-open] [data-action="open-session"]'))
      await element("the failure", '[data-status-pill="failed"]')
      await snap("sessions", "open-failed")
    } finally {
      replaceSessionOpener(undefined)
    }
    await waitFor("the status pill to go", () => one("[data-status-pill]") === null, 5000)
    await closePopups()

    // A terminal session (S9; S1 has a Desktop record): its tooltip, handed to the chosen
    // terminal and named in the pill; refused when the chosen one is not installed (Ghostty,
    // in the self-test's fixed list). The backend writes and opens nothing in a self-test.
    log(`${scheme}: resuming a session in a terminal`)
    press(await element("feat/login's count", `${branchRow("feat/login")} [data-session-count]`))
    const s9Name = await element("S9's name", `${drawerRow(id(9))} [data-session-title]`)
    hover(s9Name)
    await element("what a click does", "[data-resume-hint] [data-hint-shown]")
    await snap("sessions", "terminal-tooltip")
    leave(s9Name)
    await sleep(400)
    s9Name.click()
    await element("the pill", '[data-status-pill="ok"]')
    await snap("sessions", "terminal-handed")
    await waitFor("the status pill to go", () => one("[data-status-pill]") === null, 5000)
    await backend.terminalSet("ghostty")
    try {
      await sessionMenu("S9", drawerRow(id(9)))
      await snap("sessions", "terminal-menu")
      press(await element("Open session", '[role=menu][data-open] [data-action="open-session"]'))
      await element("the refusal", '[data-status-pill="failed"]')
      await snap("sessions", "terminal-refused")
    } finally {
      await backend.terminalSet("terminal")
    }
    await waitFor("the status pill to go", () => one("[data-status-pill]") === null, 5000)
    await closePopups()

    log(`${scheme}: a Codex session of ~/.codex`)
    const lib = String(await repositoryId(sample.repos.lib))
    await go(router, "/repos/$repoId", { repoId: lib })
    // app has a main too: wait for lib's own list (no feat/login) first.
    await waitFor("lib's branch list", () => one(branchRow("feat/login")) === null, 5000)
    press(await element("lib's main count", `${branchRow("main")} [data-session-count]`))
    const cxName = await element("CX's name", `${drawerRow(sample.cx)} [data-session-title]`)
    hover(cxName)
    await element("what a click does", "[data-resume-hint] [data-hint-shown]")
    await snap("sessions", "open-tooltip-codex")
    leave(cxName)
    await sleep(400)
    await sessionMenu("CX", drawerRow(sample.cx))
    await snap("sessions", "open-menu-codex")
    await closePopups()

    log(`${scheme}: a branch's page, its Sessions tab`)
    await go(
      router,
      "/repos/$repoId/branch",
      { repoId: app },
      { branch: "feat/login", tab: "sessions" }
    )
    await element(
      "the tab's sessions",
      '[data-state="ready"] [data-branch-sessions="feat/login"] [data-session-row]'
    )
    await element("the tab's count", '[data-tab="sessions"] .tabular-nums')
    await sleep(600)
    await snap("sessions", "branch-page")

    log(`${scheme}: every session of the repository`)
    for (const view of ["branches", "none", "gone", "locations"]) {
      await go(router, "/repos/$repoId/sessions", { repoId: app }, { view })
      await element(
        `the ${view} view`,
        `[data-page="sessions"][data-view="${view}"][data-state="ready"] [data-session-row]`
      )
      await snap("sessions-page", view)
    }

    log(`${scheme}: Settings' sessions`)
    await go(router, "/settings")
    const group = await element(
      "the session settings",
      "[data-session-settings] [data-session-root]"
    )
    group.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
    group.scrollIntoView({ block: "center" })
    await element("the terminal", '[data-terminal-setting="terminal"]')
    await snap("settings", "sessions")
    // The terminal's row is the card's last: in view for its pictures.
    const terminalRow = await element("the terminal's row", "[data-terminal-setting]")
    terminalRow.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
    terminalRow.scrollIntoView({ block: "center" })
    await sleep(200)
    press(await element("the terminal select", "[data-terminal-select]"))
    await element("the terminals", "[role=option][data-terminal-option]")
    await sleep(200)
    await snap("settings", "sessions-terminal-select")
    await closePopups()
    // Chosen before it was removed (Ghostty is not in the self-test's fixed list).
    await backend.terminalSet("ghostty")
    await queryClient.invalidateQueries({ queryKey: queryKeys.terminals })
    await element("Ghostty missing", "[data-terminal-missing]")
    await snap("settings", "sessions-terminal-missing")
    await backend.terminalSet("terminal")
    await queryClient.invalidateQueries({ queryKey: queryKeys.terminals })
    await element("Terminal again", '[data-terminal-setting="terminal"]')
    press(await element("the scan's fold", "[data-scan-fold] [data-fold-toggle]"))
    await element("what the scan read", "[data-scan-source]")
    await sleep(400)
    await snap("settings", "sessions-scan-read")
    press(await element("Add a folder", "[data-root-add] [data-fold-toggle]"))
    await sleep(400)
    await snap("settings", "sessions-add-folder")
    press(await element("a folder's menu", "[data-session-root] [data-row-menu]"))
    await element("its menu", '[role=menu][data-open] [data-action="root-remove"]')
    await snap("settings", "sessions-folder-menu")
    await closePopups()
    // The defaults (a synthetic home folder here), pictured, and at once the sample's again:
    // nothing scans in between.
    press(await element("Use the defaults", '[data-action="roots-defaults"]'))
    await element("the defaults", '[data-session-roots="defaults"]')
    await snap("settings", "sessions-defaults")
    await backend.sessionRootsSet(sample.roots)
    await queryClient.invalidateQueries({ queryKey: queryKeys.sessionRoots(HERE) })
    if (!(await inUse())) throw new Error("the sample's folders are not in use again")

    // Last, so that the numbers of the others stay as they were. S9 opens (in a terminal): its
    // row lights. In the drawer no card is around it: the ground fills the band between its lines.
    // On the page, by checkout, a row in a card.
    log(`${scheme}: a session's row under the pointer, in the drawer and on the page`)
    await go(router, "/repos/$repoId", { repoId: app })
    press(await element("feat/login's count", `${branchRow("feat/login")} [data-session-count]`))
    const inTheDrawer = await element("S9 in the drawer", drawerRow(id(9)))
    // The drawer slides in: the row is pictured where it comes to rest.
    await animationsEnded()
    await whileHovered(inTheDrawer, () => snap("sessions", "drawer-row-hover"))
    await closePopups()
    await waitFor("the drawer to close", () => one("[data-drawer]") === null, 5000)
    await go(router, "/repos/$repoId/sessions", { repoId: app }, { view: "locations" })
    await element(
      "the locations view",
      '[data-page="sessions"][data-view="locations"][data-state="ready"] [data-session-row]'
    )
    // The first row there whose name opens it (a long list draws only the rows near the window).
    const onThePage = await element(
      "a row that opens, on the page",
      '[data-page="sessions"] [data-session-row]:has([data-row-primary])'
    )
    // In view, by the reader's own scroll (a wheel first) if it is not: the page puts back any
    // other.
    onThePage.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
    onThePage.scrollIntoView({ block: "nearest" })
    await whileHovered(onThePage, () => snap("sessions-page", "row-hover"))
  }
}

const dialogOf = (selector: string) => `[data-dialog="operation"] ${selector}`

/** Opens `branch`'s menu, waits for its actions, and picks `action`. */
async function pickFromMenu(branch: string, action: string) {
  await closePopups()
  press(await element(`${branch}'s menu button`, `${branchRow(branch)} [data-row-menu]`))
  await element(`${branch}'s menu`, "[role=menu][data-open]")
  await actionsAsked()
  press(await element(action, `[role=menu][data-open] [data-action="${action}"]`))
}

/** Waits for the dialog's preview; unfolds the commands when asked. */
async function dialogReady(what: string, unfold = false) {
  await waitFor(
    `the ${what} dialog`,
    () => one('[data-dialog="operation"][data-reading="false"]') !== null
  )
  if (unfold) {
    press(await element("the commands' fold", dialogOf('[data-fold-toggle="commands"]')))
    await sleep(400)
  }
}

async function closeDialog() {
  const close =
    one(dialogOf('[data-action="operation-close"]')) ??
    one(dialogOf('[data-action="operation-cancel"]'))
  close?.click()
  await waitFor("the dialog to close", () => one('[data-dialog="operation"]') === null)
}

async function operationsPhase(router: AnyRouter, queryClient: QueryClient, args: ShotsArgs) {
  const sample = args.operations
  if (sample === undefined) throw new Error("no operations sample")
  await within("choosing gh", backend.toolPathSet("gh", sample.gh), WAIT_MS)
  const app = (await within("adding app", backend.repoAdd(sample.app), WAIT_MS)).repository.id
  const hub = (await within("adding hub", backend.repoAdd(sample.hub), WAIT_MS)).repository.id
  await queryClient.invalidateQueries()
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    log(`${scheme}: app's branches`)
    await go(router, "/repos/$repoId", { repoId: String(app) })
    await element("the branch list", branchRow("feat/conflict"))
    await snap("operations", "app-branches")
    hover(await element("Fetch", '[data-action="fetch"]'))
    await element("Fetch's tooltip", "[data-fetch-tooltip]")
    await snap("operations", "fetch-tooltip")
    leave(await element("Fetch", '[data-action="fetch"]'))
    await closePopups()

    log(`${scheme}: what a branch's actions would do`)
    // Held back, so the picture is of "Checking…" for sure (on the sample the answers come
    // back within milliseconds), and the next one of the same menu answered.
    const asking = holdPreviews()
    try {
      press(await element("the menu button", `${branchRow("feat/conflict")} [data-row-menu]`))
      await element("the menu", "[role=menu][data-open]")
      await snap("operations", "menu-checking")
    } finally {
      asking.release()
    }
    await actionsAsked()
    await snap("operations", "menu-unavailable")
    press(await element("Merge", '[role=menu][data-open] [data-action="operation-merge"]'))
    await dialogReady("conflicting merge")
    await snap("operations", "merge-conflicts")
    await closeDialog()

    await pickFromMenu("feat/clean", "operation-merge")
    await dialogReady("merge", true)
    await snap("operations", "merge-confirm")
    await closeDialog()

    await pickFromMenu("feat/new", "operation-push")
    await dialogReady("first push", true)
    await snap("operations", "first-push")
    await closeDialog()

    await pickFromMenu("main", "operation-pull")
    await dialogReady("pull")
    await snap("operations", "pull-in-folder")
    await closeDialog()

    log(`${scheme}: pulls with uncommitted changes in their way`)
    // Only looked at, never run: the second scheme needs them as they are.
    await closePopups()
    press(await element("feat/keep's menu button", `${branchRow("feat/keep")} [data-row-menu]`))
    await element("feat/keep's menu", "[role=menu][data-open]")
    await actionsAsked()
    await snap("operations", "menu-keep-changes")
    press(await element("Pull", '[role=menu][data-open] [data-action="operation-pull"]'))
    await dialogReady("pull keeping changes", true)
    await element("the offer", dialogOf('[data-keep-changes="available"]'))
    await snap("operations", "pull-keep-changes")
    await closeDialog()
    await pickFromMenu("feat/keep-clash", "operation-pull")
    await dialogReady("pull with changes that would conflict")
    await element("the offer", dialogOf('[data-keep-changes="unavailable"]'))
    await snap("operations", "pull-keep-changes-conflict")
    await closeDialog()

    log(`${scheme}: a run, cancelled`)
    await pickFromMenu("feat/slow", "operation-push")
    await dialogReady("slow push")
    press(await element("Push", dialogOf('[data-action="operation-confirm"]')))
    await element("Cancel", dialogOf('[data-action="operation-stop"]'))
    await element("the output's last line", dialogOf("[data-fold-summary]"))
    await snap("operations", "running")
    press(await element("the output's fold", dialogOf('[data-fold-toggle="output"]')))
    await sleep(400)
    await snap("operations", "running-output")
    press(await element("Cancel", dialogOf('[data-action="operation-stop"]')))
    await element("the cancelled run", dialogOf('[data-outcome="cancelled"]'))
    await snap("operations", "cancelled")
    await closeDialog()

    log(`${scheme}: a push that cannot sign in`)
    await pickFromMenu("feat/creds", "operation-push")
    await dialogReady("push")
    press(await element("Push", dialogOf('[data-action="operation-confirm"]')))
    await element("the failure", dialogOf('[data-outcome="failed"]'))
    await snap("operations", "sign-in-failed")
    await closeDialog()

    log(`${scheme}: hub's branches and pull requests`)
    await go(router, "/repos/$repoId", { repoId: String(hub) })
    await element("the branch list", branchRow("feat/open-pr"))
    if (
      !(await pollUntil(
        () => one(`${branchRow("feat/open-pr")} [data-pull-request]`) !== null,
        WAIT_MS
      ))
    ) {
      const read = queryClient.getQueryData<RepositoryPullRequests>(
        queryKeys.pullRequests(localRepo(hub))
      )
      const overview = queryClient.getQueryData<RepositoryOverview>(
        queryKeys.overview(localRepo(hub))
      )
      throw new Error(
        `no pull request marks: read ${JSON.stringify(read === undefined ? null : { github: read.github, pulls: read.pulls.length, problem: read.problem })}, overview ${JSON.stringify(overview?.branches.map((branch) => [branch.name, branch.pullRequest?.number ?? null]))}`
      )
    }
    await snap("operations", "hub-branches")
    hover(await element("a mark", `${branchRow("feat/pr-merged")} [data-pull-request]`))
    await element("its tooltip", "[data-slot=tooltip-content]")
    await snap("operations", "pull-request-tooltip")
    leave(await element("a mark", `${branchRow("feat/pr-merged")} [data-pull-request]`))
    await closePopups()
    press(await element("the menu button", `${branchRow("feat/open-pr")} [data-row-menu]`))
    await element("the menu", "[role=menu][data-open]")
    await actionsAsked()
    await snap("operations", "menu-open-pull-request")
    await closePopups()
    await pickFromMenu("feat/ready", "operation-openPullRequest")
    await dialogReady("pull request", true)
    await snap("operations", "pull-request-form")
    await closeDialog()

    log(`${scheme}: a fetch that fails`)
    press(await element("Fetch", '[data-action="fetch"]'))
    await element("the failed fetch", dialogOf('[data-outcome="failed"]'))
    await snap("operations", "fetch-failed")
    await closeDialog()

    log(`${scheme}: the branch page`)
    await go(router, "/repos/$repoId/branch", { repoId: String(hub) }, { branch: "feat/open-pr" })
    await element("the branch page's mark", "[data-top-bar] [data-pull-request]")
    await snap("operations", "branch-page")
    press(await element("the page's menu", "[data-top-bar] [data-row-menu]"))
    await element("its menu", "[role=menu][data-open]")
    await actionsAsked()
    await snap("operations", "branch-page-menu")
    await closePopups()
  }

  log("pull requests that cannot be read")
  await within("choosing a broken gh", backend.toolPathSet("gh", sample.brokenGh), WAIT_MS)
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    await go(router, "/repos/$repoId", { repoId: String(hub) })
    const refresh = await element("Refresh", '[data-action="refresh"]')
    // Disabled while the overview is read (choosing gh has everything read again).
    await waitFor("Refresh to be enabled", () => !refresh.hasAttribute("disabled"))
    press(refresh)
    const note = await element("the quiet note", "[data-pull-requests-problem]")
    hover(note)
    await element("its tooltip", "[data-slot=tooltip-content]")
    await snap("operations", "pull-requests-problem")
    leave(note)
    await closePopups()
  }

  // Last, so that the pictures before keep their numbers.
  log("dialogs while their previews are read")
  await within("choosing gh again", backend.toolPathSet("gh", sample.gh), WAIT_MS)
  await queryClient.invalidateQueries()
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    await go(router, "/repos/$repoId", { repoId: String(app) })
    await element("the branch list", branchRow("feat/clean"))
    await snapReading("feat/clean", "operation-merge", "merge-reading")
    await snapReading("main", "operation-pull", "pull-reading")
    await go(router, "/repos/$repoId", { repoId: String(hub) })
    await element("the branch list", branchRow("feat/ready"))
    await snapReading("feat/ready", "operation-openPullRequest", "pull-request-reading")
  }
}

/** Picks `action` from `branch`'s menu with its preview held back: a picture of the dialog meanwhile. */
async function snapReading(branch: string, action: string, state: string) {
  await closePopups()
  press(await element(`${branch}'s menu button`, `${branchRow(branch)} [data-row-menu]`))
  await element(`${branch}'s menu`, "[role=menu][data-open]")
  await actionsAsked()
  const held = holdPreviews()
  try {
    press(await element(action, `[role=menu][data-open] [data-action="${action}"]`))
    await element("the dialog while it reads", '[data-dialog="operation"][data-reading="true"]')
    await snap("operations", state)
  } finally {
    held.release()
  }
  await dialogReady(state)
  await closeDialog()
}

/** A commit's link in a row of the Commits tab. */
const commitLink = (commit: string) => `[data-commit-link="${attr(commit)}"]`

/** A branch's Commits tab, `commit` open over it when given, once its first part has come. */
async function commitsOf(
  router: AnyRouter,
  repository: number,
  branch: string,
  part: string,
  commit?: string
) {
  await go(
    router,
    "/repos/$repoId/branch",
    { repoId: String(repository) },
    commit === undefined ? { branch, tab: "commits" } : { branch, tab: "commits", commit }
  )
  if (commit === undefined)
    await element(`${branch}'s commits`, `[data-commit-part="${part}"][data-reading="false"]`)
}

/** Waits for the diff of the commit on screen, and for its view to rest. */
async function commitDiff(commit: string) {
  await element("the commit's view", `[data-commit-subject="${attr(commit)}"]`)
  await waitFor("the commit's diff", () => detailDiffView.get() !== null)
  await within(
    "the commit's diff to load",
    detailDiffView.get()?.probe.loaded() ?? Promise.resolve(),
    WAIT_MS
  )
}

/** A picture of the Commits tab once every face has its answer and its picture is drawn. */
async function snapCommits(state: string) {
  await waitFor("the faces' pictures", () => one("[data-face-waiting]") === null)
  await snap("commits", state)
}

async function commitsPhase(router: AnyRouter, queryClient: QueryClient, args: ShotsArgs) {
  const sample = args.commits
  if (sample === undefined) throw new Error("no commits sample")
  // The sample's fake gh answers for GitHub: Ada's and Grace's faces are (synthetic) pictures.
  await within("choosing the fake gh", backend.toolPathSet("gh", sample.gh), WAIT_MS)
  const repo = (await within("adding the sample", backend.repoAdd(sample.app), WAIT_MS)).repository
    .id
  // Added behind the page's back: the sidebar lists it once its list is read again (choosing gh
  // first takes long enough for the sidebar's first read to come back without it).
  await queryClient.invalidateQueries({ queryKey: queryKeys.repositories(HERE) })
  const ledger = sample.ledger
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    // Each scheme reads the lists afresh. The earlier history, once asked for, stays shown for
    // the rest of the launch, so the dark pictures have it under the branch's own commits.
    queryClient.removeQueries({ queryKey: queryKeys.commits(localRepo(repo)) })
    log(`${scheme}: a branch's commits, with both marks`)
    await commitsOf(router, repo, ledger.branch, "own")
    await snapCommits("list")
    hover(await element("a commit's subject", commitLink(ledger.paragraphs)))
    await element("its hover card", `[data-commit-card="${attr(ledger.paragraphs)}"]`)
    await snapCommits("hover-card")
    leave(await element("a commit's subject", commitLink(ledger.paragraphs)))
    await closePopups()
    rightClick(await element("the merge's row", `[data-commit-row="${attr(ledger.merge)}"]`))
    await element("its menu", "[role=menu][data-open]")
    await snapCommits("row-menu")
    await closePopups()

    log(`${scheme}: the earlier history`)
    const earlier = one('[data-action="commits-earlier"]')
    if (earlier !== null) press(earlier)
    await element("the shared history", '[data-commit-part="shared"][data-reading="false"]')
    // The list's own view only (scrollIntoView would move every box around it).
    const sharedPart = one('[data-commit-part="shared"]')
    const listView = sharedPart?.closest<HTMLElement>("[data-page-view]")
    if (sharedPart != null && listView != null) {
      const by = sharedPart.getBoundingClientRect().top - listView.getBoundingClientRect().top - 8
      // A wheel first, as a person's scroll: the keeper puts back scrolls it takes for the page's.
      listView.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: by })
      )
      listView.scrollTop += by
    }
    await snapCommits("earlier-history")

    log(`${scheme}: a merge, and a message unfolded`)
    await commitsOf(router, repo, ledger.branch, "own", ledger.merge)
    await commitDiff(ledger.merge)
    await snapCommits("merge-diff")
    await commitsOf(router, repo, ledger.branch, "own", ledger.paragraphs)
    await commitDiff(ledger.paragraphs)
    press(await element("the message's fold", '[data-fold-toggle="commit-message"]'))
    await element("the whole message", "[data-commit-message]")
    await snapCommits("message-open")
    await commitsOf(router, repo, "main", "all", sample.first)
    await commitDiff(sample.first)
    await snapCommits("first-commit")

    log(`${scheme}: the base's own list, and a branch without commits`)
    await commitsOf(router, repo, "main", "all")
    await snapCommits("base-list")
    await commitsOf(router, repo, sample.empty.branch, "own")
    await snapCommits("no-own-commits")

    log(`${scheme}: while it is read`)
    await go(router, "/repos/$repoId", { repoId: String(repo) })
    await element("the branch list", branchRow("main"))
    queryClient.removeQueries({ queryKey: queryKeys.commits(localRepo(repo)) })
    let held = watchCommitReads(true)
    try {
      await go(
        router,
        "/repos/$repoId/branch",
        { repoId: String(repo) },
        { branch: ledger.branch, tab: "commits" }
      )
      await element("the list while it is read", '[data-commit-part="own"][data-reading="true"]')
      await snapCommits("list-reading")
    } finally {
      held.release()
      held.stop()
    }
    await go(router, "/repos/$repoId", { repoId: String(repo) })
    await element("the branch list", branchRow("main"))
    queryClient.removeQueries({ queryKey: queryKeys.commits(localRepo(repo)) })
    held = watchCommitReads(true)
    try {
      await commitsOf(router, repo, sample.noUpstream.branch, "own", sample.mainTip)
      await element("the commit while it is read", '[data-commit-header][data-reading="true"]')
      await snapCommits("commit-reading")
    } finally {
      held.release()
      held.stop()
    }

    log(`${scheme}: messages as they are written`)
    const shapes = sample.shapes
    await commitsOf(router, repo, shapes.branch, "own")
    await snapCommits("conventional-list")
    const people = await element(
      "a commit's people",
      `[data-commit-row="${attr(shapes.fix)}"] [data-commit-people]`
    )
    hover(people)
    await element("their card", `[data-commit-people-card="${attr(shapes.fix)}"]`)
    await snapCommits("people-card")
    leave(people)
    await closePopups()
    await commitsOf(router, repo, shapes.branch, "own", shapes.feat)
    await commitDiff(shapes.feat)
    press(await element("the message's fold", '[data-fold-toggle="commit-message"]'))
    await element("the message read", '[data-commit-message] [data-message-markdown="read"]')
    await snapCommits("markdown-message")

    // Last, so that the numbers of the others stay as they were.
    log(`${scheme}: a commit's row under the pointer`)
    await commitsOf(router, repo, ledger.branch, "own")
    // The ledger's own list, not the one before it (its part is "own" and read too).
    await element(
      "the ledger's own commits",
      `[data-commit-part="own"] ${commitLink(ledger.paragraphs)}`
    )
    await waitFor("the commit's view to leave", () => one("[data-commit-view]") === null)
    await waitFor("the faces' pictures", () => one("[data-face-waiting]") === null)
    // The list's first row, at the top: the ground meets the card's top corners.
    const firstRow = await element(
      "the first commit's row",
      '[data-commit-part="own"] [data-commit-row]'
    )
    await scrolledToTop(firstRow)
    await whileHovered(firstRow, () => snapCommits("row-hover"))
    // Each pass ends where it always did, on another branch's commit: the next one's first
    // list is read afresh, not found already there.
    await commitsOf(router, repo, shapes.branch, "own", shapes.feat)
    await commitDiff(shapes.feat)
  }
}

/** Types into a text box so that React hears it, as branches-check does. */
function typeInto(input: HTMLTextAreaElement, value: string) {
  input.focus()
  input.select()
  document.execCommand("insertText", false, value)
  if (input.value !== value) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
}

/**
 * How a file's row that is not a line stands (its strip: "all" or "none"): the stand-in row of
 * a file with no lines to click, or the permission row of one whose lines are ticked apart.
 * Undefined while it is not drawn.
 */
function noteRun(file: string, which: "stand-in" | "mode") {
  const rows = detailDiffView
    .get()
    ?.probe.renderedItems()
    .find((item) => item.id === `diff:${file}`)?.element.shadowRoot
  const kind =
    which === "mode" ? "[data-gitool-mode]" : ":not([data-gitool-mode]):not([data-gitool-says])"
  return rows
    ?.querySelector(`[data-column-number][data-gitool-note]${kind}`)
    ?.getAttribute("data-gitool-run")
}

/**
 * Scrolls the diff to logo.png (a binary file), with mode.sh (permissions only) under it: the
 * two files with no lines to click, each with its stand-in row under the title. Waits for both
 * rows to stand at `run`, but pictures them as they are if they do not (said in the log).
 */
async function noLinesInView(staging: StagingController, run: string) {
  staging.revealKey("logo.png")
  const shown = await pollUntil(
    () => noteRun("logo.png", "stand-in") === run && noteRun("mode.sh", "stand-in") === run,
    3000
  )
  if (!shown)
    log(
      `${scheme}: the stand-in rows are ${String(noteRun("logo.png", "stand-in"))} and ${String(noteRun("mode.sh", "stand-in"))}, not ${run}; pictured as they are`
    )
  await sleep(400)
}

/** Opens a checkout's Uncommitted tab and waits for its list and diff. */
async function uncommittedOf(router: AnyRouter, repo: number, search: Record<string, string>) {
  const previous = detailDiffView.get()
  await go(
    router,
    "/repos/$repoId/branch",
    { repoId: String(repo) },
    { ...search, tab: "uncommitted" }
  )
  await waitFor(
    "the Uncommitted diff",
    () => detailDiffView.get() !== null && detailDiffView.get() !== previous
  )
  await within(
    "the diff to load",
    detailDiffView.get()?.probe.loaded() ?? Promise.resolve(),
    WAIT_MS
  )
  await element("the staging list", "[data-stage-row]")
}

async function stagingPhase(router: AnyRouter, queryClient: QueryClient, args: ShotsArgs) {
  if (args.staging === undefined) throw new Error("no staging sample")
  for (const next of ["light", "dark"] as const) {
    await drawIn(next)
    const sample = args.staging[next]
    const repo = (await within("adding the sample", backend.repoAdd(sample.app), WAIT_MS))
      .repository.id
    // Added behind the page's back: the sidebar lists it once its list is read again.
    await queryClient.invalidateQueries({ queryKey: queryKeys.repositories(HERE) })
    log(`${scheme}: the Uncommitted list`)
    await uncommittedOf(router, repo, { branch: "main" })
    await sleep(600)
    await snap("staging", "list")

    log(`${scheme}: a run ticked by its strip, and one line of another by its number`)
    const staging = shownStaging.current
    if (staging === null) throw new Error("no Uncommitted view")
    staging.revealLine("lines.txt", { side: "deletions", lineNumber: 5 })
    await sleep(300)
    staging.toggleRun("lines.txt", { side: "deletions", lineNumber: 5 })
    staging.toggleLine("lines.txt", { side: "deletions", lineNumber: 15 })
    await waitFor(
      "lines.txt to be partly staged, both ticks in",
      () =>
        one('[data-stage-row="lines.txt"]')?.dataset["staged"] === "partly" &&
        staging.pending.get().size === 0
    )
    await sleep(400)
    await snap("staging", "run-and-line-ticked")

    // The button down on new line 16 and moved over new line 17: both drawn as the drag will
    // make them; then the window loses focus, which drops the drag (nothing is sent).
    log(`${scheme}: lines dragged over, before the button comes up`)
    const lines = detailDiffView
      .get()
      ?.probe.renderedItems()
      .find((item) => item.id === "diff:lines.txt")?.element.shadowRoot
    const cellOf = (number: number) =>
      lines?.querySelector(`[data-column-number="${number}"][data-line-type="change-addition"]`)
    const fromCell = cellOf(16)
    const toCell = cellOf(17)
    if (fromCell === null || fromCell === undefined || toCell === null || toCell === undefined)
      throw new Error("lines 16 and 17 of lines.txt are not drawn")
    for (const [kind, target] of [
      ["pointerdown", fromCell],
      ["pointerover", toCell],
    ] as const) {
      const box = target.getBoundingClientRect()
      target.dispatchEvent(
        new PointerEvent(kind, {
          bubbles: true,
          composed: true,
          button: 0,
          buttons: 1,
          clientX: box.left + box.width / 2,
          clientY: box.top + box.height / 2,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        })
      )
    }
    await sleep(200)
    await snap("staging", "drag-preview")
    window.dispatchEvent(new Event("blur"))
    await sleep(100)

    log(`${scheme}: a permission change apart, in a row of its own above the lines`)
    staging.revealKey("both.sh")
    if (!(await pollUntil(() => noteRun("both.sh", "mode") !== undefined, 3000)))
      log(`${scheme}: both.sh has no permission row; pictured as it is`)
    await sleep(400)
    await snap("staging", "mode-row")

    log(`${scheme}: the stand-in row of files with no lines to click, not ticked`)
    await noLinesInView(staging, "none")
    await snap("staging", "no-lines-unticked")

    log(`${scheme}: a range of runs across files, with Shift`)
    staging.clickRun("lines.txt", { side: "deletions", lineNumber: 30 })
    staging.clickRun("trail.txt", { side: "deletions", lineNumber: 10 }, true)
    await waitFor(
      "the range to be staged",
      () =>
        one('[data-stage-row="logo.png"]')?.dataset["staged"] === "all" &&
        staging.pending.get().size === 0
    )
    staging.revealLine("trail.txt", { side: "deletions", lineNumber: 10 })
    await sleep(400)
    await snap("staging", "range-ticked")

    // The range took logo.png and mode.sh whole: their stand-in rows, ticked.
    log(`${scheme}: the stand-in row of files with no lines to click, ticked`)
    await noLinesInView(staging, "all")
    await snap("staging", "no-lines-ticked")

    log(`${scheme}: files read only whole, one run each in the diff`)
    staging.revealKey("twin.txt")
    await waitFor(
      "twin.txt in the diff",
      () =>
        detailDiffView
          .get()
          ?.probe.renderedItems()
          .some((item) => item.id === "diff:twin.txt") === true
    )
    await sleep(400)
    await snap("staging", "whole-files")

    log(`${scheme}: a staged change the files no longer show`)
    hover(
      await element("the hidden change's words", '[data-stage-hidden="hidden.txt"] [data-info-tip]')
    )
    await element("its tooltip", "[data-slot=tooltip-content]")
    await snap("staging", "hidden-change")
    leave(
      await element("the hidden change's words", '[data-stage-hidden="hidden.txt"] [data-info-tip]')
    )
    await closePopups()

    log(`${scheme}: the commit's dialog, while it is read and ready`)
    const held = holdPreviews()
    try {
      press(await element("Commit…", '[data-action="commit"]'))
      await element("the dialog while it is read", '[data-dialog="operation"][data-reading="true"]')
      await snap("staging", "commit-reading")
    } finally {
      held.release()
    }
    await element("the dialog ready", '[data-dialog="operation"][data-reading="false"]')
    const field = one('[data-field="message"]')
    if (field instanceof HTMLTextAreaElement)
      typeInto(field, "Keep the sample's lines in step\n\nTicked from the pictures.")
    press(await element("the staged files' fold", '[data-fold-toggle="staged-files"]'))
    await sleep(300)
    await snap("staging", "commit")
    // A first line past 72 characters: its count on the label's line, why in its tooltip.
    if (field instanceof HTMLTextAreaElement) {
      typeInto(
        field,
        "Keep the sample's lines in step with what the pictures tick, one line after the other\n\nTicked from the pictures."
      )
      hover(await element("the first line's count", "[data-summary-length]"))
      await element("its tooltip", "[data-slot=tooltip-content]")
      await snap("staging", "commit-long-summary")
      leave(await element("the first line's count", "[data-summary-length]"))
      // Not by Escape (closePopups): that would close the dialog too.
      await waitFor("its tooltip to go", () => one("[data-slot=tooltip-content]") === null, 5000)
      typeInto(field, "Keep the sample's lines in step\n\nTicked from the pictures.")
    }
    press(await element("Commit", '[data-action="operation-confirm"]'))
    await waitFor("the commit to be made", () => one('[data-dialog="operation"]') === null, 30_000)
    await element("the status pill", "[data-status-pill]")
    await snap("staging", "committed")

    log(`${scheme}: a checkout in a merge`)
    await uncommittedOf(router, repo, { branch: "fix/merge" })
    await element("what stands in the way", "[data-stage-blockers]")
    await snap("staging", "blocked")

    log(`${scheme}: a detached HEAD`)
    await uncommittedOf(router, repo, { location: sample.detached })
    const box = one('[data-stage-row="detached.txt"] input[type="checkbox"]')
    box?.click()
    await waitFor(
      "detached.txt to be staged",
      () => one('[data-stage-row="detached.txt"]')?.dataset["staged"] === "all"
    )
    press(await element("Commit…", '[data-action="commit"]'))
    await element("the dialog ready", '[data-dialog="operation"][data-reading="false"]')
    await snap("staging", "detached-commit")
    press(await element("Cancel", '[data-action="operation-cancel"]'))
    await waitFor("the dialog to close", () => one('[data-dialog="operation"]') === null)
    log(`${scheme}: a detached HEAD's Info tab`)
    press(await element("the Info tab", '[data-tab="info"]'))
    await element("where it is and its commit", "[data-branch-info] [data-detached-at]")
    await snap("staging", "detached-info")
  }
}

export async function runShotsCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: ShotsArgs
): Promise<Report> {
  const report: Report = { check: "shots", phase: args.phase, shots, findings }
  step = "starting"
  counters.light = 0
  counters.dark = 0
  walk.listed = listedPhase(args.phase)
  walk.targets = args.targets === undefined ? undefined : new Set(args.targets)
  walk.left = new Set(args.targets)
  walk.settleMs = 0
  walk.snapshotMs = 0
  walk.passedOver = 0
  Object.assign(handedOff, { sampleAdded: false, archived: false, gitChosen: false })
  const listed = new Set(
    SHOT_SCHEMES.flatMap((each) =>
      walk.listed.shots.map((shot, at) =>
        shotFile(each, walk.listed.first + at + 1, shot.page, shot.state)
      )
    )
  )
  const unknown = [...walk.left].filter((file) => !listed.has(file))
  if (unknown.length > 0)
    return { ...report, error: `not pictures of ${args.phase}: ${unknown.join(", ")}` }
  // No animation in pictures: every transition ends at once (index.css).
  document.documentElement.dataset["motion"] = "reduce"
  // The changed-file lists as a tree (the default), set rather than left to the default, so
  // the pictures stay the same if it changes; the pages that picture the flat list switch to it.
  setPreference("fileList", "tree")
  const walkPhase = async () => {
    if (args.phase === "main") await mainPhase(router, queryClient, args)
    else if (args.phase === "states") await statesPhase(router, queryClient, args)
    else if (args.phase === "git-missing") await gitMissingPhase(router, args)
    else if (args.phase === "operations") await operationsPhase(router, queryClient, args)
    else if (args.phase === "commits") await commitsPhase(router, queryClient, args)
    else if (args.phase === "staging") await stagingPhase(router, queryClient, args)
    else if (args.phase === "machines") await machinesPhase(router, queryClient, args)
    else await sessionsPhase(router, queryClient, args)
  }
  const started = performance.now()
  const run = async () => {
    // Settings shows the folders scanned for sessions: synthetic ones, never anyone's own.
    if (args.phase !== "sessions") await backend.sessionRootsSet(args.sessionRoots)
    try {
      if (walk.targets?.size === 0) throw new LastTargetTaken()
      await walkPhase()
      walkedToTheEnd()
    } catch (error) {
      if (!(error instanceof LastTargetTaken)) throw error
      await handOff(queryClient, args)
    }
  }
  // No named checks: a picture is taken or the phase stops.
  const { checks, decidedAt } = trackedChecks()
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run,
    what: `the ${args.phase} phase to finish`,
    limitMs: PHASE_MS,
  })
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  report["hasFocus"] = document.hasFocus()
  // Where the launch's time went (bench/shots.mjs sums it): the whole walk, the waits before
  // each picture (frames, fonts, 250 ms and animations) and the snapshots themselves (WebKit's
  // picture, PNG encoding and the file written: one call, not told apart here).
  report["timing"] = {
    walkMs: Math.round(performance.now() - started),
    settleMs: Math.round(walk.settleMs),
    snapshotMs: Math.round(walk.snapshotMs),
    pictures: shots.length,
    passedOver: walk.passedOver,
  }
  return report
}
