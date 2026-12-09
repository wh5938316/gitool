// Takes pictures of every page and every state shown on demand, in both colour schemes,
// with the `shots` self-test (src/bench/shots-check.ts):
//
//   pnpm tauri build --no-bundle
//   node bench/shots.mjs <out-dir>
//
// The pictures are WebKit's snapshots of the app's own web view: nothing else on the screen
// is in them and no Screen Recording permission is asked for. They show a synthetic sample
// only: it is built under the system's temporary folder (paths there name no person), with
// `bench/make-branches-sample.mjs --long --bulk-branches 40` (so the branch list runs past a
// screen), a repository with no commits and one that is broken before the second launch. Each launch has the environment Finder gives an app, and a fake
// login shell whose PATH lists the usual folders, so Settings shows nobody's own PATH.
//
// Three launches on one database: `main` (the home page before anything is added, then every
// page), `states` (a repository moved away, one broken, two archived), `git-missing` (the git
// chosen at the end of `states` deleted). Each first points the session folders at empty
// synthetic ones, so Settings never shows anyone's own (the defaults are a person's folders).
// Then `sessions`, on a database of its own: the session pages, on bench/make-sessions-sample.mjs
// (one worktree removed first, so a session's folder is gone), with a synthetic home folder so
// that the defaults shown are synthetic too. Then `operations`, on a database of its own: the
// actions' menus, dialogs and pull request marks on bench/make-operations-sample.mjs, with its
// fake gh. Every launch before has a fake gh chosen too, so Settings shows gh working (the real
// one is refused offline). Then `commits`, and `staging` (ticking lines, runs and files, the
// commit's dialog, a checkout in a merge and one with a detached HEAD) on two copies of
// bench/make-staging-sample.mjs, one per scheme. Writes <out-dir>/index.json and index.html.
//
//   node bench/shots.mjs <out-dir> [--language zh-Hans] [--only <phase>,…]
//
// --language: the same walk with the interface in that language (src/bench/shots-language.ts),
// each picture's name starting with it (zh-Hans-light-01-home-empty.png); English, the default,
// keeps the names it always had. Every picture records the elements it cuts short
// (scrollWidth > clientWidth) and, in Chinese, the text left in English; both only reported.
// <out-dir>/<language>-cuts.json compares each Chinese picture with the English one of the same
// name in the folder, when there is one: what only the Chinese cuts short.
// --only: those launches, and the ones they build on (main, states and git-missing share a
// database, in that order: states brings main). Only the pictures those launches take again
// are deleted (in that language), and the index keeps the rest (shots-plan.mjs).
import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { writeFakeGh } from "./fake-gh.mjs"
import { VOID_EXIT, launchApp, voidReason } from "./launch.mjs"
import {
  LANGUAGES,
  PHASES,
  compareCuts,
  mergeIndex,
  phasesToRun,
  picturesToDelete,
} from "./shots-plan.mjs"

const LAUNCH_MS = 12 * 60 * 1000
const KILL_AFTER_MS = 5000
/** What launchd gives an app started from Finder. */
const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
/** The fake login shell's PATH: the usual folders, and one too long for any row. */
const SHELL_PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
  "/opt/team-tools/an/unusually/deep/folder/for/command/line/tools/bin",
].join(":")

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const USAGE = `usage: node bench/shots.mjs <out-dir> [--language ${LANGUAGES.join("|")}] [--only ${PHASES.join(",")}]`
let options
try {
  options = parseArgs({
    allowPositionals: true,
    options: { language: { type: "string", default: "en" }, only: { type: "string" } },
  })
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}
const language = options.values.language
const outArg = options.positionals[0]
if (outArg === undefined || !LANGUAGES.includes(language)) {
  console.error(USAGE)
  process.exit(2)
}
let phases
try {
  phases = phasesToRun(
    options.values.only
      ?.split(",")
      .map((phase) => phase.trim())
      .filter((phase) => phase !== "")
  )
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}
const want = (phase) => phases.includes(phase)
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const indexFile = join(out, "index.json")
/** The folder's index from earlier runs, if it can be read: the pictures it keeps are listed. */
let previous
try {
  previous = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : undefined
} catch {
  previous = undefined
}
// Only what this run takes again (every picture in this language when every phase runs).
for (const file of picturesToDelete({ files: readdirSync(out), index: previous, phases, language }))
  rmSync(join(out, file))
