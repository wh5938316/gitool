// Runs the `update` self-test (src/bench/update-check.ts): in-app updates on screen, offline.
//
//   pnpm tauri build --no-bundle
//   node bench/update-selftest.mjs <scratch-dir>
//
// One launch on a throwaway database in <scratch-dir>. Nothing is asked of the network: a
// self-test is offline (src-tauri/src/update.rs), so the app starts with updates off, and the
// page then has the backend rehearse what checks find and how downloads end. A restart is
// rehearsed as well: everything a restart checks, then nothing installed and nothing restarted.
import { mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

import { VOID_EXIT, failedBeforeVoid, launchApp, voidLine, voidReason } from "./launch.mjs"

const LAUNCH_MS = 180_000

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/update-selftest.mjs <scratch-dir>")
  process.exit(2)
}
mkdirSync(target, { recursive: true })
const dataDir = join(resolve(target), "selftest-data")
rmSync(dataDir, { recursive: true, force: true })

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const report = await launchApp({
  app,
  check: "update",
  limitMs: LAUNCH_MS,
  env: { ...process.env, GITOOL_SELFTEST: "update", GITOOL_DATA_DIR: dataDir },
  onSpawn: (child) => {
    running = child
  },
})
running = undefined
rmSync(dataDir, { recursive: true, force: true })
console.log(JSON.stringify(report, null, 2))

const failedBefore = failedBeforeVoid(report)
if (report.error !== undefined || failedBefore.length > 0) {
  console.error(report.error ?? `failed ${failedBefore.join(", ")}; then ${voidReason(report)}`)
  console.log("update self-test: FAIL")
  process.exit(1)
}
if (voidReason(report) !== undefined) {
  console.log(voidLine("update", [report]))
  process.exit(VOID_EXIT)
}
console.log(`update self-test: PASS (${Object.keys(report.checks ?? {}).length} checks)`)
