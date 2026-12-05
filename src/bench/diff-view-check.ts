import { type BenchControls, type DiffBenchArgs, waitFor } from "@/bench/diff-bench"
import { deepQueryCount, looksBlank, nextFrame, waitUntilHighlighted } from "@/bench/measure"
import type { DiffViewHandle } from "@/features/diff/session"
import { type FileEntry, entryFor } from "@/features/diff/state"
import { workerErrorsSoFar } from "@/features/diff/worker-pool"
import { backend } from "@/lib/backend"

/** Progress on stderr: a check that stalls should say where. */
function log(step: string) {
  void backend.selftestLog(`diff-view +${(performance.now() / 1000).toFixed(1)}s: ${step}`)
}

type RouteProbe = {
  loaded: boolean
  rows: number
  lines: number
  scrollerHeight: number
  reloadButton: boolean
}

/** What the `/diff` route showed; selftest.ts probes it before this check starts. */
export const diffRouteProbe: { result: RouteProbe | undefined } = { result: undefined }

const lines = () => deepQueryCount(document, "[data-line]")

/** Looks at the `/diff` route once it has loaded: rows, drawn lines, a diff with height. */
export async function probeDiffRoute(): Promise<RouteProbe> {
  const loaded = await waitFor(
    () => document.querySelector("[data-file-row]") !== null && lines() > 0,
    600
  )
  const code = document.querySelector('nav[aria-label="Changed files"]')?.nextElementSibling
    ?.firstElementChild
  return {
    loaded,
    rows: document.querySelectorAll("[data-file-row]").length,
    lines: lines(),
    scrollerHeight: code instanceof HTMLElement ? code.clientHeight : 0,
    reloadButton: [...document.querySelectorAll("button")].some(
      (button) => button.textContent === "Reload"
    ),
  }
}

/** A path that is certainly not inside a git checkout, for the failure state. */
const NOT_A_REPO = "/"
/** Longer than the view's interval for updating the current file after a scroll. */
const CURRENT_FILE_WAIT_MS = 400

const renderedLinesIn = (element: HTMLElement) =>
  element.shadowRoot?.querySelectorAll("[data-line]").length ?? 0

function hostOf(view: DiffViewHandle, itemId: string): HTMLElement | undefined {
  return view.probe.renderedItems().find((item) => item.id === itemId)?.element
}

/** Clicks a file in the list, as a person would, and waits for its item to render. */
async function clickRow(view: DiffViewHandle, entry: FileEntry): Promise<HTMLElement | undefined> {
  const list = document.querySelector('nav[aria-label="Changed files"] > div:last-child')
  const rowHeight = document.querySelector<HTMLElement>("[data-file-row]")?.offsetHeight ?? 0
  const index = view.probe.state().indexByPath.get(entry.path) ?? 0
  // Rows are virtualized: scroll the list so the row exists before clicking it.
  if (list instanceof HTMLElement) list.scrollTop = Math.max(0, index * rowHeight - 100)
  const row = () =>
    [...document.querySelectorAll<HTMLButtonElement>("[data-file-row]")].find(
      (button) => button.dataset["fileRow"] === entry.path
    )
  await waitFor(() => row() !== undefined, 120)
  row()?.click()
  const itemId = entry.itemId
  if (itemId === undefined) return undefined
  await waitFor(() => hostOf(view, itemId) !== undefined, 600)
  for (let frame = 0; frame < 10; frame += 1) await nextFrame()
  return hostOf(view, itemId)
}

function kindCounts(files: ReadonlyArray<FileEntry>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const file of files) counts[file.kind] = (counts[file.kind] ?? 0) + 1
  return counts
}

