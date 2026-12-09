// Runs the `wheel` self-test (src/bench/wheel-check.ts): a real diff on the branch page, inside
// the app's shell, scrolled a frame at a time with a wheel event on a deep code row each frame,
// as a person's scroll comes. Once per variant, the order alternating round by round:
//
//   pnpm tauri build --no-bundle
//   node bench/make-sample.mjs /tmp/gitool-bench-sample
//   node bench/wheel-selftest.mjs /tmp/gitool-bench-sample [--rounds 2] [--all]
//
// Variants: `as-is`; `every-event` (inner scrollers marked on every wheel and pointer-over
// event, as this pass first did, in place of holds.ts's once per gesture after the frame);
// `no-holds` (no marking at all); `none` (no marking, no watch on the reader, no dialog
// observer). With --all also `no-reader` and `no-modal`, one at a time. Frame times are
// reported, not judged: the diff benchmark (bench/run.mjs) holds the targets. The sample is
// only read; each launch has a throwaway database.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { VOID_EXIT, failedBeforeVoid, launchApp, voidReason } from "./launch.mjs"

const LAUNCH_MS = 360_000
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { rounds: { type: "string", default: "2" }, all: { type: "boolean", default: false } },
})
if (positionals[0] === undefined) {
  console.error("usage: node bench/wheel-selftest.mjs <bench-sample> [--rounds N] [--all]")
  process.exit(2)
}
const repo = resolve(positionals[0])
const app = join(resolve(import.meta.dirname, ".."), "target/release/gitool")
const VARIANTS = {
  "as-is": { off: [] },
  "every-event": { off: [], everyEvent: true },
  "no-holds": { off: ["holds"] },
  none: { off: ["holds", "reader", "modal"] },
  ...(values.all ? { "no-reader": { off: ["reader"] }, "no-modal": { off: ["modal"] } } : {}),
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const rows = []
let failed = false
let voided = false
for (let round = 1; round <= Number(values.rounds); round += 1) {
  const names = Object.keys(VARIANTS)
  for (const name of round % 2 === 1 ? names : names.toReversed()) {
    const dataDir = mkdtempSync(join(tmpdir(), "gitool-wheel-"))
    const report = await launchApp({
      app,
      check: "wheel",
      limitMs: LAUNCH_MS,
      echo: false,
      env: {
        ...process.env,
        GITOOL_SELFTEST: "wheel",
        GITOOL_SELFTEST_ARGS: JSON.stringify({ repo, ...VARIANTS[name] }),
        GITOOL_DATA_DIR: dataDir,
      },
      onSpawn: (child) => {
        running = child
      },
    })
    running = undefined
    rmSync(dataDir, { recursive: true, force: true })
    const o = report.overall ?? {}
    rows.push({
      round,
      variant: name,
      frames: o.frames,
      "p50 ms": o.worstP50,
      "p95 ms": o.worstP95,
      "max ms": o.max,
      "slow %": o.slowFramePct,
      wheels: report.wheelEvents,
      "holds passes": report.holdsPasses,
      "boxes measured": report.holdsBoxesMeasured,
      result:
        report.error ?? (voidReason(report) === undefined ? "ok" : `VOID ${voidReason(report)}`),
    })
    console.log(JSON.stringify({ round, variant: name, ...report }))
    if (report.error !== undefined || failedBeforeVoid(report).length > 0) failed = true
    else if (voidReason(report) !== undefined) voided = true
  }
}
console.table(rows)
if (failed) {
  console.log("wheel self-test: FAIL")
  process.exit(1)
}
if (voided) {
  console.log("wheel self-test: VOID (a launch was not drawn or the machine slept; run it again)")
  process.exit(VOID_EXIT)
}
console.log(`wheel self-test: PASS (${rows.length} launches; frame times reported, not judged)`)
