import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, mustBeDrawn, trackedChecks } from "@/bench/frames"
import { nextFrame, recordFrames, type FrameStats } from "@/bench/measure"
import { animationsEnded, pollUntil, seconds, within } from "@/bench/wait"
import { stopWatchingModals } from "@/components/modal-state"
import { setPreference } from "@/features/appearance/preferences"
import { detailDiffView } from "@/features/branches/detail-probe"
import { holdsStats, stopWatchingInnerScrollers } from "@/features/scroll/holds"
import { stopWatchingTheReader } from "@/features/scroll/reader"
import { backend } from "@/lib/backend"

/**
 * The `wheel` self-test: how smoothly a real diff scrolls on the branch page, inside the app's
 * shell (sidebar, top bar, the page's watchers all there), when every frame's scroll comes
 * with a wheel event, as a person's does. The diff benchmark sets `scrollTop` with no event,
 * so what the page does on each wheel event (marking inner scrollers, watching the reader)
 * never runs there. Run by bench/wheel-selftest.mjs on bench/make-sample.mjs's sample, once
 * per variant: `off` names the watchers taken away before measuring, to see what they cost.
 * Frame times are reported, not judged.
 */
export type WheelArgs = {
  /** bench/make-sample.mjs's repository: uncommitted changes, so the base branch shows them. */
  repo: string
  off: Array<"holds" | "reader" | "modal">
  /**
   * In place of the app's marking of inner scrollers, the marking as this pass first had it:
   * every box from the event's target up, measured on every wheel and pointer-over event. Kept
   * here, not in the app, to show what the change to holds.ts bought.
   */
  everyEvent?: boolean
}

/** The marking as it was before holds.ts did it once per gesture, after the frame. */
function markOnEveryEvent(event: Event) {
  holdsStats.passes += 1
  for (
    let box = event.target instanceof Element ? event.target : null;
    box !== null && !box.matches("[data-page-view], body");
    box = box.parentElement
  ) {
    holdsStats.boxes += 1
    const overflows =
      box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)
    box.classList.toggle("holds", overflows)
  }
}

type Report = Record<string, unknown>

