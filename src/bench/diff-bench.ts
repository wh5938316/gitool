import { type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs"

import type { DiffSurface } from "@/bench/diff-surfaces"
import {
  type FrameStats,
  deepElementCount,
  deepQueryCount,
  nextFrame,
  recordFrames,
  startFrameRecorder,
  uncoveredProbes,
  waitUntilHighlighted,
  waitUntilPainted,
} from "@/bench/measure"
import { profileViewerMethods } from "@/bench/profile-methods"
import { setPreference } from "@/features/appearance/preferences"
import type { DiffViewHandle } from "@/features/diff/session"
import { entryFor } from "@/features/diff/state"
import { backend } from "@/lib/backend"

/** One benchmark run. Comes from the route's search parameters. */
export type DiffBenchArgs = {
  /** Absolute path of the checkout whose unstaged changes are shown. */
  repo: string
  /**
   * `check`: the functional self-test of the production view (diff-view-check.ts).
   * `bench`: load, then scroll the way a person would and record the frames.
   */
  task: "bench" | "check"
  /**
   * `view`: the production DiffView, loading through its own code path.
   * `scaffolding`: the bare CodeView and private loader the benchmark started with,
   * kept as a same-session control.
   */
  target: "view" | "scaffolding"
  /**
   * For the view. `none` loads every file whole, the worst case. `default` uses the
   * view's own size limit, so the largest file starts as a header and is loaded on
   * demand, through its button, before it is scrolled. A number is a limit in bytes,
   * for measuring what loading a file of a given size on demand costs.
   */
  sizeLimit: "none" | "default" | number
  /** For the check: a small checkout with one file of each kind (bench/make-edge-sample.mjs). */
  edgeRepo: string
  /** For the check: a checkout with no unstaged changes. */
  emptyRepo: string
  /**
   * For the check: after the edge cases, wait until `edgeRepo` changes on disk
   * (`make-edge-sample.mjs --change`, run by whoever runs the check) and reload.
   */
  edgeChange: boolean
  /**
   * Diagnostic: time the viewer's methods after loading and report the slowest calls
   * (profile-methods.ts). Distorts the frame times, so not for comparing numbers.
   */
  profile: boolean
  /** Report to the Rust side and quit when done (self-test), or just show the result. */
  exit: boolean
}

/** `value` if it is one of `allowed`, else `fallback`. */
function oneOf<T extends string>(value: unknown, allowed: ReadonlyArray<T>, fallback: T): T {
  return allowed.find((candidate) => candidate === value) ?? fallback
}

const text = (value: unknown) => (typeof value === "string" ? value : "")

export function parseDiffBenchArgs(search: Record<string, unknown>): DiffBenchArgs {
  return {
    repo: text(search["repo"]),
    task: oneOf(search["task"], ["bench", "check"], "bench"),
    target: oneOf(search["target"], ["view", "scaffolding"], "view"),
    sizeLimit:
      typeof search["sizeLimit"] === "number"
        ? search["sizeLimit"]
        : oneOf<"none" | "default">(search["sizeLimit"], ["none", "default"], "none"),
    edgeRepo: text(search["edgeRepo"]),
    emptyRepo: text(search["emptyRepo"]),
    edgeChange: search["edgeChange"] === true,
    profile: search["profile"] === true,
    exit: search["exit"] === true,
  }
}

/** What the benchmark page lets a run do. */
export type BenchControls = {
  /**
   * Mounts the production view on `repo` (replacing any view already mounted) and
   * resolves with its handle once it has mounted. `maxFileBytes` as the view's prop.
   */
  mountView: (repo: string, maxFileBytes: number | null | undefined) => Promise<DiffViewHandle>
  /** The scaffolding surface, once it has mounted. */
  surface: () => Promise<DiffSurface>
}

/** Pixels per frame of a steady wheel scroll (about 3600 px/s at 60 Hz). */
const WHEEL_STEP_PX = 60
/** Pixels per frame of a fling or a dragged scrollbar (about 24000 px/s). */
const FLING_STEP_PX = 400
/** Three seconds at 60 Hz. */
const SEGMENT_FRAMES = 180
/** Frames for a top-to-bottom sweep, as when the scrollbar thumb is dragged down. */
const SWEEP_FRAMES = 300
const SETTLE_FRAMES = 20
/** How long to wait for the view to answer something, in frames (a minute at 60 Hz). */
const PATIENCE_FRAMES = 3600

const round = (value: number) => Number(value.toFixed(1))
const decoder = new TextDecoder()

async function settle(frames = SETTLE_FRAMES): Promise<void> {
  for (let frame = 0; frame < frames; frame += 1) await nextFrame()
}

/** Waits, frame by frame, until `condition` holds. Returns whether it did in time. */
export async function waitFor(condition: () => boolean, maxFrames = PATIENCE_FRAMES) {
  for (let frame = 0; frame < maxFrames; frame += 1) {
    if (condition()) return true
    await nextFrame()
  }
  return condition()
}

/** What a run scrolls, once the diff has been handed over in full. */
type Loaded = {
  scroller: HTMLElement
  jumpTo: (index: number) => void
  /** Rendered lines of each file, in the diff's order. */
  lineCounts: () => Array<number>
  /** When the run asked for the diff; `…AtMs` marks are measured from here. */
  t0: number
  timings: Record<string, number>
  view: DiffViewHandle | undefined
}

function rounded(timings: Record<string, number | undefined>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(timings))
    if (value !== undefined) out[key] = round(value)
  return out
}

