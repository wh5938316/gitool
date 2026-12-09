// Builds throwaway repositories and synthetic agent session folders for the `sessions`
// self-test, and writes what they should give to <target-dir>/manifest.json:
//
//   node bench/make-sessions-sample.mjs <target-dir> [--bulk-sessions <n>]
//
// `--bulk-sessions <n>` adds a repository of its own, repos/big (40 branches task/00..39, three
// linked worktrees), with <n> more sessions in it (Claude Code, and every tenth a Codex
// rollout): a quarter on task/00, a few with no usable branch or on branches that are gone,
// a third with titles. The manifest then has a `bulk` entry with what they should give;
// without the flag the sample and its manifest are exactly what they always were.
//
// Every record is made up; nothing is copied from anyone's real sessions. Layout:
//   repos/app                         main checkout (main, feat/login, feat/old, ...)
//   repos/app/.claude/worktrees/wt-inside   linked worktree inside it (feat/inside)
//   repos/app/.claude/worktrees/wt-doomed   linked worktree the runner removes later
//   repos/app wt 'q' 日本              linked worktree outside it, a name the shell must quote
//   repos/app/vendor/lib              a repository of its own nested in app, registered too
//   repos/other                       a repository nobody registers
//   agents/claude, agents/claude-second    two Claude Code configuration directories
//   agents/desktop                    a Claude Code Desktop session index
//   agents/codex                      a Codex home (sessions, archived_sessions, session_index.jsonl)
//
// The manifest names each session (S1, D2, C1, ...), says which branch and location groups
// each should land in, and what the runner changes between the two launches
// (bench/sessions-selftest.mjs `mutate`), with what the second launch should see then.
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { zstdCompressSync } from "node:zlib"

const target = process.argv[2]
const bulkAt = process.argv.indexOf("--bulk-sessions")
const bulkSessions = bulkAt === -1 ? 0 : Number(process.argv[bulkAt + 1])
if (target === undefined || target.startsWith("--") || !Number.isInteger(bulkSessions)) {
  console.error("usage: node bench/make-sessions-sample.mjs <target-dir> [--bulk-sessions <n>]")
  process.exit(2)
}

rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
// git reports canonical paths (/private/tmp, not /tmp); agents record real paths too.
const root = realpathSync(target)

function git(cwd, ...args) {
  return execFileSync(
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
    { stdio: ["pipe", "pipe", "pipe"] }
  ).toString()
}

function repository(path) {
  mkdirSync(path, { recursive: true })
  git(path, "init", "--quiet")
  writeFileSync(join(path, "README.md"), "synthetic\n")
  git(path, "add", "README.md")
  git(path, "commit", "--quiet", "-m", "first")
}

const app = join(root, "repos/app")
const lib = join(app, "vendor/lib")
const other = join(root, "repos/other")
const inside = join(app, ".claude/worktrees/wt-inside")
const doomed = join(app, ".claude/worktrees/wt-doomed")
const outside = join(root, "repos", "app wt 'q' 日本")
repository(app)
for (const branch of ["feat/login", "feat/old"]) git(app, "branch", branch)
git(app, "worktree", "add", "--quiet", "-b", "feat/inside", inside)
git(app, "worktree", "add", "--quiet", "-b", "feat/doomed-wt", doomed)
git(app, "worktree", "add", "--quiet", "-b", "feat/outside", outside)
mkdirSync(join(outside, "sub"), { recursive: true })
repository(lib)
repository(other)

const agents = join(root, "agents")
const claude = join(agents, "claude")
const claudeSecond = join(agents, "claude-second")
const desktop = join(agents, "desktop")
const codex = join(agents, "codex")

/** Claude Code's project folder name for a working directory. */
const folderFor = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, "-")
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const at = (minute) => `2026-11-20T10:${String(minute).padStart(2, "0")}:00.000Z`

function message(session, cwd, branch, time) {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    userType: "external",
    cwd,
    sessionId: session,
    version: "2.0.0",
    gitBranch: branch,
    type: "user",
    message: { role: "user", content: "synthetic prompt" },
    uuid: `u-${time}`,
    timestamp: time,
    entrypoint: "cli",
  })
}

function transcriptPath(configDir, cwd, session) {
  return join(configDir, "projects", folderFor(cwd), `${session}.jsonl`)
}