/** The large checkout: listing, rendering, highlighting, loading on demand, reload. */
async function checkMain(
  controls: BenchControls,
  repo: string,
  checks: Record<string, boolean>,
  report: Record<string, unknown>
) {
  const changed = await backend.diffChangedFiles(repo)
  log(`main: mounting ${repo}`)
  const view = await controls.mountView(repo, undefined)
  await view.probe.loaded()
  log("main: loaded")
  const scroller = view.probe.scroller()
  if (scroller === null) throw new Error("the view has no scroll container")
  let state = view.probe.state()
  const items = view.probe.items()
  const rendered = view.probe.renderedItems()
  report["main"] = {
    repo,
    phase: state.phase,
    error: state.error,
    changedFiles: changed.length,
    filesListed: state.files.length,
    filesInDiff: items.length,
    filesRenderedInDom: rendered.length,
    truncatedFiles: view.probe.timings()?.truncatedFiles,
    kinds: kindCounts(state.files),
  }
  checks["listsEveryChangedFile"] = state.files.length === changed.length
  checks["everyFileHasAnItem"] = items.length === state.shownFiles && state.shownFiles > 0
  checks["noRowLeftPending"] = state.files.every((file) => file.kind !== "pending")
  checks["rendersFiles"] = rendered.length > 0

  const highlight = await waitUntilHighlighted(scroller, 600)
  report["firstScreen"] = highlight
  checks["firstScreenHighlighted"] = highlight.highlighted

  log("main: binary file")
  const binary = state.files.find((file) => file.kind === "binary")
  if (binary !== undefined) {
    const host = await clickRow(view, binary)
    checks["binaryShownAsBinary"] =
      host?.querySelector('[data-diff-note="binary"]') !== null && host !== undefined
  }

  log("main: file over the limit")
  const tooLarge = state.files.find((file) => file.kind === "tooLarge")
  checks["aFileArrivedOverTheLimit"] = tooLarge !== undefined
  if (tooLarge?.itemId !== undefined) {
    const { itemId } = tooLarge
    const host = await clickRow(view, tooLarge)
    await new Promise((resolve) => setTimeout(resolve, CURRENT_FILE_WAIT_MS))
    const marked = document.querySelector<HTMLElement>('[data-file-row][aria-current="true"]')
    const collapsedLines = host === undefined ? -1 : renderedLinesIn(host)
    const button = host?.querySelector<HTMLButtonElement>("[data-diff-load-full]")
    const started = performance.now()
    button?.click()
    const loaded = await waitFor(
      () => entryFor(view.probe.state(), tooLarge.path)?.fullLoad.state === "loaded"
    )
    const shown = await waitFor(() => {
      const current = hostOf(view, itemId)
      return current !== undefined && renderedLinesIn(current) > 0
    })
    const colored = await waitUntilHighlighted(scroller, 600)
    const after = entryFor(view.probe.state(), tooLarge.path)
    report["onDemand"] = {
      path: tooLarge.path,
      collapsedLines,
      hadButton: button !== null && button !== undefined,
      currentFileMarked: marked?.dataset["fileRow"],
      loaded,
      shown,
      ms: Math.round(performance.now() - started),
      colors: colored.colors,
      kindAfter: after?.kind,
      linesAfter: [after?.added, after?.removed],
    }
    checks["overLimitFileStartsCollapsed"] = collapsedLines === 0 && button !== null
    checks["overLimitFileLoadsOnDemand"] =
      loaded && shown && colored.highlighted && after?.kind === "text" && after.added > 0
    checks["listMarksTheFileShown"] = marked?.dataset["fileRow"] === tooLarge.path
  }

  log("main: reload")
  // Reload: refetch everything; the old diff must stay on screen meanwhile.
  const before = view.probe.items().length
  let blankFrames = 0
  const reloading = { running: true }
  const reload = view.reload().finally(() => {
    reloading.running = false
  })
  let frames = 0
  while (reloading.running) {
    await nextFrame()
    frames += 1
    if (looksBlank(scroller)) blankFrames += 1
  }
  await reload
  state = view.probe.state()
  const keptInFull =
    tooLarge === undefined ? undefined : entryFor(state, tooLarge.path)?.fullLoad.state
  report["reload"] = {
    frames,
    blankFrames,
    itemsBefore: before,
    itemsAfter: view.probe.items().length,
    loadedFileAfter: keptInFull,
    error: state.error,
  }
  checks["reloadKeepsTheDiffOnScreen"] =
    blankFrames === 0 && view.probe.items().length === before && state.error === undefined
  if (tooLarge !== undefined) checks["reloadKeepsALoadedFileLoaded"] = keptInFull === "loaded"
}

