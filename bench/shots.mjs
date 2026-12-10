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
// bench/make-staging-sample.mjs, one per scheme. Then `machines`: other machines, helpers of
// this build in a temporary place of their own (bench/machines-place.mjs; never ssh), built
// first, and taken away after the launch with `stop`, then SIGKILL to this run's only.
// Writes <out-dir>/index.json and index.html.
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
// database, in that order: states brings main).
//
// Nothing in the folder is deleted before it is taken again. The app saves into
// <out-dir>/.taking/, and after each launch the pictures it reports are moved into the folder,
// each over the earlier one of its name, and the index is written again. A run that stops (NOT
// LAUNCHED, VOID, an error, the runner stopped) leaves every picture it did not take again, with
// its entry in the index, as it was, and says which of the pictures it was to take are still
// the earlier ones. Only a complete run (every phase walked whole, no --shot or --scheme) then
// deletes the pictures in its language it did not take, as a full run always left the folder
// (shots-plan.mjs).
//
// Chosen pictures, and what changed (the pictures and their order are listed in
// src/bench/shots-states.ts):
//
//   node bench/shots.mjs --list [--only …] [--shot …] [--scheme …]
//   node bench/shots.mjs <out-dir> [--shot <name>,…] [--scheme light|dark] [--against <dir>]
//
// --list: each phase's states in the order they are taken; starts nothing and needs no
// folder. With --shot, --scheme or --only, the ones they choose.
// --shot: only the pictures a pattern names: the state's name with or without its number
// (sessions-drawer, 85-sessions-drawer), `*` for any run of characters (sessions-*), a number
// alone for the pictures with that number; `light-`/`dark-` in front keeps to that scheme, and a
// file name as printed (with `.png` and the language) will do. A pattern that names none stops
// the run before anything starts, with the names nearest it. Only the launches with chosen
// pictures run (and the ones they build on, which then do only what the next one needs); each
// walks every step up to its last chosen picture as it always does, saving no other picture,
// and stops there. Only the chosen pictures are replaced; the rest of the folder and its index
// stay.
// --scheme: one colour scheme only (both by default); with no --shot, every picture of it.
// --against: then compares each picture taken with the one of the same name in that folder
// (bench/shots-compare.mjs: a line for each that differs, what changed cut out into
// <out-dir>/changed/). Reported, never judged.
// With --shot, --scheme or --against the app's step lines are not echoed (errors are): the
// runner prints what it took, the time it took and what differs.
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
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { writeFakeGh } from "./fake-gh.mjs"
import { NOT_LAUNCHED_EXIT, VOID_EXIT, launchApp, voidReason } from "./launch.mjs"
import { buildHelper, cleanUp, machinesEnv, makeMachinesPlace } from "./machines-place.mjs"
import { makeMachinesSample } from "./make-machines-sample.mjs"
import { compareFolders, report as compareReport } from "./shots-compare.mjs"
import {
  LANGUAGES,
  PHASES,
  chooseTargets,
  compareCuts,
  isComplete,
  launchRecord,
  listLines,
  listedPictures,
  mergeIndex,
  notTakenAgain,
  phasesToRun,
  picturesToDrop,
  planLaunches,
  prefixOf,
  splitPatterns,
} from "./shots-plan.mjs"

const LAUNCH_MS = 12 * 60 * 1000
const KILL_AFTER_MS = 5000
/** Milliseconds as seconds, for the line that says where the time went. */
const s = (ms) => `${(ms / 1000).toFixed(1)} s`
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
const USAGE = [
  `usage: node bench/shots.mjs <out-dir> [--language ${LANGUAGES.join("|")}] [--only ${PHASES.join(",")}]`,
  "         [--shot <name or pattern>,…] [--scheme light|dark] [--against <dir>]",
  "       node bench/shots.mjs --list [--only …] [--shot …] [--scheme …]",
].join("\n")
/** Ends the run before anything has been started or changed. */
function refuse(message) {
  console.error(`${message}\n${USAGE}`)
  process.exit(2)
}
let options
try {
  options = parseArgs({
    allowPositionals: true,
    options: {
      language: { type: "string", default: "en" },
      only: { type: "string" },
      shot: { type: "string" },
      scheme: { type: "string" },
      against: { type: "string" },
      list: { type: "boolean", default: false },
    },
  })
} catch (error) {
  refuse(error.message)
}
const language = options.values.language
const outArg = options.positionals[0]
if (!LANGUAGES.includes(language)) refuse(`no such language: ${language}`)
if (options.positionals.length > 1) refuse(`one folder only: ${options.positionals.join(" ")}`)
if (options.values.list && (outArg !== undefined || options.values.against !== undefined))
  refuse("--list takes no folder and no --against")