/**
 * The production view: mount it and let it load through its own code path. `t0` is
 * taken before mounting, so first paint includes React mounting the view.
 */
async function loadView(
  controls: BenchControls,
  args: DiffBenchArgs,
  progress: (step: string) => void
): Promise<Loaded> {
  const t0 = performance.now()
  const limit = args.sizeLimit
  const view = await controls.mountView(
    args.repo,
    limit === "none" ? null : limit === "default" ? undefined : limit
  )
  const scroller = view.probe.scroller()
  if (scroller === null) throw new Error("the view mounted without a scroll container")
  let firstPaintAtMs: number | undefined
  // Start looking for lines once the first batch has been handed over, as the
  // scaffolding run does. Looking from the start registers this frame callback ahead
  // of the viewer's own, so lines drawn in a frame were only seen in the next one.
  const painted = firstBatchHandedOver(view)
    .then(() => waitUntilPainted(scroller, PATIENCE_FRAMES))
    .then((result) => {
      firstPaintAtMs = performance.now() - t0
      progress(`first paint at ${firstPaintAtMs.toFixed(0)} ms`)
      return result.painted
    })
  await view.probe.loaded()
  const state = view.probe.state()
  if (state.phase === "failed") throw new Error(`the view failed to load: ${state.error ?? ""}`)
  const marks = view.probe.timings()
  if (marks === undefined) throw new Error("the view reported no timings")
  const mountMs = marks.startedAt - t0
  const since = (ms: number | undefined) => (ms === undefined ? undefined : ms + mountMs)
  progress(
    `all ${view.probe.items().length} files handed to the viewer at ${(since(marks.streamedMs) ?? 0).toFixed(0)} ms`
  )
  const paintedOk = await painted
  return {
    scroller,
    jumpTo: view.probe.jumpTo,
    lineCounts: () => view.probe.items().map((item) => item.lines),
    view,
    t0,
    timings: rounded({
      mountMs,
      listMs: since(marks.listedMs),
      firstBatchAtMs: since(marks.firstBatchMs),
      firstPaintAtMs,
      firstPaintOk: paintedOk ? 1 : 0,
      patchReceivedAtMs: since(marks.streamedMs),
      batches: marks.batches,
      patchBytes: marks.bytes,
      parseMs: marks.parseMs,
      longestParseMs: marks.longestParseMs,
      appendMs: marks.handOverMs,
      longestAppendMs: marks.longestHandOverMs,
      gitMs: marks.gitMs,
      truncatedFiles: marks.truncatedFiles,
    }),
  }
}

/**
 * Resolves after the view has taken in its first batch (or the load ended). Polls with
 * timers, not animation frames, so it does not queue ahead of the viewer's drawing.
 */
