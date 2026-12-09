// Runs the `operations` self-test: fetch, pull, push, merge and pull requests on screen,
// offline, on a sample made fresh for the run (the run changes it):
//
//   pnpm tauri build --no-bundle
//   node bench/operations-selftest.mjs <sample-dir>
//
// <sample-dir> must be under the system's temporary folder (bench/make-operations-sample.mjs
// says why). One launch with a throwaway database; the page picks the sample's fake gh in
// Settings. Afterwards this runner checks, from outside, what the page cannot see: the
// remotes (main untouched by a first push, the merge pushed), what gh was asked and the
// description it was given on stdin.
import { execFileSync } from "node:child_process"
import { readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

import { fakeGhCalls } from "./fake-gh.mjs"
import { VOID_EXIT, failedBeforeVoid, launchApp, voidLine, voidReason } from "./launch.mjs"

const LAUNCH_MS = 360_000
const KILL_AFTER_MS = 5000
/** What the page types into the pull request form. */
const BODY = "A synthetic description,\nover two lines."

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/operations-selftest.mjs <sample-dir>")
  process.exit(2)
}
try {
  execFileSync("node", [join(root, "bench/make-operations-sample.mjs"), target], {
    stdio: ["ignore", "ignore", "inherit"],
  })
} catch {
  process.exit(2)
}
const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const dataDir = join(manifest.root, "selftest-data")
rmSync(dataDir, { recursive: true, force: true })
const report = await launchApp({
  app,
  check: "operations",
  limitMs: LAUNCH_MS,
  killAfterMs: KILL_AFTER_MS,
  env: {
    ...process.env,
    GITOOL_SELFTEST: "operations",
    GITOOL_SELFTEST_ARGS: JSON.stringify({ ...manifest, body: BODY }),
    GITOOL_DATA_DIR: dataDir,
  },
  onSpawn: (child) => {
    running = child
  },
})
running = undefined

const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim()
const tip = (repo, ref) => {
  try {
    return git(repo, "rev-parse", "--verify", "--quiet", ref)
  } catch {
    return ""
  }
}

/** keep.txt as the sample writes it: ten lines, "1" to "10", some replaced (number → text). */
const lines = (changes) =>
  `${Array.from({ length: 10 }, (_, at) => changes[at + 1] ?? String(at + 1)).join("\n")}\n`

// From outside: only when the page got that far.
const outside = {}
if (report.checks?.aMergedBranchReadsMergedOnceItsMergeIsPushed !== undefined) {
  const remoteMain = tip(manifest.appRemote, "refs/heads/main")
  // main moved only by the merge the page pushed: its first parent is where it was.
  outside.remoteMainMovedOnlyByThePushedMerge =
    tip(manifest.appRemote, "refs/heads/main^1") === manifest.appRemoteMain &&
    remoteMain === tip(manifest.app, "refs/heads/main")
  outside.firstPushWentToItsOwnName =
    tip(manifest.appRemote, "refs/heads/feat/new") === manifest.tips["feat/new"]
  outside.failedAndCancelledPushesSentNothing =
    tip(manifest.appRemote, "refs/heads/feat/creds") === "" &&
    tip(manifest.appRemote, "refs/heads/feat/slow") === ""
}
if (report.checks?.keepingChangesPullsAndPutsThemBack !== undefined) {
  // Both changes in the file, nothing staged, no stash entry or autostash left behind; the
  // folder whose changes would have conflicted untouched.
  const keep = join(manifest.root, manifest.keepFolder)
  const clash = join(manifest.root, "keep-clash")
  outside.keptChangesCameBackUnstaged =
    readFileSync(join(keep, manifest.keepFile), "utf8") ===
      lines({ 1: "one, from peer", 9: "nine, not committed" }) &&
    git(keep, "diff", "--cached", "--name-only") === "" &&
    tip(keep, "refs/stash") === "" &&
    tip(keep, "MERGE_AUTOSTASH") === ""
  outside.changesThatWouldConflictWereLeftAlone =
    readFileSync(join(clash, manifest.keepFile), "utf8") === lines({ 1: "one, not committed" }) &&
    tip(clash, "HEAD") === tip(clash, "refs/heads/feat/keep-clash") &&
    tip(clash, "refs/heads/feat/keep-clash") !== tip(clash, "refs/remotes/origin/feat/keep-clash")
}
const calls = fakeGhCalls(readFileSync(join(manifest.ghDir, "calls"), "utf8"))
const lists = calls.filter((args) => args[0] === "pr" && args[1] === "list")
const creates = calls.filter((args) => args[0] === "pr" && args[1] === "create")
report.gh = {
  calls: calls.length,
  prList: lists.length,
  prCreate: creates.length,
  everyCallForAcmeHub: calls
    .filter((args) => args[0] === "pr")
    .every((args) => args.includes("--repo=github.com/acme/hub")),
}
if (report.checks?.aPullRequestOpens !== undefined) {
  // Opened (1), after each of the two operations there (2), and Refresh is never pressed:
  // nothing else may ask gh, overview refreshes and focus included.
  outside.ghIsAskedOnlyWhenItShouldBe = lists.length <= 4 && report.gh.everyCallForAcmeHub
  outside.oneCreateWithTheFormsDescriptionOnStdin =
    creates.length === 1 &&
    readFileSync(join(manifest.ghDir, "create.body"), "utf8") === BODY &&
    creates[0].includes("--title=Ready, for review")
  outside.theReadyBranchWasPushedBeforehand =
    tip(manifest.hubRemote, "refs/heads/feat/ready") === manifest.hubTips["feat/ready"]
  outside.hubMainUntouched = tip(manifest.hubRemote, "refs/heads/main") === manifest.hubRemoteMain
}
report.outside = outside
console.log(JSON.stringify(report, null, 2))

const outsideFailed = Object.entries(outside)
  .filter(([, ok]) => !ok)
  .map(([name]) => name)
const pageFailed = report.error !== undefined || failedBeforeVoid(report).length > 0
const isVoid = voidReason(report) !== undefined
if (pageFailed || outsideFailed.length > 0) {
  if (typeof report.error === "string") console.error(`operations: ${report.error}`)
  if (outsideFailed.length > 0) console.error(`operations, outside: ${outsideFailed.join(", ")}`)
  console.log("operations self-test: FAIL")
  process.exit(1)
}
if (isVoid) {
  console.log(voidLine("operations", [report]))
  process.exit(VOID_EXIT)
}
if ((report.skipped ?? []).length > 0) {
  console.log(`operations self-test: INCOMPLETE (skipped ${report.skipped.join(", ")})`)
  process.exit(1)
}
console.log("operations self-test: PASS")