if (!options.values.list && outArg === undefined) refuse("no folder to put the pictures in")
const onlyAsked = options.values.only
  ?.split(",")
  .map((phase) => phase.trim())
  .filter((phase) => phase !== "")
let phases
try {
  phases = phasesToRun(onlyAsked)
} catch (error) {
  refuse(error.message)
}
/** A run of chosen pictures (--shot or --scheme): undefined for every picture of `phases`. */
let targeted
if (
  options.values.list ||
  options.values.shot !== undefined ||
  options.values.scheme !== undefined
) {
  const patterns =
    options.values.shot === undefined ? undefined : splitPatterns(options.values.shot)
  if (patterns?.length === 0) refuse("--shot names no picture")
  let chosen
  try {
    chosen = chooseTargets({ patterns, only: onlyAsked, scheme: options.values.scheme, language })
  } catch (error) {
    refuse(error.message)
  }
  if (chosen.unmatched.length > 0) {
    for (const { pattern, near, elsewhere } of chosen.unmatched)
      console.error(
        `--shot ${pattern}: names no picture${elsewhere > 0 ? ` here (it names ${elsewhere} outside --only or --scheme)` : ""}; nearest: ${near.join(", ")}`
      )
    refuse("nothing was started; `node bench/shots.mjs --list` lists every state")
  }
  if (options.values.list) {
    for (const line of listLines(chosen.targets)) console.log(line)
    if (chosen.targets.length < listedPictures().length) {
      const plan = planLaunches(chosen.targets)
      console.log(
        `${chosen.targets.length} pictures; would launch ${plan.phases.map((phase) => (plan.files.get(phase).length === 0 ? `${phase} (only what the next builds on)` : phase)).join(", ")}`
      )
    }
    process.exit(0)
  }
  targeted = planLaunches(chosen.targets)
  phases = targeted.phases
}
const out = resolve(outArg)
let against
if (options.values.against !== undefined) {
  against = resolve(options.values.against)
  if (!existsSync(against) || !statSync(against).isDirectory())
    refuse(`--against ${options.values.against}: no such folder`)
  if (against === out) refuse("--against names the folder the pictures go to")
}
/** Echo only what goes wrong: the runner says what was taken. */
const quiet = targeted !== undefined || against !== undefined
const prefix = prefixOf(language)
/** The pictures each launch is to save, with the language in front: all its listed ones by default. */
const expected = new Map(
  phases.map((phase) => [
    phase,
    (
      targeted?.files.get(phase) ??
      listedPictures()
        .filter((picture) => picture.phase === phase)
        .map((picture) => picture.file)
    ).map((file) => `${prefix}${file}`),
  ])
)
const want = (phase) => phases.includes(phase)
const startedAt = performance.now()
mkdirSync(out, { recursive: true })
const indexFile = join(out, "index.json")
/** The folder's index from earlier runs, if it can be read: the pictures it keeps are listed. */
let previous
try {
  previous = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : undefined
} catch {
  previous = undefined
}
// Where the app saves; a picture moves into the folder once its launch has reported it, so
// none is replaced before it is taken again (in the folder: a rename on the same volume). What
// a run that stopped left here is not this run's.
const taking = join(out, ".taking")
rmSync(taking, { recursive: true, force: true })
mkdirSync(taking)
process.on("exit", () => rmSync(taking, { recursive: true, force: true }))
console.log(`${language}: ${phases.join(", ")}`)
if (targeted !== undefined)
  console.log(
    `taking ${[...expected.values()].flat().length} pictures: ${phases.map((phase) => `${phase} ${expected.get(phase).length === 0 ? "(only what the next builds on)" : expected.get(phase).length}`).join(", ")}`
  )