function firstBatchHandedOver(view: DiffViewHandle): Promise<void> {
  return new Promise((resolve) => {
    const poll = () => {
      const marks = view.probe.timings()
      if (marks?.firstBatchMs !== undefined || view.probe.state().phase !== "loading") resolve()
      else setTimeout(poll, 1)
    }
    poll()
  })
}

/** The scaffolding control: the benchmark's own loader feeding a bare CodeView. */
async function loadScaffolding(
  surface: DiffSurface,
  args: DiffBenchArgs,
  progress: (step: string) => void
): Promise<Loaded> {
  const t0 = performance.now()
  const files: Array<FileDiffMetadata> = []
  const timings: Record<string, number> = {}
  const since = () => performance.now() - t0
  const add = (key: string, ms: number) => {
    timings[key] = (timings[key] ?? 0) + ms
  }
  const longest = (key: string, ms: number) => {
    timings[key] = Math.max(timings[key] ?? 0, ms)
  }
  let painted: Promise<void> | undefined

  await backend.diffChangedFiles(args.repo)
  timings["listMs"] = since()
  let received = 0
  const summary = await backend.diffPatchStream(args.repo, (bytes) => {
    if (received === 0) timings["firstBatchAtMs"] = since()
    received += 1
    const parseStarted = performance.now()
    const batch = parsePatchFiles(decoder.decode(bytes)).flatMap((patch) => patch.files)
    const parsed = performance.now()
    add("parseMs", parsed - parseStarted)
    longest("longestParseMs", parsed - parseStarted)
    add("patchBytes", bytes.byteLength)
    files.push(...batch)
    surface.append(batch)
    add("appendMs", performance.now() - parsed)
    longest("longestAppendMs", performance.now() - parsed)
    painted ??= waitUntilPainted(surface.scroller, PATIENCE_FRAMES).then((result) => {
      timings["firstPaintAtMs"] = since()
      timings["firstPaintOk"] = result.painted ? 1 : 0
      progress(`first paint at ${since().toFixed(0)} ms`)
    })
  })
  // The summary can overtake the last batches; wait for all of them to arrive.
  await waitFor(() => received >= summary.batches)
  timings["gitMs"] = summary.gitMs
  timings["batches"] = summary.batches
  timings["patchReceivedAtMs"] = since()
  progress(`all ${files.length} files handed to the viewer at ${since().toFixed(0)} ms`)
  await (painted ?? Promise.resolve())
  return {
    scroller: surface.scroller,
    jumpTo: surface.jumpTo,
    lineCounts: () => files.map((file) => file.unifiedLineCount),
    view: undefined,
    t0,
    timings: rounded(timings),
  }
}

type JumpResult = {
  /** Until code lines are on screen. */
  ms: number
  painted: boolean
  /** Until those lines are syntax-highlighted, measured from the same start. */
  highlightMs: number
  colors: number
  highlighted: boolean
}

async function jump(loaded: Loaded, index: number): Promise<JumpResult> {
  const started = performance.now()
  loaded.jumpTo(index)
  const painted = await waitUntilPainted(loaded.scroller, 600)
  const highlight = await waitUntilHighlighted(loaded.scroller, 300)
  const highlightMs = round(performance.now() - started)
  await settle()
  return {
    ms: painted.ms,
    painted: painted.painted,
    highlightMs,
    colors: highlight.colors,
    highlighted: highlight.highlighted,
  }
}

const renderedLinesIn = (element: HTMLElement) =>
  element.shadowRoot?.querySelectorAll("[data-line]").length ?? 0

/**
 * With the view's size limit: the largest file arrived as a header. Shows that it is
 * collapsed, presses its "Load diff" button, and times until its lines are on screen
 * and coloured. The header look is kept out of `jumps`, which must all be highlighted.
 */
