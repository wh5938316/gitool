// One launch of the app for a self-test runner: starts it, reads what it says line by line,
// and hands back its report.
//
// The app's output arrives in chunks of whatever size the pipe delivers, and a chunk can end
// in the middle of a line (or of a UTF-8 character). Everything here works on whole lines:
// both streams are decoded as UTF-8 (a character split between chunks is joined again), a
// line is passed on only once its newline has arrived, and what is left when a stream ends
// counts as its last line. A cue matched against a raw chunk could be missed, or seen with
// the runner's own indent inside it.

import { execFileSync, spawn } from "node:child_process"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

/** Printed by the app (src-tauri/src/selftest.rs) before the report. */
export const RESULT_MARKER = "GITOOL_SELFTEST_RESULT "

/**
 * Set to `1` only when the owner has said that one display is fine: a self-test window then
 * comes to the front and takes the keyboard. Never set by a runner or an agent on its own.
 */
export const ONE_DISPLAY_ENV = "GITOOL_SELFTEST_ONE_DISPLAY_OK"

/**
 * The runner launched nothing because the displays were not as a launch needs them: neither
 * a pass nor a failure. Distinct from usage (2), VOID (3) and the app's own void (4).
 */
export const NOT_LAUNCHED_EXIT = 5

/** Another binary for `node bench/launch.mjs <check>` to launch instead of the release build. */
export const APP_ENV = "GITOOL_SELFTEST_APP"

/**
 * What `ioreg -r -k AppleClamshellState -d 1` says about the lid: "open", "closed", or
 * undefined when it names no lid (not a MacBook) or prints something else.
 */
export function parseClamshell(text) {
  const match = /"AppleClamshellState"\s*=\s*(Yes|No)\b/.exec(text)
  if (match === null) return undefined
  return match[1] === "No" ? "open" : "closed"
}

/**
 * How many displays `system_profiler SPDisplaysDataType -json` lists as online, and whether
 * any of them mirrors another (then they are one screen); undefined when the text is not
 * that report. Only an explicit "online: yes" counts.
 */
export function parseDisplays(text) {
  let report
  try {
    report = JSON.parse(text)
  } catch {
    return undefined
  }
  const gpus = report?.SPDisplaysDataType
  if (!Array.isArray(gpus)) return undefined
  let online = 0
  let mirrored = false
  for (const gpu of gpus)
    for (const display of Array.isArray(gpu?.spdisplays_ndrvs) ? gpu.spdisplays_ndrvs : []) {
      if (display?.spdisplays_online !== "spdisplays_yes") continue
      online += 1
      if (display.spdisplays_mirror === "spdisplays_on") mirrored = true
    }
  return { online, mirrored }
}

/** Runs one of macOS's own tools and returns what it printed. */
function ask(program, args) {
  return execFileSync(program, args, {
    encoding: "utf8",
    timeout: 15_000,
    stdio: ["ignore", "pipe", "ignore"],
  })
}

/**
 * Asks macOS about the lid and the displays, by the tools' absolute paths. Never throws: a
 * question that cannot be answered is reported as `problem`, which refuses the launch.
 */
export function probeDisplays() {
  try {
    const lid = parseClamshell(
      ask("/usr/sbin/ioreg", ["-r", "-k", "AppleClamshellState", "-d", "1"])
    )
    const displays = parseDisplays(
      ask("/usr/sbin/system_profiler", ["SPDisplaysDataType", "-json"])
    )
    if (displays === undefined) return { lid, problem: "system_profiler did not list the displays" }
    return { lid, ...displays }
  } catch (error) {
    return { problem: `could not ask macOS about the displays: ${String(error?.message ?? error)}` }
  }
}

/**
 * Whether a self-test window may be launched, from what `probeDisplays` found and the
 * environment: the lid open and at least two displays online (the window then goes onto the
 * built-in display without taking the keyboard from whoever is at the other). With
 * `ONE_DISPLAY_ENV=1` any one display will do, lid or not. Anything unknown refuses.
 */
export function displayVerdict(probe, env) {
  if (probe === undefined || typeof probe.problem === "string")
    return { launch: false, reason: probe?.problem ?? "nothing was found out about the displays" }
  const online = Number.isInteger(probe.online) ? probe.online : 0
  const screens = probe.mirrored === true ? Math.min(online, 1) : online
  if (env?.[ONE_DISPLAY_ENV] === "1") {
    if (screens >= 1) return { launch: true, reason: `${ONE_DISPLAY_ENV}=1, ${screens} online` }
    return { launch: false, reason: "no display is online" }
  }
  const override = `; set ${ONE_DISPLAY_ENV}=1 only when the owner has said one display is fine`
  if (probe.lid === "closed") return { launch: false, reason: `the lid is closed${override}` }
  if (probe.lid !== "open")
    return { launch: false, reason: `no lid was found, so its state is unknown${override}` }
  if (screens < 2) {
    const said =
      probe.mirrored === true
        ? "the displays mirror each other"
        : `${screens} display${screens === 1 ? " is" : "s are"} online`
    return { launch: false, reason: `${said}; a self-test needs two${override}` }
  }
  return { launch: true, reason: `lid open, ${screens} displays online` }
}

