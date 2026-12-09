// Runs the `sessions-ui` self-test (src/bench/sessions-ui-check.ts): the session pages on
// screen against synthetic agent folders, one launch:
//
//   pnpm tauri build --no-bundle
//   node bench/sessions-ui-selftest.mjs <sample-dir> [--bulk <n>]
//
// Builds its sample afresh every run (bench/make-sessions-sample.mjs --bulk-sessions <n>, 2000
// by default; put it under the system's temporary folder), plus a branch with no sessions and
// an empty folder to add as a scanned folder, and one Codex thread in the synthetic home's own
// .codex (CX, scanned with the sample's folders). The app runs with a synthetic home folder
// (where "Use the defaults" points; nothing of anyone's own) and a fake login shell, and the
// page points the scan at the sample's folders before it scans anything.
//
// The page asks for a change from outside with a `sessions-ui-cue <name>` line on stderr:
// `add-session` writes one more transcript, `remove-desktop-record` deletes D2's Desktop record
// (its session stays, marked record gone), `rename-branch` renames feat/old, and
// `remove-worktree` removes a linked worktree. Prints the numbers for the repository with
// <n> sessions (time to its counts and its first rows, the list's size and timings, how many
// rows and elements are in the page at its top, middle and end).
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { VOID_EXIT, failedBeforeVoid, launchApp, voidLine, voidReason } from "./launch.mjs"

const LAUNCH_MS = 540_000
/** What launchd gives an app started from Finder. */
const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const target = process.argv[2]
const bulkAt = process.argv.indexOf("--bulk")
const bulk = bulkAt === -1 ? 2000 : Number(process.argv[bulkAt + 1])
if (target === undefined || target.startsWith("--") || !Number.isInteger(bulk) || bulk < 1) {
  console.error("usage: node bench/sessions-ui-selftest.mjs <sample-dir> [--bulk <n>]")
  process.exit(2)
}
execFileSync(
  "node",
  [join(root, "bench/make-sessions-sample.mjs"), target, "--bulk-sessions", String(bulk)],
  { stdio: "ignore" }
)
const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))

function git(cwd, ...args) {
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
      ...args,
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  )
}

// A branch with no sessions, and an empty folder to add and take away in Settings.
const quietBranch = "feat/quiet"
git(manifest.repos.app, "branch", quietBranch)
const extraRoot = join(manifest.root, "agents/extra-codex")
mkdirSync(extraRoot, { recursive: true })

// The home folder the app sees: the defaults are worked out from it, so "Use the defaults"
// shows synthetic folders, and a scan of the defaults could only ever read these.
const home = join(manifest.root, "home")
for (const folder of [
  ".claude/projects",
  "Library/Application Support/Claude/claude-code-sessions",
  ".codex/sessions",
])
  mkdirSync(join(home, folder), { recursive: true })

// CX: a Codex thread in the synthetic home's own .codex (every other rollout of the sample is in
// another CODEX_HOME), in lib on main, so that one Codex session has "Open session". Made up.
const codexHome = join(home, ".codex")
const cxId = "c0de0000-0000-4000-8000-000000000001"
const cxTime = "2026-11-20T10:50:00.000Z"
const cxDay = join(codexHome, "sessions/2026/11/20")
mkdirSync(cxDay, { recursive: true })
writeFileSync(
  join(cxDay, `rollout-2026-11-20T10-50-00-${cxId}.jsonl`),
  `${JSON.stringify({
    timestamp: cxTime,
    type: "session_meta",
    payload: {
      id: cxId,
      session_id: cxId,
      timestamp: cxTime,
      cwd: manifest.repos.lib,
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
const roots = [...manifest.roots, { source: "codex", path: codexHome }]
const ids = { ...manifest.ids, CX: cxId }

// A fake login shell (asked as `zsh -l -i -c <probe>`, like the real one), with git on its PATH.
const gitPath = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim()
if (gitPath === "") {
  console.error("no git on PATH")
  process.exit(2)
}
const bin = join(manifest.root, "bin")
mkdirSync(bin, { recursive: true })
const shell = join(bin, "zsh")
writeFileSync(
  shell,
  `#!/bin/sh\nPATH='${dirname(gitPath)}:${BASE_PATH}'; export PATH\nexec /bin/sh -c "$4"\n`
)
chmodSync(shell, 0o755)

const dataDir = join(manifest.root, "selftest-data")
rmSync(dataDir, { recursive: true, force: true })

