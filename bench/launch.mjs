// One launch of the app for a self-test runner: starts it, reads what it says line by line,
// and hands back its report.
//
// The app's output arrives in chunks of whatever size the pipe delivers, and a chunk can end
// in the middle of a line (or of a UTF-8 character). Everything here works on whole lines:
// both streams are decoded as UTF-8 (a character split between chunks is joined again), a
// line is passed on only once its newline has arrived, and what is left when a stream ends
// counts as its last line. A cue matched against a raw chunk could be missed, or seen with
// the runner's own indent inside it.

import { spawn } from "node:child_process"

/** Printed by the app (src-tauri/src/selftest.rs) before the report. */
export const RESULT_MARKER = "GITOOL_SELFTEST_RESULT "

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
  try {
    return JSON.parse(line.slice(RESULT_MARKER.length))
  } catch (error) {
    return { error: `the report line is not JSON: ${String(error)}` }
  }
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
}) {
  return new Promise((done) => {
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
      const report =
        findReport(stdout) ??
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
