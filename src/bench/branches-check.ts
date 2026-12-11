import { canUseWASM } from "@pierre/diffs"
import { getOrCreateWorkerPoolSingleton } from "@pierre/diffs/worker"
import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, trackedChecks } from "@/bench/frames"
import { waitUntilHighlighted } from "@/bench/measure"
import { checkPathLabel, hoveredPath, pathsShownWhole } from "@/bench/paths-check"
import { hover, key as pressKey, leave, press, rightClick } from "@/bench/pointer"
import {
  everyPressHappened,
  fromLeft,
  fromRight,
  hitAt,
  holdsFor,
  intoView,
  middleOf,
  named,
  pressAt,
  pressSpots,
  pressedWithoutPrimary,
  type Spot,
} from "@/bench/row-press-probe"
import { animationsEnded, pollUntil, seconds, sleep, within } from "@/bench/wait"
import { setPreference } from "@/features/appearance/preferences"
import { detailDiffView } from "@/features/branches/detail-probe"
import type { DiffViewHandle } from "@/features/diff/session"
import { type FileEntry, entryFor } from "@/features/diff/state"
import { HIGHLIGHTER_OPTIONS, POOL_OPTIONS, workerErrorsSoFar } from "@/features/diff/worker-pool"
import { localRepo } from "@/features/machines/where"
import { replaceClipboard } from "@/features/paths/clipboard"
import { answerFolderPicker } from "@/features/repos/folder-picker"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"

/** What bench/make-branches-sample.mjs built, from its manifest.json. */
type Manifest = {
  repo: string
  base: string
  aliases: Array<string>
  notARepository: string
  doomed: string
  branches: Record<
    string,
    {
      location: string | null
      againstBase: { ahead: number; behind: number }
      merged?: boolean
      upstream?: { ahead: number; behind: number }
    }
  >
  locations: Array<{ path: string; branch: string | null; counts: StatusCounts | null }>
  diffs: {
    uncommitted: { location: string; files: Array<string>; binary: Array<string> }
    uncommittedMain: { location: string; files: Array<string> }
    uncommittedOverLimit: { location: string; files: Array<string>; tooLarge: string }
    branch: { branch: string; files: Array<string> }
  }
}

