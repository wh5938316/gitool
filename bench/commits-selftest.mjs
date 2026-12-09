// Runs the `commits` self-test (src/bench/commits-check.ts): a branch's Commits tab on screen,
// against bench/make-commits-sample.mjs's repository:
//
//   pnpm tauri build --no-bundle
//   node bench/commits-selftest.mjs <scratch-dir>
//
// Builds the sample afresh every run. The page asks for a change from outside with a
// `commits-cue <name>` line on stderr: `read-only` (after everything that only reads) has the
// runner compare every file of the repository and its remote with how they were when the
// sample was built, sizes and modification times; `edit-file` writes a file in the checkout;
// `new-commit` puts a commit on feat/ledger (checked out nowhere) by moving its ref.
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { VOID_EXIT, failedBeforeVoid, launchApp, voidLine, voidReason } from "./launch.mjs"

const LAUNCH_MS = 400_000

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/commits-selftest.mjs <scratch-dir>")
  process.exit(2)
}
execFileSync("node", [join(root, "bench/make-commits-sample.mjs"), target], { stdio: "ignore" })
const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))
const dataDir = join(resolve(target), "selftest-data")
rmSync(dataDir, { recursive: true, force: true })

/** Every file under `folder`, with its size and modification time. */
function files(folder, into = new Map()) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) files(path, into)
    else {
      const stat = statSync(path)
      into.set(path, `${stat.size}:${stat.mtimeMs}`)
    }
  }
  return into
}
const watched = [join(manifest.app, ".git"), manifest.remote]
const snapshot = () => {
  const all = new Map()
  for (const folder of watched) files(folder, all)
  return all
}
const built = snapshot()
let readOnly

function git(...args) {
  return execFileSync("git", ["-C", manifest.app, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Ada Lovelace",
      GIT_AUTHOR_EMAIL: "ada@example.invalid",
      GIT_COMMITTER_NAME: "Ada Lovelace",
      GIT_COMMITTER_EMAIL: "ada@example.invalid",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

const actions = {
  "read-only": () => {
    const now = snapshot()
    const changed = []
    for (const [path, stamp] of now)
      if (built.get(path) !== stamp)
        changed.push(`${built.has(path) ? "changed" : "added"} ${path}`)
    for (const path of built.keys()) if (!now.has(path)) changed.push(`removed ${path}`)
    readOnly = { files: now.size, changed }
  },
  "edit-file": () => {
    writeFileSync(join(manifest.app, "scratch.txt"), `edited ${Date.now()}\n`)
  },
  "new-commit": () => {
    const branch = manifest.ledger.branch
    const tip = git("rev-parse", `refs/heads/${branch}`)
    const tree = git("rev-parse", `${tip}^{tree}`)
    const commit = git("commit-tree", tree, "-p", tip, "-m", "Keep the totals page in step")
    git("update-ref", `refs/heads/${branch}`, commit, tip)
  },
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const report = await launchApp({
  app,
  check: "commits",
  limitMs: LAUNCH_MS,
  env: {
    ...process.env,
    GITOOL_SELFTEST: "commits",
    GITOOL_SELFTEST_ARGS: JSON.stringify(manifest),
    GITOOL_DATA_DIR: dataDir,
  },
  onSpawn: (child) => {
    running = child
  },
  onLine: (line) => {
    const cue = line.match(/^\[page\] commits-cue (\S+)$/)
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
// The runner's own check: what only read changed nothing in the repository. Judged only when
// the page got as far as asking.
report.readOnly = readOnly
const wrote = readOnly !== undefined && readOnly.changed.length > 0
if (readOnly !== undefined && report.checks !== undefined)
  report.checks.readingChangedNothingInTheRepository = !wrote
console.log(JSON.stringify(report, null, 2))

const failedBefore = failedBeforeVoid(report)
if (report.error !== undefined || failedBefore.length > 0 || wrote) {
  console.error(
    report.error ??
      (wrote
        ? "reading changed the repository"
        : `failed ${failedBefore.join(", ")}; then ${voidReason(report)}`)
  )
  console.log("commits self-test: FAIL")
  process.exit(1)
}
if (voidReason(report) !== undefined) {
  console.log(voidLine("commits", [report]))
  process.exit(VOID_EXIT)
}
console.log(`commits self-test: PASS (${Object.keys(report.checks ?? {}).length} checks)`)
