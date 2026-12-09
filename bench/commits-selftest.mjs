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
//
// The sample's origin is named as a github.com repository and the page uses the sample's fake
// gh, which answers for GitHub: the runner also checks what gh was asked (by commit only, never
// an address, and once) and what the app kept of the answers in its data folder.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { fakeGhCalls, fakeGhRequests } from "./fake-gh.mjs"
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

// What GitHub was asked, through the fake gh, and what the app kept of it.
const readIfThere = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "")
const requests = fakeGhRequests(readIfThere(join(manifest.ghDir, "graphql.in")))
const addresses = [
  ...Object.keys(manifest.github.accounts),
  ...manifest.github.noAccount,
  ...manifest.github.neverAsked,
]
const [owner, name] = manifest.github.repository.split("/")
/** The commits a request asked about. */
const commitsOf = (request) =>
  [...request.query.matchAll(/object\(oid:"([0-9a-f]+)"\)/g)].map((found) => found[1])
/** The people GitHub's (fake) answer names for a commit. */
const peopleOf = (id) => {
  const answer = readIfThere(join(manifest.ghDir, "commits", `${id}.json`))
  return answer === "" ? [] : JSON.parse(answer).authors.nodes.map((node) => node.email)
}
// How many requests asked about each person (through any of the commits naming them).
const timesAsked = {}
for (const request of requests)
  for (const email of new Set(commitsOf(request).flatMap(peopleOf)))
    timesAsked[email] = (timesAsked[email] ?? 0) + 1
const askedCommits = requests.flatMap(commitsOf)
const keptPath = join(dataDir, "avatars.json")
const kept = existsSync(keptPath) ? JSON.parse(readFileSync(keptPath, "utf8")) : undefined
const keptPeople = Object.entries(kept?.people ?? {})
const github = {
  requests: requests.length,
  commitsAsked: requests.map((request) => commitsOf(request).length),
  timesAsked,
  ghCalls: fakeGhCalls(readIfThere(join(manifest.ghDir, "calls"))).map((call) =>
    call.slice(0, 2).join(" ")
  ),
  kept: keptPeople.map(([email, entry]) => `${email} ${entry.login ?? "-"}`).toSorted(),
}
const githubChecks = {
  // Once per person: what GitHub answered is kept, never asked again in the run.
  gitHubWasAskedAboutEachPersonOnce:
    requests.length > 0 &&
    new Set(askedCommits).size === askedCommits.length &&
    Object.values(timesAsked).every((times) => times === 1),
  gitHubWasAskedOnlyByCommit: requests.every(
    (request) =>
      Object.keys(request).toSorted().join() === "query,variables" &&
      Object.keys(request.variables).toSorted().join() === "name,owner" &&
      request.variables.owner === owner &&
      request.variables.name === name &&
      !JSON.stringify(request).includes("@") &&
      addresses.every((address) => !JSON.stringify(request).includes(address))
  ),
  theAnswersAreKeptInTheirOwnFile:
    kept?.version === 1 &&
    Object.entries(manifest.github.accounts).every(
      ([email, login]) => kept.people[email]?.login === login
    ) &&
    manifest.github.noAccount.every(
      (email) => kept.people[email] !== undefined && kept.people[email].login === undefined
    ) &&
    manifest.github.neverAsked.every((email) => kept.people[email] === undefined) &&
    !JSON.stringify(kept).includes("data:"),
}
rmSync(dataDir, { recursive: true, force: true })
// The runner's own check: what only read changed nothing in the repository. Judged only when
// the page got as far as asking.
report.readOnly = readOnly
const wrote = readOnly !== undefined && readOnly.changed.length > 0
if (readOnly !== undefined && report.checks !== undefined)
  report.checks.readingChangedNothingInTheRepository = !wrote
// Judged only when the page got as far as its pictures.
report.github = github
const githubJudged = report.checks?.facesAreGitHubsPicturesWhenItHasThem !== undefined
if (githubJudged) Object.assign(report.checks, githubChecks)
const githubFailed = githubJudged
  ? Object.keys(githubChecks).filter((check) => !githubChecks[check])
  : []
console.log(JSON.stringify(report, null, 2))

const failedBefore = failedBeforeVoid(report)
if (report.error !== undefined || failedBefore.length > 0 || wrote || githubFailed.length > 0) {
  console.error(
    report.error ??
      (wrote
        ? "reading changed the repository"
        : githubFailed.length > 0
          ? `failed ${githubFailed.join(", ")}`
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
