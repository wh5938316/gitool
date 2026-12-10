// Runs the `machines` self-test: the app with two synthetic machines (`alpha`, `beta`, each a
// helper of this build with a data folder of its own) and one where there is no helper
// (`gamma`), all under one temporary folder; never ssh.
//
//   pnpm tauri build --no-bundle
//   node bench/machines-selftest.mjs
//
// Builds the helper first (incremental), makes the sample (bench/make-machines-sample.mjs),
// launches the app once (src/bench/machines-check.ts), and after it has quit takes the helpers
// away (bench/machines-place.mjs): `stop`, then SIGKILL only to this run's, then the folder.
// Any gitool-helper still running after that fails the run and is printed, not touched.
//
// The page asks for a change from outside with a `machines-cue <name>` line on stderr:
//   touch-alpha   a new file in the shared repository (alpha's watcher reports it)
//   kill-alpha    SIGKILL to alpha's resident helper, by the pid file in its data folder
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { failedBeforeVoid, launchApp, VOID_EXIT, voidLine, voidReason } from "./launch.mjs"
import {
  buildHelper,
  cleanUp,
  helpersOf,
  machinesEnv,
  makeMachinesPlace,
} from "./machines-place.mjs"
import { makeMachinesSample } from "./make-machines-sample.mjs"

const LAUNCH_MS = 420_000
const KILL_AFTER_MS = 5000
const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const gitPath = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()
if (gitPath === "") {
  console.error("no git on PATH")
  process.exit(2)
}
/** The app's PATH, which the machines' helpers are given as well: git's folder first. */
const appPath = `${dirname(gitPath)}:${BASE_PATH}`

let helper
try {
  helper = buildHelper()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  console.log("machines self-test: FAIL (the helper did not build)")
  process.exit(1)
}

const place = makeMachinesPlace()
const sample = makeMachinesSample(join(place.root, "sample"), place.home)
const dataDir = join(place.root, "app-data")
// A fake login shell (asked as `zsh -l -i -c <probe>`, like the real one), with git on its PATH.
const bin = join(place.root, "bin")
mkdirSync(bin)
const shell = join(bin, "zsh")
writeFileSync(shell, `#!/bin/sh\nPATH='${appPath}'; export PATH\nexec /bin/sh -c "$4"\n`)
chmodSync(shell, 0o755)

let running
let cleaned
function cleanOnce() {
  cleaned ??= cleanUp(place, helper)
  return cleaned
}
process.on("exit", () => {
  running?.kill("SIGKILL")
  cleanOnce()
})
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

/** What the runner does when the page asks; see the cues in the header. */
const actions = {
  "touch-alpha": () => {
    writeFileSync(join(sample.repo, "from-outside.txt"), "written by the runner\n")
  },
  "kill-alpha": () => {
    const pid = Number(readFileSync(join(place.data.alpha, "run/helper.pid"), "utf8").trim())
    // Only once its arguments say it is alpha's resident helper.
    const ours = helpersOf(place.data.alpha).some(
      (each) => each.pid === pid && each.args.includes(" daemon ")
    )
    if (!ours) throw new Error(`${pid} is not alpha's resident helper`)
    process.kill(pid, "SIGKILL")
  },
}

const env = { PATH: appPath, HOME: place.home, SHELL: shell }
for (const name of ["USER", "LOGNAME", "TMPDIR", "__CF_USER_TEXT_ENCODING"])
  if (process.env[name] !== undefined) env[name] = process.env[name]
for (const name of Object.keys(process.env))
  if (name.startsWith("GITOOL_SELFTEST_")) env[name] = process.env[name]

const report = await launchApp({
  app,
  check: "machines",
  limitMs: LAUNCH_MS,
  killAfterMs: KILL_AFTER_MS,
  env: {
    ...env,
    ...machinesEnv(place, helper),
    GITOOL_SELFTEST: "machines",
    GITOOL_SELFTEST_ARGS: JSON.stringify({ ...sample, home: place.home }),
    GITOOL_DATA_DIR: dataDir,
  },
  onSpawn: (child) => {
    running = child
  },
  onLine: (line) => {
    const cue = line.match(/^\[page\] machines-cue (\S+)$/)
    if (cue === null) return
    const action = actions[cue[1]]
    if (action === undefined) console.error(`    [runner] unknown cue ${cue[1]}`)
    else {
      try {
        action()
        console.error(`    [runner] ${cue[1]} done`)
      } catch (error) {
        console.error(
          `    [runner] ${cue[1]} failed: ${error instanceof Error ? error.message : error}`
        )
      }
    }
  },
})
running = undefined
console.log(JSON.stringify(report, null, 2))

const leftovers = cleanOnce()
console.log(
  `helpers: stop ${JSON.stringify(leftovers.stopped)}; killed ${leftovers.killed.length}; this run's gone: ${leftovers.gone}`
)
if (leftovers.left.length > 0)
  console.error(
    `gitool-helper still running after the clean-up (pids ${leftovers.left.join(", ")}): not touched`
  )

const failedBefore = failedBeforeVoid(report)
if (report.error !== undefined || failedBefore.length > 0 || leftovers.left.length > 0) {
  if (report.error !== undefined || failedBefore.length > 0)
    console.error(report.error ?? `failed ${failedBefore.join(", ")}; then ${voidReason(report)}`)
  console.log("machines self-test: FAIL")
  process.exit(1)
}
if (voidReason(report) !== undefined) {
  console.log(voidLine("machines", [report]))
  process.exit(VOID_EXIT)
}
console.log(`machines self-test: PASS (${Object.keys(report.checks ?? {}).length} checks)`)