function writeTranscript(configDir, cwd, session, lines) {
  const path = transcriptPath(configDir, cwd, session)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, lines.map((line) => `${line}\n`).join(""))
  return path
}

const ids = {}
/** A Claude Code session in `cwd` on `branch`. */
function claudeSession(label, n, cwd, branch, extra = [], configDir = claude) {
  ids[label] = id(n)
  return writeTranscript(configDir, cwd, id(n), [
    JSON.stringify({
      type: "queue-operation",
      operation: "enqueue",
      sessionId: id(n),
      timestamp: at(n),
    }),
    message(id(n), cwd, branch, at(n)),
    ...extra.map((line) => (typeof line === "string" ? line : JSON.stringify(line))),
  ])
}

const S1 = claudeSession("S1", 1, app, "feat/login", [
  { type: "custom-title", customTitle: "Login work", sessionId: id(1) },
])
// A subagent next to S1: one level down, never a session of its own.
const subagents = join(dirname(S1), id(1), "subagents")
mkdirSync(subagents, { recursive: true })
writeFileSync(join(subagents, "agent-1.jsonl"), `${message("sub-agent", other, "main", at(1))}\n`)
claudeSession("S2", 2, inside, "feat/inside", [
  { type: "ai-title", aiTitle: "Inside AI", sessionId: id(2) },
])
claudeSession("S3", 3, join(outside, "sub"), "feat/outside")
claudeSession("S4", 4, app, "gitbutler/workspace")
claudeSession("S5", 5, app, "feat/never-existed")
claudeSession("S6", 6, lib, "main")
claudeSession("S7", 7, other, "main")
claudeSession("S8", 8, doomed, "feat/doomed-wt")
claudeSession("S9", 9, app, "feat/login", [], claudeSecond)
const S10 = claudeSession("S10", 10, app, "main")
// S10 is being written: its last line has no end yet.
const half = JSON.stringify({ type: "user", cwd: app, sessionId: id(10), gitBranch: "main" }).slice(
  0,
  40
)
appendFileSync(S10, half)
const S11 = claudeSession("S11", 11, app, "main")
claudeSession("S12", 12, app, "feat/old")
// Not sessions: an empty file, and one whose lines are not records.
writeTranscript(claude, app, id(90), [])
writeFileSync(transcriptPath(claude, app, id(90)), "")
writeTranscript(claude, app, id(91), ["{broken", "[1,2,3]"])

mkdirSync(join(desktop, "acct/org"), { recursive: true })
const desktopRecord = (uuid, record) =>
  writeFileSync(
    join(desktop, "acct/org", `local_${uuid}.json`),
    JSON.stringify({ sessionId: `local_${uuid}`, ...record })
  )
const D1 = "d0000000-0000-4000-8000-000000000001"
desktopRecord(D1, {
  cliSessionId: id(1),
  cwd: app,
  originCwd: app,
  title: "Desktop: login",
  createdAt: Date.parse(at(1)),
  lastActivityAt: Date.parse(at(30)),
  isArchived: false,
})
ids.D2 = id(20)
desktopRecord("d0000000-0000-4000-8000-000000000002", {
  cliSessionId: id(20),
  cwd: inside,
  originCwd: app,
  worktreePath: inside,
  branch: "feat/inside",
  title: "Desktop only",
  createdAt: Date.parse(at(20)),
  lastActivityAt: Date.parse(at(21)),
})
desktopRecord("d0000000-0000-4000-8000-000000000003", { cwd: app, title: "never started" })