const PHASE_MS = 300_000
const WAIT_MS = 60_000
/** Frames per segment and pixels per frame, as the diff benchmark's wheel and fling. */
const SEGMENT_FRAMES = 180
const WHEEL_STEP_PX = 60
const FLING_STEP_PX = 400

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`wheel +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

async function waitFor(what: string, condition: () => boolean, ms = WAIT_MS) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

async function frames(count: number) {
  await mustBeDrawn()
  for (let frame = 0; frame < count; frame += 1)
    await within("an animation frame", nextFrame(), 5000)
}

/**
 * A code row deep in the diff, without measuring anything (a measurement would lay the page
 * out and hide the cost being looked for): the first line of the middle item drawn now.
 */
function deepRow(): Element | undefined {
  const items = detailDiffView.get()?.probe.renderedItems() ?? []
  const host = items[Math.floor(items.length / 2)]?.element
  return host?.shadowRoot?.querySelector("[data-line]") ?? host
}

/** Frames, p50, p95, max and the share of slow frames over every segment together. */
function overall(segments: Record<string, FrameStats>) {
  const all = Object.values(segments)
  const count = all.reduce((sum, stats) => sum + stats.frames, 0)
  const slow = all.reduce((sum, stats) => sum + stats.over20ms, 0)
  return {
    frames: count,
    worstP50: Math.max(...all.map((stats) => stats.p50)),
    worstP95: Math.max(...all.map((stats) => stats.p95)),
    max: Math.max(...all.map((stats) => stats.max)),
    slowFramePct: count === 0 ? null : Number(((slow / count) * 100).toFixed(1)),
  }
}

async function run(
  router: AnyRouter,
  queryClient: QueryClient,
  args: WheelArgs,
  checks: Record<string, boolean>,
  report: Report
) {
  if (args.off.includes("holds") || args.everyEvent === true) stopWatchingInnerScrollers()
  if (args.everyEvent === true) {
    const passive = { capture: true, passive: true } as const
    window.addEventListener("pointerover", markOnEveryEvent, passive)
    window.addEventListener("wheel", markOnEveryEvent, passive)
  }
  if (args.off.includes("reader")) stopWatchingTheReader()
  if (args.off.includes("modal")) stopWatchingModals()

  log("registering the sample")
  await within("adding the sample", backend.repoAdd(args.repo), WAIT_MS)
  await queryClient.invalidateQueries()
  const repository = (await backend.repoList()).find((each) => each.path === args.repo)
  if (repository === undefined) throw new Error("the sample is not registered")

  log("opening its base branch")
  await within(
    "the navigation to the base branch",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(repository.id) },
      search: { branch: "main" },
    }),
    WAIT_MS
  )
  await waitFor("the sidebar", () => document.querySelector("aside") !== null)
  await waitFor("the diff view", () => detailDiffView.get() !== null)
  await within(
    "the diff to load",
    detailDiffView.get()?.probe.loaded() ?? Promise.resolve(),
    WAIT_MS
  )
  const view = detailDiffView.get()
  const scroller = view?.probe.scroller() ?? null
  if (view === null || scroller === null) throw new Error("the diff has no scroller")
  const items = view.probe.items()
  report["sample"] = {
    files: items.length,
    lines: items.reduce((sum, item) => sum + item.lines, 0),
  }

  let wheels = 0
  const counting = () => {
    wheels += 1
  }
  window.addEventListener("wheel", counting, { capture: true, passive: true })
  const segments: Record<string, FrameStats> = {}
  const segment = async (name: string, stepPx: number) => {
    log(name)
    segments[name] = await recordFrames(SEGMENT_FRAMES, () => {
      deepRow()?.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, composed: true, cancelable: true, deltaY: stepPx })
      )
      scroller.scrollTop += stepPx
    })
    await animationsEnded()
    await frames(10)
  }
  const passesBefore = holdsStats.passes
  const boxesBefore = holdsStats.boxes
  // From the middle of the many files, twice, then a fling; as the benchmark's segments.
  view.probe.jumpTo(Math.floor(items.length / 2))
  await frames(30)
  await segment("manyFilesWheel", WHEEL_STEP_PX)
  await segment("manyFilesWheelAgain", WHEEL_STEP_PX)
  view.probe.jumpTo(Math.floor(items.length / 4))
  await frames(30)
  await segment("manyFilesFling", FLING_STEP_PX)
  window.removeEventListener("wheel", counting, { capture: true })

  report["segments"] = segments
  report["overall"] = overall(segments)
  report["wheelEvents"] = wheels
  // The measurement itself: every frame's scroll came with a wheel event the page heard.
  checks["everyFrameHadAWheelEvent"] = wheels === Object.keys(segments).length * SEGMENT_FRAMES
  report["holdsPasses"] = holdsStats.passes - passesBefore
  report["holdsBoxesMeasured"] = holdsStats.boxes - boxesBefore
}

/** Runs the measurement; see `WheelArgs`. */
export async function runWheelCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: WheelArgs
): Promise<Report> {
  // The flat file list, as when the earlier numbers were taken (the default is now the tree):
  // set before anything is mounted.
  setPreference("fileList", "list")
  // The numbers are reported, not judged; the one check is on the measurement itself. A run
  // stops or goes void as the other self-tests do.
  const { checks, decidedAt } = trackedChecks()
  const report: Report = {
    check: "wheel",
    off: args.off,
    everyEvent: args.everyEvent ?? false,
    checks,
  }
  step = "starting"
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run: () => run(router, queryClient, args, checks, report),
    what: "the wheel measurement to finish",
    limitMs: PHASE_MS,
  })
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  return report
}
