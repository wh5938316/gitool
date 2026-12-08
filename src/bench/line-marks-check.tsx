import type { CodeViewItem } from "@pierre/diffs"
import { CodeView, type CodeViewReactOptions } from "@pierre/diffs/react"
import { useCallback, useEffect, useMemo } from "react"
import { createRoot } from "react-dom/client"

import { judgeRun, mustBeDrawn, trackedChecks } from "@/bench/frames"
import {
  type LineMarker,
  type MarkInspection,
  MARK_CSS,
  type ToggleSample,
  type Trigger,
  inspectMarks,
  installLineMarker,
  markEveryOtherChangedLine,
  marksCleared,
  marksShown,
  relayout,
  scrollSegments,
  timeToggle,
  watchLibraryWork,
  workSince,
  type LibraryWork,
} from "@/bench/line-marks"
import { type FrameStats, nextFrame, waitUntilHighlighted, waitUntilPainted } from "@/bench/measure"
import { within } from "@/bench/wait"
import { setPreference } from "@/features/appearance/preferences"
import { useDocumentColorScheme } from "@/features/diff/color-scheme"
import { FileHeaderNote } from "@/features/diff/FileHeaderNote"
import { FileList } from "@/features/diff/FileList"
import { DiffHighlightProvider } from "@/features/diff/highlight"
import { DIFF_THEME } from "@/features/diff/options"
import { DiffSession } from "@/features/diff/session"
import { type DiffSource, loaderFor } from "@/features/diff/source"
import { backend } from "@/lib/backend"

/**
 * The `line-marks` self-test: can every other changed line of a large diff be marked on the
 * diff as the app draws it, and what does turning the marks on and off cost? Run by
 * bench/line-marks-selftest.mjs on bench/make-sample.mjs's sample (500 files and one file of
 * 50,000 changed lines), loaded whole (no size limit, the benchmark's worst case).
 *
 * The production DiffView keeps its viewer to itself, so this mounts the same parts the way
 * DiffView does (a DiffSession loading through the production loader, FileList, and a
 * CodeView with DiffView's options and header note) in a layer over the page, its own React
 * root, with one difference: MARK_CSS added to the viewer's `unsafeCSS`. Marks come from the
 * row decoration hook (src/bench/line-marks.ts).
 *
 * Judged: the marks show exactly where they were set (DOM and computed style), alternate line
 * by line, go away when turned off, and are on the rows drawn while scrolling. Reported, not
 * judged: toggle times, what the library redid per toggle (layouts, highlighting), and frame
 * times of the benchmark's scroll segments with marks off and on, alternating off, on, off, on.
 */
export type LineMarksArgs = {
  /** bench/make-sample.mjs's repository: its uncommitted changes are the diff. */
  repo: string
  /** How a toggle has the viewer lay out again; both by default. */
  triggers: Array<Trigger>
}

export function parseLineMarksArgs(args: Record<string, unknown>): LineMarksArgs {
  const listed = Array.isArray(args["triggers"]) ? args["triggers"] : ["rerender", "version"]
  const triggers = listed.filter(
    (name): name is Trigger => name === "rerender" || name === "version"
  )
  return {
    repo: typeof args["repo"] === "string" ? args["repo"] : "",
    triggers: triggers.length > 0 ? triggers : ["rerender"],
  }
}

type Report = Record<string, unknown>

/**
 * About 18 jumps, each waiting up to 600 frames for highlighting (20 s at 30 Hz), plus 16
 * scroll segments of 180 frames: generous, since how long a jump back into the 50,000-line
 * file takes to highlight again has not been measured.
 */
const PHASE_MS = 600_000
const WAIT_MS = 60_000
/** Frames to let the view come to rest before a timed step. */
const SETTLE_FRAMES = 20
/** Toggles per trigger and place: on, off, on, off. */
const TOGGLE_ROUNDS = 2
const SCROLL_PASSES = ["off", "on", "off", "on"] as const

/** DiffView's own `unsafeCSS` (src/features/diff/DiffView.tsx), copied: it is not exported. */
const VIEWER_CSS = `[data-deletions-count],[data-additions-count]{display:none}
:host{--diffs-light-bg:var(--mp-card);--diffs-dark-bg:var(--mp-card);--diffs-header-font-family:var(--mp-font)}`