console.log(`${language}: ${phases.join(", ")}`)

const work = join(realpathSync(tmpdir()), "gitool-shots")
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
const sample = join(work, "sample")
// Forty more branches, so the branch list runs past a screen (the scroll capsule's picture).
execFileSync(
  "node",
  [join(root, "bench/make-branches-sample.mjs"), sample, "--long", "--bulk-branches", "40"],
  {
    stdio: "ignore",
  }
)
const manifest = JSON.parse(
  execFileSync("cat", [join(sample, "manifest.json")], { encoding: "utf8" })
)

const git = (cwd, ...args) =>
  execFileSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "user.name=bench",
      "-c",
      "user.email=bench@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  )
// A repository with no commits yet, and one that will be broken before `states`.
const emptyRepository = join(sample, "fresh-start")
mkdirSync(emptyRepository)
git(emptyRepository, "init", "--quiet")
const brokenRepository = join(sample, "broken-repository")
mkdirSync(brokenRepository)
git(brokenRepository, "init", "--quiet")
writeFileSync(join(brokenRepository, "a.txt"), "a\n")
git(brokenRepository, "add", "--all")
git(brokenRepository, "commit", "--quiet", "--message", "a")

// The fake login shell, called as `zsh -l -i -c <probe>` like the real one.
const bin = join(work, "bin")
mkdirSync(bin)
const shell = join(bin, "zsh")
writeFileSync(shell, `#!/bin/sh\nPATH='${SHELL_PATH}'; export PATH\nexec /bin/sh -c "$4"\n`)
chmodSync(shell, 0o755)
const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], {
  env: { PATH: SHELL_PATH },
  encoding: "utf8",
}).stdout.trim()
if (realGit === "") {
  console.error("no git on the fake shell's PATH")
  process.exit(2)
}
// A git chosen by hand at the end of `states` and deleted before `git-missing`.
const tools = join(work, "tools")
mkdirSync(tools)
const wrapper = join(tools, "git")
writeFileSync(wrapper, `#!/bin/sh\nexec '${realGit}' "$@"\n`)
chmodSync(wrapper, 0o755)

// gh as Settings shows it working: a fake one under the temporary folder (offline, the real
// one is refused), and one whose pull request list is broken, for the quiet note.
const fakeGh = writeFakeGh(join(work, "fake-gh"))
const brokenGh = writeFakeGh(join(work, "broken-gh"))
writeFileSync(join(work, "broken-gh", "list.json"), "this is not JSON\n")

// Empty session folders for Settings in the first three launches.
const sessionRoots = [
  { source: "claudeCode", path: join(work, "agents/claude") },
  { source: "claudeDesktop", path: join(work, "agents/claude-code-sessions") },
  { source: "codex", path: join(work, "agents/codex") },
]
for (const folder of sessionRoots) mkdirSync(folder.path, { recursive: true })

const args = {
  sessionRoots,
  repo: manifest.repo,
  doomed: manifest.doomed,
  notARepository: manifest.notARepository,
  long: manifest.long,
  emptyRepository,
  brokenRepository,
  wrapper,
  fakeGh,
}
const dataDir = join(work, "data")

