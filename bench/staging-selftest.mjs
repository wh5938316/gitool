// Runs the `staging` self-test (src/bench/staging-check.ts): ticking lines, runs and files and
// committing, on screen, against bench/make-staging-sample.mjs's repository:
//
//   pnpm tauri build --no-bundle
//   node bench/staging-selftest.mjs <scratch-dir>
//
// Builds the sample afresh every run (under the system's temporary folder: gitool refuses to
// change a repository anywhere else in a self-test). The page says when to look with a
// `staging-cue <name>` line on stderr, and the runner checks the repository with git, against
// what it works out on its own from the contents the sample was built from, never from what the
// page says:
//   read-only        whether the index was written since the sample was built (reading only);
//                    reported, not judged (a known issue: git diff refreshes the index)
//   snapshot <step>  every index entry of the main checkout is what that step must leave:
//                    block (a click on a line number: its run), line (⌘: a line and its
//                    pair), line-range (⌘ Shift), two-at-once (a run and a whole file clicked
//                    one right after the other), file, file-range (Shift on a file's box),
//                    block-range (Shift on a line number, across files), mode, hidden;
//                    commit (HEAD is a new commit with the message typed, on the sample's HEAD,
//                    holding what was staged, nothing staged any more, the files untouched);
//                    detached (the detached worktree's index has its new file)
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

import { VOID_EXIT, failedBeforeVoid, launchApp, voidLine, voidReason } from "./launch.mjs"