const work = join(realpathSync(tmpdir()), "gitool-shots")
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
/** Time spent building samples (seconds each, no window). */
let samplesMs = 0
/** Builds a sample with its generator in bench/ and reads its manifest. */
function build(generator, folder, ...rest) {
  const started = performance.now()
  execFileSync("node", [join(root, "bench", generator), folder, ...rest], { stdio: "ignore" })
  samplesMs += performance.now() - started
  return JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"))
}
const sample = join(work, "sample")
// The sample of main, states and git-missing, built only when one of them is launched (as each
// of the other samples is): the pictures do not depend on what is built for launches that do
// not happen.
const chain = want("main") || want("states") || want("git-missing")
// Forty more branches, so the branch list runs past a screen (the scroll capsule's picture).
const manifest = chain
  ? build("make-branches-sample.mjs", sample, "--long", "--bulk-branches", "40")
  : {}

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
const brokenRepository = join(sample, "broken-repository")
if (chain) {
  mkdirSync(emptyRepository)
  git(emptyRepository, "init", "--quiet")
  mkdirSync(brokenRepository)
  git(brokenRepository, "init", "--quiet")
  writeFileSync(join(brokenRepository, "a.txt"), "a\n")
  git(brokenRepository, "add", "--all")
  git(brokenRepository, "commit", "--quiet", "--message", "a")
}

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
    GITOOL_SELFTEST_ARGS: JSON.stringify({
      ...args,
      ...extra.args,
      phase,
      language,
      ...(targeted === undefined ? {} : { targets: targeted.files.get(phase) }),
    }),
    GITOOL_SELFTEST_SHOTS: taking,
    GITOOL_DATA_DIR: dataDir,
    ...extra.env,
  }
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

/** A line of the app's output worth passing on when its step lines are not echoed. */
const isProblem = (line) => !line.startsWith("[page] shots +")

/**
 * The displays say no window may open now: the launches end, and what the ones before took is
 * kept and recorded (gateLaunch has said why) before the runner ends with NOT_LAUNCHED_EXIT.
 */
class NotLaunched extends Error {}

/** The reports of the launches made so far, as the index keeps them. */
const reports = []
/** This run's pictures so far, each with its launch and language, moved into the folder. */
const taken = []

/**
 * Launches `phase`, moves the pictures it reports into the folder (each over the earlier one of
 * its name) and writes the index again, so the folder and its index agree whenever the run
 * stops. A picture saved but not reported (the launch killed, say) is not this run's: it stays
 * in .taking/ and goes with it.
 */
async function launch(phase, extra) {
  const started = performance.now()
  const report = await launchApp({
    app,
    check: "shots",
    limitMs: LAUNCH_MS,
    killAfterMs: KILL_AFTER_MS,
    env: environment(phase, extra),
    onSpawn: (child) => {
      running = child
    },
    echo: !quiet,
    onLine: quiet
      ? (line) => {
          if (isProblem(line)) process.stderr.write(`    ${line}\n`)
        }
      : undefined,
    gate: {
      exit: () => {
        throw new NotLaunched()
      },
    },
  })
  running = undefined
  const launchMs = Math.round(performance.now() - started)
  const moved = []
  const lost = []
  for (const shot of report.shots ?? []) {
    const from = join(taking, shot.file)
    if (existsSync(from)) {
      renameSync(from, join(out, shot.file))
      moved.push(shot)
    } else lost.push(shot.file)
  }
  let done = { phase, language, ...report, shots: moved, launchMs }
  if (lost.length > 0 && done.error === undefined)
    done = { ...done, error: `reported but not saved: ${lost.join(", ")}` }
  done = { ...done, ...unlisted(phase, done) }
  reports.push(done)
  taken.push(...moved.map((shot) => ({ ...shot, phase, language })))
  writeIndex({ complete: false })
  return done
}

