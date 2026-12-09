import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, trackedChecks } from "@/bench/frames"
import { looksBlank, nextFrame } from "@/bench/measure"
import { PageEvents, earlyEvents } from "@/bench/page-events"
import { press } from "@/bench/pointer"
import { pollUntil, seconds, sleep, within } from "@/bench/wait"
import { detailDiffView } from "@/features/branches/detail-probe"
import type { DiffViewHandle } from "@/features/diff/session"
import { entryFor } from "@/features/diff/state"
import { liveStats } from "@/features/live/refresh"
import { backend } from "@/lib/backend"
import type { WatchStatus } from "@/lib/bindings/WatchStatus"

/** bench/make-watch-sample.mjs's manifest, and how long the quiet windows last. */
export type WatchArgs = {
  root: string
  repo: string
  feat: string
  featBranch: string
  other: string
  extra: string
  extraBranch: string
  /** bench/make-sample.mjs's large diff, changed again and again while it is open. */
  big: string
  /** How long nobody touches the repository while it is on screen. */
  idleMs?: number
  /** How long the window around the burst of ignored writes is. */
  burstMs?: number
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const PHASE_MS = 360_000
const CALL_MS = 20_000
/** How long the runner keeps changing the large diff (bench/watch-selftest.mjs). */
const CHURN_MS = 12_000
/** After the changes stop, the last automatic reload is due within a gap (60 s at most). */
const CATCH_UP_MS = 90_000
/** From asking the runner for a change to it showing. */
const STEP_MS = 15_000
const IDLE_MS = 30_000
const BURST_MS = 20_000
/** After a burst that wrote files nobody may look at: no refresh is due later than this. */
const SETTLE_MS = 3000
/**
 * Between two changes: longer than the watcher's gap between two reports for one repository
 * (watch.rs MIN_GAP, 1 s), so that each step's time is its own and not the gap.
 */
const BETWEEN_STEPS_MS = 1500

/** When the window gained focus, in epoch ms: a step it falls in proves nothing. */
const focusAt: Array<number> = []
const focusedDuring = (from: number, to: number) => focusAt.some((at) => at >= from && at <= to)

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`watch +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

/** Asks bench/watch-selftest.mjs to change the sample from outside the app. */
function cue(name: string) {
  return backend.selftestLog(`watch-cue ${name}`)
}

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const attr = (value: string) => CSS.escape(value)
const ask = <T>(what: string, promise: Promise<T>) => within(what, promise, CALL_MS)

async function required(what: string, condition: () => Promise<boolean> | boolean, ms = 15_000) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

const linesIn = (element: HTMLElement | undefined) =>
  element?.shadowRoot?.querySelectorAll("[data-line]").length ?? 0

const row = (branch: string) => one(`[data-branch-row="${attr(branch)}"]`)
function counts(branch: string) {
  const [staged = -1, unstaged = -1, untracked = -1] = (row(branch)?.dataset["counts"] ?? "")
    .split(",")
    .map(Number)
  return { staged, unstaged, untracked }
}

const reportedFor = (status: WatchStatus, id: number) =>
  status.reported.find((entry) => entry.repositoryId === id)?.changes ?? 0

/** Everything that counts as an automatic refresh, at one moment. */
async function snapshot(view: DiffViewHandle | null, fetches: () => number) {
  const watch = await ask("the watcher's status", backend.watchStatus())
  return {
    live:
      liveStats.overviews +
      liveStats.statuses +
      liveStats.staging +
      liveStats.lists +
      liveStats.environments,
    byRepository: { ...liveStats.byRepository },
    batches: liveStats.batches,
    watch,
    fetches: fetches(),
    diff: view?.probe.autoRefresh() ?? { checks: 0, reloads: 0 },
  }
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>

function delta(before: Snapshot, after: Snapshot, ids: Array<number>) {
  return {
    liveRefreshes: after.live - before.live,
    batchesReceived: after.batches - before.batches,
    queryFetches: after.fetches - before.fetches,
    diffChecks: after.diff.checks - before.diff.checks,
    diffReloads: after.diff.reloads - before.diff.reloads,
    watchEvents: after.watch.events - before.watch.events,
    droppedAsIgnored: after.watch.droppedAsIgnored - before.watch.droppedAsIgnored,
    ignoreChecks: after.watch.ignoreChecks - before.watch.ignoreChecks,
    watchReports: Object.fromEntries(
      ids.map((id) => [id, reportedFor(after.watch, id) - reportedFor(before.watch, id)])
    ),
    liveByRepository: Object.fromEntries(
      ids.map((id) => [id, (after.byRepository[id] ?? 0) - (before.byRepository[id] ?? 0)])
    ),
  }
}

async function openDetail(router: AnyRouter, repoId: number): Promise<DiffViewHandle> {
  const previous = detailDiffView.get()
  await within(
    "the navigation to the branch detail",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(repoId) },
      search: { branch: "main", tab: "uncommitted" },
    }),
    CALL_MS
  )
  await required("the branch detail's diff view", () => {
    const view = detailDiffView.get()
    return view !== null && view !== previous
  })
  const view = detailDiffView.get()
  if (view === null) throw new Error("the branch detail dropped its diff view")
  await within("the diff to load", view.probe.loaded(), 60_000)
  return view
}

/** Records a check that could not run because the window is not being drawn. */
function skip(report: Report, name: string) {
  const skipped = report["skipped"]
  report["skipped"] = Array.isArray(skipped) ? [...skipped.map(String), name] : [name]
}

/**
 * Asks the runner for a change and waits for it to show without anyone touching the window.
 * Records when it showed (epoch ms) so the runner can tell the time from its change.
 */
async function shows(
  name: string,
  condition: () => boolean,
  steps: Record<string, unknown>
): Promise<boolean> {
  log(name)
  const cueAt = Date.now()
  await cue(name)
  const ok = await pollUntil(condition, STEP_MS, 20)
  const seenAt = Date.now()
  const focused = focusedDuring(cueAt, seenAt)
  steps[name] = ok ? { cueAt, seenAt, focused } : { cueAt, timedOut: true, focused }
  await sleep(BETWEEN_STEPS_MS)
  // Shown without the window gaining focus meanwhile, which would have refetched it.
  return ok && !focused
}

/** Waits until nothing is being fetched, then a little longer, so a step starts from rest. */
async function quiet(queryClient: QueryClient) {
  await required("the page to stop fetching", () => queryClient.isFetching() === 0)
  await sleep(BETWEEN_STEPS_MS)
}

async function run(
  router: AnyRouter,
  queryClient: QueryClient,
  args: WatchArgs,
  checks: Checks,
  report: Report
) {
  window.addEventListener("focus", () => {
    focusAt.push(Date.now())
  })
  // Every fetch since the page started, by query key, beside the events that can start one.
  let events = earlyEvents.current
  if (events === undefined) {
    events = new PageEvents()
    events.fetchesOf(queryClient)
  }
  const pageEvents = events
  const fetches = () => pageEvents.events.filter((entry) => entry.event === "fetch").length

  log("registering the sample")
  const repo = (await ask("adding the repository", backend.repoAdd(args.repo))).repository
  const other = (await ask("adding the other repository", backend.repoAdd(args.other))).repository
  await required(
    "the watcher to cover both repositories",
    async () => (await backend.watchStatus()).repositories === 2
  )
  const ids = [repo.id, other.id]

  // 1. Nobody touches anything for IDLE_MS while the repository is on screen, overview,
  // status and a diff with an untracked file loaded, and read again at the start of the
  // window as a regained focus would.
  log("idle: opening the diff")
  let view = await openDetail(router, repo.id)
  const idleMs = args.idleMs ?? IDLE_MS
  const idleBefore = await snapshot(view, fetches)
  await within(
    "refetching what is on screen",
    queryClient.refetchQueries({ type: "active" }),
    CALL_MS
  )
  await within("reloading the diff", view.reload(), 60_000)
  await ask("a status", backend.locationStatus(args.repo))
  await ask("a fingerprint", backend.diffFingerprint(args.repo, { kind: "uncommitted" }))
  // Where PATH came from: while a remembered PATH is being confirmed, Settings' query asks
  // again every second (queries.ts). A fresh database remembers nothing, so it must not.
  const environment = (await ask("the environment", backend.toolsInfo())).pathSource
  const readFetches = fetches()
  const idleFromPage = performance.now()
  log(`idle: ${seconds(idleMs)} without changes`)
  const idleFrom = Date.now()
  await sleep(idleMs)
  const idleAfter = await snapshot(view, fetches)
  const idle = delta(idleBefore, idleAfter, ids)
  const idleFocused = focusedDuring(idleFrom, Date.now())
  report["idle"] = {
    windowMs: idleMs,
    ...idle,
    queryFetches: idleAfter.fetches - readFetches,
    focused: idleFocused,
    pathSource: environment.kind,
    // What fetched, and what happened to the page meanwhile (page time, ms).
    fromMs: Math.round(idleFromPage),
    fetchesDuring: pageEvents.fetchesSince(idleFromPage),
    eventsDuring: pageEvents.since(idleFromPage).filter((entry) => entry.event !== "fetch"),
  }
  report["pageStart"] = {
    visibility: pageEvents.initialVisibility,
    focused: pageEvents.initialFocus,
    eventsBeforeIdle: pageEvents.events.filter(
      (entry) => entry.atMs < idleFromPage && entry.event !== "fetch"
    ),
  }
  checks["idleRefreshesNothing"] =
    !idleFocused &&
    idle.liveRefreshes === 0 &&
    idle.batchesReceived === 0 &&
    idleAfter.fetches - readFetches === 0 &&
    idle.diffChecks === 0 &&
    idle.diffReloads === 0 &&
    Object.values(idle.watchReports).every((changes) => changes === 0)

  // 2. Changes from outside show on the branch list by themselves.
  log("branch list")
  await within(
    "the navigation to the branch list",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(repo.id) } }),
    CALL_MS
  )
  await required("the branch rows", () => row("main") !== null && row(args.featBranch) !== null)
  // Mounting the list refetched it; a change during that fetch would show without the watcher.
  await quiet(queryClient)
  const steps: Record<string, unknown> = {}
  report["steps"] = steps
  const main = counts("main")
  checks["trackedEditShows"] = await shows(
    "edit-tracked",
    () => counts("main").unstaged === main.unstaged + 1,
    steps
  )
  const feat = counts(args.featBranch)
  checks["untrackedFileShows"] = await shows(
    "new-untracked",
    () => counts(args.featBranch).untracked === feat.untracked + 1,
    steps
  )
  const ahead = Number(row(args.featBranch)?.dataset["ahead"] ?? "-1")
  checks["commitShowsAsAhead"] = await shows(
    "commit-branch",
    () => Number(row(args.featBranch)?.dataset["ahead"] ?? "-1") === ahead + 1,
    steps
  )
  checks["newWorktreeShows"] = await shows(
    "worktree-add",
    () => row(args.extraBranch)?.dataset["locationPath"] === args.extra,
    steps
  )
  checks["removedWorktreeGoes"] = await shows(
    "worktree-remove",
    () => row(args.extraBranch) !== null && row(args.extraBranch)?.dataset["locationPath"] === "",
    steps
  )

  // 3. A build's worth of writes in ignored folders.
  log("ignored burst")
  const burstMs = args.burstMs ?? BURST_MS
  const burstBefore = await snapshot(null, fetches)
  const burstFrom = Date.now()
  await cue("ignored-burst")
  await sleep(burstMs)
  const burstAfter = await snapshot(null, fetches)
  const burst = delta(burstBefore, burstAfter, ids)
  report["ignoredBurst"] = {
    windowMs: burstMs,
    ...burst,
    rescans: burstAfter.watch.rescans - burstBefore.watch.rescans,
    lostEvents: burstAfter.watch.errors
      .map((error) => error.message)
      .filter((message) => message.startsWith("events were lost")),
    focused: focusedDuring(burstFrom, Date.now()),
  }
  // At most one refresh per second of the window is the design limit. Ignored writes alone
  // refresh nothing; when the system drops events (a rescan) what changed is unknown, and the
  // repository on screen is refreshed once per report of it (reports keep a second apart), so
  // a burst that loses events more than once may refresh more than once.
  const rescans = burstAfter.watch.rescans - burstBefore.watch.rescans
  checks["ignoredBurstRefreshesAreBounded"] = burst.liveRefreshes <= burstMs / 1000
  checks["ignoredBurstRefreshesOnlyForLostEvents"] =
    burst.liveRefreshes === 0 ||
    (rescans > 0 && burst.liveRefreshes <= (burst.watchReports[repo.id] ?? 0))

  // 4. Thousands of new files that git does see: refreshes keep to one at a time and about
  // one a second, and the counts end where the disk is.
  log("untracked burst")
  const untrackedBefore = await snapshot(null, fetches)
  const mainBefore = counts("main")
  const untrackedStarted = Date.now()
  await cue("untracked-burst")
  // The runner writes the files over a few seconds, waits, then deletes them.
  const sawThem = await pollUntil(
    () => counts("main").untracked > mainBefore.untracked,
    STEP_MS,
    50
  )
  const countsBack = await pollUntil(
    () => counts("main").untracked === mainBefore.untracked,
    30_000,
    50
  )
  await sleep(SETTLE_MS)
  const untrackedAfter = await snapshot(null, fetches)
  const untracked = delta(untrackedBefore, untrackedAfter, ids)
  report["untrackedBurst"] = {
    windowMs: Date.now() - untrackedStarted,
    ...untracked,
    mostAtOnce: liveStats.mostAtOnce,
    sawThem,
    countsBack,
  }
  checks["untrackedBurstShowsAndSettles"] = sawThem && countsBack
  checks["refreshesNeverOverlap"] = liveStats.mostAtOnce <= 1

  // 5. Archived: its changes no longer cause anything.
  log("archive")
  const otherBefore = reportedFor(
    await ask("the watcher's status", backend.watchStatus()),
    other.id
  )
  await cue("other-change")
  checks["otherIsWatchedBeforeArchiving"] = await pollUntil(
    async () => reportedFor(await backend.watchStatus(), other.id) > otherBefore,
    STEP_MS
  )
  // Archived from its row's menu in the sidebar, as a person would.
  const menu = one(`aside [data-repository-path="${attr(other.path)}"] [data-row-menu]`)
  if (menu === null) throw new Error("no menu on the other repository's sidebar row")
  press(menu)
  await required(
    "the row's menu to offer Archive",
    () => one('[role="menu"][data-open] [data-action="archive-repository"]') !== null
  )
  const archive = one('[role="menu"][data-open] [data-action="archive-repository"]')
  if (archive === null) throw new Error("the other repository's menu lost Archive")
  press(archive)
  await required(
    "the watcher to drop the archived repository",
    async () => (await backend.watchStatus()).repositories === 1
  )
  const archivedBefore = await snapshot(null, fetches)
  await cue("archived-change")
  await sleep(6000)
  const archivedAfter = await snapshot(null, fetches)
  const archived = delta(archivedBefore, archivedAfter, ids)
  report["archived"] = archived
  checks["archivedRepositoryCausesNothing"] =
    archived.watchReports[other.id] === 0 && archived.liveByRepository[other.id] === 0

  // 6. An open diff follows the disk without being reset.
  log("diff")
  view = await openDetail(router, repo.id)
  await quiet(queryClient)
  const scroller = view.probe.scroller()
  const drawn = await pollUntil(() => view.probe.renderedItems().length > 0, 5000)
  const touchBefore = view.probe.autoRefresh()
  const touched = await shows(
    "touch-index",
    () => view.probe.autoRefresh().checks > touchBefore.checks,
    steps
  )
  await sleep(1500)
  const touchAfter = view.probe.autoRefresh()
  report["unchangedContent"] = { before: touchBefore, after: touchAfter }
  checks["unchangedContentIsNotReloaded"] = touched && touchAfter.reloads === touchBefore.reloads
  if (!drawn || scroller === null) {
    skip(report, "diffKeepsItsScrollPosition")
  }
  if (scroller !== null) scroller.scrollTop = Math.floor(scroller.scrollHeight / 3)
  if (drawn) for (let frame = 0; frame < 20; frame += 1) await within("frames", nextFrame(), 5000)
  const top = scroller?.scrollTop ?? -1
  const firstItem = view.probe.renderedItems()[0]?.id
  const last = () => entryFor(view.probe.state(), "z-last.txt")
  const addedBefore = last()?.added ?? -1
  const reloadsBefore = view.probe.autoRefresh().reloads
  let blankFrames = 0
  const watchFrames = { on: drawn }
  const framesWatched = (async () => {
    while (watchFrames.on) {
      await nextFrame()
      if (scroller !== null && looksBlank(scroller)) blankFrames += 1
    }
  })()
  const updated = await shows("diff-edit", () => (last()?.added ?? -1) !== addedBefore, steps)
  if (drawn) for (let frame = 0; frame < 20; frame += 1) await within("frames", nextFrame(), 5000)
  watchFrames.on = false
  if (drawn) await within("the frame watch to stop", framesWatched, 5000)
  report["openDiff"] = {
    drawn,
    addedBefore,
    addedAfter: last()?.added,
    reloads: view.probe.autoRefresh().reloads - reloadsBefore,
    scrollTop: [top, scroller?.scrollTop],
    firstItem: [firstItem, view.probe.renderedItems()[0]?.id],
    blankFrames,
  }
  checks["diffFollowsAnEditToAChangedFile"] =
    updated && view.probe.autoRefresh().reloads === reloadsBefore + 1
  if (drawn && scroller !== null)
    checks["diffKeepsItsScrollPosition"] =
      top > 0 &&
      Math.abs(scroller.scrollTop - top) <= 1 &&
      view.probe.renderedItems()[0]?.id === firstItem &&
      blankFrames === 0

  // 7. A file over the size limit that someone opened stays open when the diff reloads by
  // itself because another file changed.
  log("an opened file over the size limit")
  const openView = view
  const big = () => entryFor(openView.probe.state(), "big.txt")
  const bigHost = () => {
    const id = big()?.itemId
    return id === undefined
      ? undefined
      : openView.probe.renderedItems().find((item) => item.id === id)?.element
  }
  const startedCollapsed = big()?.kind === "tooLarge" && linesIn(bigHost()) === 0
  let opened = false
  let linesBefore = 0
  if (drawn) {
    openView.revealFile("big.txt")
    await required("big.txt's header to render", () => bigHost() !== undefined, 5000)
    // The header's own button, as a person opens it.
    const button = bigHost()?.querySelector<HTMLButtonElement>("[data-diff-load-full]")
    button?.click()
    opened = await pollUntil(
      () => big()?.fullLoad.state === "loaded" && linesIn(bigHost()) > 0,
      30_000
    )
    linesBefore = linesIn(bigHost())
  } else skip(report, "anOpenedLargeFileStaysOpen")
  const reloadsBeforeEdit = openView.probe.autoRefresh().reloads
  const reloadedWithIt = await shows(
    "expanded-edit",
    () => openView.probe.autoRefresh().reloads > reloadsBeforeEdit && openView.probe.autoSettled(),
    steps
  )
  if (drawn) for (let frame = 0; frame < 20; frame += 1) await within("frames", nextFrame(), 5000)
  const linesAfter = linesIn(bigHost())
  report["openedLargeFile"] = {
    startedCollapsed,
    opened,
    reloads: openView.probe.autoRefresh().reloads - reloadsBeforeEdit,
    fullLoadAfter: big()?.fullLoad.state,
    kindAfter: big()?.kind,
    renderedLines: [linesBefore, linesAfter],
  }
  if (drawn)
    checks["anOpenedLargeFileStaysOpen"] =
      startedCollapsed &&
      opened &&
      reloadedWithIt &&
      big()?.fullLoad.state === "loaded" &&
      linesAfter > 0

  // 8. A large diff that keeps changing for a while: every automatic reload waits the gap
  // its previous load asks for (`autoReloadGap`) and never starts during a load, and once
  // the changes stop the diff ends up showing the disk.
  log("a large diff that keeps changing")
  const large = (await ask("adding the large repository", backend.repoAdd(args.big))).repository
  await required(
    "the watcher to cover the large repository",
    async () => (await backend.watchStatus()).repositories === 2
  )
  view = await openDetail(router, large.id)
  await quiet(queryClient)
  const churnView = view
  const firstLoad = churnView.probe.lastLoad()
  const reloadsBeforeChurn = churnView.probe.autoReloads().length
  const checksBeforeChurn = churnView.probe.autoRefresh().checks
  const churnFrom = performance.now()
  log("big-churn")
  await cue("big-churn")
  await sleep(CHURN_MS + 500)
  const caughtUp = await pollUntil(
    async () =>
      churnView.probe.autoSettled() &&
      // The branch page shows the Uncommitted diff: its fingerprint is that target's.
      (await backend.diffFingerprint(args.big, { kind: "uncommitted" })) ===
        churnView.probe.shownFingerprint(),
    CATCH_UP_MS,
    500
  )
  const settledAt = performance.now()
  const churnReloads = churnView.probe.autoReloads().slice(reloadsBeforeChurn)
  report["largeDiffChurn"] = {
    firstLoad: firstLoad === undefined ? undefined : { ms: firstLoad.ms, bytes: firstLoad.bytes },
    churnMs: CHURN_MS,
    checks: churnView.probe.autoRefresh().checks - checksBeforeChurn,
    reloads: churnReloads.map((reload) => ({
      atMs: Math.round(reload.startedAt - churnFrom),
      sinceLastLoadMs: Math.round(reload.sinceLastLoadMs),
      gapMs: Math.round(reload.gapMs),
      duringLoad: reload.duringLoad,
    })),
    caughtUp,
    settledAfterMs: Math.round(settledAt - churnFrom),
  }
  checks["largeDiffReloadsKeepTheirGap"] =
    churnReloads.length > 0 &&
    churnReloads.every((reload) => !reload.duringLoad && reload.sinceLastLoadMs >= reload.gapMs)
  checks["largeDiffEndsShowingTheDisk"] = caughtUp

  report["focusAt"] = focusAt
  report["hasFocus"] = document.hasFocus()
  report["live"] = { ...liveStats }
  report["watch"] = await ask("the watcher's status", backend.watchStatus())
  report["rowsAtEnd"] = all("[data-branch-row]").length
}

/**
 * The file-watching self-test, driven by bench/watch-selftest.mjs, which makes the changes
 * from outside the app when the page asks (`watch-cue` lines on stderr). Reports every check
 * by name; `error` lists the ones that failed.
 */
export async function runWatchCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: WatchArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "watch", visibility: document.visibilityState, checks }
  step = "starting"
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run: () => run(router, queryClient, args, checks, report),
    what: "the watch check to finish",
    limitMs: PHASE_MS,
  })
  return report
}
