import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { type BranchesArgs, runBranchesCheck } from "@/bench/branches-check"
import { type CommitsArgs, runCommitsCheck } from "@/bench/commits-check"
import { parseDiffBenchArgs } from "@/bench/diff-bench"
import { diffRouteProbe, probeDiffRoute } from "@/bench/diff-view-check"
import { judgeRun, trackedChecks } from "@/bench/frames"
import { parseLineMarksArgs, runLineMarksCheck } from "@/bench/line-marks-check"
import { type MachinesArgs, runMachinesCheck } from "@/bench/machines-check"
import { type OperationsArgs, runOperationsCheck } from "@/bench/operations-check"
import { PageEvents, earlyEvents } from "@/bench/page-events"
import { forwardPolicyViolations, policyControl, withPolicy } from "@/bench/policy"
import { type SessionsArgs, runSessionsCheck } from "@/bench/sessions-check"
import { type SessionsUiArgs, runSessionsUiCheck } from "@/bench/sessions-ui-check"
import { type ShotsArgs, runShotsCheck } from "@/bench/shots-check"
import { runShotsInLanguage } from "@/bench/shots-language"
import { type StagingArgs, runStagingCheck } from "@/bench/staging-check"
import { type TickArgs, runTickCheck } from "@/bench/tick-check"
import { type ToolsArgs, runToolsCheck } from "@/bench/tools-check"
import { type UiArgs, runUiCheck } from "@/bench/ui-check"
import { runUpdateCheck } from "@/bench/update-check"
import { type WatchArgs, runWatchCheck } from "@/bench/watch-check"
import { type WheelArgs, runWheelCheck } from "@/bench/wheel-check"
import { keepPreferencesInMemory } from "@/features/appearance/preferences"
import { subscribed as machineEventsSubscribed } from "@/features/machines/events"
import { backend } from "@/lib/backend"

const PING_ROUNDS = 6
/** How long the `/diff` route may take to show a diff before the diff-view check starts. */
const DIFF_ROUTE_MS = 120_000

/**
 * Hands a self-test's result to the Rust side with the page's content security policy
 * violations in it (src/bench/policy.ts); every report goes this way, as the runner fails one
 * without them.
 */
const report = (result: Record<string, unknown>) => backend.selftestReport(withPolicy(result))

async function pingCheck(): Promise<Record<string, unknown>> {
  const pingMs: Array<number> = []
  for (let round = 0; round < PING_ROUNDS; round += 1) {
    const started = performance.now()
    await backend.ping(`round ${round}`)
    pingMs.push(Number((performance.now() - started).toFixed(2)))
  }
  // The proof that the policy's violations are seen at all (otherwise "none" says nothing).
  const control = await policyControl()
  // A self-test's data folder is new: no other machine is listed, and none is reached.
  const machines = await backend.machineList()
  const checks = {
    ...control.checks,
    machineListIsEmpty: machines.machines.length === 0 && machines.skipped === 0,
    // The page root's subscription to the other machines' events took.
    machineEventsSubscribed: await machineEventsSubscribed,
  }
  const failed = Object.entries(checks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name)
  return {
    check: "ping",
    pingMs,
    visibility: document.visibilityState,
    checks,
    policyControl: control.facts,
    ...(failed.length > 0 ? { error: `the ping checks failed: ${failed.join(", ")}` } : {}),
  }
}

