// Runs the `tasks` self-test against a sample from bench/make-tasks-sample.mjs, twice,
// on one throwaway database:
//
//   node bench/make-tasks-sample.mjs /tmp/gitool-tasks
//   pnpm tauri build --no-bundle
//   node bench/tasks-selftest.mjs /tmp/gitool-tasks
//
// 1. `main`: adds the sample through the sidebar, compares the task list, the notes and
//    every kind of diff with the manifest.
// 2. The sample's `doomed` repository is moved aside, so that it is missing.
// 3. `archive`: a second launch on the same database sees it marked missing, archives
//    it, restores it with its notes, archives the sample and adds it back by one of its
//    paths, and deletes `doomed` for good with its notes.
// 4. `doomed` is put back, so the same sample can be run again (an earlier run that was
//    stopped half way is put right at the start).
//
// Every launch has a time limit and so has the whole run; a launch that runs out is
// stopped and reported with the last step its page logged.
import { spawn } from "node:child_process"
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

/** One launch; the page gives up on its own after 180 s and reports what it has. */
const LAUNCH_MS = 240_000
/** Both launches together. */
const TOTAL_MS = 420_000
/** After asking the app to quit, how long before it is killed. */
const KILL_AFTER_MS = 5000

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const sample = process.argv[2]
if (sample === undefined) {
  console.error("usage: node bench/tasks-selftest.mjs <sample-dir>")
  process.exit(2)
}
const regenerate = `regenerate it: node bench/make-tasks-sample.mjs ${sample}`
const manifestPath = join(sample, "manifest.json")
if (!existsSync(manifestPath)) {
  console.error(`${manifestPath} does not exist; ${regenerate}`)
  process.exit(2)
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
const aside = `${manifest.doomed}.away`

function putDoomedBack() {
  if (!existsSync(manifest.doomed) && existsSync(aside)) renameSync(aside, manifest.doomed)
}
putDoomedBack()
if (existsSync(aside)) {
  console.error(`both ${manifest.doomed} and ${aside} exist; ${regenerate}`)
  process.exit(2)
}
for (const path of [manifest.repo, manifest.doomed]) {
  if (existsSync(join(path, ".git"))) continue
  console.error(`the sample is not as generated (${path} is not a repository); ${regenerate}`)
  process.exit(2)
}
/** The app launched now, so that stopping the runner never leaves its window on top. */
let running
process.on("exit", () => {
  running?.kill("SIGKILL")
  putDoomedBack()
})
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

// Under the sample, so that it is thrown away with it and never near a real database.
const dataDir = join(resolve(sample), "selftest-data")
rmSync(dataDir, { recursive: true, force: true })
const deadline = Date.now() + TOTAL_MS

function launch(phase) {
  const limit = Math.min(LAUNCH_MS, deadline - Date.now())
  if (limit <= 0)
    return Promise.resolve({ phase, error: `not started: the run is over ${TOTAL_MS / 1000} s` })
  return new Promise((done) => {
    const child = spawn(app, [], {
      env: {
        ...process.env,
        GITOOL_SELFTEST: "tasks",
        GITOOL_SELFTEST_ARGS: JSON.stringify({ ...manifest, phase }),
        GITOOL_DATA_DIR: dataDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    running = child
    let stdout = ""
    let lastStep = "(the page logged no step)"
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => {
      const text = String(chunk)
      for (const match of text.matchAll(/\[page\] tasks \+[\d.]+s: (.*)/g)) lastStep = match[1]
      process.stderr.write(text.replace(/^/gm, "    "))
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGTERM")
      setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS).unref()
    }, limit)
    child.on("close", () => {
      clearTimeout(timer)
      running = undefined
      const line = stdout.split("\n").find((row) => row.startsWith("GITOOL_SELFTEST_RESULT "))
      if (line !== undefined) done(JSON.parse(line.slice("GITOOL_SELFTEST_RESULT ".length)))
      else if (timedOut)
        done({ phase, error: `no report within ${limit / 1000} s; last step: ${lastStep}` })
      else done({ phase, error: `the app exited without reporting; last step: ${lastStep}` })
    })
  })
}

const first = await launch("main")
console.log(JSON.stringify(first, null, 2))
renameSync(manifest.doomed, aside)
const second = await launch("archive")
console.log(JSON.stringify(second, null, 2))
putDoomedBack()

const reports = [first, second]
const failed = reports.filter((report) => report.error !== undefined)
for (const report of failed) console.error(`${report.phase}: ${report.error}`)
// A check that could not run (the window was not drawn) is not a pass.
const skipped = reports.flatMap((report) => report.skipped ?? [])
if (failed.length > 0) console.log("tasks self-test: FAIL")
else if (skipped.length > 0)
  console.log(`tasks self-test: INCOMPLETE (window not drawn; skipped ${skipped.join(", ")})`)
else console.log("tasks self-test: PASS")
process.exit(failed.length === 0 && skipped.length === 0 ? 0 : 1)