export type BranchesArgs = Manifest & {
  /**
   * `main`: add the sample through the sidebar against an empty database and compare
   * every view with the manifest. `archive`: a second launch on the same database, with
   * `doomed` moved away so that it is missing (bench/branches-selftest.mjs runs both):
   * archive, restore, add an archived path again, delete for good.
   */
  phase: "main" | "archive"
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

/** A whole phase; the runner gives each launch a little longer before it kills it. */
const PHASE_MS = 180_000
/** One call to the backend. */
const CALL_MS = 15_000
/** One navigation, without what the new page loads afterwards. */
const NAVIGATION_MS = 10_000

/** What the check is doing: logged, and named in the error when it stalls. */
let step = "starting"
/** Waits that ran out without failing the phase, so a slow run says where it was slow. */
let timeouts: Array<string> = []

function log(next: string) {
  step = next
  void backend.selftestLog(`branches +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

/** A call to the backend, bounded. */
const ask = <T>(what: string, promise: Promise<T>) => within(what, promise, CALL_MS)

/** A navigation, bounded. */
const go = (router: AnyRouter, to: string, params?: Record<string, string>) =>
  within(`the navigation to ${to}`, router.navigate({ to, params }), NAVIGATION_MS)

/**
 * Polls `condition` (which may ask the backend) until it holds; after `ms`, false, and
 * the wait is listed in the report. Polls without animation frames; a window that is not
 * drawn ends the whole check as void anyway (`whileDrawn`), since popups that wait for
 * their exit animations never close in it.
 */
async function eventually(
  what: string,
  condition: () => Promise<boolean> | boolean,
  ms = 10_000
): Promise<boolean> {
  const held = await pollUntil(condition, ms)
  if (!held) timeouts.push(`${what} (${seconds(ms)})`)
  return held
}

/** Like `eventually`, for what the rest of the phase cannot do without: stops it. */
async function required(what: string, condition: () => Promise<boolean> | boolean, ms = 10_000) {
  if (!(await eventually(what, condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const attr = (value: string) => CSS.escape(value)
/** A text field: the note is a text area (one line or more), other fields are inputs. */
const asInput = (element: Element | null) =>
  element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null
const asButton = (element: Element | null) =>
  element instanceof HTMLButtonElement ? element : null

/** The sidebar entry of the repository at `path`. */
const sidebarItem = (path: string) => one(`aside [data-repository-path="${attr(path)}"]`)
const sidebarPaths = () =>
  all("aside [data-repository-path]").map((item) => item.dataset["repositoryPath"])
const archiveLink = () => one("aside [data-archive-link]")
const archivedRow = (path: string) => one(`[data-archived-row="${attr(path)}"]`)

/** Answers the folder picker with `path` and presses the sidebar's add button. */
async function addThroughSidebar(path: string) {
  answerFolderPicker(() => Promise.resolve(path))
  const button = asButton(one('aside [data-action="add-repository"]'))
  if (button === null) throw new Error("the sidebar has no add button")
  button.click()
  // The flow clears the previous notice before it asks the backend; wait for both, and
  // for the mutation's own callbacks (the notice, the navigation) right after.
  await sleep(100)
  await required(`adding ${path} to finish`, () => !button.disabled)
  await sleep(100)
  answerFolderPicker(undefined)
}

/** The open menu's item for `action` (a closing menu stays in the DOM for a moment). */
const openMenuItem = (action: string) =>
  one(`[role="menu"][data-open] [data-action="${attr(action)}"]`)
/** The actions of the open menu, in order. */
const openMenuActions = () =>
  all('[role="menu"][data-open] [data-action]').map((item) => item.dataset["action"] ?? "")

/** Waits for every menu to be gone, so the next one opened is the only one. */
async function noMenuOpen() {
  if (one('[role="menu"][data-open]') !== null) pressKey("Escape")
  await required("the open menu to close", () => one('[role="menu"]') === null, 3000)
}

/** Picks `action` from the "…" menu at the end of `row`, as a person would. */
async function fromRowMenu(row: HTMLElement | null, action: string, what: string) {
  await noMenuOpen()
  const button = row?.querySelector<HTMLElement>("[data-row-menu]")
  if (button == null) throw new Error(`${what} has no menu button`)
  press(button)
  await required(`the menu of ${what} to offer ${action}`, () => openMenuItem(action) !== null)
  const item = openMenuItem(action)
  if (item === null) throw new Error(`the menu of ${what} lost ${action}`)
  press(item)
}

/** Archives the repository at `path` from its row's menu in the sidebar. */
async function archiveFromSidebar(path: string) {
  await fromRowMenu(sidebarItem(path), "archive-repository", `the sidebar row of ${path}`)
}

const countsText = (counts: StatusCounts | null) =>
  counts === null
    ? ""
    : `${counts.staged},${counts.unstaged},${counts.untracked},${counts.conflicted}`

/**
 * Replaces an input's text as typing would (so React sees it), then leaves the field.
 * Returns how the text got in, for the report.
 */
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): string {
  const how = typeIn(input, value)
  input.blur()
  return how
}

/** The same typing, staying in the field. */
function typeIn(input: HTMLInputElement | HTMLTextAreaElement, value: string): string {
  input.focus()
  input.select()
  // Deprecated, but the one way for a script to type so that the page gets real input
  // events, as it does from a keyboard.
  document.execCommand("insertText", false, value)
  let how = "insertText"
  if (input.value !== value) {
    // What React listens to when it cannot: the native setter, then the input event.
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
    how = "value setter"
  }
  return how
}

/** The tab panel on screen (a closing one stays in the DOM, hidden, for a frame). */
const shownPanel = () => all('[role="tabpanel"]').find((panel) => !panel.hidden)

/**
 * The words a branch's status was shown in (its five names, "No status", and the label
 * "Status"), each on its own as a text or a screen-reader name, and the attributes its mark
 * and select carried. Branches have no status any more: none of these may be in the page.
 * Looking for the attributes alone would prove nothing (they were deleted with the code), so
 * the words are looked for on every element shown.
 */
const STATUS_WORDS = ["To do", "In progress", "In review", "Blocked", "Done", "No status", "Status"]
function statusShown(root: ParentNode = document): Array<string> {
  const found: Array<string> = []
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    if (element.matches("[data-branch-status], [data-note-status]")) found.push("mark or select")
    if (element.getClientRects().length === 0) continue
    const label = element.getAttribute("aria-label")?.trim() ?? ""
    if (STATUS_WORDS.includes(label) || label.startsWith("Status of "))
      found.push(`label: ${label}`)
    const text = element.childElementCount === 0 ? element.textContent.trim() : ""
    if (STATUS_WORDS.includes(text)) found.push(`text: ${text}`)
  }
  return found
}

/**
 * Whether `statusShown` finds a status put back by hand into `place` (its name, as the list's
 * mark said it): the control of every check that finds none.
 */
function statusControl(place: HTMLElement | null): boolean {
  if (place === null) return false
  const planted = document.createElement("span")
  planted.setAttribute("aria-label", "In progress")
  planted.textContent = "In progress"
  place.append(planted)
  const found = statusShown().length > 0
  planted.remove()
  return found
}

/**
 * What stands between a branch page's top bar and its tabs: the elements in between (the line
 * of conflicts is the only one there may be), and the room from the bar's foot to the tabs'
 * track. The row of facts that was there took 36px and more.
 */
function betweenTopBarAndTabs() {
  const bar = one('[data-state="ready"] > [data-top-bar]')
  const tabs = one("[data-branch-tabs]")
  const root = tabs?.closest<HTMLElement>('[data-slot="tabs"]') ?? null
  const track = tabs?.querySelector<HTMLElement>('[data-slot="tabs-list"]') ?? null
  if (bar === null || root === null || track === null) return undefined
  const elements: Array<string> = []
  for (let node = bar.nextElementSibling; node !== null && node !== root;) {
    elements.push(node.tagName.toLowerCase())
    node = node.nextElementSibling
  }
  return {
    elements,
    room: Number(
      (track.getBoundingClientRect().top - bar.getBoundingClientRect().bottom).toFixed(1)
    ),
  }
}

/** Nothing between: no element, and no more room than the 4px above the tabs. */
const nothingBetween = (found: ReturnType<typeof betweenTopBarAndTabs>) =>
  found !== undefined && found.elements.length === 0 && found.room >= 0 && found.room <= 8

/**
 * Where a tab's first card starts, against the tabs' track and the page (12px in, the line
 * of the changed-file lists' ticks), in pixels from the page's left edge.
 */
function onTheLine(card: HTMLElement | null) {
  const page = one('[data-state="ready"]')
  const track = one('[data-branch-tabs] [data-slot="tabs-list"]')
  if (card === null || page === null || track === null) return undefined
  const left = page.getBoundingClientRect().left
  return {
    card: Number((card.getBoundingClientRect().left - left).toFixed(2)),
    tabs: Number((track.getBoundingClientRect().left - left).toFixed(2)),
  }
}
const lined = (found: ReturnType<typeof onTheLine>) =>
  found !== undefined && Math.abs(found.card - 12) <= 0.5 && Math.abs(found.tabs - 12) <= 0.5

/**
 * The same measure with the tab's view 16px in, as a page's are: it must be seen off the line,
 * or the check could not tell.
 */
function offTheLineControl(view: HTMLElement | null, card: () => HTMLElement | null): boolean {
  if (view === null) return false
  const before = view.style.paddingLeft
  view.style.paddingLeft = "16px"
  const seen = onTheLine(card())
  view.style.paddingLeft = before
  return seen !== undefined && !lined(seen)
}

/**
 * A control: `judge` run with `name` on `element` set to `value` for the moment, then put back
 * (React set it and does not look at it again before the next render). Never true without the
 * element.
 */
function whileMarked(
  element: HTMLElement | null,
  name: string,
  value: string,
  judge: () => boolean
): boolean {
  if (element === null) return false
  const was = element.getAttribute(name)
  element.setAttribute(name, value)
  try {
    return judge()
  } finally {
    if (was === null) element.removeAttribute(name)
    else element.setAttribute(name, was)
  }
}

/** "<status> <path>", or "<status> <from> -> <to>" for a rename, sorted. */
function describeFiles(files: ReadonlyArray<FileEntry>): Array<string> {
  return files
    .map((file) =>
      file.previousPath === null
        ? `${file.status} ${file.path}`
        : `${file.status} ${file.previousPath} -> ${file.path}`
    )
    .toSorted()
}

/** Waits for the branch detail to show a diff view other than `previous`, loaded. */
async function nextDetailView(previous: DiffViewHandle | null): Promise<DiffViewHandle> {
  await required(
    "the branch detail to show a new diff view",
    () => {
      const view = detailDiffView.get()
      return view !== null && view !== previous
    },
    20_000
  )
  const view = detailDiffView.get()
  if (view === null) throw new Error("the branch detail dropped its diff view")
  await within("the diff's file list to load", view.probe.loaded(), 30_000)
  return view
}

async function openDetail(
  router: AnyRouter,
  repoId: number,
  search: Record<string, string>
): Promise<DiffViewHandle> {
  const previous = detailDiffView.get()
  await within(
    "the navigation to a branch",
    router.navigate({ to: "/repos/$repoId/branch", params: { repoId: String(repoId) }, search }),
    NAVIGATION_MS
  )
  return nextDetailView(previous)
}

function compareFiles(
  name: string,
  view: DiffViewHandle,
  expected: Array<string>,
  checks: Checks,
  report: Report
) {
  const state = view.probe.state()
  const shown = describeFiles(state.files)
  const wanted = expected.toSorted()
  report[name] = {
    phase: state.phase,
    error: state.error,
    shown,
    rowsInDom: all("[data-file-row]").length,
  }
  checks[name] =
    state.phase === "done" && JSON.stringify(shown) === JSON.stringify(wanted) && shown.length > 0
}

async function mainPhase(
  router: AnyRouter,
  queryClient: QueryClient,
  manifest: Manifest,
  checks: Checks,
  report: Report
) {
  checks["throwawayDatabase"] = (await ask("the repository list", backend.repoList())).length === 0
  await go(router, "/")
  await required("the sidebar", () => one('aside[aria-label="Repositories"]') !== null)

  log("adding through the sidebar")
  const [subdirectory, ...otherAliases] = manifest.aliases
  if (subdirectory === undefined) throw new Error("the manifest has no aliases")
  await addThroughSidebar(subdirectory)
  checks["addsTheMainCheckoutFromASubdirectory"] = await eventually(
    "the sample in the sidebar",
    () => sidebarItem(manifest.repo) !== null
  )
  for (const alias of otherAliases) await addThroughSidebar(alias)
  const notice = one('[data-add-notice="info"]')?.textContent ?? ""
  const listed = await ask("the repository list", backend.repoList())
  report["afterAliases"] = { listed: listed.map((repo) => repo.path), notice }
  checks["sameRepositoryIsNotAddedTwice"] =
    listed.length === 1 && sidebarPaths().length === 1 && /already/.test(notice)

  await addThroughSidebar(manifest.notARepository)
  const refusal = one('[data-add-notice="error"]')?.textContent ?? ""
  report["refusal"] = refusal
  checks["refusesAFolderOutsideAnyRepository"] =
    /not inside a git repository/.test(refusal) &&
    (await ask("the repository list", backend.repoList())).length === 1

  await addThroughSidebar(manifest.doomed)
  checks["addsASecondRepository"] = await eventually(
    "a second repository in the sidebar",
    () => sidebarPaths().length === 2
  )
  const repository = (await ask("the repository list", backend.repoList())).find(
    (repo) => repo.path === manifest.repo
  )
  if (repository === undefined) throw new Error("the sample is not registered")

  log("branch list")
  sidebarItem(manifest.repo)?.querySelector("a")?.click()
  const branchNames = Object.keys(manifest.branches)
  const loaded = await eventually(
    "a row for every branch",
    () => all("[data-branch-row]").length === branchNames.length
  )
  checks["listsEveryBranch"] = loaded
  const mismatches: Array<string> = []
  for (const [name, expected] of Object.entries(manifest.branches)) {
    const row = one(`[data-branch-row="${attr(name)}"]`)
    if (row === null) {
      mismatches.push(`${name}: no row`)
      continue
    }
    const data = row.dataset
    const want = {
      location: expected.location ?? "",
      ahead: String(expected.againstBase.ahead),
      behind: String(expected.againstBase.behind),
      // Merged only where the manifest says so: having nothing the base lacks is not enough.
      merged: String(expected.merged ?? false),
      upstream:
        expected.upstream === undefined
          ? ""
          : `${expected.upstream.ahead},${expected.upstream.behind}`,
    }
    const got = {
      location: data["locationPath"] ?? "",
      ahead: data["ahead"] ?? "",
      behind: data["behind"] ?? "",
      merged: data["merged"] ?? "",
      upstream: data["upstream"] ?? "",
    }
    if (JSON.stringify(want) !== JSON.stringify(got))
      mismatches.push(`${name}: want ${JSON.stringify(want)} got ${JSON.stringify(got)}`)
    if (expected.location === null && !row.textContent.includes("not checked out"))
      mismatches.push(`${name}: does not say "not checked out"`)
  }
  report["branchMismatches"] = mismatches
  checks["everyBranchMatchesTheSample"] = loaded && mismatches.length === 0
  checks["mergedBranchSaysMerged"] =
    one(`[data-branch-row="chore/merged"] [data-against-base]`)?.textContent.startsWith(
      "merged"
    ) === true
  checks["baseIsNamed"] =
    (one("header")?.textContent ?? "").includes(`compared with ${manifest.base}`) &&
    (one('[data-branch-row="main"]')?.textContent ?? "").includes("base")

  const locationMismatches: Array<string> = []
  for (const location of manifest.locations) {
    const row =
      one(`[data-branch-row][data-location-path="${attr(location.path)}"]`) ??
      one(`[data-location-row="${attr(location.path)}"]`)
    const got = row?.dataset["counts"] ?? "(no row)"
    if (got !== countsText(location.counts))
      locationMismatches.push(`${location.path}: want ${countsText(location.counts)} got ${got}`)
  }
  report["locationMismatches"] = locationMismatches
  checks["everyLocationShowsItsCounts"] = locationMismatches.length === 0
  checks["detachedLocationListedApart"] =
    all("[data-location-row][data-detached='true']").length === 1

  log("paths")
  // Shown short: the repository's in the header, its checkouts' in the rows; whole on hover,
  // copied whole on click. The sidebar's link shows none on hover (the owner asked for no
  // tooltip there; its menu copies the path).
  const samplePaths = [manifest.repo, ...manifest.locations.map((location) => location.path)]
  const header = await checkPathLabel(
    one(`header [data-path-label="${attr(manifest.repo)}"]`),
    manifest.repo,
    samplePaths
  )
  const sidebarLink = sidebarItem(manifest.repo)?.querySelector("a")
  const sidebarHover =
    sidebarLink === null || sidebarLink === undefined ? null : await hoveredPath(sidebarLink)
  report["paths"] = { ...header.report, sidebarHover }
  checks["branchListShowsNoWholePath"] = header.noWholePathOnThePage
  checks["pathHoverShowsTheWholePath"] = header.hoverShowsTheWholePath
  checks["sidebarRowShowsNoPathOnHover"] = sidebarLink != null && sidebarHover === undefined
  checks["pathClickCopiesTheWholePath"] = header.clickCopiesTheWholePath
  checks["pathTooltipShowsItUncut"] = header.tooltipShowsItUncut
  checks["pathLabelDoesNotMove"] = header.nothingMovesOnHoverOrCopy

  log("notes, in the branch's drawer")
  // The note is edited in the drawer the row's menu opens ("Details and note…"), and in a branch
  // page's Info tab (below).
  await fromRowMenu(one('[data-branch-row="feat/login"]'), "branch-details", "the feat/login row")
  const inDrawer = (selector: string) => one(`[data-drawer="branch"] ${selector}`)
  await required(
    "the branch's drawer",
    () => inDrawer('[data-note-description="feat/login"]') !== null
  )
  const description = asInput(inDrawer('[data-note-description="feat/login"]'))
  if (description !== null) report["typing"] = type(description, "Login form, first pass")
  const saved = await eventually("the note to be saved", async () => {
    const note = (await backend.branchNotes(repository.id)).find((n) => n.branch === "feat/login")
    return note?.description === "Login form, first pass"
  })
  report["notes"] = await ask("the notes", backend.branchNotes(repository.id))
  checks["noteIsSaved"] = saved
  // A branch has no status any more: none in its drawer, none on the rows of the list.
  report["statusInTheDrawerOrTheList"] = statusShown()
  checks["noStatusInTheDrawerOrTheList"] = statusShown().length === 0
  checks["noStatusControlFindsOnePutBack"] = statusControl(one('[data-branch-row="feat/login"]'))
  inDrawer('[data-slot="sheet-close"]')?.click()
  checks["drawerCloses"] = await eventually(
    "the drawer to close",
    () => one('[data-drawer="branch"]') === null,
    5000
  )

  log("a row's menu: hidden until wanted, the same from its button and a right-click")
  const agentRow = one('[data-branch-row="agent/a"]')
  const menuButton = agentRow?.querySelector<HTMLElement>("[data-row-menu]") ?? null
  // Only an open menu can be produced from the page: not :hover, and not keyboard focus
  // either (WebKit does not treat a script's focus as keyboard focus, and a window that is
  // not the key window matches no :focus at all). Those two are left to a person.
  const opacity = () => (menuButton === null ? "" : getComputedStyle(menuButton).opacity)
  const hiddenAtRest = await eventually("the menu button to rest hidden", () => opacity() === "0")
  await noMenuOpen()
  if (menuButton !== null) press(menuButton)
  await eventually("the row's menu", () => openMenuActions().length > 0)
  const shownWhileOpen = await eventually("the menu button while open", () => opacity() === "1")
  const fromButton = openMenuActions()
  await noMenuOpen()
  if (agentRow !== null) rightClick(agentRow)
  await eventually("the row's right-click menu", () => openMenuActions().length > 0)
  const fromRightClick = openMenuActions()
  await noMenuOpen()
  report["rowMenu"] = { fromButton, fromRightClick, hiddenAtRest, shownWhileOpen }
  checks["rowMenuButtonHiddenUntilItsMenuOpens"] = hiddenAtRest && shownWhileOpen
  checks["rightClickOpensTheRowMenu"] =
    fromButton.length > 0 && JSON.stringify(fromRightClick) === JSON.stringify(fromButton)

  log("copying from a row's menu")
  const copied: Array<string> = []
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  try {
    await fromRowMenu(agentRow, "copy-branch", "the agent/a row")
    checks["copyFromTheMenuSaysSo"] = await eventually(
      "the branch name copied, and said so",
      () =>
        copied.at(-1) === "agent/a" &&
        one('[data-status-pill="ok"]')?.textContent.includes("Copied the branch name") === true
    )
  } finally {
    replaceClipboard(undefined)
  }

  log("the hover card: what the row keeps out of sight")
  const loginLink = one('[data-branch-link="feat/login"]')
  const loginPath = manifest.branches["feat/login"]?.location ?? ""
  if (loginLink !== null) hover(loginLink)
  const card = () => one('[data-branch-card="feat/login"]')
  checks["hoverCardShowsTheRest"] = await eventually("the branch's hover card", () => {
    const shown = card()
    return (
      shown !== null &&
      shown.querySelector("[data-full-path]")?.textContent === loginPath &&
      /ahead|behind/.test(shown.querySelector("[data-against-base-full]")?.textContent ?? "") &&
      shown.textContent.includes("Login form, first pass")
    )
  })
  if (loginLink !== null) leave(loginLink)
  await eventually("the hover card to close", () => card() === null, 5000)

  await rowPresses(router, repository.id, manifest, checks, report)

  log("focus refetch")
  const key = queryKeys.overview(localRepo(repository.id))
  const before = queryClient.getQueryState(key)?.dataUpdatedAt ?? 0
  window.dispatchEvent(new Event("blur"))
  window.dispatchEvent(new Event("focus"))
  checks["regainingFocusRefetches"] = await eventually(
    "a refetch after the window regained focus",
    () => (queryClient.getQueryState(key)?.dataUpdatedAt ?? 0) > before,
    3000
  )

  const times: Array<number> = []
  let gitMs = 0
  for (let run = 0; run < 7; run += 1) {
    const started = performance.now()
    gitMs = (await ask("the overview", backend.repoOverview(repository.id))).gitMs
    times.push(performance.now() - started)
  }
  times.sort((a, b) => a - b)
  report["overviewMs"] = {
    median: Number((times[3] ?? 0).toFixed(1)),
    min: Number((times[0] ?? 0).toFixed(1)),
    max: Number((times[6] ?? 0).toFixed(1)),
    gitMs: Number(gitMs.toFixed(1)),
  }

  log("detail: uncommitted, staged and not, untracked files included")
  const previous = detailDiffView.get()
  one('[data-branch-link="feat/login"]')?.click()
  let view = await nextDetailView(previous)
  const { uncommitted, uncommittedMain, uncommittedOverLimit, branch } = manifest.diffs
  compareFiles("uncommittedDiff", view, uncommitted.files, checks, report)
  checks["opensOnTheUncommittedTab"] =
    one('[data-tab="uncommitted"]')?.getAttribute("aria-selected") === "true"
  checks["untrackedBinaryShownAsBinary"] = uncommitted.binary.every(
    (path) => entryFor(view.probe.state(), path)?.kind === "binary"
  )
  // Highlighting under the page's content security policy, on this small diff (no scrolling):
  // the colours come from the workers' WebAssembly highlighter, not the pool's main-thread
  // fallback, and the main thread may compile WebAssembly too (the word diff's), which the
  // policy's 'wasm-unsafe-eval' allows. A blocked one would only show as plainer text.
  const scroller = view.probe.scroller()
  const highlight =
    scroller === null
      ? { highlighted: false, colors: 0, ms: 0 }
      : await waitUntilHighlighted(scroller, 600)
  const pool = getOrCreateWorkerPoolSingleton({
    poolOptions: POOL_OPTIONS,
    highlighterOptions: HIGHLIGHTER_OPTIONS,
  }).getStats()
  report["highlightUnderPolicy"] = {
    ...highlight,
    workersFailed: pool.workersFailed,
    readyWorkers: pool.readyWorkers,
    workerErrors: workerErrorsSoFar().length,
    webAssemblyOnMainThread: canUseWASM(),
  }
  checks["diffHighlightedUnderThePolicy"] = highlight.highlighted
  checks["highlightedInWorkers"] =
    !pool.workersFailed && pool.readyWorkers > 0 && workerErrorsSoFar().length === 0
  checks["webAssemblyOnTheMainThread"] = canUseWASM()
  // Two rows on top: the bar, then the tabs (the line of conflicts between them only when there
  // are some: this checkout has none). No status anywhere on the page.
  const between = betweenTopBarAndTabs()
  report["betweenTopBarAndTabs"] = between
  checks["nothingBetweenTheTopBarAndTheTabs"] = nothingBetween(between)
  const tabsRoot = one("[data-branch-tabs]")?.closest<HTMLElement>('[data-slot="tabs"]') ?? null
  const planted = document.createElement("div")
  planted.style.height = "36px"
  tabsRoot?.before(planted)
  const withARow = betweenTopBarAndTabs()
  planted.remove()
  report["betweenTopBarAndTabsControl"] = withARow
  checks["betweenControlSeesARowPutBack"] = withARow !== undefined && !nothingBetween(withARow)
  report["statusOnTheBranchPage"] = statusShown()
  checks["noStatusOnTheBranchPage"] = statusShown().length === 0
  checks["noStatusOnTheBranchPageControlFindsOnePutBack"] = statusControl(one("[data-branch-tabs]"))

  log("detail: committed against the base")
  const uncommittedView = view
  const committedTab = one('[data-tab="committed"]')
  if (committedTab === null) throw new Error("the branch detail has no committed tab")
  press(committedTab)
  const firstCommitted = branch.files[0]?.split(" ").at(-1) ?? ""
  // What a person sees: the tab is selected and the panel on screen lists the files.
  checks["committedTabSwitchesOnAClick"] = await eventually(
    "the committed tab to show its files",
    () =>
      committedTab.getAttribute("aria-selected") === "true" &&
      shownPanel()?.querySelector(`[data-file-row="${attr(firstCommitted)}"]`) != null
  )
  // Once the closing panel is gone, the detail's handle (which its Reload button and the
  // reload on focus use) must be the diff on screen. A window that is not drawn keeps the
  // closing panel (it waits for an animation frame), so this is only waited for briefly.
  await eventually("the closing tab panel to go", () => all('[role="tabpanel"]').length === 1, 3000)
  const held = detailDiffView.get()?.probe.scroller()
  checks["detailHoldsTheShownDiff"] = held != null && shownPanel()?.contains(held) === true
  report["afterTabSwitch"] = {
    panels: all('[role="tabpanel"]').length,
    handle: detailDiffView.get() !== null,
  }
  view = await nextDetailView(uncommittedView)
  compareFiles("branchDiff", view, branch.files, checks, report)

  await sessionsAndInfoTabs(router, queryClient, repository.id, samplePaths, checks, report)

  log("detail: the main checkout's uncommitted changes, a staged rename among them")
  view = await openDetail(router, repository.id, { branch: "main", tab: "uncommitted" })
  compareFiles("uncommittedMainDiff", view, uncommittedMain.files, checks, report)

  log("detail: a staged rename over the size limit")
  view = await openDetail(router, repository.id, { branch: "feat/rename", tab: "uncommitted" })
  compareFiles("uncommittedOverLimitDiff", view, uncommittedOverLimit.files, checks, report)
  await checkOverLimit(view, uncommittedOverLimit.tooLarge, checks, report)

  log("detail: a detached checkout")
  const detached = manifest.locations.find((location) => location.branch === null)
  if (detached !== undefined) {
    view = await openDetail(router, repository.id, { location: detached.path })
    const state = view.probe.state()
    report["detachedDiff"] = describeFiles(state.files)
    checks["detachedCheckoutShowsItsChanges"] =
      state.phase === "done" &&
      state.files.length ===
        (detached.counts?.staged ?? 0) +
          (detached.counts?.unstaged ?? 0) +
          (detached.counts?.untracked ?? 0)
    // Its Info tab: where it is (short) and the commit its HEAD is at; no note (it is on no
    // branch).
    const infoTab = one('[data-tab="info"]')
    if (infoTab !== null) press(infoTab)
    checks["detachedInfoShowsWhereAndItsCommit"] = await eventually(
      "the detached checkout's Info tab",
      () =>
        one(`[data-branch-info] [data-path-label="${attr(detached.path)}"]`) !== null &&
        /^[0-9a-f]{7,}$/.test(
          one("[data-branch-info] [data-detached-at] code")?.textContent ?? ""
        ) &&
        one("[data-branch-info] [data-note-description]") === null
    )
  }
}

/** The router's search, as plain fields. */
function searchOf(router: AnyRouter): Record<string, unknown> {
  const search: unknown = router.state.location.search
  return typeof search === "object" && search !== null
    ? Object.fromEntries(Object.entries(search))
    : {}
}

/** A branch's row, found again each time it is wanted. */
const branchRow = (name: string) => () => one(`[data-branch-row="${attr(name)}"]`)
/** A row's column of changes: the one just before its "…" (where it is checked out is before it). */
const changesColumn = (row: HTMLElement | null) =>
  row?.querySelector("[data-row-menu]")?.previousElementSibling
const agentCard = () => one('[data-branch-card="agent/a"]')
/** A dialog of any kind (an operation's, a confirmation). */
const DIALOG = '[role="dialog"], [role="alertdialog"]'

/**
 * Whether a menu's box is beside the pointer that opened it: a right-click menu opens to the
 * pointer's right (or, without the room, to its left), so one edge is where the pointer was.
 */
function besidePointer(box: DOMRect | undefined, pointer: Spot | undefined) {
  if (box === undefined || pointer === undefined) return false
  return Math.abs(box.left - pointer.x) <= 3 || Math.abs(box.right - pointer.x) <= 3
}

/** Whether `spot` is at least 8px off `box` (its shadow included). */
const offBox = (spot: Spot, box: DOMRect) =>
  spot.x < box.left - 8 || spot.x > box.right + 8 || spot.y < box.top - 8 || spot.y > box.bottom + 8

/** A box for the report, in whole px. */
const boxOf = (box: DOMRect | undefined) =>
  box === undefined
    ? null
    : [box.left, box.top, box.right, box.bottom].map((edge) => Math.round(edge))

/**
 * A press anywhere on a branch's row but its controls opens the branch, as its name does
 * (row-press.ts): agent/a's padding at both ends, the room after its name and before its count of
 * changes, its folder icon and that count (it only has a tooltip); chore/merged's "merged" mark and
 * its "not checked out"; and the detached checkout's own row, its second line too. The controls
 * on agent/a's row do their own thing and open nothing: its path copies, its "…" opens the menu
 * (whose "Copy branch name" copies), a press in its name's hover card, and the press that closes
 * its right-click menu (on the menu's backdrop, over the row). The control: the same presses with
 * the name not marked as the row's primary open nothing. This sample has no pull request and no
 * session, so neither mark is pressed here (sessions-ui presses a count).
 */
async function rowPresses(
  router: AnyRouter,
  repoId: number,
  manifest: Manifest,
  checks: Checks,
  report: Report
) {
  log("a press on a branch's row, beside its controls, opens the branch")
  const listPath = router.state.location.pathname
  const rowCount = all("[data-branch-row]").length
  const onTheList = () => router.state.location.pathname === listPath
  const backToTheList = async () => {
    await go(router, "/repos/$repoId", { repoId: String(repoId) })
    await required("the branch list again", () => all("[data-branch-row]").length === rowCount)
  }
  const opened = (search: Record<string, string>) => () =>
    router.state.location.pathname.endsWith("/branch") &&
    Object.entries(search).every(([field, value]) => searchOf(router)[field] === value)
  // The branch page the last press opened gone, not only the router back on the list.
  const listShown = () => onTheList() && one("[data-branch-tabs]") === null
  const agent = await pressSpots({
    ready: listShown,
    row: branchRow("agent/a"),
    spots: (row) => ({
      leftPadding: fromLeft(row, 4),
      rightPadding: fromRight(row, 4),
      afterTheName: fromRight(row.querySelector("[data-branch-link]")?.parentElement, 4),
      folderIcon: middleOf(row.querySelector("[data-path-label]")?.previousElementSibling),
      changesRoom: fromLeft(changesColumn(row), 4),
      changes: middleOf(changesColumn(row)?.firstElementChild),
    }),
    happened: opened({ branch: "agent/a" }),
    restore: backToTheList,
  })
  const merged = await pressSpots({
    ready: listShown,
    row: branchRow("chore/merged"),
    spots: (row) => ({
      mergedMark: middleOf(row.querySelector("[data-against-base]")),
      notCheckedOut: fromLeft(changesColumn(row)?.previousElementSibling, 8),
    }),
    happened: opened({ branch: "chore/merged" }),
    restore: backToTheList,
  })
  const detachedPath = manifest.locations.find((location) => location.branch === null)?.path ?? ""
  const detached = await pressSpots({
    ready: listShown,
    row: () => one(`[data-location-row="${attr(detachedPath)}"]`),
    spots: (row) => ({
      leftPadding: fromLeft(row, 4),
      rightPadding: fromRight(row, 4),
      secondLine: fromLeft(row.querySelector("a[data-row-primary]")?.nextElementSibling, 8),
      changesRoom: fromLeft(changesColumn(row), 4),
    }),
    happened: opened({ location: detachedPath }),
    restore: backToTheList,
  })
  report["rowPresses"] = { agent, merged, detached }
  checks["aPressOnABranchRowBesideItsControlsOpensTheBranch"] =
    everyPressHappened(agent) && everyPressHappened(merged)
  checks["aPressOnACheckoutsOwnRowBesideItsLinkOpensIt"] = everyPressHappened(detached)

  log("a branch row's controls do their own thing, and do not open the branch")
  await eventually("the last branch opened to go", listShown, 5000)
  const agentRow = branchRow("agent/a")
  await intoView(agentRow())
  const agentPath = manifest.branches["agent/a"]?.location ?? ""
  const copied: Array<string> = []
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  let pathCopies = false
  let pathStays = false
  let menuOpens = false
  let menuStays = false
  let itemCopies = false
  let itemStays = false
  try {
    const path = agentRow()?.querySelector<HTMLElement>("[data-path-label]") ?? null
    if (path !== null) press(path)
    pathCopies = await eventually("the path copied", () => copied.at(-1) === agentPath, 3000)
    pathStays = await holdsFor(onTheList)
    // Its "Copied" tooltip stays until the pointer leaves; gone, it covers no spot pressed below.
    if (path !== null) leave(path)
    const tipGone = () => one("[data-slot=tooltip-content]") === null
    if (!(await pollUntil(tipGone, 2000)) && path !== null) pressKey("Escape", path)
    await eventually("the path's tooltip to close", tipGone, 3000)
    await noMenuOpen()
    const menuButton = agentRow()?.querySelector<HTMLElement>("[data-row-menu]") ?? null
    if (menuButton !== null) press(menuButton)
    menuOpens = await eventually("agent/a's menu", () => openMenuItem("copy-branch") !== null)
    menuStays = await holdsFor(onTheList)
    const item = openMenuItem("copy-branch")
    if (item !== null) press(item)
    itemCopies = await eventually("the name copied", () => copied.at(-1) === "agent/a", 3000)
    itemStays = await holdsFor(onTheList)
    await noMenuOpen()
  } finally {
    replaceClipboard(undefined)
  }
  const link = agentRow()?.querySelector<HTMLElement>("[data-branch-link]") ?? null
  if (link !== null) hover(link)
  const cardShown = await eventually("agent/a's hover card", () => agentCard() !== null, 5000)
  const inCard = agentCard()?.querySelector<HTMLElement>("p") ?? null
  if (inCard !== null) press(inCard)
  const cardStays = inCard !== null && (await holdsFor(onTheList))
  if (link !== null) leave(link)
  await eventually("the hover card to close", () => agentCard() === null, 5000)
  // A right-click menu is modal: a press anywhere else first meets its backdrop (Base UI's), which
  // closes it on the button going down; the click that follows is not the row's. The menu can be
  // in the page before it is in its place (a run found it over the row's left end, where only the
  // window's corner, before it is placed, would put it), so its place, beside the pointer, is
  // waited for, and the point pressed is one of the row's off the menu: a press on the menu picks
  // an item (that run's opened an operation's preview).
  await noMenuOpen()
  const menuRow = agentRow()
  const pointer = middleOf(menuRow)
  if (menuRow !== null) rightClick(menuRow)
  const rightClickMenu = await eventually(
    "agent/a's right-click menu",
    () => openMenuActions().length > 0
  )
  const menuBox = () => one('[role="menu"][data-open]')?.getBoundingClientRect()
  const placed = await eventually(
    "the right-click menu in its place",
    () => besidePointer(menuBox(), pointer),
    3000
  )
  await animationsEnded(1000)
  const shownBox = menuBox()
  const nameEnd = menuRow?.querySelector("[data-branch-link]")?.parentElement
  const offTheMenu = Object.entries({
    leftPadding: fromLeft(menuRow, 4),
    afterTheName: fromRight(nameEnd, 4),
    rightPadding: fromRight(menuRow, 4),
  }).find(([, spot]) => spot !== undefined && shownBox !== undefined && offBox(spot, shownBox))
  const closeAt = offTheMenu?.[1]
  const closeHit = closeAt === undefined ? null : hitAt(closeAt)
  const inMenu = closeHit?.closest('[role="menu"]') != null
  if (closeAt !== undefined && !inMenu) pressAt(closeAt)
  const menuCloses =
    rightClickMenu &&
    closeAt !== undefined &&
    !inMenu &&
    (await eventually(
      "the right-click menu to close",
      () => one('[role="menu"][data-open]') === null,
      3000
    ))
  const nothingOpens = await holdsFor(() => onTheList() && one(DIALOG) === null)
  await noMenuOpen()
  const closing = {
    placed,
    menuBox: boxOf(shownBox),
    spot: offTheMenu?.[0] ?? null,
    hit: named(closeHit),
    onTheRow: closeHit !== null && menuRow?.contains(closeHit) === true,
    inMenu,
    menuCloses,
    nothingOpens,
  }
  report["rowOwnControls"] = {
    path: { pathCopies, pathStays },
    menu: { menuOpens, menuStays, itemCopies, itemStays },
    card: { cardShown, cardStays },
    closing,
  }
  checks["aBranchRowsPathCopiesAndDoesNotOpenTheBranch"] = pathCopies && pathStays
  checks["aBranchRowsMenuAndItsItemDoTheirOwnThingNotTheRows"] =
    menuOpens && menuStays && itemCopies && itemStays
  checks["aPressInABranchsHoverCardDoesNotOpenIt"] = cardShown && cardStays
  checks["thePressThatClosesARowsMenuMeetsItsBackdropAndOpensNothing"] =
    closeAt !== undefined && !closing.onTheRow && !inMenu && menuCloses && nothingOpens

  log("the control: the same presses on a row with no primary open nothing")
  // Started once nothing the steps above opened is in the page (a closed menu can stay in it a
  // while) and both spots are the row's: a spot something else covers is not pressed.
  const control = await pressedWithoutPrimary({
    row: agentRow,
    points: (shown) => [fromLeft(shown, 4), fromLeft(changesColumn(shown), 4)],
    stays: () => onTheList() && one(DIALOG) === null,
    ready: () => one(`[role="menu"], ${DIALOG}`) === null,
  })
  report["rowPressControl"] = control ?? "no primary to unmark"
  checks["rowPressControlWithoutAPrimaryOpensNothing"] =
    control !== undefined && control.onTheRow && control.stays
  // A dialog a press above opened by mistake would stay over every step after this one.
  const leftOpen = one(DIALOG)
  report["rowPressLeftOpen"] = named(leftOpen)
  if (leftOpen !== null) {
    pressKey("Escape", leftOpen)
    await eventually("the dialog left open to close", () => one(DIALOG) === null, 3000)
  }
  if (!onTheList()) await backToTheList()
}

/**
 * A branch page's Sessions and Info tabs (feat/login, which has a note and no sessions: none are
 * scanned in this self-test): the tabs' count, the empty list, the note edited in place and
 * read back after the page is left and the notes read again, where it is checked out (short;
 * whole on hover; copied on click, never to the real clipboard), and both tabs' cards on the
 * line the tabs start on.
 */
async function sessionsAndInfoTabs(
  router: AnyRouter,
  queryClient: QueryClient,
  repositoryId: number,
  samplePaths: ReadonlyArray<string>,
  checks: Checks,
  report: Report
) {
  log("detail: the Sessions tab")
  const sessionsTab = one('[data-tab="sessions"]')
  if (sessionsTab === null) throw new Error("the branch detail has no Sessions tab")
  // Its count is read with the page: 0 here, once read.
  const count = () => sessionsTab.querySelector(".tabular-nums")?.textContent
  checks["sessionsTabCountsNone"] = await eventually(
    "the Sessions tab's count",
    () => count() === "0"
  )
  // Control: the same reading, held against a count of 1, is judged wrong.
  checks["sessionsTabCountControlSeesAWrongCount"] = count() !== undefined && count() !== "1"
  press(sessionsTab)
  const emptyCard = () => one('[data-branch-sessions="feat/login"] [data-state="empty"]')
  const emptyShown = () =>
    sessionsTab.getAttribute("aria-selected") === "true" &&
    emptyCard() !== null &&
    one('[data-branch-sessions="feat/login"] [data-action="all-sessions"]') !== null
  checks["sessionsTabShowsTheEmptyState"] = await eventually(
    "the Sessions tab's empty state",
    emptyShown
  )
  // Control: with the card's mark off for a moment, the same judgement sees no empty state.
  checks["sessionsTabEmptyControlSeesItGone"] = whileMarked(
    emptyCard(),
    "data-state",
    "list",
    () => !emptyShown()
  )
  const sessionsLine = onTheLine(emptyCard())
  report["sessionsTabLine"] = sessionsLine
  checks["sessionsTabStartsOnTheLine"] = lined(sessionsLine)
  checks["sessionsTabLineControlSeesItOff"] = offTheLineControl(
    one("[data-branch-sessions]"),
    emptyCard
  )
  checks["noDiffViewOnTheSessionsTab"] = await eventually(
    "the diff view to go",
    () => detailDiffView.get() === null,
    3000
  )

  log("detail: the Info tab")
  const infoTab = one('[data-tab="info"]')
  if (infoTab === null) throw new Error("the branch detail has no Info tab")
  press(infoTab)
  const field = () => asInput(one('[data-branch-info] [data-note-description="feat/login"]'))
  checks["noteShownInTheInfoTab"] = await eventually(
    "the note in the Info tab",
    () => field()?.value === "Login form, first pass"
  )
  // The note's text box is the box: on the line, with no frame around it.
  const infoLine = onTheLine(field())
  report["infoTabLine"] = infoLine
  checks["infoTabStartsOnTheLine"] = lined(infoLine)
  checks["infoTabLineControlSeesItOff"] = offTheLineControl(one("[data-branch-info]"), field)
  const frames = framesAround(field())
  report["infoNoteFrames"] = frames.length
  checks["infoNoteIsTheBoxWithNoFrameAroundIt"] = frames.length === 1 && frames[0] === field()
  // Control: with a frame drawn round the note's part for the moment (a card, as the field
  // had before), the same count sees two.
  checks["infoNoteFrameControlSeesACardAroundIt"] =
    whileStyled(
      one('[data-branch-info] [data-info-part="note"]'),
      "border",
      "1px solid",
      () => framesAround(field()).length === 2
    ) === true
  // Two columns, their headings and boxes on one line; one column, the note first, when the
  // tab is held to a narrow window's width (no script can resize the window).
  const wide = infoColumns()
  const panel = one("[data-branch-info]")?.closest<HTMLElement>('[role="tabpanel"]') ?? null
  const narrow = whileStyled(panel, "max-width", "620px", infoColumns)
  report["infoColumns"] = { wide, narrow }
  checks["infoColumnsSideBySideTopsLevel"] = sideBySide(wide)
  checks["infoColumnsStackNoteFirstWhenNarrow"] = stacked(narrow)
  // Control: the side-by-side judgement, on the narrow layout, is judged wrong.
  checks["infoColumnsControlSeesNarrowNotSideBySide"] = narrow !== undefined && !sideBySide(narrow)
  report["statusOnTheInfoTab"] = statusShown()
  checks["noStatusOnTheInfoTab"] = statusShown().length === 0

  const loginPath =
    samplePaths.find((path) => one(`[data-branch-info] [data-path-label="${attr(path)}"]`)) ?? ""
  const where = await checkPathLabel(
    one(`[data-branch-info] [data-path-label="${attr(loginPath)}"]`),
    loginPath,
    samplePaths
  )
  report["infoTabPath"] = where.report
  checks["infoTabShowsNoWholePath"] = where.noWholePathOnThePage
  checks["infoTabPathHoverShowsTheWholePath"] = where.hoverShowsTheWholePath
  checks["infoTabPathClickCopiesTheWholePath"] = where.clickCopiesTheWholePath
  // Control: what was copied, held against the short label on the page, is judged wrong.
  const copied = where.report.copied ?? []
  checks["infoTabPathCopyControlSeesTheShortLabelWrong"] =
    copied.length === 1 &&
    typeof where.report.shortText === "string" &&
    copied[0] !== where.report.shortText

  const edited = NOTE_EDITED
  const before = field()?.value
  const input = field()
  if (input !== null) report["infoTyping"] = type(input, edited)
  const savedHere = await eventually("the note edited in the Info tab to be saved", async () =>
    (await backend.branchNotes(repositoryId)).some(
      (note) => note.branch === "feat/login" && note.description === edited
    )
  )
  // Read back: away to the list, the notes forgotten, then the tab again.
  await go(router, "/repos/$repoId", { repoId: String(repositoryId) })
  await required("the branch list", () => one('[data-branch-row="feat/login"]') !== null)
  queryClient.removeQueries({ queryKey: queryKeys.notes(localRepo(repositoryId)) })
  await within(
    "the navigation to the Info tab",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(repositoryId) },
      search: { branch: "feat/login", tab: "info" },
    }),
    NAVIGATION_MS
  )
  const readBack = await eventually("the note read back", () => field()?.value === edited)
  report["infoNote"] = { savedHere, readBack, shown: field()?.value }
  checks["noteEditedInTheInfoTabIsSavedAndReadBack"] = savedHere && readBack
  // Control: the same two readings, held against the text before the edit, are judged wrong.
  const kept = (await backend.branchNotes(repositoryId)).some(
    (note) => note.branch === "feat/login" && note.description === before
  )
  checks["noteReadBackControlSeesTheOldTextGone"] =
    before !== undefined && before !== edited && !kept && field()?.value !== before

  log("detail: the note saved on ⌘↩, and not on Enter (which starts another line)")
  const box = field()
  if (box === null) throw new Error("the Info tab has no note field")
  typeIn(box, NOTE_LAST)
  const savedAs = async (text: string) =>
    (await backend.branchNotes(repositoryId)).some(
      (note) => note.branch === "feat/login" && note.description === text
    )
  // Control first: a plain Enter leaves the field where it is and saves nothing.
  pressKey("Enter", box)
  await sleep(300)
  const enterKept = document.activeElement === box && !(await savedAs(NOTE_LAST))
  box.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true })
  )
  const commandSaved = await eventually("the note saved on ⌘↩", () => savedAs(NOTE_LAST))
  report["noteKeys"] = { enterKept, commandSaved, left: document.activeElement !== box }
  checks["noteSavedOnCommandEnter"] = commandSaved && document.activeElement !== box
  checks["noteEnterControlNeitherLeavesNorSaves"] = enterKept

  log("the list: a note of several lines, one line in the hover card, the rows as high")
  await go(router, "/repos/$repoId", { repoId: String(repositoryId) })
  await required("the branch list", () => one('[data-branch-link="feat/login"]') !== null)
  const link = one('[data-branch-link="feat/login"]')
  if (link !== null) hover(link)
  const noteLine = () => one('[data-branch-card="feat/login"] [data-note-line]')
  const firstLine = NOTE_LAST.split("\n")[0] ?? ""
  const oneLine = await eventually(
    "the note's first line in the hover card",
    () => noteLine()?.textContent === `${firstLine}…` && noteLine()?.dataset["noteLine"] === "more"
  )
  const height = (branch: string) =>
    one(`[data-branch-row="${branch}"]`)?.getBoundingClientRect().height
  const shownLine = noteLine()
  const lineHeight =
    shownLine === null ? 0 : Number.parseFloat(getComputedStyle(shownLine).lineHeight)
  report["noteInTheList"] = {
    card: noteLine()?.textContent,
    cardLineHeight: lineHeight,
    cardNoteHeight: shownLine?.getBoundingClientRect().height,
    rows: { "feat/login": height("feat/login"), "agent/a": height("agent/a") },
  }
  checks["noteOfSeveralLinesTakesOneInTheList"] =
    oneLine &&
    shownLine !== null &&
    shownLine.getBoundingClientRect().height <= lineHeight + 0.5 &&
    height("feat/login") !== undefined &&
    height("feat/login") === height("agent/a")
  // Control: the note as saved (all its lines) is not what the card shows.
  checks["noteInTheListControlSeesTheWholeNoteDiffer"] =
    (await savedAs(NOTE_LAST)) && noteLine()?.textContent !== NOTE_LAST
  if (link !== null) leave(link)
  await eventually("the hover card to close", () => noteLine() === null, 5000)
}

/** The note typed on the Info tab and left (saved on blur): two lines. */
const NOTE_EDITED = "Login form, second pass\nThe error states are still to do"
/** The note typed next and saved on ⌘↩; the one the second launch finds. */
const NOTE_LAST = "Login form, third pass\nThe error states are still to do"

/**
 * The elements from `element` up to the Info tab's view that draw a frame (a border on some
 * side): the note's text box must be the only one round itself.
 */
function framesAround(element: HTMLElement | null): Array<HTMLElement> {
  const frames: Array<HTMLElement> = []
  for (let node = element; node !== null; node = node.parentElement) {
    const style = getComputedStyle(node)
    const sides = ["Top", "Right", "Bottom", "Left"] as const
    if (
      sides.some(
        (side) =>
          Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 &&
          style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none"
      )
    )
      frames.push(node)
    if (node.hasAttribute("data-branch-info")) break
  }
  return frames
}

/** `judge` with one style property of `element` set for the moment, then put back. */
function whileStyled<T>(
  element: HTMLElement | null,
  property: string,
  value: string,
  judge: () => T
): T | undefined {
  if (element === null) return undefined
  const was = element.style.getPropertyValue(property)
  element.style.setProperty(property, value)
  try {
    return judge()
  } finally {
    if (was === "") element.style.removeProperty(property)
    else element.style.setProperty(property, was)
  }
}

const rectOf = (element: Element) => element.getBoundingClientRect()
const at = (value: number) => Number(value.toFixed(2))

/** Where the Info tab's two parts are: their headings, their boxes, their edges. */
function infoColumns() {
  const note = one('[data-branch-info] [data-info-part="note"]')
  const facts = one('[data-branch-info] [data-info-part="facts"]')
  const noteHead = note?.querySelector("h2")
  const factsHead = facts?.querySelector("h2")
  const noteBox = note?.querySelector("textarea")
  const card = facts?.querySelector('[data-scroll-key="info:facts"]')
  if (
    note === null ||
    facts === null ||
    noteHead == null ||
    factsHead == null ||
    noteBox == null ||
    card == null
  )
    return undefined
  return {
    headings: [at(rectOf(noteHead).top), at(rectOf(factsHead).top)],
    boxes: [at(rectOf(noteBox).top), at(rectOf(card).top)],
    note: {
      left: at(rectOf(note).left),
      right: at(rectOf(note).right),
      bottom: at(rectOf(note).bottom),
    },
    facts: {
      left: at(rectOf(facts).left),
      top: at(rectOf(facts).top),
      width: at(rectOf(facts).width),
    },
  }
}
type InfoColumns = ReturnType<typeof infoColumns>

/** Side by side: headings and boxes level, the details 360px wide, right of the note. */
const sideBySide = (found: InfoColumns) =>
  found !== undefined &&
  Math.abs((found.headings[0] ?? 0) - (found.headings[1] ?? 1)) <= 0.5 &&
  Math.abs((found.boxes[0] ?? 0) - (found.boxes[1] ?? 1)) <= 0.5 &&
  Math.abs(found.facts.width - 360) <= 0.5 &&
  found.facts.left >= found.note.right + 8

/** One column: the details under the note, from the same left edge. */
const stacked = (found: InfoColumns) =>
  found !== undefined &&
  found.facts.top >= found.note.bottom &&
  Math.abs(found.facts.left - found.note.left) <= 0.5

/**
 * The file cut to its header shows its size, and loads whole: the new name of a staged rename,
 * which the Uncommitted diff shows as an added file (it finds no renames). Through its Load
 * button when the window is drawn; a window that is not drawn (the screen locked) renders no
 * items, so the check then calls what the button calls and skips what needs drawing.
 */
async function checkOverLimit(view: DiffViewHandle, path: string, checks: Checks, report: Report) {
  const before = entryFor(view.probe.state(), path)
  view.revealFile(path)
  const host = () => view.probe.renderedItems().find((item) => item.id === before?.itemId)?.element
  const button = () => host()?.querySelector<HTMLButtonElement>("[data-diff-load-full]") ?? null
  const drawn = await eventually(
    "the over-limit file's header to be drawn",
    () => button() !== null,
    3000
  )
  const note = host()?.querySelector('[data-diff-note="tooLarge"]')?.textContent ?? ""
  if (drawn) button()?.click()
  else void view.probe.loadFull(path)
  const loaded = await eventually(
    "the over-limit file to load in full",
    () => entryFor(view.probe.state(), path)?.fullLoad.state === "loaded",
    30_000
  )
  const after = entryFor(view.probe.state(), path)
  report["overLimitFile"] = {
    drawn,
    kindBefore: before?.kind,
    patchBytes: before?.patchBytes,
    note,
    loaded,
    kindAfter: after?.kind,
    status: after?.status,
    previousPath: after?.previousPath,
    lines: [after?.added, after?.removed],
  }
  const sized = before?.kind === "tooLarge" && (before.patchBytes ?? 0) > 1_000_000
  if (drawn) checks["overLimitFileShowsItsSize"] = sized && /MB diff/.test(note)
  else {
    checks["overLimitFileKnowsItsSize"] = sized
    skip(report, "overLimitFileShowsItsSize")
  }
  checks["overLimitFileLoadsWhole"] =
    loaded &&
    after?.kind === "text" &&
    after.status === "added" &&
    after.previousPath === null &&
    after.added > 0
}

/** Records a check that could not run because the window is not being drawn. */
function skip(report: Report, name: string) {
  const skipped = report["skipped"]
  report["skipped"] = Array.isArray(skipped) ? [...skipped.map(String), name] : [name]
}

/**
 * The second launch, on the first one's database, with `doomed` gone from disk: it is
 * listed as missing; it is archived (from its own page, which is left), restored with
 * its notes, archived again and deleted for good with them. The sample is archived too,
 * is not read from git while archived, and comes back with its notes by adding one of its
 * paths again.
 */
async function archivePhase(router: AnyRouter, manifest: Manifest, checks: Checks, report: Report) {
  log("a missing repository")
  const listed = await ask("the repository list", backend.repoList())
  const doomed = listed.find((repo) => repo.path === manifest.doomed)
  const repository = listed.find((repo) => repo.path === manifest.repo)
  report["listed"] = listed.map(({ path, missing }) => ({ path, missing }))
  if (doomed === undefined || repository === undefined)
    throw new Error("the first launch did not leave both repositories in the list")
  checks["missingRepositoryStillListed"] = doomed.missing && !repository.missing
  await go(router, "/")
  await required("the missing repository in the sidebar", () => sidebarItem(doomed.path) !== null)
  checks["sidebarMarksItMissing"] =
    sidebarItem(doomed.path)?.dataset["missing"] === "true" &&
    sidebarItem(doomed.path)?.querySelector('[data-badge="missing"]') !== null
  sidebarItem(doomed.path)?.querySelector("a")?.click()
  checks["pageSaysItIsMissing"] = await eventually(
    "the missing repository's page",
    () => one('[data-state="missing"]') !== null
  )
  // Its folder is gone: the page names it short, the whole path on hover.
  checks["missingPageShowsThePathShort"] =
    pathsShownWhole([doomed.path]).length === 0 &&
    one(`[data-state="missing"] [data-path-label="${attr(doomed.path)}"]`) !== null
  const sampleNote = async () =>
    (await ask("the sample's notes", backend.branchNotes(repository.id))).some(
      (note) => note.branch === "feat/login" && note.description === NOTE_LAST
    )
  checks["notesSurviveARestart"] = await sampleNote()

  // A note on the missing repository, to follow through the archive and out of it.
  const doomedNote = { branch: "main", description: "Kept while archived" }
  await ask(
    "a note on the missing repository",
    backend.branchNoteSet(doomed.id, doomedNote.branch, doomedNote.description)
  )
  const doomedHasItsNote = async () =>
    (await ask("the missing repository's notes", backend.branchNotes(doomed.id))).some(
      (note) => note.branch === doomedNote.branch && note.description === doomedNote.description
    )

  log("archiving the shown repository from the sidebar")
  await archiveFromSidebar(doomed.path)
  checks["archivingTakesItOutOfTheList"] = await eventually(
    "the archived repository to leave the sidebar",
    () => sidebarItem(doomed.path) === null
  )
  checks["archivingTheShownRepositoryLeavesItsPage"] = await eventually(
    "the app to leave the archived repository's page",
    () => router.state.location.pathname === "/"
  )
  checks["archiveCountShowsIt"] = await eventually(
    "the archive count to be 1",
    () => archiveLink()?.dataset["count"] === "1"
  )
  checks["archivingKeepsNotes"] = await doomedHasItsNote()

  log("restoring from the archive")
  archiveLink()?.click()
  await required("the archive page to list it", () => archivedRow(doomed.path) !== null)
  checks["archiveSaysItIsMissing"] =
    archivedRow(doomed.path)?.textContent.includes("missing") === true
  await fromRowMenu(archivedRow(doomed.path), "restore-repository", "the archived row")
  checks["restoringPutsItBack"] = await eventually(
    "the restored repository in the sidebar",
    () => sidebarItem(doomed.path) !== null && archiveLink()?.dataset["count"] === "0"
  )
  checks["restoringOpensIt"] = await eventually(
    "the restored repository's page",
    () =>
      router.state.location.pathname === `/repos/${doomed.id}` &&
      one('[data-state="missing"]') !== null
  )
  checks["restoringKeepsNotes"] = await doomedHasItsNote()

  log("archiving another repository")
  await archiveFromSidebar(repository.path)
  checks["archivingAnotherRepositoryStaysOnThePage"] =
    (await eventually(
      "the sample to leave the sidebar",
      () => sidebarItem(repository.path) === null
    )) && router.state.location.pathname === `/repos/${doomed.id}`
  const archivedOverview = await ask("the archived overview", backend.repoOverview(repository.id))
  report["archivedOverview"] = {
    gitMs: archivedOverview.gitMs,
    locations: archivedOverview.locations.length,
    branches: archivedOverview.branches.length,
  }
  checks["archivedRepositoryIsNotReadFromGit"] =
    archivedOverview.gitMs === 0 &&
    archivedOverview.locations.length === 0 &&
    archivedOverview.repository.archivedAt !== null
  await go(router, "/repos/$repoId", { repoId: String(repository.id) })
  checks["archivedRepositoryPageSaysSo"] = await eventually(
    "the archived repository's page",
    () => one('[data-state="archived"]') !== null
  )

  log("two archived repositories")
  await archiveFromSidebar(doomed.path)
  await required("the archive count to be 2", () => archiveLink()?.dataset["count"] === "2")
  archiveLink()?.click()
  await required("the archive page to list both", () => all("[data-archived-row]").length === 2)
  const archiveOrder = all("[data-archived-row]").map((row) => row.dataset["archivedRow"])
  report["archiveOrder"] = archiveOrder
  checks["archiveListsTheLatestFirst"] =
    JSON.stringify(archiveOrder) === JSON.stringify([doomed.path, repository.path])
  const archivePaths = pathsShownWhole([doomed.path, repository.path])
  report["archiveShowsWhole"] = archivePaths
  checks["archiveShowsNoWholePath"] = archivePaths.length === 0

  log("adding an archived path again")
  const alias = manifest.aliases[1] ?? manifest.repo
  await addThroughSidebar(alias)
  const notice = one('[data-add-notice="info"]')?.textContent ?? ""
  const active = await ask("the repository list", backend.repoList())
  report["afterAddingAgain"] = { notice, listed: active.map((repo) => repo.path) }
  checks["addingAnArchivedPathRestoresIt"] =
    /restored/.test(notice) &&
    active.length === 1 &&
    active[0]?.id === repository.id &&
    (await eventually(
      "the sample back in the sidebar",
      () => sidebarItem(repository.path) !== null
    ))
  checks["addingAgainKeepsNotes"] = await sampleNote()
  checks["addingAgainOpensItsBranches"] = await eventually(
    "the restored sample's branch list",
    () =>
      router.state.location.pathname === `/repos/${repository.id}` &&
      all("[data-branch-row]").length === Object.keys(manifest.branches).length
  )

  log("deleting for good")
  archiveLink()?.click()
  await required(
    "the archive page to list the missing repository",
    () => archivedRow(doomed.path) !== null
  )
  await fromRowMenu(archivedRow(doomed.path), "delete-repository", "the archived row")
  await required("the delete dialog", () => one('[data-dialog="delete-repository"]') !== null)
  const dialog = one('[data-dialog="delete-repository"]')?.textContent ?? ""
  report["deleteDialog"] = dialog
  checks["deleteDialogSaysWhatGoes"] =
    dialog.includes(`Delete ${doomed.name} permanently?`) &&
    /notes/.test(dialog) &&
    /folder on disk is not affected/.test(dialog)
  one('[data-action="confirm-delete"]')?.click()
  checks["deletingTakesItOutOfTheArchive"] = await eventually(
    "the deleted repository to leave the archive",
    async () =>
      archivedRow(doomed.path) === null &&
      one('[data-dialog="delete-repository"]') === null &&
      archiveLink()?.dataset["count"] === "0" &&
      (await backend.repoArchivedList()).length === 0
  )
  checks["deletingTakesItsNotes"] =
    (await ask("the deleted repository's notes", backend.branchNotes(doomed.id))).length === 0

  log("deleting a repository that is not archived")
  const refused = await ask(
    "refusing to delete a repository in the list",
    backend.repoDelete(repository.id).then(
      () => "",
      (error: unknown) => String(error)
    )
  )
  report["deleteRefusal"] = refused
  checks["onlyArchivedRepositoriesCanBeDeleted"] =
    /not archived/.test(refused) &&
    (await ask("the repository list", backend.repoList())).some((repo) => repo.id === repository.id)
}

/**
 * The self-test of repositories, branches and locations: everything a person would do,
 * through the sidebar, the branch list and the branch detail, compared with what the
 * sample generator built. Reports every check by name; `error` lists the failed ones, or
 * says what it was waiting for when it stopped.
 */
export async function runBranchesCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: BranchesArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = {
    check: "branches",
    phase: args.phase,
    visibility: document.visibilityState,
    checks,
  }
  step = "starting"
  timeouts = []
  // The detail's lists flat, whatever the default view is: the rows counted and looked for
  // (`compareFiles`, the committed tab's first file) are the flat list's.
  setPreference("fileList", "list")
  const run = () =>
    args.phase === "archive"
      ? archivePhase(router, args, checks, report)
      : mainPhase(router, queryClient, args, checks, report)
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run,
    what: `the ${args.phase} phase to finish`,
    limitMs: PHASE_MS,
  })
  if (timeouts.length > 0) report["timeouts"] = timeouts
  return report
}
