// Runs the `line-marks` self-test (src/bench/line-marks-check.tsx): marks every other changed
// line of the benchmark sample through the viewer's row decoration, times turning the marks on
// and off (by re-laying out the rendered items, and by raising every item's version), counts
// what the library redid, and records the benchmark's scroll segments with marks off and on:
//
//   pnpm tauri build --no-bundle
//   node bench/make-sample.mjs /tmp/gitool-bench-sample
//   node bench/line-marks-selftest.mjs /tmp/gitool-bench-sample [--rounds 1] [--trigger rerender]
//
// One launch measures both triggers unless --trigger names one. Judged: the marks show where
// they were set, alternate line by line, follow the scrolling and go away when turned off.
// Times are reported, not judged. The sample is only read; each launch has a throwaway database.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { VOID_EXIT, failedBeforeVoid, launchApp, voidReason } from "./launch.mjs"

// Above the page's own limit (600 s) plus loading the sample.
const LAUNCH_MS = 720_000
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    rounds: { type: "string", default: "1" },
    trigger: { type: "string", multiple: true },
  },
})
if (positionals[0] === undefined) {
  console.error(
    "usage: node bench/line-marks-selftest.mjs <bench-sample> [--rounds N] [--trigger rerender|version]"
  )
  process.exit(2)
}
const repo = resolve(positionals[0])
const app = join(resolve(import.meta.dirname, ".."), "target/release/gitool")
const triggers = values.trigger ?? ["rerender", "version"]

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const toggleRows = []
const scrollRows = []
let failed = false
let voided = false
for (let round = 1; round <= Number(values.rounds); round += 1) {
  const dataDir = mkdtempSync(join(tmpdir(), "gitool-line-marks-"))
  const report = await launchApp({
    app,
    check: "line-marks",
    limitMs: LAUNCH_MS,
    echo: false,
    env: {
      ...process.env,
      GITOOL_SELFTEST: "line-marks",
      GITOOL_SELFTEST_ARGS: JSON.stringify({ repo, triggers }),
      GITOOL_DATA_DIR: dataDir,
    },
    onSpawn: (child) => {
      running = child
    },
  })
  running = undefined
  rmSync(dataDir, { recursive: true, force: true })
  console.log(JSON.stringify({ round, ...report }))
  const result =
    report.error ?? (voidReason(report) === undefined ? "ok" : `VOID ${voidReason(report)}`)
  for (const [key, group] of Object.entries(report.toggleSummary ?? {}))
    toggleRows.push({
      round,
      toggle: key,
      "drawn ms (median)": group.medianDrawnMs,
      "drawn ms (max)": group.maxDrawnMs,
      "laid out ms": group.medianLaidOutMs,
      "script in frame ms": group.medianScriptInFrameMs,
      "frame ms": group.medianFrameMs,
      "call ms": group.medianCallMs,
      layouts: group.layoutsPerToggle,
      "mark attrs": group.markAttributesPerToggle,
      "nodes rebuilt": group.nodesRebuiltPerToggle,
      "started tokenizing": group.anyStartedTokenizing,
      "highlight results": group.highlightResultsArrived,
    })
  for (const marks of ["off", "on"]) {
    const o = report.scrollSummary?.[marks] ?? {}
    scrollRows.push({
      round,
      marks,
      frames: o.frames,
      "p50 ms": o.worstP50,
      "p95 ms": o.worstP95,
      "max ms": o.max,
      "slow %": o.slowFramePct,
      result,
    })
  }
  if (report.error !== undefined || failedBeforeVoid(report).length > 0) failed = true
  else if (voidReason(report) !== undefined) voided = true
}
console.table(toggleRows)
console.table(scrollRows)
if (failed) {
  console.log("line-marks self-test: FAIL")
  process.exit(1)
}
if (voided) {
  console.log(
    "line-marks self-test: VOID (a launch was not drawn or the machine slept; run it again)"
  )
  process.exit(VOID_EXIT)
}
console.log(
  `line-marks self-test: PASS (${Number(values.rounds)} launches; times reported, not judged)`
)