/**
 * Checks the displays before a launch and, when a window must not be opened, ends the runner
 * at once with `NOT_LAUNCHED_EXIT` after saying `<name>: NOT LAUNCHED (<why>)`. The runner's
 * own `exit` handlers still run (a sample put back, a child killed). Returns the verdict
 * when the launch may go ahead. `probe`, `env`, `exit` and `log` are for tests.
 */
export function gateLaunch({
  name,
  probe = probeDisplays,
  env = process.env,
  exit = process.exit,
  log = console.log,
}) {
  const verdict = displayVerdict(probe(), env)
  if (verdict.launch) return verdict
  log(`${name}: NOT LAUNCHED (${verdict.reason})`)
  return exit(NOT_LAUNCHED_EXIT)
}

/** The runner's own beat while a launch runs. */
const BEAT_MS = 1000
/**
 * A pause this long between two beats: the runner was not running, so neither was the app
 * (the machine slept: the lid closed, say). The page cannot tell a frozen machine from slow
 * work, and a limit counted in wall time runs out while it sleeps.
 */
const FROZEN_MS = 10_000

/**
 * Calls `onLine` with each whole line `stream` delivers, without its newline; the rest
 * still unterminated when the stream ends is passed on as the last line.
 */
export function eachLine(stream, onLine) {
  stream.setEncoding("utf8")
  let pending = ""
  stream.on("data", (chunk) => {
    pending += chunk
    let end = pending.indexOf("\n")
    while (end !== -1) {
      onLine(pending.slice(0, end).replace(/\r$/, ""))
      pending = pending.slice(end + 1)
      end = pending.indexOf("\n")
    }
  })
  stream.on("end", () => {
    if (pending !== "") onLine(pending)
    pending = ""
  })
}

/** The report in the app's output lines, or undefined when it printed none (or not whole). */
export function findReport(lines) {
  const line = lines.find((row) => row.startsWith(RESULT_MARKER))
  if (line === undefined) return undefined
  let report
  try {
    report = JSON.parse(line.slice(RESULT_MARKER.length))
  } catch (error) {
    return { error: `the report line is not JSON: ${String(error)}` }
  }
  return judgePolicy(report)
}

/**
 * What is wrong with a report's `policy`, the content security policies as the launch met
 * them (src/bench/policy.ts counts the violations, the page's and its workers', and lists the
 * workers it started; src-tauri/src/selftest.rs adds how the report itself reached the app,
 * the policy the page was served with, how many files were served with the workers' policy
 * and whether each started worker's script was one of them), or undefined when nothing is.
 * Judged here, for every runner: any violation fails a launch, and so does a report that
 * cannot say (the watch missing), a page served without a policy, a page whose calls fell
 * back from Tauri's `ipc:` protocol to postMessage, a launch in which no file got the workers'
 * policy (every launch loads the app's own scripts) and a worker whose script did not.
 */
export function policyProblem(report) {
  const policy = report?.policy
  if (typeof policy !== "object" || policy === null || typeof policy.violations !== "number")
    return "the report does not count the content security policy's violations"
  const problems = []
  if (policy.violations > 0) {
    const kinds = Array.isArray(policy.details)
      ? policy.details.map(
          (kind) =>
            `${kind.effective || kind.directive} blocked ${kind.blocked}${typeof kind.worker === "string" ? ` in the ${kind.worker} worker` : ""} ×${kind.count}`
        )
      : []
    problems.push(
      `${policy.violations} content security policy violation${policy.violations === 1 ? "" : "s"}${kinds.length > 0 ? ` (${kinds.join(", ")})` : ""}`
    )
  }
  if (typeof policy.header !== "string" || policy.header === "")
    problems.push("the page was served without a content security policy")
  if (policy.ipc !== "custom-protocol")
    problems.push(`the report reached the app by ${policy.ipc ?? "an unknown way"}, not ipc:`)
  if (policy.ipcFallbacks !== 0)
    problems.push(
      typeof policy.ipcFallbacks === "number"
        ? `Tauri gave up its ipc: protocol for postMessage (${policy.ipcFallbacks}×)`
        : "the report does not count Tauri's fallbacks from its ipc: protocol"
    )
  const workerPolicy = policy.workerPolicy
  if (
    typeof workerPolicy !== "object" ||
    workerPolicy === null ||
    typeof workerPolicy.text !== "string" ||
    !workerPolicy.text.startsWith("default-src 'none'") ||
    typeof workerPolicy.files !== "number"
  )
    problems.push("the report does not say what was served with the workers' policy")
  else if (workerPolicy.files === 0) problems.push("no file was served with the workers' policy")
  if (!Array.isArray(policy.workers))
    problems.push("the report does not list the workers the page started")
  else {
    const unguarded = policy.workers.filter((worker) => worker?.stamped !== true)
    if (unguarded.length > 0)
      problems.push(
        `the script of ${unguarded.map((worker) => `the ${worker?.name ?? "unnamed"} worker (${worker?.path ?? "no path"})`).join(", ")} was served without the workers' policy`
      )
  }
  return problems.length === 0 ? undefined : problems.join("; ")
}

