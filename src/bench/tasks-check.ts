import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, trackedChecks } from "@/bench/frames"
import { checkPathLabel, hoveredPath, pathsShownWhole } from "@/bench/paths-check"
import { hover, key as pressKey, leave, press, rightClick } from "@/bench/pointer"
import { pollUntil, seconds, sleep, within } from "@/bench/wait"
import { setPreference } from "@/features/appearance/preferences"
import type { DiffViewHandle } from "@/features/diff/session"
import { type FileEntry, entryFor } from "@/features/diff/state"
import { replaceClipboard } from "@/features/paths/clipboard"
import { answerFolderPicker } from "@/features/repos/folder-picker"
import { queryKeys } from "@/features/repos/query"
import { detailDiffView } from "@/features/tasks/detail-probe"
import { backend } from "@/lib/backend"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"

/** What bench/make-tasks-sample.mjs built, from its manifest.json. */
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

export type TasksArgs = Manifest & {
  /**
   * `main`: add the sample through the sidebar against an empty database and compare
   * every view with the manifest. `archive`: a second launch on the same database, with
   * `doomed` moved away so that it is missing (bench/tasks-selftest.mjs runs both):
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
  void backend.selftestLog(`tasks +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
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
/** A text field: the note is a wrapping one-line text area, other fields are inputs. */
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
  input.blur()
  return how
}

/** The tab panel on screen (a closing one stays in the DOM, hidden, for a frame). */
const shownPanel = () => all('[role="tabpanel"]').find((panel) => !panel.hidden)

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

