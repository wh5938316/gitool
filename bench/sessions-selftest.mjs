// Runs the `sessions` self-test against synthetic agent folders, twice, on one throwaway
// database:
//
//   pnpm tauri build --no-bundle
//   node bench/sessions-selftest.mjs /tmp/gitool-sessions
//
// 1. Builds the sample afresh (bench/make-sessions-sample.mjs; the run changes it).
// 2. `first`: the page points the scan roots at the sample's folders (the defaults are a
//    real person's and are never scanned here), adds the repositories, scans, and compares
//    the scan's counts and every branch and location group with the manifest; binds a
//    session by hand and undoes it; scans again and checks that nothing was read.
// 3. The runner changes the folders as agents and people would: a transcript grows (its
//    half-written last line is finished and a branch switch follows), one is deleted, one
//    is added, a Desktop session is deleted in the app, a Codex rollout is compressed, a
//    worktree is removed and a branch renamed.
// 4. `second`: a second launch on the same database scans and checks that only what was
//    added was read, and that the groups follow.
//
// Nothing here needs the window drawn: it runs with the screen off as well.
import { execFileSync, spawn } from "node:child_process"
import { appendFileSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { zstdCompressSync } from "node:zlib"

import { eachLine, findReport, gateLaunch, policyLine } from "./launch.mjs"

/** One launch; the page gives up on its own after 120 s and reports what it has. */
const LAUNCH_MS = 180_000
const KILL_AFTER_MS = 5000

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/sessions-selftest.mjs <sample-dir>")
  process.exit(2)
}
execFileSync("node", [join(root, "bench/make-sessions-sample.mjs"), target], { stdio: "inherit" })
const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))
const dataDir = join(manifest.root, "selftest-data")
rmSync(dataDir, { recursive: true, force: true })

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

function launch(phase, extra = {}) {
  // Before every launch: with the lid closed or one display the runner ends here, unlaunched.
  gateLaunch({ name: "sessions self-test" })
  return new Promise((done) => {
    const child = spawn(app, [], {
      env: {
        ...process.env,
        GITOOL_SELFTEST: "sessions",
        GITOOL_SELFTEST_ARGS: JSON.stringify({ ...manifest, ...extra, phase }),
        GITOOL_DATA_DIR: dataDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    running = child
    // Whole lines only: a chunk of output can end in the middle of one (launch.mjs).
    const stdout = []
    let lastStep = "(the page logged no step)"
    eachLine(child.stdout, (line) => stdout.push(line))
    eachLine(child.stderr, (line) => {
      const match = line.match(/^\[page\] sessions \+[\d.]+s: (.*)$/)
      if (match !== null) lastStep = match[1]
      process.stderr.write(`    ${line}\n`)
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGTERM")
      setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS).unref()
    }, LAUNCH_MS)
    child.on("close", () => {
      clearTimeout(timer)
      running = undefined
      const report = findReport(stdout)
      if (report !== undefined) process.stderr.write(`    ${policyLine(report)}\n`)
      if (report !== undefined) done(report)
      else if (timedOut)
        done({ phase, error: `no report within ${LAUNCH_MS / 1000} s; last step: ${lastStep}` })
      else done({ phase, error: `the app exited without reporting; last step: ${lastStep}` })
    })
  })
}

function git(cwd, ...args) {
  execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] })
}

/** What agents and people do between the launches; returns what the second scan must read. */
function mutate() {
  const { grow, remove, added, desktopDeleted, compress, removeWorktree, renameBranch } =
    manifest.mutate
  const offset = manifest.sizes.S10 - grow.half.length
  const whole = JSON.stringify({
    type: "user",
    cwd: grow.cwd,
    sessionId: grow.session,
    gitBranch: "main",
  })
  const message = (minute) =>
    JSON.stringify({
      type: "user",
      cwd: grow.cwd,
      sessionId: grow.session,
      gitBranch: "feat/login",
      timestamp: `2026-11-20T10:${minute}:00.000Z`,
      message: { role: "user", content: "synthetic" },
    })
  appendFileSync(grow.path, `${whole.slice(grow.half.length)}\n${message(50)}\n${message(51)}\n`)
  rmSync(remove)
  const addedLine = JSON.stringify({
    type: "user",
    cwd: added.cwd,
    sessionId: added.session,
    gitBranch: "feat/login",
    timestamp: "2026-11-20T10:55:00.000Z",
  })
  writeFileSync(added.path, `${addedLine}\n`)
  rmSync(desktopDeleted.record)
  writeFileSync(desktopDeleted.marker, "1795170000000")
  writeFileSync(`${compress}.zst`, zstdCompressSync(readFileSync(compress)))
  rmSync(compress)
  git(manifest.repos.app, "worktree", "remove", removeWorktree)
  git(manifest.repos.app, "branch", "-m", ...renameBranch)
  return {
    expectedClaudeBytes: statSync(grow.path).size - offset + statSync(added.path).size,
  }
}

const first = await launch("first")
console.log(JSON.stringify(first, null, 2))
const reports = [first]
if (first.error === undefined) {
  const expected = mutate()
  const second = await launch("second", expected)
  console.log(JSON.stringify(second, null, 2))
  reports.push(second)
}
// Keep the sample from being mistaken for a fresh one, and drop the database: it only ever
// holds the sample's sessions, but nothing should outlive the run.
renameSync(join(manifest.root, "manifest.json"), join(manifest.root, "manifest.used.json"))
rmSync(dataDir, { recursive: true, force: true })

const failed = reports.filter((report) => report.error !== undefined)
for (const report of failed) console.error(`${report.phase}: ${report.error}`)
console.log(failed.length > 0 ? "sessions self-test: FAIL" : "sessions self-test: PASS")
process.exit(failed.length === 0 ? 0 : 1)
