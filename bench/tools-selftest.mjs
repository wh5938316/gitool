// Runs the `tools` self-test: is git found the way Finder launches the app?
//
//   pnpm tauri build --no-bundle
//   node bench/tools-selftest.mjs <scratch-dir>
//
// Each launch gets the environment a Finder-launched app gets (HOME, USER, LOGNAME, SHELL,
// TMPDIR and PATH=/usr/bin:/bin:/usr/sbin:/sbin), on one throwaway database:
//
// 1. `resolve`: PATH must come from the login shell, and the git found must be the one on
//    that shell's PATH (asked here, the same way, beforehand). A
//    repository is read; in Settings, a missing file and one that is not executable are
//    refused as git, and a wrapper script that logs its calls is accepted and then used.
// 2. The wrapper is deleted.
// 3. `missing`: the app says once that the chosen git is gone and leads to Settings, where
//    "Find on PATH" brings git back.
// 4. `fallback`: SHELL names a program that exits without answering (/usr/bin/false), on a
//    database of its own with no PATH remembered; PATH must be the fallback and Settings
//    must say so. (A SHELL that does not exist at all is not used: the app asks /bin/zsh
//    instead.)
// 5. Remembering PATH, five launches on one more database, SHELL being a fake login shell
//    that sleeps SLOW_SHELL_MS before it answers with the PATH the runner wrote for that
//    launch. Each PATH is one folder holding a git wrapper that logs its calls, plus /bin
//    (no git there): see `RememberPhase` in src/bench/tools-check.ts. The fake shell touches
//    a file just before it answers, so that the runner can tell whether the repository page
//    showed before the answer (it must, once a PATH is remembered) or after (the first
//    launch, and when the remembered PATH has lost its git).
//
// Nothing here prints or stores PATH itself: the page reports how many folders it has.
import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"

import { FAKE_GH_VERSION, writeFakeGh } from "./fake-gh.mjs"
import { VOID_EXIT, failedBeforeVoid, launchApp, voidLine, voidReason } from "./launch.mjs"

/** One launch. */
const LAUNCH_MS = 150_000
const KILL_AFTER_MS = 5000
/** What launchd gives an app started from Finder. */
const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
/** How long the fake login shell takes to answer: well inside the app's 5 s limit. */
const SLOW_SHELL_MS = 3000

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
if (process.argv[2] === undefined) {
  console.error("usage: node bench/tools-selftest.mjs <scratch-dir>")
  process.exit(2)
}
rmSync(process.argv[2], { recursive: true, force: true })
mkdirSync(process.argv[2], { recursive: true })
const dir = realpathSync(process.argv[2])

/** The variables a Finder-launched app has (minus the XPC ones), PATH included. */
function finderEnvironment(extra) {
  const env = { PATH: BASE_PATH }
  for (const name of ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "__CF_USER_TEXT_ENCODING"])
    if (process.env[name] !== undefined) env[name] = process.env[name]
  return { ...env, ...extra }
}

/**
 * The git on the login shell's PATH, between markers, the shell started as the app starts it.
 * `/usr/bin/which` rather than `command -v`: an alias or function called git is not what a
 * program running git gets.
 */
function loginShellGit() {
  const shell = process.env.SHELL ?? "/bin/zsh"
  const marker = `_TOOLS_SELFTEST_${process.pid}_`
  const result = spawnSync(
    shell,
    ["-l", "-i", "-c", `printf '%s' '${marker}'; /usr/bin/which git; printf '%s' '${marker}'`],
    {
      env: finderEnvironment({}),
      encoding: "utf8",
      timeout: 15_000,
      stdio: ["ignore", "pipe", "ignore"],
    }
  )
  const parts = (result.stdout ?? "").split(marker)
  return parts.length >= 3 ? parts[1].trim() : ""
}

function baseGit() {
  const result = spawnSync("/bin/sh", ["-c", "command -v git"], {
    env: { PATH: BASE_PATH },
    encoding: "utf8",
  })
  return result.stdout.trim()
}

const expectedGit = loginShellGit()
if (expectedGit === "") {
  console.error("the login shell named no git; nothing to compare with")
  process.exit(2)
}
// When the login shell finds the same git as the bare PATH, finding it proves little.
const discriminating = expectedGit !== baseGit()