/** A small checkout with one file of each kind; see bench/make-edge-sample.mjs. */
async function checkEdgeCases(
  controls: BenchControls,
  repo: string,
  awaitChange: boolean,
  checks: Record<string, boolean>,
  report: Record<string, unknown>
) {
  const view = await controls.mountView(repo, undefined)
  await view.probe.loaded()
  for (let frame = 0; frame < 30; frame += 1) await nextFrame()
  const state = view.probe.state()
  const notes: Record<string, string> = {}
  for (const entry of state.files) {
    const host = entry.itemId === undefined ? undefined : hostOf(view, entry.itemId)
    const note = host?.querySelector<HTMLElement>("[data-diff-note]")
    notes[entry.path] =
      `${entry.status} ${entry.kind} ${note?.dataset["diffNote"] ?? "-"}: ${note?.textContent ?? ""}`
  }
  report["edgeCases"] = { repo, phase: state.phase, notes }
  const has = (status: string, kind: string, note: string) =>
    Object.values(notes).some((line) => line.startsWith(`${status} ${kind} ${note}`))
  checks["edgeAdded"] = has("added", "text", "text")
  checks["edgeDeleted"] = has("deleted", "text", "text")
  checks["edgeRenamed"] = has("renamed", "metadata", "metadata")
  checks["edgeBinary"] = has("modified", "binary", "binary")
  checks["edgeModeChange"] = has("modified", "metadata", "metadata")
  checks["edgeEmptyFileAdded"] = has("added", "metadata", "metadata")
  checks["edgeOverLimit"] = has("added", "tooLarge", "tooLarge")
  checks["edgeNonAsciiName"] = notes["文件.ts"]?.startsWith("modified text text") === true

  // Nobody looks at the window, so look at what the styles resolved to: the viewer's
  // own counts must be hidden (or headers would show them twice), and the note's
  // removed and added counts must be drawn in two different colours.
  const modified = entryFor(state, "modified.ts")?.itemId
  const host = modified === undefined ? undefined : hostOf(view, modified)
  const libraryCounts = host?.shadowRoot?.querySelector("[data-additions-count]")
  const countSpans = [...(host?.querySelectorAll('[data-diff-note="text"] > span') ?? [])]
  const colours = countSpans.map((span) => getComputedStyle(span).color)
  report["edgeStyles"] = {
    libraryCountsDisplay: libraryCounts ? getComputedStyle(libraryCounts).display : "absent",
    noteCountColours: colours,
  }
  checks["libraryCountsHidden"] =
    libraryCounts !== null &&
    libraryCounts !== undefined &&
    getComputedStyle(libraryCounts).display === "none"
  checks["noteCountsInTwoColours"] = colours.length === 2 && colours[0] !== colours[1]

  if (awaitChange) await reloadAfterChange(view, repo, checks, report)
}