const rollout = (name) => join(codex, "sessions/2026/11/20", name)
function codexHead(n, cwd, branch, extra = {}) {
  return JSON.stringify({
    timestamp: at(n),
    type: "session_meta",
    payload: {
      id: id(n),
      session_id: id(n),
      timestamp: at(n),
      cwd,
      originator: "codex_cli_rs",
      cli_version: "0.0.0",
      source: "cli",
      base_instructions: { text: "synthetic ".repeat(500) },
      git: { commit_hash: "0".repeat(40), branch, repository_url: "https://example.invalid/app" },
      ...extra,
    },
  })
}
function writeRollout(path, lines, compressed) {
  mkdirSync(dirname(path), { recursive: true })
  const text = lines.map((line) => `${line}\n`).join("")
  writeFileSync(path, compressed ? zstdCompressSync(Buffer.from(text)) : text)
}
const event = JSON.stringify({ type: "event_msg", payload: { type: "synthetic" } })
ids.C1 = id(40)
const C1 = rollout(`rollout-2026-11-20T10-40-00-${id(40)}.jsonl`)
writeRollout(C1, [codexHead(40, app, "feat/login"), event], false)
ids.C2 = id(41)
writeRollout(
  rollout(`rollout-2026-11-20T10-41-00-${id(41)}.jsonl.zst`),
  [codexHead(41, outside, "feat/outside"), event],
  true
)
ids.C3 = id(42)
writeRollout(
  rollout(`rollout-2026-11-20T10-42-00-${id(42)}.jsonl.zst`),
  [
    codexHead(42, app, "feat/login", {
      source: { subagent: { name: "x" } },
      parent_thread_id: id(40),
      thread_source: "subagent",
    }),
  ],
  true
)
ids.C4 = id(43)
writeRollout(
  join(codex, `archived_sessions/rollout-2026-10-01T00-00-00-${id(43)}.jsonl.zst`),
  [codexHead(43, app, "main")],
  true
)
writeFileSync(rollout("rollout-corrupt.jsonl.zst"), "not zstd")
writeFileSync(
  join(codex, "session_index.jsonl"),
  `${JSON.stringify({ id: id(40), thread_name: "Codex login", updated_at: at(45) })}\n`
)