async function loadOnDemand(
  view: DiffViewHandle,
  scroller: HTMLElement
): Promise<Record<string, unknown>> {
  const state = view.probe.state()
  const entry = state.files.find((file) => file.kind === "tooLarge")
  if (entry?.itemId === undefined) return { error: "no file arrived over the size limit" }
  const { itemId } = entry
  const index = view.probe.items().findIndex((item) => item.id === itemId)
  view.probe.jumpTo(index)
  const element = () => view.probe.renderedItems().find((item) => item.id === itemId)?.element
  await waitFor(() => element() !== undefined, 600)
  await settle()
  const host = element()
  const collapsedLines = host === undefined ? -1 : renderedLinesIn(host)
  const button = host?.querySelector<HTMLButtonElement>("[data-diff-load-full]")
  if (host === undefined || button === null || button === undefined)
    return { collapsedLines, error: "the header has no load button" }

  const frames = startFrameRecorder()
  const started = performance.now()
  button.click()
  const loaded = await waitFor(
    () => entryFor(view.probe.state(), entry.path)?.fullLoad.state === "loaded"
  )
  const loadedMs = round(performance.now() - started)
  const shown = await waitFor(() => {
    const current = element()
    return current !== undefined && renderedLinesIn(current) > 0
  })
  const paintMs = round(performance.now() - started)
  const highlight = await waitUntilHighlighted(scroller, 600)
  const highlightMs = round(performance.now() - started)
  await settle()
  return {
    path: entry.path,
    collapsedLines,
    loaded,
    shown,
    loadedMs,
    paintMs,
    highlightMs,
    colors: highlight.colors,
    highlighted: highlight.highlighted,
    lines: view.probe.items()[index]?.lines ?? 0,
    framesWhileLoading: frames.stop(),
  }
}

/**
 * Loads the diff, then scrolls through it the way a person would and records how the
 * frames kept up. Runs inside the real app window; see bench/run.mjs.
 *
 * A step that stalls does not lose the steps before it: the report is filled in as the
 * run goes and returned with an `error` naming where it stopped.
 */
