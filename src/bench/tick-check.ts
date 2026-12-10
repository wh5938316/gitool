import type { FileDiffMetadata } from "@pierre/diffs"
import { WorkerPoolManager } from "@pierre/diffs/worker"
import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { nextFrame } from "@/bench/measure"
import { pollUntil, seconds, sleep, within } from "@/bench/wait"
import { setPreference } from "@/features/appearance/preferences"
import { detailDiffView } from "@/features/branches/detail-probe"
import type { DiffViewHandle } from "@/features/diff/session"
import { type CheckoutRef, checkoutOf, localRepo } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import type { StagingController } from "@/features/staging/controller"
import { shownStaging } from "@/features/staging/UncommittedView"
import { backend } from "@/lib/backend"

/**
 * The `ticks` measurement: what a tick costs on the page with many uncommitted files
 * (bench/make-tick-sample.mjs). The Uncommitted diff scrolled to its middle, then, a few
 * rounds over: a new untracked file ticked whole and unticked, a run of a tracked file ticked
 * and unticked, one line ticked and unticked, every file ticked and unticked (select-all). For each: how long until everything it set off
 * has settled, the longest stretch the page could not draw (the gap between animation frames)
 * and how many gaps were over 50 ms, how often the list and the whole diff were read again,
 * and how many files were sent to be highlighted again. Reported, not judged.
 *
 * The ticks go through the staging controller, as a press does; the list's own rows are not
 * used (they are being redone elsewhere).
 */
export type TickArgs = {
  app: string
  files: number
  newFile: string
  trackedFile: string
  runLine: number
  oneLine: number
  rounds?: number
}

type Report = Record<string, unknown>

const WAIT_MS = 60_000
/** A tick has settled once nothing it set off has happened for this long. */
const QUIET_MS = 600
/** At most this long per tick. */
const TICK_MS = 20_000