/** One line on a report's policy, for the runner's output whatever else it prints. */
export function policyLine(report) {
  const policy = report?.policy
  if (typeof policy !== "object" || policy === null) return "[policy] not reported"
  const workers = Array.isArray(policy.workers) ? policy.workers : []
  const stamped = workers.filter((worker) => worker?.stamped === true).length
  return `[policy] violations ${policy.violations ?? "not counted"}, expected (the controls') ${policy.expected ?? 0}, ipc ${policy.ipc ?? "unknown"}, fallbacks to postMessage ${policy.ipcFallbacks ?? "not counted"}, served with a policy: ${typeof policy.header === "string" && policy.header !== "" ? "yes" : "no"}, files with the workers' policy ${policy.workerPolicy?.files ?? "not counted"}, workers started ${workers.length} (with the workers' policy ${stamped})${typeof policy.workerEvents === "string" && Object.hasOwn(WORKER_EVENTS, policy.workerEvents) ? WORKER_EVENTS[policy.workerEvents] : ""}`
}

/**
 * What `ping`'s workers' control found of the engine's violation events in a worker
 * (`workerEvents`, src/bench/policy.ts); the other self-tests do not try.
 */
const WORKER_EVENTS = {
  fired: "; the control worker's violations were fired at it and told to the page",
  "none fired":
    "; no violation was fired at the control worker, though what it tried was refused: a worker's violations cannot be seen here",
}

/** `report` with `policyProblem`'s finding added to its error, if there is one. */
export function judgePolicy(report) {
  const problem = policyProblem(report)
  if (problem === undefined) return report
  return { ...report, error: report.error === undefined ? problem : `${report.error}; ${problem}` }
}

/**
 * Launches `app` with `env` and resolves with what it reported once it has exited.
 *
 * - `check`: the self-test's name, for the step lines (`[page] <check> +1.2s: <step>`) whose
 *   latest is named when the launch ends without a report.
 * - `limitMs`: the launch is stopped (SIGTERM, then SIGKILL after `killAfterMs`) when it
 *   runs longer.
 * - `onLine(line)`: every line of the app's stderr, as it arrives.
 * - `onSpawn(child)`: the child, as soon as it exists (to kill it when the runner stops).
 * - `echo`: stderr is copied to the runner's own stderr, each line indented by `indent`.
 * - `gate`: options for `gateLaunch` (tests inject the probe and the exit). Every launch is
 *   gated: with the lid closed or fewer than two displays the runner ends here, unlaunched.
 *
 * The resolved report gets `error` when there was none: no report in time, or none at all.
 * When the machine slept during the launch (`frozen`, the runner's own beats stopped), a run
 * that stopped is void instead of an error: its limit ran out in wall time while nothing ran.
 * Its error is kept as `errorWhileFrozen`; see `frozenVoid`.
 */
export function launchApp({
  app,
  env,
  check,
  limitMs,
  killAfterMs = 5000,
  onLine,
  onSpawn,
  echo = true,
  indent = "    ",
  gate = {},
}) {
  return new Promise((done) => {
    gateLaunch({ name: `${check ?? "launch"} self-test`, ...gate })
    const child = spawn(app, [], { env, stdio: ["ignore", "pipe", "pipe"] })
    onSpawn?.(child)
    const stdout = []
    let lastStep = "(the page logged no step)"
    const stepLine = check === undefined ? undefined : `[page] ${check} +`
    eachLine(child.stdout, (line) => stdout.push(line))
    eachLine(child.stderr, (line) => {
      if (echo) process.stderr.write(`${indent}${line}\n`)
      if (stepLine !== undefined && line.startsWith(stepLine)) {
        const step = line.slice(stepLine.length).match(/^[\d.]+s: (.*)$/)
        if (step !== null) lastStep = step[1]
      }
      onLine?.(line)
    })
    const frozen = []
    let beatAt = Date.now()
    const beat = setInterval(() => {
      const now = Date.now()
      if (now - beatAt > FROZEN_MS)
        frozen.push({
          at: new Date(beatAt).toISOString(),
          seconds: Math.round((now - beatAt) / 1000),
        })
      beatAt = now
    }, BEAT_MS)
    let timedOut = false
    const timer =
      limitMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true
            child.kill("SIGTERM")
            setTimeout(() => child.kill("SIGKILL"), killAfterMs).unref()
          }, limitMs)
    // `close`, not `exit`: both pipes have ended, so every line has been read.
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      clearInterval(beat)
      const found = findReport(stdout)
      if (found !== undefined) process.stderr.write(`${indent}${policyLine(found)}\n`)
      const report =
        found ??
        (timedOut
          ? { error: `no report within ${limitMs / 1000} s; last step: ${lastStep}` }
          : {
              error: `the app exited without reporting (${signal ?? `code ${code}`}); last step: ${lastStep}`,
            })
      done(frozen.length > 0 ? frozenVoid(report, frozen, lastStep) : report)
    })
  })
}