/** Waits for the edge sample to change on disk, reloads, and checks the change landed. */
async function reloadAfterChange(
  view: DiffViewHandle,
  repo: string,
  checks: Record<string, boolean>,
  report: Record<string, unknown>
) {
  const before = view.probe.items().length
  log("edgeCases: waiting for the sample to change on disk")
  let changed = false
  for (let attempt = 0; attempt < 240 && !changed; attempt += 1) {
    const files = await backend.diffChangedFiles(repo)
    changed = files.length !== before
    if (!changed) await new Promise((resolve) => setTimeout(resolve, 250))
  }
  log(`edgeCases: sample changed: ${changed}`)
  const scroller = view.probe.scroller()
  let blankFrames = 0
  const reloading = { running: true }
  const reload = view.reload().finally(() => {
    reloading.running = false
  })
  while (reloading.running) {
    await nextFrame()
    if (scroller !== null && looksBlank(scroller)) blankFrames += 1
  }
  await reload
  for (let frame = 0; frame < 10; frame += 1) await nextFrame()
  const state = view.probe.state()
  const modified = entryFor(state, "modified.ts")
  const host = modified?.itemId === undefined ? undefined : hostOf(view, modified.itemId)
  const note = host?.querySelector("[data-diff-note]")?.textContent ?? ""
  report["reloadAfterChange"] = {
    changed,
    itemsBefore: before,
    itemsAfter: view.probe.items().length,
    restoredFileStillListed: entryFor(state, "文件.ts") !== undefined,
    modifiedNote: note,
    blankFrames,
  }
  checks["reloadAppliesChanges"] =
    changed &&
    view.probe.items().length === before - 1 &&
    entryFor(state, "文件.ts") === undefined &&
    modified?.added === 2 &&
    note === "−2+2" &&
    blankFrames === 0
}

async function checkEmpty(
  controls: BenchControls,
  repo: string,
  checks: Record<string, boolean>,
  report: Record<string, unknown>
) {
  const view = await controls.mountView(repo, undefined)
  await view.probe.loaded()
  await nextFrame()
  const message = document.querySelector('[data-diff-state="empty"]')?.textContent
  report["empty"] = { repo, phase: view.probe.state().phase, message }
  checks["emptyCheckoutSaysNoChanges"] =
    view.probe.state().phase === "done" && message === "No changes"
}

async function checkGitFailure(
  controls: BenchControls,
  checks: Record<string, boolean>,
  report: Record<string, unknown>
) {
  const view = await controls.mountView(NOT_A_REPO, undefined)
  await view.probe.loaded()
  await nextFrame()
  const state = view.probe.state()
  const shown = document.querySelector('[data-diff-state="failed"] pre')?.textContent ?? ""
  report["gitFailure"] = { repo: NOT_A_REPO, phase: state.phase, shown }
  checks["gitFailureShowsGitsMessage"] =
    state.phase === "failed" && /not a git repository/i.test(shown)
}

/**
 * The production view's self-test: opens checkouts in it and looks at what a person
 * would see. Reports every check by name; `error` lists the ones that failed.
 */
export async function runDiffViewCheck(
  controls: BenchControls,
  args: DiffBenchArgs
): Promise<Record<string, unknown>> {
  const checks: Record<string, boolean> = {}
  const report: Record<string, unknown> = { check: "diff-view", checks }
  let step = "main"
  const route = diffRouteProbe.result
  if (route !== undefined) {
    report["diffRoute"] = route
    checks["diffRouteShowsTheDiff"] =
      route.loaded && route.rows > 0 && route.scrollerHeight > 0 && route.reloadButton
  }
  try {
    await checkMain(controls, args.repo, checks, report)
    if (args.edgeRepo !== "") {
      step = "edgeCases"
      log(step)
      await checkEdgeCases(controls, args.edgeRepo, args.edgeChange, checks, report)
    }
    if (args.emptyRepo !== "") {
      step = "empty"
      log(step)
      await checkEmpty(controls, args.emptyRepo, checks, report)
    }
    step = "gitFailure"
    log(step)
    await checkGitFailure(controls, checks, report)
    checks["noWorkerErrors"] = workerErrorsSoFar().length === 0
    report["workerErrors"] = workerErrorsSoFar()
  } catch (error) {
    report["error"] = `stopped during ${step}: ${String(error)}`
    return report
  }
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name)
  if (failed.length > 0) report["error"] = `failed: ${failed.join(", ")}`
  return report
}