/** Waits for the task detail to show a diff view other than `previous`, loaded. */
async function nextDetailView(previous: DiffViewHandle | null): Promise<DiffViewHandle> {
  await required(
    "the task detail to show a new diff view",
    () => {
      const view = detailDiffView.get()
      return view !== null && view !== previous
    },
    20_000
  )
  const view = detailDiffView.get()
  if (view === null) throw new Error("the task detail dropped its diff view")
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
    "the navigation to a task",
    router.navigate({ to: "/repos/$repoId/task", params: { repoId: String(repoId) }, search }),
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

  log("task list")
  sidebarItem(manifest.repo)?.querySelector("a")?.click()
  const branchNames = Object.keys(manifest.branches)
  const loaded = await eventually(
    "a row for every branch",
    () => all("[data-task-row]").length === branchNames.length
  )
  checks["listsEveryBranch"] = loaded
  const mismatches: Array<string> = []
  for (const [name, expected] of Object.entries(manifest.branches)) {
    const row = one(`[data-task-row="${attr(name)}"]`)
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
    one(`[data-task-row="chore/merged"] [data-against-base]`)?.textContent.startsWith("merged") ===
    true
  checks["baseIsNamed"] =
    (one("header")?.textContent ?? "").includes(`compared with ${manifest.base}`) &&
    (one('[data-task-row="main"]')?.textContent ?? "").includes("base")

  const locationMismatches: Array<string> = []
  for (const location of manifest.locations) {
    const row =
      one(`[data-task-row][data-location-path="${attr(location.path)}"]`) ??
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
  checks["taskListShowsNoWholePath"] = header.noWholePathOnThePage
  checks["pathHoverShowsTheWholePath"] = header.hoverShowsTheWholePath
  checks["sidebarRowShowsNoPathOnHover"] = sidebarLink != null && sidebarHover === undefined
  checks["pathClickCopiesTheWholePath"] = header.clickCopiesTheWholePath
  checks["pathTooltipShowsItUncut"] = header.tooltipShowsItUncut
  checks["pathLabelDoesNotMove"] = header.nothingMovesOnHoverOrCopy

  log("notes, in the task's drawer")
  // The note and status are edited in the drawer the row's menu opens ("Details and note…").
  await fromRowMenu(one('[data-task-row="feat/login"]'), "task-details", "the feat/login row")
  const inDrawer = (selector: string) => one(`[data-drawer="task"] ${selector}`)
  await required(
    "the task's drawer",
    () => inDrawer('[data-note-description="feat/login"]') !== null
  )
  const description = asInput(inDrawer('[data-note-description="feat/login"]'))
  if (description !== null) report["typing"] = type(description, "Login form, first pass")
  const statusTrigger = inDrawer('[data-note-status="feat/login"]')
  statusTrigger?.click()
  await eventually("the status options", () => all('[role="option"]').length > 0)
  all('[role="option"]')
    .find((option) => option.textContent.trim() === "In progress")
    ?.click()
  const saved = await eventually("the note and status to be saved", async () => {
    const note = (await backend.taskNotes(repository.id)).find((n) => n.branch === "feat/login")
    return note?.description === "Login form, first pass" && note.status === "inProgress"
  })
  report["notes"] = await ask("the notes", backend.taskNotes(repository.id))
  checks["noteAndStatusAreSaved"] = saved
  // In the list a status is a mark on the row, named for screen readers and on hover.
  checks["statusShowsInTheList"] = await eventually(
    "the status in the list",
    () =>
      one('[data-task-row="feat/login"] [data-task-status="inProgress"]')?.getAttribute(
        "aria-label"
      ) === "In progress" && statusTrigger?.textContent.includes("In progress") === true
  )
  inDrawer('[data-slot="sheet-close"]')?.click()
  checks["drawerCloses"] = await eventually(
    "the drawer to close",
    () => one('[data-drawer="task"]') === null,
    5000
  )

  log("a row's menu: hidden until wanted, the same from its button and a right-click")
  const agentRow = one('[data-task-row="agent/a"]')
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
  const loginLink = one('[data-task-link="feat/login"]')
  const loginPath = manifest.branches["feat/login"]?.location ?? ""
  if (loginLink !== null) hover(loginLink)
  const card = () => one('[data-task-card="feat/login"]')
  checks["hoverCardShowsTheRest"] = await eventually("the task's hover card", () => {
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

  log("focus refetch")
  const key = queryKeys.overview(repository.id)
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
  one('[data-task-link="feat/login"]')?.click()
  let view = await nextDetailView(previous)
  const { uncommitted, uncommittedMain, uncommittedOverLimit, branch } = manifest.diffs
  compareFiles("uncommittedDiff", view, uncommitted.files, checks, report)
  checks["opensOnTheUncommittedTab"] =
    one('[data-tab="uncommitted"]')?.getAttribute("aria-selected") === "true"
  checks["untrackedBinaryShownAsBinary"] = uncommitted.binary.every(
    (path) => entryFor(view.probe.state(), path)?.kind === "binary"
  )
  // The detail's header shows the note as text (edited in its drawer).
  checks["noteShownInDetail"] =
    one("[data-note-text]")?.textContent.includes("Login form, first pass") === true

  log("detail: committed against the base")
  const uncommittedView = view
  const committedTab = one('[data-tab="committed"]')
  if (committedTab === null) throw new Error("the task detail has no committed tab")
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
  }
}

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
    (await ask("the sample's notes", backend.taskNotes(repository.id))).some(
      (note) => note.branch === "feat/login" && note.status === "inProgress"
    )
  checks["notesSurviveARestart"] = await sampleNote()

  // A note on the missing repository, to follow through the archive and out of it.
  const doomedNote = { branch: "main", description: "Kept while archived" }
  await ask(
    "a note on the missing repository",
    backend.taskNoteSet(doomed.id, doomedNote.branch, doomedNote.description, "blocked")
  )
  const doomedHasItsNote = async () =>
    (await ask("the missing repository's notes", backend.taskNotes(doomed.id))).some(
      (note) => note.description === doomedNote.description && note.status === "blocked"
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
  checks["addingAgainOpensItsTasks"] = await eventually(
    "the restored sample's task list",
    () =>
      router.state.location.pathname === `/repos/${repository.id}` &&
      all("[data-task-row]").length === Object.keys(manifest.branches).length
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
    (await ask("the deleted repository's notes", backend.taskNotes(doomed.id))).length === 0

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
 * The self-test of repositories, tasks and locations: everything a person would do,
 * through the sidebar, the task list and the task detail, compared with what the
 * sample generator built. Reports every check by name; `error` lists the failed ones, or
 * says what it was waiting for when it stopped.
 */
export async function runTasksCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: TasksArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = {
    check: "tasks",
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
