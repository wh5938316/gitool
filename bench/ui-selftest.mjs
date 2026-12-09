// Runs the `ui` self-test (src/bench/ui-check.ts): the scroll rules measured on screen, the
// motion, the navigation keys, against a repository with 400 more branches:
//
//   pnpm tauri build --no-bundle
//   node bench/ui-selftest.mjs <scratch-dir>
//
// Builds the sample afresh every run (bench/make-branches-sample.mjs --bulk-branches 400, plus a
// long new file in the main checkout so a diff runs past a screen). The
// page asks for a change from outside with a `ui-cue <name>` line on stderr: `new-branch`
// makes a branch with a commit newer than every other (so its row comes in near the top of
// the list, above where the page is scrolled to), `drop-branch` deletes it again. Also says
// how smoothly the long list scrolled (p95 frame time; the project's line is 20 ms), which is
// reported, not judged.
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { VOID_EXIT, failedBeforeVoid, launchApp, voidLine, voidReason } from "./launch.mjs"

const LAUNCH_MS = 400_000
const BRANCHES = 400
/** The project's line for scrolling: p95 frame time. */
const P95_LINE_MS = 20

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/ui-selftest.mjs <scratch-dir>")
  process.exit(2)
}
execFileSync(
  "node",
  [join(root, "bench/make-branches-sample.mjs"), target, "--bulk-branches", String(BRANCHES)],
  { stdio: "ignore" }
)
const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))
// A long new file in the main checkout: the base branch's Unstaged diff runs past a screen, for
// the scroll capsule over a diff.
writeFileSync(
  join(manifest.repo, "notes-long.txt"),
  Array.from({ length: 600 }, (_, n) => `line ${n + 1}\n`).join("")
)
const dataDir = join(manifest.root ?? resolve(target), "selftest-data")
rmSync(dataDir, { recursive: true, force: true })

let added = 0
function git(...args) {
  execFileSync(
    "git",
    [
      "-C",
      manifest.repo,
      "-c",
      "user.name=bench",
      "-c",
      "user.email=bench@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  )
}

/** A branch whose one commit is newer than any other: its row sorts in right after the base. */
function newBranch() {
  added += 1
  const name = `aaa/new-${added}`
  const tree = execFileSync("git", ["-C", manifest.repo, "rev-parse", "HEAD^{tree}"])
    .toString()
    .trim()
  const commit = execFileSync(
    "git",
    [
      "-C",
      manifest.repo,
      "-c",
      "user.name=bench",
      "-c",
      "user.email=bench@example.invalid",
      "commit-tree",
      tree,
      "-p",
      "HEAD",
      "-m",
      name,
    ],
    {
      env: {
        ...process.env,
        GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) + 86_400} +0000`,
      },
    }
  )
    .toString()
    .trim()
  git("branch", name, commit)
  return name
}

let last
const actions = {
  "new-branch": () => {
    last = newBranch()
  },
  "drop-branch": () => {
    if (last !== undefined) git("branch", "-D", last)
    last = undefined
  },
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const report = await launchApp({
  app,
  check: "ui",
  limitMs: LAUNCH_MS,
  env: {
    ...process.env,
    GITOOL_SELFTEST: "ui",
    GITOOL_SELFTEST_ARGS: JSON.stringify(manifest),
    GITOOL_DATA_DIR: dataDir,
  },
  onSpawn: (child) => {
    running = child
  },
  onLine: (line) => {
    const cue = line.match(/^\[page\] ui-cue (\S+)$/)
    if (cue === null) return
    const action = actions[cue[1]]
    if (action === undefined) console.error(`    [runner] unknown cue ${cue[1]}`)
    else {
      action()
      console.error(`    [runner] ${cue[1]} done`)
    }
  },
})
running = undefined
rmSync(dataDir, { recursive: true, force: true })
console.log(JSON.stringify(report, null, 2))

const scroll = report.longListScroll
if (scroll !== undefined)
  console.log(
    `long list (${scroll.rows} rows): ${scroll.frames} frames, p50 ${scroll.p50} ms, p95 ${scroll.p95} ms, max ${scroll.max} ms, ${scroll.over20ms} over 20 ms; the line is p95 <= ${P95_LINE_MS} ms: ${scroll.p95 <= P95_LINE_MS ? "met" : "NOT met"} (reported, not judged)`
  )
const failedBefore = failedBeforeVoid(report)
if (report.error !== undefined || failedBefore.length > 0) {
  console.error(report.error ?? `failed ${failedBefore.join(", ")}; then ${voidReason(report)}`)
  console.log("ui self-test: FAIL")
  process.exit(1)
}
if (voidReason(report) !== undefined) {
  console.log(voidLine("ui", [report]))
  process.exit(VOID_EXIT)
}
console.log(`ui self-test: PASS (${Object.keys(report.checks ?? {}).length} checks)`)