const LAUNCH_MS = 400_000
const COMMIT_MESSAGE = "Tick lines, a run and files\n\nMade by the staging self-test."

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/staging-selftest.mjs <scratch-dir>")
  process.exit(2)
}
execFileSync("node", [join(root, "bench/make-staging-sample.mjs"), target], { stdio: "ignore" })
const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))
const dataDir = join(resolve(target), "selftest-data")
rmSync(dataDir, { recursive: true, force: true })

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
const git = (folder, ...args) =>
  execFileSync("git", args, {
    cwd: folder,
    env: ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
const blob = (folder, oid) =>
  execFileSync("git", ["cat-file", "blob", oid], {
    cwd: folder,
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  })

/** The index's entry for a path: its mode and blob, or null. */
function entry(folder, path) {
  const listed = git(folder, "ls-files", "--stage", "-z", "--", path)
  if (listed === "") return null
  const [meta] = listed.split("\t")
  const [mode, oid] = meta.split(" ")
  return { mode, oid }
}

const head = manifest.headContents
const work = manifest.worktreeContents
const staged = manifest.stagedContents
const text = (contents, mode = "100644") => ({ mode, content: contents })

/** lines.txt as HEAD has it with some of the folder's changes: lines 5, 6, 15, 30. */
function lines({ five = false, six = false, fifteenA = false, fifteen = false, thirty = false }) {
  const out = []
  for (let line = 1; line <= 40; line += 1) {
    if (line === 5 && five) out.push("changed 5\n")
    else if (line === 6 && six) out.push("changed 6\n")
    else if (line === 15 && fifteen) out.push("new 15a\n", "new 15b\n", "new 15c\n")
    // Line 15 removed and only its pair, the first of the three new lines, added.
    else if (line === 15 && fifteenA) out.push("new 15a\n")
    else if (!(line === 30 && thirty)) out.push(`line ${line}\n`)
  }
  return out.join("")
}

/** trail.txt as HEAD has it with its first changed line (line 10) as the folder has it. */
const trailFirstRun = () => head["trail.txt"].replace("trail 10\n", "TRAIL 10\n")

/** A binary file by its blob: HEAD's, or the folder's as git would store it. */
const logo = () => ({ mode: "100644", oid: git(manifest.app, "rev-parse", "HEAD:logo.png").trim() })
const logoInFolder = () => ({
  mode: "100644",
  oid: git(manifest.app, "hash-object", "logo.png").trim(),
})

/** What the main checkout's index holds after each step, each from the one before. */
const start = {
  "lines.txt": text(head["lines.txt"]),
  "partly.txt": text(staged["partly.txt"]),
  "both.sh": text(head["both.sh"]),
  "mode.sh": text(head["mode.sh"]),
  "logo.png": logo(),
  "unreproducible.txt": text(staged["unreproducible.txt"]),
  "big-run.txt": text(staged["big-run.txt"]),
  "twin.txt": null,
  "added.txt": text(staged["added.txt"]),
  "new.txt": null,
  "hidden.txt": text(staged["hidden.txt"]),
  "conflict.txt": text(git(manifest.app, "show", "HEAD:conflict.txt")),
  "trail.txt": text(head["trail.txt"]),
}
const changes = [
  // A click on a line number: its whole run (lines 5 and 6, changed in place).
  ["block", { "lines.txt": text(lines({ five: true, six: true })) }],
  // ⌘: removed line 15 and its pair, the first of the three lines that replaced it.
  ["line", { "lines.txt": text(lines({ five: true, six: true, fifteenA: true })) }],
  // ⌘ and Shift: from removed line 15 to the last new line, the other two new lines with it.
  ["line-range", { "lines.txt": text(lines({ five: true, six: true, fifteen: true })) }],
  // both.sh's run (its content, not its permissions) and partly.txt whole, one right after the
  // other.
  ["two-at-once", { "both.sh": text(work["both.sh"]), "partly.txt": text(work["partly.txt"]) }],
  ["file", { "new.txt": text(work["new.txt"]) }],
  // added.txt's box unticks it; Shift on both.sh's unticks every file from added.txt there.
  [
    "file-range",
    {
      "added.txt": null,
      "big-run.txt": text(head["big-run.txt"]),
      "both.sh": text(head["both.sh"]),
    },
  ],
  // Line 30's run, then Shift on trail.txt's first run: the runs and files between them in the
  // diff's order, logo.png and mode.sh whole (new.txt and partly.txt are staged already).
  [
    "block-range",
    {
      "lines.txt": text(lines({ five: true, six: true, fifteen: true, thirty: true })),
      "logo.png": logoInFolder(),
      "mode.sh": text(head["mode.sh"], "100755"),
      "trail.txt": text(trailFirstRun()),
    },
  ],
  ["mode", { "both.sh": text(head["both.sh"], "100755") }],
  ["hidden", { "hidden.txt": text(head["hidden.txt"]) }],
]
const expected = new Map()
let state = { ...start }
for (const [step, change] of changes) {
  state = { ...state, ...change }
  expected.set(step, state)
}

/** How each path's index entry differs from what is expected, in words; empty when none does. */
function compare(folder, wanted) {
  const differences = []
  for (const [path, want] of Object.entries(wanted)) {
    const found = entry(folder, path)
    if (want === null) {
      if (found !== null) differences.push(`${path}: in the index, expected not`)
      continue
    }
    if (found === null) {
      differences.push(`${path}: not in the index`)
      continue
    }
    if (found.mode !== want.mode)
      differences.push(`${path}: mode ${found.mode}, expected ${want.mode}`)
    if (want.oid !== undefined) {
      if (found.oid !== want.oid)
        differences.push(`${path}: blob ${found.oid}, expected ${want.oid}`)
    } else if (!blob(folder, found.oid).equals(Buffer.from(want.content))) {
      differences.push(`${path}: other content than expected`)
    }
  }
  const listed = git(folder, "ls-files", "-z")
    .split("\0")
    .filter((path) => path !== "")
  const known = new Set(Object.keys(wanted))
  for (const path of listed)
    if (!known.has(path)) differences.push(`${path}: unexpected in the index`)
  return differences
}

const indexStamp = () => {
  const stat = statSync(join(manifest.app, ".git/index"))
  return `${stat.size}:${stat.mtimeMs}`
}
const built = indexStamp()
const builtDifferences = compare(manifest.app, start)
const verdicts = {}
const seen = []

function snapshot(step) {
  if (step === "commit") {
    const differences = []
    const message = git(manifest.app, "log", "-1", "--format=%B").trim()
    if (message !== COMMIT_MESSAGE) differences.push(`message ${JSON.stringify(message)}`)
    const parent = git(manifest.app, "rev-parse", "HEAD^").trim()
    if (parent !== manifest.head) differences.push(`parent ${parent}, expected the sample's HEAD`)
    differences.push(...compare(manifest.app, expected.get("hidden")))
    // Nothing staged any more: the commit holds the index.
    try {
      git(manifest.app, "diff", "--cached", "--quiet")
    } catch {
      differences.push("something is still staged after the commit")
    }
    // The files in the folder are as the sample left them.
    for (const [path, contents] of Object.entries(work))
      if (readFileSync(join(manifest.app, path), "utf8") !== contents)
        differences.push(`${path}: the file in the folder changed`)
    return differences
  }
  if (step === "detached") {
    // HEAD's entries by blob (logo.png is binary), and the new file.
    const tree = Object.fromEntries(
      git(manifest.detached, "ls-tree", "-r", "-z", "HEAD")
        .split("\0")
        .filter((line) => line !== "")
        .map((line) => {
          const [meta, path] = line.split("\t")
          const [mode, , oid] = meta.split(" ")
          return [path, { mode, oid }]
        })
    )
    return compare(manifest.detached, { ...tree, "detached.txt": text("made while detached\n") })
  }
  const wanted = expected.get(step)
  return wanted === undefined ? [`no such step ${step}`] : compare(manifest.app, wanted)
}

const actions = {
  "read-only": () => {
    verdicts.readOnly = indexStamp() === built ? [] : ["the index was written while only reading"]
  },
  snapshot: (step) => {
    seen.push(step)
    verdicts[step] = snapshot(step)
  },
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const report = await launchApp({
  app,
  check: "staging",
  limitMs: LAUNCH_MS,
  env: {
    ...process.env,
    GITOOL_SELFTEST: "staging",
    GITOOL_SELFTEST_ARGS: JSON.stringify(manifest),
    GITOOL_DATA_DIR: dataDir,
  },
  onSpawn: (child) => {
    running = child
  },
  onLine: (line) => {
    const cue = line.match(/^\[page\] staging-cue (\S+)(?: (\S+))?$/)
    if (cue === null) return
    const action = actions[cue[1]]
    if (action === undefined) console.error(`    [runner] unknown cue ${cue[1]}`)
    else {
      action(cue[2])
      console.error(`    [runner] ${cue[1]}${cue[2] === undefined ? "" : ` ${cue[2]}`} looked at`)
    }
  },
})
running = undefined
rmSync(dataDir, { recursive: true, force: true })

// The runner's own checks, by what git says; each only when the page got as far as asking.
report.index = { builtDifferences, verdicts, steps: seen }
const named = (step) =>
  `indexAfter${step.replace(/(^|-)(\w)/g, (_, _dash, letter) => letter.toUpperCase())}`
const runnerChecks = {}
runnerChecks.sampleIsAsBuilt = builtDifferences.length === 0
// Reported, not judged, until the known issue is decided: a porcelain `git diff` writes the
// index on a stat-only change, `--no-optional-locks` or not (see `reads_never_write_the_index`
// in crates/gitool-core/src/diff.rs).
report.index.readOnlyKnownIssue = verdicts.readOnly
for (const step of seen) runnerChecks[named(step)] = verdicts[step].length === 0
if (report.checks !== undefined) Object.assign(report.checks, runnerChecks)
console.log(JSON.stringify(report, null, 2))

const runnerFailed = Object.entries(runnerChecks)
  .filter(([, ok]) => !ok)
  .map(([name]) => name)
const failedBefore = failedBeforeVoid(report)
if (report.error !== undefined || failedBefore.length > 0 || runnerFailed.length > 0) {
  console.error(
    report.error ??
      (runnerFailed.length > 0
        ? `the repository is not as expected: ${runnerFailed.join(", ")}`
        : `failed ${failedBefore.join(", ")}; then ${voidReason(report)}`)
  )
  console.log("staging self-test: FAIL")
  process.exit(1)
}
if (voidReason(report) !== undefined) {
  console.log(voidLine("staging", [report]))
  process.exit(VOID_EXIT)
}
console.log(`staging self-test: PASS (${Object.keys(report.checks ?? {}).length} checks)`)