function log(next: string) {
  void backend.selftestLog(`ticks +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

async function required(what: string, condition: () => boolean, ms = WAIT_MS) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

function staging(): StagingController {
  const controller = shownStaging.current
  if (controller === null) throw new Error("no Uncommitted view is on screen")
  return controller
}

function view(): DiffViewHandle {
  const shown = detailDiffView.get()
  if (shown === null) throw new Error("no diff on screen")
  return shown
}

/**
 * Files sent to be highlighted that the highlighter had no result for: wraps the worker pool's
 * `highlightDiffAST` once for the page's life (a measurement, not the app's path).
 */
const highlighted = { misses: 0, asked: 0 }
let wrapped = false
function countHighlighting() {
  if (wrapped) return
  wrapped = true
  const prototype = WorkerPoolManager.prototype
  const original: unknown = Reflect.get(prototype, "highlightDiffAST")
  if (typeof original !== "function") return
  prototype.highlightDiffAST = function counted(
    this: WorkerPoolManager,
    instance: Parameters<WorkerPoolManager["highlightDiffAST"]>[0],
    diff: FileDiffMetadata
  ) {
    highlighted.asked += 1
    if (this.getDiffResultCache(diff) === undefined) highlighted.misses += 1
    Reflect.apply(original, this, [instance, diff])
  }
}

/** Reads of the checkout's list: every fetch of its query, whoever asked. */
function countListReads(client: QueryClient, checkout: CheckoutRef) {
  const counted = { reads: 0 }
  const key = JSON.stringify(queryKeys.uncommitted(checkout))
  client.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "fetch" &&
      JSON.stringify(event.query.queryKey) === key
    )
      counted.reads += 1
  })
  return counted
}

type Frames = { gaps: Array<number>; stop: () => Promise<void> }

/** Records the gaps between animation frames until stopped. */
function watchFrames(): Frames {
  const gaps: Array<number> = []
  const state = { on: true }
  const done = (async () => {
    let last = await nextFrame()
    while (state.on) {
      const now = await nextFrame()
      gaps.push(now - last)
      last = now
    }
  })()
  return {
    gaps,
    stop: async () => {
      state.on = false
      await done
    },
  }
}

type Measured = {
  action: string
  settledMs: number
  longestGapMs: number
  gapsOver50: number
  listReads: number
  diffReloads: number
  fingerprintChecks: number
  highlightedAgain: number
  redraws: number
  scrollMoved: number
}

/**
 * One tick, from the call to when nothing it set off has moved for `QUIET_MS`: the list read
 * back, the marks redrawn, the watcher's report and what it read, the diff compared and
 * perhaps read again. `settledMs` is the time of the last of those.
 */
async function measure(
  action: string,
  tick: () => void,
  lists: { reads: number }
): Promise<Measured> {
  const controller = staging()
  const probe = view().probe
  const scroller = probe.scroller()
  const scrollBefore = scroller?.scrollTop ?? 0
  const before = {
    reads: lists.reads,
    reloads: probe.autoRefresh().reloads,
    checks: probe.autoRefresh().checks,
    misses: highlighted.misses,
    redraws: controller.counts.redraws,
  }
  let lastEvent = performance.now()
  const touched = () => {
    lastEvent = performance.now()
  }
  const unsubscribe = [controller.data.subscribe(touched), controller.pending.subscribe(touched)]
  const signature = () =>
    [
      lists.reads,
      probe.autoRefresh().reloads,
      probe.autoRefresh().checks,
      probe.lastLoad()?.endedAt ?? 0,
      highlighted.misses,
      controller.counts.redraws,
    ].join(",")
  let seen = signature()
  const frames = watchFrames()
  const started = performance.now()
  tick()
  for (;;) {
    await nextFrame()
    const now = performance.now()
    const next = signature()
    if (next !== seen) {
      seen = next
      lastEvent = now
    }
    const busy = controller.pending.get().size > 0 || !probe.autoSettled()
    if (busy) lastEvent = now
    if (now - lastEvent >= QUIET_MS || now - started > TICK_MS) break
  }
  await frames.stop()
  for (const stop of unsubscribe) stop()
  const settledMs = lastEvent - started
  // The frames up to the moment it settled (and the one that drew it).
  let elapsed = 0
  const untilSettled = frames.gaps.filter((gap) => {
    elapsed += gap
    return elapsed <= settledMs + 100
  })
  return {
    action,
    settledMs: Math.round(settledMs),
    longestGapMs: Math.round(Math.max(0, ...untilSettled)),
    gapsOver50: untilSettled.filter((gap) => gap > 50).length,
    listReads: lists.reads - before.reads,
    diffReloads: probe.autoRefresh().reloads - before.reloads,
    fingerprintChecks: probe.autoRefresh().checks - before.checks,
    highlightedAgain: highlighted.misses - before.misses,
    redraws: controller.counts.redraws - before.redraws,
    scrollMoved: Math.round((scroller?.scrollTop ?? 0) - scrollBefore),
  }
}

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

export async function runTickCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: TickArgs
): Promise<Report> {
  // The flat file list, as when the earlier numbers were taken (the default is now the tree):
  // set before anything is mounted.
  setPreference("fileList", "list")
  const report: Report = { check: "ticks", visibility: document.visibilityState }
  countHighlighting()
  const id = (await within("adding the sample", backend.repoAdd(args.app), WAIT_MS)).repository.id
  await within(
    "the branch page",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(id) },
      search: { branch: "main" },
    }),
    WAIT_MS
  )
  await required("the Uncommitted diff", () => detailDiffView.get() !== null)
  const loadStarted = performance.now()
  await within("the diff to load", view().probe.loaded(), WAIT_MS)
  await required("the list", () => staging().data.get()?.uncommitted.files.length === args.files)
  report["loadMs"] = Math.round(performance.now() - loadStarted)
  const folder = staging().folder
  const lists = countListReads(queryClient, checkoutOf(localRepo(id), folder))
  // Highlighting of what is in view and the watcher's first reports settle first.
  await sleep(3000)
  const scroller = view().probe.scroller()
  if (scroller === null) throw new Error("no scroller")
  scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2
  await sleep(1500)
  report["scroll"] = { top: Math.round(scroller.scrollTop), height: scroller.scrollHeight }

  const controller = staging()
  const run = { side: "additions" as const, lineNumber: args.runLine }
  const line = { side: "additions" as const, lineNumber: args.oneLine }
  const actions: Array<[string, () => void]> = [
    ["tick a new file whole", () => controller.clickFile(args.newFile)],
    ["untick the new file", () => controller.clickFile(args.newFile)],
    ["tick a run", () => controller.clickRun(args.trackedFile, run)],
    ["untick the run", () => controller.clickRun(args.trackedFile, run)],
    ["tick a line", () => controller.clickLine(args.trackedFile, line)],
    ["untick the line", () => controller.clickLine(args.trackedFile, line)],
    // Select-all (the list's head box): every file at once, then every one back.
    ["tick every file", () => controller.clickAll()],
    ["untick every file", () => controller.clickAll()],
  ]
  const measured: Array<Measured> = []
  const rounds = args.rounds ?? 3
  for (let round = 0; round < rounds; round += 1)
    for (const [action, tick] of actions) {
      log(`round ${round + 1}: ${action}`)
      measured.push(await measure(action, tick, lists))
    }
  report["ticks"] = measured
  report["medians"] = Object.fromEntries(
    actions.map(([action]) => {
      const own = measured.filter((entry) => entry.action === action)
      return [
        action,
        {
          settledMs: median(own.map((entry) => entry.settledMs)),
          longestGapMs: median(own.map((entry) => entry.longestGapMs)),
          gapsOver50: median(own.map((entry) => entry.gapsOver50)),
          listReads: median(own.map((entry) => entry.listReads)),
          diffReloads: median(own.map((entry) => entry.diffReloads)),
          highlightedAgain: median(own.map((entry) => entry.highlightedAgain)),
        },
      ]
    })
  )
  report["highlighting"] = { ...highlighted }
  report["longTasksAvailable"] =
    typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes.includes("longtask")
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  return report
}
