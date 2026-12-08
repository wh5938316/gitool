// Runs the `ticks` measurement (src/bench/tick-check.ts): what a tick costs on the page with
// many uncommitted files, against bench/make-tick-sample.mjs's repository:
//
//   pnpm tauri build --no-bundle
//   node bench/tick-selftest.mjs <scratch-dir> [count]
//
// ASK BEFORE RUNNING IT: it opens a window and ticks and scrolls a large diff for about a
// minute (with one display, the window comes to the front and takes the keyboard). It reports
// numbers and judges nothing: per tick, how long until everything settled, the longest gap
// between frames and how many were over 50 ms, how often the list and the whole diff were read
// again, and how many files were highlighted again.
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

import { VOID_EXIT, launchApp, voidLine, voidReason } from "./launch.mjs"

const LAUNCH_MS = 300_000

const root = resolve(import.meta.dirname, "..")
// Another build to measure (one kept from before a change, to compare): GITOOL_TICKS_APP.
const app = process.env.GITOOL_TICKS_APP ?? join(root, "target/release/gitool")
const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/tick-selftest.mjs <scratch-dir> [count]")
  process.exit(2)
}
execFileSync(
  "node",
  [
    join(root, "bench/make-tick-sample.mjs"),
    target,
    ...(process.argv[3] === undefined ? [] : [process.argv[3]]),
  ],
  { stdio: "ignore" }
)
const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))
const dataDir = join(resolve(target), "selftest-data")
rmSync(dataDir, { recursive: true, force: true })

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const report = await launchApp({
  app,
  check: "ticks",
  limitMs: LAUNCH_MS,
  env: {
    ...process.env,
    GITOOL_SELFTEST: "ticks",
    GITOOL_SELFTEST_ARGS: JSON.stringify(manifest),
    GITOOL_DATA_DIR: dataDir,
  },
  onSpawn: (child) => {
    running = child
  },
})
running = undefined
rmSync(dataDir, { recursive: true, force: true })
console.log(JSON.stringify(report, null, 2))
if (report.error !== undefined) {
  console.error(report.error)
  console.log("ticks measurement: FAIL")
  process.exit(1)
}
if (voidReason(report) !== undefined) {
  console.log(voidLine("ticks", [report]))
  process.exit(VOID_EXIT)
}
console.log("ticks measurement: done (numbers only, nothing judged)")