/** Counts animation frames over two seconds: shows whether the window is being drawn. */
async function framesCheck(): Promise<Record<string, unknown>> {
  let frames = 0
  let running = true
  const tick = () => {
    if (!running) return
    frames += 1
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  await new Promise((resolve) => {
    setTimeout(resolve, 2000)
  })
  running = false
  return {
    check: "frames",
    framesIn2s: frames,
    visibility: document.visibilityState,
    hasFocus: document.hasFocus(),
    viewport: `${window.innerWidth}x${window.innerHeight}`,
  }
}

/**
 * Saves one picture of the page at `route` (the home page by default) once it has settled:
 * proves that the window can photograph its own web view.
 */
async function snapshotCheck(args: Record<string, unknown>, router: AnyRouter) {
  const route = typeof args["route"] === "string" ? args["route"] : "/"
  await router.navigate({ to: route })
  await new Promise((resolve) => {
    setTimeout(resolve, 1500)
  })
  const shot = await backend.selftestSnapshot("snapshot.png")
  return { check: "snapshot", route, shot, hasFocus: document.hasFocus() }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : {}
}

/**
 * When the app is launched with GITOOL_SELFTEST set, runs the named check and hands the
 * result to the Rust side, which prints it and quits. Does nothing in a normal launch.
 */
export async function runSelftest(router: AnyRouter, queryClient: QueryClient): Promise<void> {
  // From the page's first moment: what makes the query client refetch by itself can happen
  // before any check starts (the window being shown, say).
  const events = new PageEvents()
  events.fetchesOf(queryClient)
  const config = await backend.selftestConfig()
  // Only the watch check reads them; nothing else (the diff benchmark least of all) carries
  // their listeners.
  if (config?.mode !== "watch") events.stop()
  if (config === null) return
  forwardPolicyViolations()
  if (config.mode === "watch") earlyEvents.current = events
  // The appearance the person chose stays theirs: nothing a test picks is kept, and a test
  // sees the defaults (the system's scheme and motion) whatever was chosen.
  keepPreferencesInMemory()
  // Nobody can see this window's console, so errors go to the process's stderr.
  window.addEventListener("error", (event) => {
    void backend.selftestLog(`error: ${event.message} (${event.filename}:${event.lineno})`)
  })
  window.addEventListener("unhandledrejection", (event) => {
    void backend.selftestLog(`unhandled rejection: ${String(event.reason)}`)
  })
  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console)
    console[level] = (...parts: Array<unknown>) => {
      original(...parts)
      void backend.selftestLog(`console.${level}: ${parts.map(String).join(" ").slice(0, 500)}`)
    }
  }
  try {
    if (config.mode === "ping") {
      await report(await pingCheck())
    } else if (config.mode === "frames") {
      await report(await framesCheck())
    } else if (config.mode === "snapshot") {
      await report(await snapshotCheck(asRecord(config.args), router))
    } else if (config.mode === "diff-bench" || config.mode === "diff-view") {
      // The benchmark page reports for itself once it has finished. `diff-view` is the
      // production view's functional check (src/bench/diff-view-check.ts).
      const parsed = parseDiffBenchArgs(asRecord(config.args))
      const task = config.mode === "diff-view" ? "check" : parsed.task
      let stopped: Record<string, unknown> | undefined
      if (config.mode === "diff-view") {
        // First the route a person opens by hand, then the check's own page. Judged like the
        // check itself: frames that stop end it at once, as void.
        await router.navigate({ to: "/diff", search: { repo: parsed.repo } })
        const { checks, decidedAt } = trackedChecks()
        const probe: Record<string, unknown> = { check: "diff-view" }
        await judgeRun({
          report: probe,
          checks,
          decidedAt,
          step: () => "the /diff route",
          run: async () => {
            diffRouteProbe.result = await probeDiffRoute()
          },
          what: "the /diff route to load",
          limitMs: DIFF_ROUTE_MS,
        })
        if (probe["void"] !== undefined || probe["error"] !== undefined) stopped = probe
      }
      if (stopped === undefined)
        await router.navigate({ to: "/bench/diff", search: { ...parsed, task, exit: true } })
      else await report(stopped)
    } else if (config.mode === "branches") {
      // Repositories, branches and locations against a throwaway database; the arguments
      // are bench/make-branches-sample.mjs's manifest (src/bench/branches-check.ts).
      const args = asRecord(config.args)
      const phase = args["phase"] === "archive" ? "archive" : "main"
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the manifest is the generator's own output
      const manifest = { ...args, phase } as BranchesArgs
      await report(await runBranchesCheck(router, queryClient, manifest))
    } else if (config.mode === "tools") {
      // PATH and the tools, launched with a bare environment by bench/tools-selftest.mjs.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the runner's own arguments
      const args = asRecord(config.args) as ToolsArgs
      await report(await runToolsCheck(router, queryClient, args))
    } else if (config.mode === "watch") {
      // Automatic refresh, with bench/watch-selftest.mjs changing the sample from outside.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const args = asRecord(config.args) as WatchArgs
      await report(await runWatchCheck(router, queryClient, args))
    } else if (config.mode === "shots") {
      // Pictures of every page and state, both schemes (bench/shots.mjs).
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the runner's own arguments
      const args = asRecord(config.args) as ShotsArgs
      await report(
        await runShotsInLanguage(asRecord(config.args), () =>
          runShotsCheck(router, queryClient, args)
        )
      )
    } else if (config.mode === "ui") {
      // The interface holding still, its motion and its keys (bench/ui-selftest.mjs).
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const args = asRecord(config.args) as UiArgs
      await report(await runUiCheck(router, queryClient, args))
    } else if (config.mode === "wheel") {
      // A real diff scrolled by wheel events on the branch page (bench/wheel-selftest.mjs).
      const args = asRecord(config.args)
      const off = Array.isArray(args["off"])
        ? args["off"].filter(
            (name): name is WheelArgs["off"][number] =>
              name === "holds" || name === "reader" || name === "modal"
          )
        : []
      await report(
        await runWheelCheck(router, queryClient, {
          repo: String(args["repo"]),
          off,
          everyEvent: args["everyEvent"] === true,
        })
      )
    } else if (config.mode === "sessions") {
      // The session index against synthetic agent folders (bench/sessions-selftest.mjs);
      // backend calls only, so it also runs while the window is not drawn.
      const args = asRecord(config.args)
      const phase = args["phase"] === "second" ? "second" : "first"
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const manifest = { ...args, phase } as SessionsArgs
      await report(await runSessionsCheck(manifest))
    } else if (config.mode === "operations") {
      // Fetch, pull, push, merge and pull requests on screen (bench/operations-selftest.mjs),
      // offline, against synthetic repositories and a fake gh.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const args = asRecord(config.args) as OperationsArgs
      await report(await runOperationsCheck(router, queryClient, args))
    } else if (config.mode === "sessions-ui") {
      // The session pages on screen (bench/sessions-ui-selftest.mjs), against synthetic agent
      // folders and a repository with thousands of sessions.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the runner's own arguments
      const args = asRecord(config.args) as SessionsUiArgs
      await report(await runSessionsUiCheck(router, queryClient, args))
    } else if (config.mode === "line-marks") {
      // Every other changed line of the benchmark sample marked on the diff, toggled and
      // scrolled (bench/line-marks-selftest.mjs).
      await report(await runLineMarksCheck(parseLineMarksArgs(asRecord(config.args))))
    } else if (config.mode === "commits") {
      // The Commits tab on screen (bench/commits-selftest.mjs), against
      // bench/make-commits-sample.mjs's repository.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const args = asRecord(config.args) as CommitsArgs
      await report(await runCommitsCheck(router, queryClient, args))
    } else if (config.mode === "staging") {
      // Ticking lines, runs and files and committing on screen (bench/staging-selftest.mjs),
      // against bench/make-staging-sample.mjs's repository; the runner checks the index.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const args = asRecord(config.args) as StagingArgs
      await report(await runStagingCheck(router, queryClient, args))
    } else if (config.mode === "update") {
      // In-app updates on screen, offline: rehearsed checks, downloads and a restart
      // (bench/update-selftest.mjs).
      await report(await runUpdateCheck(router))
    } else if (config.mode === "machines") {
      // Other machines on screen (bench/machines-selftest.mjs): synthetic ones, helpers of this
      // build in temporary folders, never ssh; the runner kills one and takes them all away.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const args = asRecord(config.args) as MachinesArgs
      await report(await runMachinesCheck(router, queryClient, args))
    } else if (config.mode === "ticks") {
      // What a tick costs with many uncommitted files (bench/tick-selftest.mjs, a measurement
      // that is asked for before it is run), against bench/make-tick-sample.mjs's repository.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the sample generator's manifest
      const args = asRecord(config.args) as TickArgs
      await report(await runTickCheck(router, queryClient, args))
    } else {
      await report({
        check: config.mode,
        error: `unknown self-test: ${config.mode}`,
      })
    }
  } catch (error) {
    await report({ check: config.mode, error: String(error) })
  }
}