export async function runDiffBench(
  controls: BenchControls,
  args: DiffBenchArgs
): Promise<Record<string, unknown>> {
  // The flat file list, as when the earlier numbers were taken (the default is now the tree):
  // set before anything is mounted.
  setPreference("fileList", "list")
  const progress = (step: string) => {
    if (args.exit)
      void backend.selftestLog(`diff-bench +${(performance.now() / 1000).toFixed(1)}s: ${step}`)
  }
  const domNodes: Record<string, number> = {}
  const segments: Record<string, FrameStats> = {}
  const jumps: Record<string, JumpResult> = {}
  const report: Record<string, unknown> = {
    check: "diff-bench",
    config: { target: args.target, sizeLimit: args.target === "view" ? args.sizeLimit : "none" },
    env: {
      userAgent: navigator.userAgent,
      devicePixelRatio: window.devicePixelRatio,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      visibility: document.visibilityState,
      hasFocus: document.hasFocus(),
    },
    jumps,
    segments,
  }
  let step = "load"
  let scroller: HTMLElement | undefined
  let profiler: ReturnType<typeof profileViewerMethods> | undefined

  // Where PATH came from when the run started: with a PATH remembered from an earlier launch
  // git calls do not wait for the login shell, without one (a first launch) they do. Asked
  // beside the load, not before it, so that the load's clock is what it always was.
  const asked = performance.now()
  void backend.toolsInfo().then(
    (tools) => {
      report["environment"] = {
        source: tools.pathSource.kind,
        answeredAtMs: round(performance.now() - asked),
      }
    },
    (error: unknown) => {
      report["environment"] = { error: String(error) }
    }
  )

  try {
    const loadFrames = startFrameRecorder()
    const loaded =
      args.target === "view"
        ? await loadView(controls, args, progress)
        : await loadScaffolding(await controls.surface(), args, progress)
    scroller = loaded.scroller
    progress(`scroller ${scroller.clientWidth}x${scroller.clientHeight}`)
    const { t0 } = loaded
    const firstCounts = loaded.lineCounts()
    report["load"] = { ...loaded.timings, framesWhileLoading: loadFrames.stop() }
    profiler = args.profile ? profileViewerMethods() : undefined

    // Is the first screen really highlighted, and when? Lines being on screen (first
    // paint) says nothing about that: plain text passes it too.
    step = "firstHighlight"
    const firstHighlight = await waitUntilHighlighted(scroller, 600)
    report["highlight"] = { firstScreenAtMs: round(performance.now() - t0), ...firstHighlight }
    progress(
      `first screen: ${firstHighlight.colors} text colours, highlighted: ${firstHighlight.highlighted}`
    )
    await settle()
    domNodes["afterLoad"] = deepElementCount(document)

    if (loaded.view !== undefined && args.sizeLimit !== "none") {
      step = "onDemand"
      progress(step)
      report["onDemand"] = await loadOnDemand(loaded.view, scroller)
      progress(`loaded on demand: ${JSON.stringify(report["onDemand"])}`)
    }

    const lineCounts = loaded.lineCounts()
    const hugeIndex = lineCounts.indexOf(Math.max(...lineCounts))
    report["sample"] = {
      filesInPatch: lineCounts.length,
      totalLines: lineCounts.reduce((sum, count) => sum + count, 0),
      largestFileLines: lineCounts[hugeIndex] ?? 0,
      largestFileLinesAtLoad: Math.max(...firstCounts),
    }

    const active = scroller
    const stepStarts: Record<string, number> = {}
    const mark = (name: string) => {
      if (profiler !== undefined)
        stepStarts[name] = Math.round(performance.now() - profiler.startedAt)
    }
    report["stepStartsMs"] = stepStarts
    const segment = async (name: string, stepPx: number) => {
      step = name
      progress(name)
      mark(name)
      segments[name] = await recordFrames(SEGMENT_FRAMES, () => {
        active.scrollTop += stepPx
      })
      await settle()
      domNodes[name] = deepElementCount(document)
    }
    const jumpTo = async (name: string, index: number) => {
      step = name
      progress(name)
      mark(name)
      jumps[name] = await jump(loaded, index)
    }
    const sweepTo = (frame: number) => {
      active.scrollTop = ((active.scrollHeight - active.clientHeight) * (frame + 1)) / SWEEP_FRAMES
    }

    // The largest file, where one file alone is tens of thousands of lines.
    await jumpTo("toHugeFile", hugeIndex)
    await segment("hugeFileWheel", WHEEL_STEP_PX)
    await segment("hugeFileFling", FLING_STEP_PX)

    // Ordinary files, where the cost is crossing many file boundaries.
    await jumpTo("toMiddleFile", Math.floor(lineCounts.length / 2))
    await segment("manyFilesWheel", WHEEL_STEP_PX)
    await segment("manyFilesFling", FLING_STEP_PX)

    await jumpTo("toLastFile", lineCounts.length - 1)
    await jumpTo("backToFirstFile", 0)

    // Top to bottom in five seconds, as when dragging the scrollbar.
    step = "fullSweep"
    progress(step)
    mark(step)
    segments["fullSweep"] = await recordFrames(SWEEP_FRAMES, sweepTo)
    await settle()
    domNodes["fullSweep"] = deepElementCount(document)

    // The same sweep again, this time looking at what is on screen each frame. Kept
    // apart from the timed sweep because looking forces layout and would distort it.
    step = "blankCheck"
    progress(step)
    let blankFrames = 0
    let partlyBlankFrames = 0
    for (let frame = 0; frame < SWEEP_FRAMES; frame += 1) {
      sweepTo(frame)
      await nextFrame()
      const uncovered = uncoveredProbes(active)
      if (uncovered === 3) blankFrames += 1
      else if (uncovered > 0) partlyBlankFrames += 1
    }
    report["blank"] = { framesChecked: SWEEP_FRAMES, blankFrames, partlyBlankFrames }
  } catch (error) {
    report["error"] = `stopped during ${step}: ${String(error)}`
  }

  if (profiler !== undefined) {
    report["profile"] = profiler.slowCalls()
    profiler.stop()
  }
  const nodeCounts = Object.values(domNodes)
  report["dom"] = {
    nodes: domNodes,
    maxNodes: nodeCounts.length > 0 ? Math.max(...nodeCounts) : 0,
    renderedLinesAtEnd: deepQueryCount(document, "[data-line]"),
    scrollHeightPx: scroller?.scrollHeight ?? 0,
  }
  return report
}
