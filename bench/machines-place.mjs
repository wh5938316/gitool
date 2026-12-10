// The other machines of a self-test, for bench/machines-selftest.mjs and bench/shots.mjs: the
// helper of this build, two synthetic machines (`alpha`, `beta`) each a data folder of its own
// under one temporary folder, and `gamma`, where there is no helper. The app reaches them through
// GITOOL_SELFTEST_HELPER and GITOOL_SELFTEST_MACHINES (src-tauri/src/selftest.rs), helpers started
// as the core's tests start them (an emptied environment, offline mode), never through ssh.
//
// After the app has quit, `cleanUp` takes the helpers away in three steps, as the core's tests
// do (crates/gitool-core/tests/daemon_process.rs): `stop` over the protocol for each data
// folder; SIGKILL for what is still there, only to the processes whose arguments name this
// run's folder; then the folder is deleted (a resident helper whose data folder is gone ends as
// well). What `pgrep -x gitool-helper` still finds after that is a failure the runner reports,
// and leaves alone.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
/** How long `stop` may take for one data folder, and how long killed helpers take to go. */
const STOP_MS = 20_000
const GONE_MS = 5000

/**
 * Builds the helper of this tree (incremental) and gives its absolute path. Throws with
 * cargo's own words when it does not build.
 */
export function buildHelper() {
  const built = spawnSync(
    "cargo",
    ["build", "--release", "-p", "gitool-core", "--bin", "gitool-helper"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  )
  if (built.status !== 0)
    throw new Error(`the helper did not build:\n${built.stderr.split("\n").slice(-30).join("\n")}`)
  return join(root, "target/release/gitool-helper")
}

/**
 * A new place for the machines: a short folder under the system's temporary folder (the
 * helper's socket path has to fit in about a hundred bytes), with a synthetic home folder in it.
 * The data folders are named, not made: each helper makes its own, for its owner only.
 */
export function makeMachinesPlace() {
  const place = mkdtempSync(join(realpathSync(tmpdir()), "gm-"))
  const home = join(place, "home")
  mkdirSync(home)
  return {
    root: place,
    home,
    data: { alpha: join(place, "alpha"), beta: join(place, "beta") },
  }
}

/** What the app is given to reach the machines of `place` with `helper`. */
export function machinesEnv(place, helper) {
  return {
    GITOOL_SELFTEST_HELPER: helper,
    GITOOL_SELFTEST_MACHINES: JSON.stringify({
      home: place.home,
      machines: { alpha: place.data.alpha, beta: place.data.beta, gamma: null },
    }),
  }
}

/** The helper's environment for `stop`: as the app starts it, offline. */
function helperEnv(place) {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: place.home,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    GITOOL_SELFTEST: "1",
  }
}

/** The helpers running now whose arguments name `folder`: pid and arguments (never cut short). */
export function helpersOf(folder) {
  const listed =
    spawnSync("/bin/ps", ["-A", "-ww", "-o", "pid=,args="], { encoding: "utf8" }).stdout ?? ""
  return listed
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter((match) => match !== null)
    .map((match) => ({ pid: Number(match[1]), args: match[2] }))
    .filter(({ args }) => args.includes("gitool-helper") && args.includes(folder))
}

/** The pids `pgrep -x gitool-helper` finds: every helper on this computer, ours or not. */
export function helpersLeft() {
  const found = spawnSync("pgrep", ["-x", "gitool-helper"], { encoding: "utf8" })
  return (found.stdout ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map(Number)
}

function waitUntil(condition, ms) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (condition()) return true
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }
  return condition()
}

/**
 * Takes the helpers of `place` away once the app has quit, and its folder with them. Says
 * what each step did, and which helpers are still running anywhere after it (`left`).
 */
export function cleanUp(place, helper) {
  const stopped = []
  for (const [name, data] of Object.entries(place.data)) {
    if (!existsSync(data)) continue
    const stop = spawnSync(helper, ["stop", "--data-dir", data], {
      env: helperEnv(place),
      encoding: "utf8",
      timeout: STOP_MS,
      stdio: ["ignore", "pipe", "pipe"],
    })
    stopped.push({ machine: name, status: stop.status, signal: stop.signal })
  }
  // Still there (stuck, or never asked): this run's own, by the folder in their arguments.
  const killed = []
  for (const { pid } of helpersOf(place.root)) {
    try {
      process.kill(pid, "SIGKILL")
      killed.push(pid)
    } catch {
      // Gone between the listing and the signal.
    }
  }
  const gone = waitUntil(() => helpersOf(place.root).length === 0, GONE_MS)
  rmSync(place.root, { recursive: true, force: true })
  return { stopped, killed, gone, left: helpersLeft() }
}