function environment(phase, extra = {}) {
  const env = { PATH: BASE_PATH }
  for (const name of ["HOME", "USER", "LOGNAME", "TMPDIR", "__CF_USER_TEXT_ENCODING"])
    if (process.env[name] !== undefined) env[name] = process.env[name]
  return {
    ...env,
    SHELL: shell,
    GITOOL_SELFTEST: "shots",
    GITOOL_SELFTEST_ARGS: JSON.stringify({ ...args, ...extra.args, phase, language }),
    GITOOL_SELFTEST_SHOTS: out,
    GITOOL_DATA_DIR: dataDir,
    ...extra.env,
  }
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

async function launch(phase, extra) {
  const report = await launchApp({
    app,
    check: "shots",
    limitMs: LAUNCH_MS,
    killAfterMs: KILL_AFTER_MS,
    env: environment(phase, extra),
    onSpawn: (child) => {
      running = child
    },
  })
  running = undefined
  return { phase, language, shots: [], ...report }
}

// Every sample is built and every change between launches made, as always (seconds, no
// window); only the launches follow --only.
const isVoid = (report) => voidReason(report) !== undefined
const reports = want("main") ? [await launch("main")] : []
renameSync(manifest.doomed, `${manifest.doomed}.away`)
writeFileSync(join(brokenRepository, ".git/HEAD"), "this is not a ref\n")
if (want("states") && !isVoid(reports[0])) reports.push(await launch("states"))
rmSync(wrapper)
if (want("git-missing") && !reports.some(isVoid)) reports.push(await launch("git-missing"))

// The session pages: their own sample, database and home folder.
const sessionsSample = join(work, "sessions")
execFileSync("node", [join(root, "bench/make-sessions-sample.mjs"), sessionsSample], {
  stdio: "ignore",
})
const sessions = JSON.parse(
  execFileSync("cat", [join(sessionsSample, "manifest.json")], { encoding: "utf8" })
)
git(sessions.repos.app, "worktree", "remove", sessions.mutate.removeWorktree)
const home = join(work, "home")
for (const folder of [
  ".claude/projects",
  "Library/Application Support/Claude/claude-code-sessions",
  ".codex/sessions",
])
  mkdirSync(join(home, folder), { recursive: true })
// CX: a Codex thread in the synthetic home's own .codex, in lib on main, so that a Codex
// session with "Open session" can be pictured (as in bench/sessions-ui-selftest.mjs). Made up.
const codexHome = join(home, ".codex")
const cxId = "c0de0000-0000-4000-8000-000000000001"
const cxTime = "2026-11-20T10:50:00.000Z"
mkdirSync(join(codexHome, "sessions/2026/11/20"), { recursive: true })
writeFileSync(
  join(codexHome, "sessions/2026/11/20", `rollout-2026-11-20T10-50-00-${cxId}.jsonl`),
  `${JSON.stringify({
    timestamp: cxTime,
    type: "session_meta",
    payload: {
      id: cxId,
      session_id: cxId,
      timestamp: cxTime,
      cwd: sessions.repos.lib,
      originator: "codex_cli_rs",
      cli_version: "0.0.0",
      source: "cli",
      git: {
        commit_hash: "0".repeat(40),
        branch: "main",
        repository_url: "https://example.invalid/lib",
      },
    },
  })}\n`
)
if (want("sessions") && !reports.some(isVoid))
  reports.push(
    await launch("sessions", {
      args: {
        sessions: {
          ...sessions,
          home,
          roots: [...sessions.roots, { source: "codex", path: codexHome }],
          cx: cxId,
        },
      },
      env: { HOME: home, GITOOL_DATA_DIR: join(work, "sessions-data") },
    })
  )

// The actions: their own sample (they change it) and database.
const operationsSample = join(work, "operations")
execFileSync("node", [join(root, "bench/make-operations-sample.mjs"), operationsSample], {
  stdio: "ignore",
})
const operations = JSON.parse(
  execFileSync("cat", [join(operationsSample, "manifest.json")], { encoding: "utf8" })
)
if (want("operations") && !reports.some(isVoid))
  reports.push(
    await launch("operations", {
      args: {
        operations: { app: operations.app, hub: operations.hub, gh: operations.gh, brokenGh },
      },
      env: { GITOOL_DATA_DIR: join(work, "operations-data") },
    })
  )

// The Commits tab: its own sample and database.
const commitsSample = join(work, "commits")
execFileSync("node", [join(root, "bench/make-commits-sample.mjs"), commitsSample], {
  stdio: "ignore",
})
const commits = JSON.parse(
  execFileSync("cat", [join(commitsSample, "manifest.json")], { encoding: "utf8" })
)
if (want("commits") && !reports.some(isVoid))
  reports.push(
    await launch("commits", {
      args: { commits },
      env: { GITOOL_DATA_DIR: join(work, "commits-data") },
    })
  )

// Ticking and committing: two copies of their sample (the pictures change it), one per
// scheme, and a database of their own.
const stagingSamples = {}
for (const scheme of ["light", "dark"]) {
  const folder = join(work, `staging-${scheme}`)
  execFileSync("node", [join(root, "bench/make-staging-sample.mjs"), folder], { stdio: "ignore" })
  const built = JSON.parse(
    execFileSync("cat", [join(folder, "manifest.json")], { encoding: "utf8" })
  )
  stagingSamples[scheme] = { app: built.app, detached: built.detached }
}
if (want("staging") && !reports.some(isVoid))
  reports.push(
    await launch("staging", {
      args: { staging: stagingSamples },
      env: { GITOOL_DATA_DIR: join(work, "staging-data") },
    })
  )

// This run's pictures, each with its launch and language, in the index with the pictures of
// the other launches and languages that earlier runs left in the folder.
const taken = reports.flatMap((report) =>
  (report.shots ?? []).map((shot) => ({ ...shot, phase: report.phase, language }))
)
const index = mergeIndex(previous, {
  language,
  phases,
  shots: taken,
  reports: reports.map((report) => ({ ...report, language, shots: report.shots?.length ?? 0 })),
})
writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`)
const figure = (shot) =>
  `<figure><a href="${shot.file}"><img src="${shot.file}" loading="lazy" alt=""></a><figcaption>${shot.file}</figcaption></figure>`
writeFileSync(
  join(out, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>gitool shots</title>
<style>body{font:13px -apple-system,sans-serif;margin:16px;background:#f4f4f6}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:16px}figure{margin:0}img{width:100%;border:1px solid #e3e3e8;border-radius:8px}figcaption{margin-top:4px;color:#63636b}</style>
<main>${index.shots.map(figure).join("\n")}</main>\n`
)
for (const report of reports)
  console.log(
    `${report.phase}: ${report.shots?.length ?? 0} pictures${report.error ? `; ERROR ${report.error}` : ""}${isVoid(report) ? `; VOID ${voidReason(report)}` : ""}`
  )