/** POSIX shell quoting, the same rule as gitool-core's `shell_quote`. */
const quote = (text) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`
const claudeResume = (dir, session, configDir) =>
  `cd ${quote(dir)} && ${configDir === undefined ? "" : `CLAUDE_CONFIG_DIR=${quote(configDir)} `}claude --resume ${session}`

const size = (path) => statSync(path).size

/**
 * `count` sessions in a repository of their own (`--bulk-sessions`), and what its branch list
 * and sessions page should then show. Every record is made up.
 */
function bulk(count) {
  const big = join(root, "repos/big")
  repository(big)
  const names = Array.from({ length: 40 }, (_, n) => `task/${String(n).padStart(2, "0")}`)
  for (const branch of names) git(big, "branch", branch)
  // task/01..03 are checked out in worktrees: their sessions run there.
  const worktrees = {}
  for (const branch of names.slice(1, 4)) {
    const path = join(big, ".claude/worktrees", branch.replace("/", "-"))
    git(big, "worktree", "add", "--quiet", path, branch)
    worktrees[branch] = path
  }
  const expected = { branches: {}, withoutBranch: 0, goneBranches: {} }
  const latest = Date.parse("2026-11-20T12:00:00.000Z")
  for (let n = 0; n < count; n += 1) {
    const session = `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`
    const time = new Date(latest - n * 7 * 60_000).toISOString()
    let branch = n % 4 === 0 ? "task/00" : names[1 + (n % 39)]
    if (n % 97 === 1) branch = "HEAD"
    else if (n % 89 === 2) branch = `gone/${String(n).padStart(4, "0")}`
    const cwd = worktrees[branch] ?? big
    if (branch === "HEAD") expected.withoutBranch += 1
    else if (branch.startsWith("gone/")) expected.goneBranches[branch] = 1
    else expected.branches[branch] = (expected.branches[branch] ?? 0) + 1
    if (n % 10 === 5) {
      writeRollout(
        rollout(`rollout-${time.replaceAll(":", "-").slice(0, 19)}-${session}.jsonl`),
        [
          JSON.stringify({
            timestamp: time,
            type: "session_meta",
            payload: {
              id: session,
              session_id: session,
              timestamp: time,
              cwd,
              originator: "codex_cli_rs",
              cli_version: "0.0.0",
              source: "cli",
              git: {
                commit_hash: "0".repeat(40),
                branch,
                repository_url: "https://example.invalid/big",
              },
            },
          }),
        ],
        false
      )
      continue
    }
    const lines = [message(session, cwd, branch, time)]
    if (n % 3 === 0)
      lines.push(
        JSON.stringify({
          type: "custom-title",
          customTitle: `Synthetic task ${n}`,
          sessionId: session,
        })
      )
    writeTranscript(claude, cwd, session, lines)
  }
  return {
    repo: big,
    sessions: count,
    biggestBranch: "task/00",
    worktrees,
    ...expected,
  }
}

const manifest = {
  root,
  repos: { app, lib, other },
  worktrees: { inside, doomed, outside },
  roots: [
    { source: "claudeCode", path: claude },
    { source: "claudeCode", path: claudeSecond },
    { source: "claudeDesktop", path: desktop },
    { source: "codex", path: codex },
  ],
  ids,
  /** What the first launch's first scan should report, per source. */
  firstScan: {
    claudeCode: {
      files: 14,
      filesRead: 14,
      roots: 2,
      badLines: 2,
      partialLines: 1,
      emptyFiles: 1,
      unrecognizedFiles: 1,
    },
    claudeDesktop: { files: 3, filesRead: 3, recordsWithoutSessionId: 1 },
    codex: { files: 6, filesRead: 6, childThreads: 1, unreadableFiles: 1 },
    // S1..S12 except none hidden, D2, C1, C2, C4 (C3 is a child thread).
    sessionsTotal: 16,
  },
  /** Groups of `app` after the first scan: session labels per branch and location. */
  first: {
    branches: {
      "feat/login": ["S1", "S9", "C1"],
      "feat/inside": ["S2", "D2"],
      "feat/outside": ["S3", "C2"],
      "feat/doomed-wt": ["S8"],
      "feat/old": ["S12"],
      main: ["S10", "S11", "C4"],
    },
    goneBranches: { "feat/never-existed": ["S5"] },
    withoutBranch: ["S4"],
    locations: {
      [app]: ["S1", "S4", "S5", "S9", "S10", "S11", "S12", "C1", "C4"],
      [inside]: ["S2", "D2"],
      [outside]: ["S3", "C2"],
      [doomed]: ["S8"],
    },
    lib: ["S6"],
  },
  details: {
    S1: {
      source: "claudeDesktop",
      title: "Desktop: login",
      resumeCommand: claudeResume(app, id(1), claude),
      directoryExists: true,
    },
    S2: { source: "claudeCode", title: "Inside AI" },
    S3: {
      source: "claudeCode",
      title: null,
      resumeCommand: claudeResume(join(outside, "sub"), id(3), claude),
      directoryExists: true,
    },
    S9: { resumeCommand: claudeResume(app, id(9), claudeSecond) },
    D2: {
      source: "claudeDesktop",
      title: "Desktop only",
      // Its transcript was never found: the default configuration directory is assumed.
      resumeCommand: claudeResume(inside, id(20)),
    },
    C1: {
      source: "codex",
      title: "Codex login",
      resumeCommand: `cd ${quote(app)} && CODEX_HOME=${quote(codex)} codex resume ${id(40)}`,
    },
    C4: { source: "codex", archived: true },
  },
  /** What the runner changes between the launches; see bench/sessions-selftest.mjs. */
  mutate: {
    grow: { path: S10, half, session: id(10), cwd: app },
    remove: S11,
    added: { path: transcriptPath(claude, app, id(13)), session: id(13), cwd: app },
    desktopDeleted: {
      record: join(desktop, "acct/org", `local_${D1}.json`),
      marker: join(desktop, "acct/org", `deleted_${D1}`),
    },
    compress: C1,
    removeWorktree: doomed,
    renameBranch: ["feat/old", "feat/old-renamed"],
  },
  second: {
    branches: {
      "feat/login": ["S1", "S9", "S10", "S13", "C1"],
      "feat/inside": ["S2", "D2"],
      "feat/outside": ["S3", "C2"],
      "feat/doomed-wt": ["S8"],
      main: ["S10", "S11", "C4"],
    },
    goneBranches: { "feat/never-existed": ["S5"], "feat/old": ["S12"] },
    withoutBranch: ["S4"],
    locations: {
      [app]: ["S1", "S4", "S5", "S9", "S10", "S11", "S12", "S13", "C1", "C4"],
      [inside]: ["S2", "D2"],
      [outside]: ["S3", "C2"],
    },
    sessionsTotal: 17,
  },
  sizes: { S10: size(S10) },
}
ids.S13 = id(13)

if (bulkSessions > 0) manifest.bulk = bulk(bulkSessions)

writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`sessions sample in ${root}`)