/** What agents and people do while the page watches; see the cues in the header. */
const actions = {
  "add-session": () => {
    const { added } = manifest.mutate
    mkdirSync(dirname(added.path), { recursive: true })
    writeFileSync(
      added.path,
      `${JSON.stringify({
        type: "user",
        cwd: added.cwd,
        sessionId: added.session,
        gitBranch: "feat/login",
        timestamp: "2026-11-20T10:55:00.000Z",
      })}\n`
    )
  },
  // Found by the session id it names, so this needs nothing of the sample's file names.
  "remove-desktop-record": () => {
    const index = manifest.roots.find((entry) => entry.source === "claudeDesktop").path
    const folder = join(index, "acct/org")
    const records = readdirSync(folder).filter(
      (name) =>
        name.startsWith("local_") &&
        name.endsWith(".json") &&
        JSON.parse(readFileSync(join(folder, name), "utf8")).cliSessionId === manifest.ids.D2
    )
    if (records.length !== 1) throw new Error(`expected one record of D2, found ${records.length}`)
    rmSync(join(folder, records[0]))
  },
  "rename-branch": () => git(manifest.repos.app, "branch", "-m", ...manifest.mutate.renameBranch),
  "remove-worktree": () =>
    git(manifest.repos.app, "worktree", "remove", manifest.mutate.removeWorktree),
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const env = { PATH: BASE_PATH, HOME: home, SHELL: shell }
for (const name of ["USER", "LOGNAME", "TMPDIR", "__CF_USER_TEXT_ENCODING"])
  if (process.env[name] !== undefined) env[name] = process.env[name]
for (const name of Object.keys(process.env))
  if (name.startsWith("GITOOL_SELFTEST_")) env[name] = process.env[name]

const report = await launchApp({
  app,
  check: "sessions-ui",
  limitMs: LAUNCH_MS,
  env: {
    ...env,
    GITOOL_SELFTEST: "sessions-ui",
    GITOOL_SELFTEST_ARGS: JSON.stringify({ ...manifest, roots, ids, home, quietBranch, extraRoot }),
    GITOOL_DATA_DIR: dataDir,
  },
  onSpawn: (child) => {
    running = child
  },
  onLine: (line) => {
    const cue = line.match(/^\[page\] sessions-ui-cue (\S+)$/)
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
// The database only ever held the sample's sessions; nothing of it outlives the run.
rmSync(dataDir, { recursive: true, force: true })
console.log(JSON.stringify(report, null, 2))

const numbers = report.bulk
if (numbers !== undefined) {
  const dom = numbers.dom ?? {}
  const at = (name) =>
    dom[name] === undefined
      ? "?"
      : `${dom[name].sessionRows} session rows + ${dom[name].groupRows} heads, ${dom[name].elementsInView} elements in the view (${dom[name].elementsInPage} in the page)`
  console.log(`${numbers.sessions} sessions in one repository:`)
  console.log(`  branch list counts shown after ${numbers.branchListCountsMs} ms`)
  console.log(
    `  sessions page: first rows after ${numbers.pageFirstRowsMs} ms; list ${numbers.list?.total} sessions, query ${numbers.list?.queryMs} ms, git ${numbers.list?.gitMs} ms, ${numbers.list?.jsonBytes} bytes of JSON; ${dom.rowsInList} rows in the list`
  )
  console.log(`  in the page at the top: ${at("top")}`)
  console.log(`  in the middle: ${at("middle")}`)
  console.log(`  at the end: ${at("end")}`)
  console.log(
    `  biggest branch's drawer: first rows after ${numbers.drawerFirstRowsMs} ms; ${numbers.drawer?.rowsInList} sessions, ${numbers.drawer?.rowsInPageAtTop} rows in the page at the top, ${numbers.drawer?.rowsInPageAtEnd} at the end, ${numbers.drawer?.elementsInDrawer} elements in the drawer`
  )
}
const failedBefore = failedBeforeVoid(report)
if (report.error !== undefined || failedBefore.length > 0) {
  console.error(report.error ?? `failed ${failedBefore.join(", ")}; then ${voidReason(report)}`)
  console.log("sessions-ui self-test: FAIL")
  process.exit(1)
}
if (voidReason(report) !== undefined) {
  console.log(voidLine("sessions-ui", [report]))
  process.exit(VOID_EXIT)
}
console.log(`sessions-ui self-test: PASS (${Object.keys(report.checks ?? {}).length} checks)`)