const repo = join(dir, "repo")
mkdirSync(repo)
const git = (...args) =>
  execFileSync(
    expectedGit,
    [
      "-C",
      repo,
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
git("init", "--quiet", "--initial-branch=main")
writeFileSync(join(repo, "a.txt"), "one\n")
git("add", "--all")
git("commit", "--quiet", "--message", "first")

const log = join(dir, "wrapper.log")
const wrapper = join(dir, "git-wrapper")
writeFileSync(wrapper, `#!/bin/sh\necho "$1" >> '${log}'\nexec '${expectedGit}' "$@"\n`)
chmodSync(wrapper, 0o755)
const notExecutable = join(dir, "not-executable")
writeFileSync(notExecutable, "#!/bin/sh\necho 'git version 1.0.0'\n")
// Offline, a self-test runs only a gh under the temporary folder (gitool_core::guard): the
// one on PATH is refused, and this one is chosen in Settings to see gh work.
const fakeGh = writeFakeGh(join(dir, "fake-gh"))

const dataDir = join(dir, "selftest-data")
const fallbackDataDir = join(dir, "fallback-data")
const rememberDataDir = join(dir, "remember-data")

// The remember phases: a git wrapper per PATH, and the fake shell.
const slow = {}
for (const name of ["a", "b", "c"]) {
  const bin = join(dir, `path-${name}`)
  mkdirSync(bin)
  const program = join(bin, "git")
  writeFileSync(program, `#!/bin/sh\necho "$1" >> '${bin}.log'\nexec '${expectedGit}' "$@"\n`)
  chmodSync(program, 0o755)
  slow[name] = { git: program, log: `${bin}.log`, path: `${bin}:/bin` }
}
const nextPath = join(dir, "next-path")
const answeredMark = join(dir, "shell-answered")
const slowShell = join(dir, "slow-shell")
// Called as `slow-shell -l -i -c <probe>`, like a login shell: the probe is the fourth word.
writeFileSync(
  slowShell,
  `#!/bin/sh\nsleep ${SLOW_SHELL_MS / 1000}\n/usr/bin/touch '${answeredMark}'\n` +
    `PATH="$(/bin/cat '${nextPath}')"; export PATH\nexec /bin/sh -c "$4"\n`
)
chmodSync(slowShell, 0o755)

const args = {
  repo,
  expectedGit,
  wrapper,
  notExecutable,
  fakeGh: { path: fakeGh, version: FAKE_GH_VERSION },
  slowShell: { delayMs: SLOW_SHELL_MS, gitA: slow.a.git, gitB: slow.b.git, gitC: slow.c.git },
}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

/**
 * A window hidden for a while (src-tauri/src/selftest.rs, GITOOL_SELFTEST_BLACKOUT), passed
 * on to every launch or only to GITOOL_SELFTEST_BLACKOUT_PHASE's: what a launch does while
 * its window is not drawn.
 */
function blackout(phase) {
  const wanted = process.env.GITOOL_SELFTEST_BLACKOUT
  const only = process.env.GITOOL_SELFTEST_BLACKOUT_PHASE
  return wanted !== undefined && (only === undefined || only === phase)
    ? { GITOOL_SELFTEST_BLACKOUT: wanted }
    : {}
}

async function launch(phase, extra = {}, data = dataDir) {
  const launchedAt = Date.now()
  const report = await launchApp({
    app,
    check: "tools",
    limitMs: LAUNCH_MS,
    killAfterMs: KILL_AFTER_MS,
    env: finderEnvironment({
      GITOOL_SELFTEST: "tools",
      GITOOL_SELFTEST_ARGS: JSON.stringify({ ...args, phase }),
      GITOOL_DATA_DIR: data,
      ...blackout(phase),
      ...extra,
    }),
    onSpawn: (child) => {
      running = child
    },
  })
  running = undefined
  return { phase, ...report, launchedAt }
}

/** Once a launch has gone void the window is not being drawn: the rest would go void too. */
const notRun = (phase) => ({ phase, void: { reason: "not run: an earlier launch went void" } })
const isVoid = (report) => voidReason(report) !== undefined

const first = await launch("resolve")
console.log(JSON.stringify(first, null, 2))
const wrapperCalls = existsSync(log)
  ? readFileSync(log, "utf8").split("\n").filter(Boolean).length
  : 0
rmSync(wrapper)
const second = isVoid(first) ? notRun("missing") : await launch("missing")
console.log(JSON.stringify(second, null, 2))
const third = isVoid(second)
  ? notRun("fallback")
  : await launch("fallback", { SHELL: "/usr/bin/false" }, fallbackDataDir)
console.log(JSON.stringify(third, null, 2))

/** git calls through each PATH's wrapper so far, its own `--version` checks left out. */
function gitCalls() {
  return Object.fromEntries(
    Object.entries(slow).map(([name, { log: file }]) => [
      name,
      existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter((line) => line !== "" && line !== "--version").length
        : 0,
    ])
  )
}

const remembering = []
for (const step of [
  { phase: "remember", path: slow.a.path },
  { phase: "remembered", path: slow.b.path },
  { phase: "confirmed", path: slow.b.path },
  { phase: "remembered-without-git", path: slow.c.path, before: () => rmSync(slow.b.git) },
  { phase: "remembered-shell-fails", path: slow.c.path, shell: "/usr/bin/false" },
]) {
  if ([third, ...remembering].some(isVoid)) {
    remembering.push(notRun(step.phase))
    continue
  }
  step.before?.()
  writeFileSync(nextPath, step.path)
  rmSync(answeredMark, { force: true })
  const before = gitCalls()
  const report = await launch(step.phase, { SHELL: step.shell ?? slowShell }, rememberDataDir)
  if (isVoid(report)) {
    // Its timings say nothing about the app: the page stopped where it stopped.
    console.log(JSON.stringify(report, null, 2))
    remembering.push(report)
    continue
  }
  const after = gitCalls()
  const calls = Object.fromEntries(
    Object.keys(after).map((name) => [name, after[name] - before[name]])
  )
  const answeredAt = existsSync(answeredMark) ? statSync(answeredMark).mtimeMs : undefined
  const seenAt = report.overviewSeenAt
  const timing = {
    overviewMs: seenAt === undefined ? undefined : seenAt - report.launchedAt,
    shellAnsweredMs:
      answeredAt === undefined ? undefined : Math.round(answeredAt - report.launchedAt),
  }
  const shownBeforeTheAnswer =
    seenAt !== undefined && answeredAt !== undefined && seenAt < answeredAt
  const shownAfterTheAnswer =
    seenAt !== undefined && answeredAt !== undefined && seenAt >= answeredAt
  const runnerChecks =
    step.phase === "remember"
      ? { waitedForTheShell: shownAfterTheAnswer, ranGitA: calls.a > 0 }
      : step.phase === "remembered"
        ? {
            didNotWaitForTheShell: shownBeforeTheAnswer,
            ranGitA: calls.a > 0,
            thenGitB: calls.b > 0,
          }
        : step.phase === "confirmed"
          ? {
              didNotWaitForTheShell: shownBeforeTheAnswer,
              ranOnlyGitB: calls.b > 0 && calls.a === 0,
            }
          : step.phase === "remembered-without-git"
            ? { waitedForTheShell: shownAfterTheAnswer, ranGitC: calls.c > 0 }
            : { ranGitC: calls.c > 0 && calls.b === 0 }
  const failedChecks = Object.entries(runnerChecks)
    .filter(([, ok]) => !ok)
    .map(([name]) => name)
  const result = { ...report, runner: { timing, calls, checks: runnerChecks } }
  if (failedChecks.length > 0)
    result.error = [report.error, `runner: failed ${failedChecks.join(", ")}`]
      .filter(Boolean)
      .join("; ")
  console.log(JSON.stringify(result, null, 2))
  remembering.push(result)
}

const reports = [first, second, third, ...remembering]
const failed = reports.filter(
  (report) => report.error !== undefined || failedBeforeVoid(report).length > 0
)
for (const report of failed)
  console.error(
    `${report.phase}: ${report.error ?? `failed ${failedBeforeVoid(report).join(", ")}; then ${voidReason(report)}`}`
  )
const voided = reports.some(isVoid)
// The chosen git must really have been what ran (beyond the version check itself); a
// resolve launch that went void may not have got as far as choosing it.
const wrapperUsed = wrapperCalls > 1
if (!wrapperUsed && !isVoid(first))
  console.error(`the chosen git logged ${wrapperCalls} calls; it was not used`)
console.log(
  JSON.stringify({
    loginShellGitDiffersFromBarePath: discriminating,
    wrapperCalls,
    // From launch to the repository page's branch list, and to the fake shell's answer.
    remembering: remembering.map((result) => ({ phase: result.phase, ...result.runner?.timing })),
  })
)
const wrapperFailed = !wrapperUsed && !isVoid(first)
if (failed.length > 0 || wrapperFailed) console.log("tools self-test: FAIL")
else if (voided) console.log(voidLine("tools", reports))
else if (!discriminating)
  console.log(
    "tools self-test: PASS (not discriminating: the login shell finds the same git as the bare PATH)"
  )
else console.log("tools self-test: PASS")
process.exit(failed.length > 0 || wrapperFailed ? 1 : voided ? VOID_EXIT : 0)