const NO_ITEMS: ReadonlyArray<CodeViewItem<undefined>> = []
const SCROLLER_STYLE = { height: "100%", overflow: "auto" } as const

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`line-marks +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

async function frames(count: number) {
  await mustBeDrawn()
  for (let frame = 0; frame < count; frame += 1)
    await within("an animation frame", nextFrame(), 5000)
}

/** DiffView's session and diff, as DiffViewSession and DiffCode put them together. */
function MarkedDiff({ session }: { session: DiffSession }) {
  const colorScheme = useDocumentColorScheme()
  const options = useMemo<CodeViewReactOptions<undefined, undefined>>(
    () => ({
      diffStyle: "unified",
      stickyHeaders: true,
      preferredHighlighter: "highlights",
      theme: DIFF_THEME,
      themeType: colorScheme,
      unsafeCSS: `${VIEWER_CSS}\n${MARK_CSS}`,
    }),
    [colorScheme]
  )
  const renderHeaderMetadata = useCallback(
    (item: CodeViewItem<undefined>) => <FileHeaderNote session={session} item={item} />,
    [session]
  )
  useEffect(() => {
    session.start()
    return () => {
      session.dispose()
    }
  }, [session])
  return (
    <div className="flex min-h-0 min-w-0 flex-1 bg-card">
      <FileList session={session} />
      <div className="relative min-w-0 flex-1">
        <CodeView
          ref={session.codeView}
          containerRef={session.scroller}
          initialItems={NO_ITEMS}
          options={options}
          style={SCROLLER_STYLE}
          onScroll={session.onScroll}
          renderHeaderMetadata={renderHeaderMetadata}
        />
      </div>
    </div>
  )
}

/** Mounts the diff of `repo` in a layer over the whole window. */
function mountDiff(repo: string): { session: DiffSession; unmount: () => void } {
  const source: DiffSource = { kind: "worktree", repo }
  // No size limit: the largest file arrives whole, as in the benchmark's worst case.
  const session = new DiffSession(loaderFor(source), undefined, source)
  const host = document.createElement("div")
  host.dataset["lineMarksSurface"] = ""
  host.style.cssText = "position:fixed;inset:0;z-index:60;display:flex"
  document.body.append(host)
  const root = createRoot(host)
  root.render(
    <DiffHighlightProvider>
      <MarkedDiff session={session} />
    </DiffHighlightProvider>
  )
  return {
    session,
    unmount: () => {
      root.unmount()
      host.remove()
    },
  }
}

/** Frames, p50, p95, max and the share of slow frames over every segment together. */
function overall(segments: ReadonlyArray<FrameStats>) {
  const count = segments.reduce((sum, stats) => sum + stats.frames, 0)
  const slow = segments.reduce((sum, stats) => sum + stats.over20ms, 0)
  return {
    frames: count,
    worstP50: Math.max(...segments.map((stats) => stats.p50)),
    worstP95: Math.max(...segments.map((stats) => stats.p95)),
    max: Math.max(...segments.map((stats) => stats.max)),
    slowFramePct: count === 0 ? null : Number(((slow / count) * 100).toFixed(1)),
  }
}

function median(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? null
}

type Sample = ToggleSample & { place: string; round: number; seen: MarkInspection }

/** Medians per trigger, place and direction: the numbers to read first. */
function summarizeToggles(samples: ReadonlyArray<Sample>) {
  const groups = new Map<string, Array<Sample>>()
  for (const sample of samples) {
    const key = `${sample.trigger} ${sample.place} ${sample.on ? "on" : "off"}`
    groups.set(key, [...(groups.get(key) ?? []), sample])
  }
  return Object.fromEntries(
    [...groups].map(([key, group]) => [
      key,
      {
        toggles: group.length,
        medianDrawnMs: median(group.map((sample) => sample.drawnMs)),
        maxDrawnMs: Math.max(...group.map((sample) => sample.drawnMs)),
        medianLaidOutMs: median(group.map((sample) => sample.laidOutMs)),
        medianScriptInFrameMs: median(group.map((sample) => sample.scriptInFrameMs)),
        maxScriptInFrameMs: Math.max(...group.map((sample) => sample.scriptInFrameMs)),
        medianFrameMs: median(group.map((sample) => sample.frameMs)),
        medianCallMs: median(group.map((sample) => sample.callMs)),
        layoutsPerToggle: median(group.map((sample) => sample.work.layouts)),
        markAttributesPerToggle: median(group.map((sample) => sample.mutations.markAttributes)),
        nodesRebuiltPerToggle: median(
          group.map((sample) => sample.mutations.addedNodes + sample.mutations.removedNodes)
        ),
        anyStartedTokenizing: group.some((sample) => sample.startedTokenizing),
        highlightResultsArrived: group.reduce(
          (sum, sample) => sum + sample.highlightResultsArrived,
          0
        ),
      },
    ])
  )
}

async function measure(
  session: DiffSession,
  marker: LineMarker,
  library: { read: () => LibraryWork },
  args: LineMarksArgs,
  checks: Record<string, boolean>,
  report: Report
) {
  log("loading the sample")
  const { probe } = session.handle
  await within("the diff to load", probe.loaded(), WAIT_MS)
  const state = probe.state()
  const items = probe.items()
  checks["loaded"] = state.phase !== "failed" && items.length > 0
  if (!checks["loaded"]) throw new Error(`the diff did not load: ${state.error ?? "no files"}`)
  const scroller = probe.scroller()
  const viewer = session.codeView.current?.getInstance()
  if (scroller === null || viewer === undefined) throw new Error("the diff has no viewer")
  const ids = items.map((item) => item.id)
  const lineCounts = items.map((item) => item.lines)
  const hugeIndex = lineCounts.indexOf(Math.max(...lineCounts))
  const places = [
    { name: "hugeFile", index: hugeIndex },
    { name: "manyFiles", index: Math.floor(items.length / 2) },
  ]
  report["sample"] = {
    files: items.length,
    lines: lineCounts.reduce((sum, count) => sum + count, 0),
    largestFileLines: lineCounts[hugeIndex] ?? 0,
  }

  // Waits for highlighting are reported, not judged: they say whether the steps after them ran
  // on a highlighted view (and how long a jump back into a file takes to colour again), which
  // has nothing to do with whether marks can be drawn.
  log("waiting for the first screen to be highlighted")
  report["firstScreen"] = await waitUntilHighlighted(scroller, 600)

  log("marking every other changed line")
  report["marks"] = markEveryOtherChangedLine(viewer, marker, ids)

  const settles: Array<Record<string, unknown>> = []
  report["settles"] = settles
  /** Puts a file at the top and waits until it is drawn, highlighted and still. */
  const settleAt = async (place: { name: string; index: number }, before: string) => {
    probe.jumpTo(place.index)
    const painted = await waitUntilPainted(scroller, 600)
    const highlight = await waitUntilHighlighted(scroller, 600)
    settles.push({
      before,
      place: place.name,
      paintedMs: painted.ms,
      highlightMs: highlight.ms,
      highlighted: highlight.highlighted,
    })
    await frames(SETTLE_FRAMES)
  }

  const samples: Array<Sample> = []
  for (const place of places) {
    log(`toggles at ${place.name}`)
    await settleAt(place, "toggles")
    for (const trigger of args.triggers) {
      for (let round = 1; round <= TOGGLE_ROUNDS; round += 1) {
        for (const on of [true, false]) {
          log(`marks ${on ? "on" : "off"} by ${trigger} at ${place.name}, round ${round}`)
          await frames(SETTLE_FRAMES)
          const sample = await timeToggle(viewer, marker, on, trigger, ids, library)
          await frames(2)
          const seen = inspectMarks(viewer, marker)
          samples.push({ ...sample, place: place.name, round, seen })
          if (on) checks["marksShown"] = (checks["marksShown"] ?? true) && marksShown(seen)
          else checks["marksCleared"] = (checks["marksCleared"] ?? true) && marksCleared(seen)
        }
      }
    }
  }
  report["toggles"] = samples
  report["toggleSummary"] = summarizeToggles(samples)

  const passes: Array<Record<string, unknown>> = []
  const byState: Record<"off" | "on", Array<FrameStats>> = { off: [], on: [] }
  for (const [index, marks] of SCROLL_PASSES.entries()) {
    log(`scrolling with marks ${marks} (pass ${index + 1} of ${SCROLL_PASSES.length})`)
    marker.on = marks === "on"
    relayout(viewer, "rerender", ids)
    await frames(SETTLE_FRAMES)
    const before = library.read()
    const segments: Record<string, FrameStats> = {}
    for (const place of places)
      Object.assign(
        segments,
        await scrollSegments(scroller, place.name, () => settleAt(place, `scrolling ${marks}`))
      )
    await frames(SETTLE_FRAMES)
    // The rows on screen now were all laid out during or after the scrolling.
    const seen = inspectMarks(viewer, marker)
    const work = workSince(library.read(), before)
    if (marks === "on")
      checks["marksFollowScrolling"] = (checks["marksFollowScrolling"] ?? true) && marksShown(seen)
    else
      checks["noMarksAfterScrollingOff"] =
        (checks["noMarksAfterScrollingOff"] ?? true) && marksCleared(seen)
    byState[marks].push(...Object.values(segments))
    passes.push({
      marks,
      segments,
      overall: overall(Object.values(segments)),
      // Jumps and scrolling bring items back into view; their highlight results were dropped
      // when they left it, so highlighting here is the viewer's own, marks or not.
      work,
      seen,
    })
  }
  report["scrollPasses"] = passes
  report["scrollSummary"] = { off: overall(byState.off), on: overall(byState.on) }
  report["decorations"] = { ...marker.counts }
  checks["decorationHookRan"] = marker.counts.marks > 0
}

/** Runs the measurement; see `LineMarksArgs`. */
export async function runLineMarksCheck(args: LineMarksArgs): Promise<Report> {
  // The flat file list, as when the earlier numbers were taken (the default is now the tree):
  // set before anything is mounted.
  setPreference("fileList", "list")
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "line-marks", triggers: args.triggers, checks }
  step = "starting"
  // Installed before the diff mounts and kept for every phase, marks on or off, so that the
  // hook's own cost is the same in all of them.
  const marker = installLineMarker()
  const library = watchLibraryWork()
  const diff = mountDiff(args.repo)
  try {
    await judgeRun({
      report,
      checks,
      decidedAt,
      step: () => step,
      run: () => measure(diff.session, marker, library, args, checks, report),
      what: "the line-marks measurement to finish",
      limitMs: PHASE_MS,
    })
  } finally {
    diff.unmount()
    library.stop()
    marker.uninstall()
  }
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  return report
}