console.log(`${taken.length} pictures in ${out}`)

// Reported, never judged: what the pictures cut short, and in another language than English,
// what only it cuts short and the English left in it.
const cuts = taken.reduce((sum, shot) => sum + (shot.truncated?.length ?? 0), 0)
console.log(`${language}: ${cuts} elements cut short in ${taken.length} pictures`)
for (const other of LANGUAGES.filter((candidate) => candidate !== "en")) {
  const compared = compareCuts(index, other)
  if (compared.length === 0) continue
  writeFileSync(join(out, `${other}-cuts.json`), `${JSON.stringify(compared, null, 2)}\n`)
  const matched = compared.filter((picture) => picture.onlyHere !== null)
  const onlyHere = matched.reduce((sum, picture) => sum + (picture.onlyHere?.length ?? 0), 0)
  const left = new Map()
  for (const picture of compared)
    for (const leftover of picture.englishLeft)
      left.set(leftover.text, (left.get(leftover.text) ?? 0) + 1)
  console.log(
    `${other}: ${onlyHere} cut short only in ${other} (${matched.length} of ${compared.length} pictures have an English one to compare with); ${left.size} English texts left; see ${other}-cuts.json`
  )
  for (const [text, count] of [...left].toSorted((a, b) => b[1] - a[1]).slice(0, 15))
    console.log(`  ${count}× ${JSON.stringify(text)}`)
}
process.exit(
  reports.some((report) => report.error !== undefined) ? 1 : reports.some(isVoid) ? VOID_EXIT : 0
)