/** The launches' reports as the index keeps them: `partial` when one did not walk its phase whole. */
const records = () =>
  reports.map((report) =>
    launchRecord(
      { ...report, language, shots: report.shots.length },
      { targeted: targeted !== undefined, voided: isVoid(report) }
    )
  )

/** The index as of now: the earlier one, with what this run has taken in its place. */
function writeIndex({ complete }) {
  const index = mergeIndex(previous, { language, complete, shots: taken, reports: records() })
  writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`)
  return index
}

/**
 * A launch that ended without error but did not take what the list says it takes (or took
 * one it does not list): an error naming them, so the run fails rather than leave an old
 * picture looking new.
 */
function unlisted(phase, report) {
  if (report.error !== undefined || voidReason(report) !== undefined) return {}
  const asked = expected.get(phase)
  const got = new Set((report.shots ?? []).map((shot) => shot.file))
  const missing = asked.filter((file) => !got.has(file))
  const extra = [...got].filter((file) => !asked.includes(file))
  if (missing.length === 0 && extra.length === 0) return {}
  const said = [
    missing.length > 0 ? `not taken: ${missing.join(", ")}` : "",
    extra.length > 0 ? `not asked for: ${extra.join(", ")}` : "",
  ].filter((part) => part !== "")
  return {
    error: `the pictures are not those src/bench/shots-states.ts lists (${said.join("; ")})`,
  }
}

// The samples of the launches that run are built and every change between launches made
// (seconds, no window); only the launches follow --only.
const isVoid = (report) => voidReason(report) !== undefined
async function launchAll() {
  if (want("main")) await launch("main")
  if (chain) {
    renameSync(manifest.doomed, `${manifest.doomed}.away`)
    writeFileSync(join(brokenRepository, ".git/HEAD"), "this is not a ref\n")
  }
  if (want("states") && !reports.some(isVoid)) await launch("states")
  rmSync(wrapper)
  if (want("git-missing") && !reports.some(isVoid)) await launch("git-missing")

  // The session pages: their own sample, database and home folder.
  if (want("sessions")) {
    const sessions = build("make-sessions-sample.mjs", join(work, "sessions"))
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
    if (!reports.some(isVoid))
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
  }

  // The actions: their own sample (they change it) and database.
  if (want("operations")) {
    const operations = build("make-operations-sample.mjs", join(work, "operations"))
    if (!reports.some(isVoid))
      await launch("operations", {
        args: {
          operations: { app: operations.app, hub: operations.hub, gh: operations.gh, brokenGh },
        },
        env: { GITOOL_DATA_DIR: join(work, "operations-data") },
      })
  }

  // The Commits tab: its own sample and database.
  if (want("commits")) {
    const commits = build("make-commits-sample.mjs", join(work, "commits"))
    if (!reports.some(isVoid))
      await launch("commits", {
        args: { commits },
        env: { GITOOL_DATA_DIR: join(work, "commits-data") },
      })
  }

  // Ticking and committing: two copies of their sample (the pictures change it), one per
  // scheme, and a database of their own.
  if (want("staging")) {
    const stagingSamples = {}
    for (const scheme of ["light", "dark"]) {
      const built = build("make-staging-sample.mjs", join(work, `staging-${scheme}`))
      stagingSamples[scheme] = { app: built.app, detached: built.detached }
    }
    if (!reports.some(isVoid))
      await launch("staging", {
        args: { staging: stagingSamples },
        env: { GITOOL_DATA_DIR: join(work, "staging-data") },
      })
  }

  // Other machines: helpers of this build in a place of their own (never ssh), the sample, and
  // a database of their own. After the launch the helpers are taken away with their place; one
  // still running anywhere fails the launch, and is left alone.
  if (want("machines") && !reports.some(isVoid)) {
    const helper = buildHelper()
    const place = makeMachinesPlace()
    let done
    try {
      const machines = makeMachinesSample(join(place.root, "sample"), place.home)
      done = await launch("machines", {
        args: { machines },
        env: {
          ...machinesEnv(place, helper),
          HOME: place.home,
          GITOOL_DATA_DIR: join(place.root, "app-data"),
        },
      })
    } finally {
      const helpers = cleanUp(place, helper)
      if (helpers.left.length > 0) {
        const said = `gitool-helper still running after the clean-up (pids ${helpers.left.join(", ")}): not touched`
        console.error(said)
        if (done !== undefined && done.error === undefined) done.error = said
      }
    }
  }
}

let notLaunched = false
try {
  await launchAll()
} catch (error) {
  if (!(error instanceof NotLaunched)) throw error
  notLaunched = true
}
// Nothing launched: the folder is as it was, its index too.
if (reports.length === 0 && notLaunched) {
  console.log(`nothing taken; ${out} is as it was`)
  process.exit(NOT_LAUNCHED_EXIT)
}

// This run's pictures in the index with the pictures of the other launches and languages that
// earlier runs left in the folder. A complete run, and only a complete one, also clears the
// pictures in its language it did not take (as a full run always left the folder).
const complete = isComplete(records())
const index = writeIndex({ complete })
for (const file of picturesToDrop({
  files: readdirSync(out),
  language,
  taken: taken.map((shot) => shot.file),
  complete,
}))
  rmSync(join(out, file))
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
    `${report.phase}: ${report.shots?.length ?? 0} pictures; policy violations ${report.policy?.violations ?? "not counted"}${report.error ? `; ERROR ${report.error}` : ""}${isVoid(report) ? `; VOID ${voidReason(report)}` : ""}`
  )
console.log(`${taken.length} pictures in ${out}`)
// What this run was to take and did not: still the earlier picture, or none.
const notAgain = notTakenAgain({
  expected: [...expected.values()].flat(),
  taken: taken.map((shot) => shot.file),
  files: readdirSync(out),
})
const some = (files) =>
  `${files.slice(0, 10).join(", ")}${files.length > 10 ? `, and ${files.length - 10} more` : ""}`
const unreported = readdirSync(taking).filter((file) => file.endsWith(".png"))
if (unreported.length > 0)
  console.log(`not kept, saved by a launch that did not report them: ${some(unreported)}`)
if (notAgain.old.length > 0 || notAgain.absent.length > 0)
  console.log(
    `not taken again: ${notAgain.old.length + notAgain.absent.length} of the ${[...expected.values()].flat().length} pictures this run was to take${notAgain.old.length > 0 ? `; still the earlier ones: ${some(notAgain.old)}` : ""}${notAgain.absent.length > 0 ? `; none in the folder: ${some(notAgain.absent)}` : ""}`
  )
if (quiet) {
  // Where the run's time went: building samples, each launch from start to exit, and inside
  // the launches the walk, the waits before pictures and the snapshots (shots-check.ts).
  const total = (key) => reports.reduce((sum, report) => sum + (report.timing?.[key] ?? 0), 0)
  const launched = reports.reduce((sum, report) => sum + (report.launchMs ?? 0), 0)
  console.log(
    `time: ${s(performance.now() - startedAt)} in all; samples ${s(samplesMs)}; ${reports.length} launch${reports.length === 1 ? "" : "es"} ${s(launched)} (${reports.map((report) => `${report.phase} ${s(report.launchMs ?? 0)}`).join(", ")}), of which walking ${s(total("walkMs"))}: waiting before pictures ${s(total("settleMs"))}, snapshots ${s(total("snapshotMs"))} for ${total("pictures")} pictures, ${total("passedOver")} passed over`
  )
}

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

// What changed against an earlier folder: reported, never judged (the exit code stays the
// launches' own).
if (against !== undefined) {
  try {
    const found = compareFolders({
      before: against,
      after: out,
      files: taken.map((shot) => shot.file),
      out,
    })
    for (const line of compareReport(found, { beforeName: options.values.against }))
      console.log(line)
  } catch (error) {
    console.log(`the comparison stopped: ${String(error?.message ?? error)}`)
  }
}
process.exit(
  reports.some((report) => report.error !== undefined)
    ? 1
    : reports.some(isVoid)
      ? VOID_EXIT
      : notLaunched
        ? NOT_LAUNCHED_EXIT
        : 0
)