/**
 * `report` from a launch during which the machine slept; see `launchApp`. A run that stopped
 * (no report in time, the app gone, or the page's own "stopped at" after a wait ran out) is
 * void; checks the page saw fail stay failures, as they do when frames stop, since it cannot
 * be told whether they were decided before the sleep.
 */
export function frozenVoid(report, frozen, lastStep) {
  const stopped =
    typeof report.error === "string" &&
    (report.checks === undefined || report.error.startsWith("stopped at"))
  if (report.void !== undefined || !stopped) return { ...report, frozen }
  const { error, ...rest } = report
  const failed = Object.entries(report.checks ?? {})
    .filter(([, ok]) => ok === false)
    .map(([name]) => name)
  const seconds = frozen.reduce((sum, pause) => sum + pause.seconds, 0)
  return {
    ...rest,
    frozen,
    ...(error === undefined ? {} : { errorWhileFrozen: error }),
    void: {
      reason: `the machine slept for ${seconds} s during the launch (from ${frozen[0].at})`,
      step: lastStep,
      failedBefore: failed,
    },
  }
}

/**
 * Why a report could not judge anything: the page stopped getting animation frames (the
 * display asleep, the window covered or hidden) and gave up at once instead of failing its
 * checks one timeout after another, or the machine slept during the launch. Undefined for a
 * report that is not void.
 */
export function voidReason(report) {
  const nothing = report?.void
  if (nothing === undefined || nothing === null) return undefined
  const at = nothing.step === undefined ? "" : ` at "${nothing.step}"`
  return `${nothing.reason ?? "no animation frames"}${at}`
}

/** A void run's exit code, distinct from FAIL's 1. */
export const VOID_EXIT = 3

/**
 * The checks a void report had already seen fail before its frames stopped: failures all
 * the same (they were judged while the window was drawn), so the run is FAIL, not VOID.
 */
export const failedBeforeVoid = (report) =>
  Array.isArray(report?.void?.failedBefore) ? report.void.failedBefore : []

/** The runner's last line for a run in which a launch went void and nothing had failed. */
export function voidLine(name, reports) {
  const said = reports
    .filter((report) => voidReason(report) !== undefined)
    .map((report) => `${report.phase ?? name}: ${voidReason(report)}`)
  return `${name} self-test: VOID (the window was not drawn or the machine slept, so nothing could be judged: ${said.join("; ")})`
}

/**
 * `node bench/launch.mjs <check>`: one gated launch of the release build with
 * `GITOOL_SELFTEST=<check>` (and `GITOOL_SELFTEST_ARGS` and the rest of this environment as
 * they are), for checks that have no runner of their own, such as `ping`. Prints the report
 * and ends with PASS (0), FAIL (1), VOID (3) or NOT LAUNCHED (5). `APP_ENV` names another
 * binary to launch, such as the one inside a bundled `gitool.app`.
 */
async function main(check) {
  if (check === undefined || check.startsWith("-")) {
    console.error("usage: node bench/launch.mjs <check>")
    process.exit(2)
  }
  const app = process.env[APP_ENV] ?? resolve(import.meta.dirname, "../target/release/gitool")
  const report = await launchApp({
    app,
    check,
    limitMs: 900_000,
    env: { ...process.env, GITOOL_SELFTEST: check },
  })
  console.log(JSON.stringify(report, null, 2))
  if (report.error !== undefined || failedBeforeVoid(report).length > 0) {
    console.log(`${check} self-test: FAIL`)
    process.exit(1)
  }
  if (voidReason(report) !== undefined) {
    console.log(voidLine(check, [report]))
    process.exit(VOID_EXIT)
  }
  console.log(`${check} self-test: PASS`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv[2])
