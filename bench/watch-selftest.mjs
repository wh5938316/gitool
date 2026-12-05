// Runs the `watch` self-test: does what is on screen follow changes made outside the app,
// without refreshing on its own and without running away under a flood of changes?
//
//   node bench/make-watch-sample.mjs /tmp/gitool-watch
//   pnpm tauri build --no-bundle
//   node bench/watch-selftest.mjs /tmp/gitool-watch
//
// The page (src/bench/watch-check.ts) asks for each change with a `watch-cue <name>` line on
// stderr; this script makes it with git and the file system, as an agent or a person would,
// and notes when it was done, so that the time until the page showed it can be told. During
// the two bursts it also measures how much CPU the app used. Last, it rewrites a file in the
// large diff (bench/make-sample.mjs's, under <sample>/big) every 0.3 s for 12 s while the
// page counts the automatic reloads.
//
// The sample is changed for good: regenerate it before the next run.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const LAUNCH_MS = 440_000
const KILL_AFTER_MS = 5000
/** Matches the page's window around the ignored burst (watch-check.ts). */
const BURST_WINDOW_MS = 20_000
const IGNORED_FILES = 20_000
const UNTRACKED_FILES = 3000
/** Matches the page's CHURN_MS (watch-check.ts): how long the large diff keeps changing. */
const CHURN_MS = 12_000
const CHURN_EVERY_MS = 300

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const sample = process.argv[2]
if (sample === undefined) {
  console.error("usage: node bench/watch-selftest.mjs <sample-dir>")
  process.exit(2)
}
const regenerate = `regenerate it: node bench/make-watch-sample.mjs ${sample}`
const manifestPath = join(sample, "manifest.json")
if (!existsSync(manifestPath)) {
  console.error(`${manifestPath} does not exist; ${regenerate}`)
  process.exit(2)
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
const used = join(manifest.root, "used")
if (existsSync(used) || existsSync(manifest.extra)) {
  console.error(`the sample was used by an earlier run; ${regenerate}`)
  process.exit(2)
}
writeFileSync(used, "")

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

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
      ...args,
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  ).toString()
}

function write(path, contents) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

/** CPU seconds a process has used, from `ps` ("[[h:]m:]s.cc"). */
function cpuSeconds(pid) {
  try {
    const text = execFileSync("ps", ["-o", "time=", "-p", String(pid)])
      .toString()
      .trim()
    return text.split(":").reduce((total, part) => total * 60 + Number(part), 0)
  } catch {
    return Number.NaN
  }
}

/** Every process: pid, parent, CPU seconds, command name. */
function processes() {
  const text = execFileSync("ps", ["-A", "-o", "pid=,ppid=,time=,comm="]).toString()
  return text
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter((match) => match !== null)
    .map(([, pid, ppid, time, comm]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      cpu: time.split(":").reduce((total, part) => total * 60 + Number(part), 0),
      comm,
    }))
}

const webkitPids = () =>
  new Set(
    processes()
      .filter((process) => /com\.apple\.WebKit\.(WebContent|Networking|GPU)/.test(process.comm))
      .map((process) => process.pid)
  )

/**
 * Measures the app while `work` runs and for the rest of `windowMs`: its own CPU time, the
 * git processes it starts (sampled every 100 ms, so very short ones can be missed) and the
 * WebKit processes that appeared when it started (attributed by start time only).
 */
async function measure(appPid, webkit, windowMs, work) {
  const started = Date.now()
  const appBefore = cpuSeconds(appPid)
  const webkitBefore = [...webkit].map(cpuSeconds)
  const children = new Map()
  const sampling = { on: true }
  const sampler = (async () => {
    while (sampling.on) {
      for (const process of processes())
        if (process.ppid === appPid && process.comm.endsWith("git"))
          children.set(process.pid, Math.max(children.get(process.pid) ?? 0, process.cpu))
      await sleep(100)
    }
  })()
  const result = await work()
  const workMs = Date.now() - started
  await sleep(Math.max(0, windowMs - workMs))
  sampling.on = false
  await sampler
  const wallMs = Date.now() - started
  const appCpu = cpuSeconds(appPid) - appBefore
  const webkitCpu = [...webkit]
    .map(cpuSeconds)
    .reduce((sum, after, index) => sum + after - (webkitBefore[index] ?? after), 0)
  const gitCpu = [...children.values()].reduce((sum, cpu) => sum + cpu, 0)
  const percent = (seconds) => Number(((seconds / (wallMs / 1000)) * 100).toFixed(1))
  return {
    ...result,
    workMs,
    wallMs,
    appCpuSeconds: Number(appCpu.toFixed(2)),
    appCpuPercent: percent(appCpu),
    gitProcessesSeen: children.size,
    gitCpuSeconds: Number(gitCpu.toFixed(2)),
    webkitProcesses: webkit.size,
    webkitCpuSeconds: Number(webkitCpu.toFixed(2)),
    webkitCpuPercent: percent(webkitCpu),
  }
}

/** Writes `count` files under `dirs`, in chunks, so that it takes a few seconds as a build does. */
async function writeMany(count, pathOf) {
  const started = Date.now()
  for (let n = 0; n < count; n += 1) {
    write(pathOf(n), `// generated ${n}\n`)
    if (n % 500 === 499) await sleep(50)
  }
  return Date.now() - started
}

const { repo, feat, other, extra, extraBranch, big } = manifest
let appPid
let webkit = new Set()
const measures = {}
const actions = {
  "edit-tracked": () => write(join(repo, "src/a.ts"), 'export const a = "changed from outside"\n'),
  "new-untracked": () => write(join(feat, "notes/new.txt"), "a new untracked file\n"),
  "commit-branch": () => {
    write(join(feat, "second.txt"), "second commit\n")
    git(feat, "add", "second.txt")
    git(feat, "commit", "--quiet", "--message", "second from outside")
  },
  "worktree-add": () => git(repo, "worktree", "add", "--quiet", "-b", extraBranch, extra),
  "worktree-remove": () => git(repo, "worktree", "remove", "--force", extra),
  "ignored-burst": async () => {
    measures.ignoredBurst = await measure(appPid, webkit, BURST_WINDOW_MS, async () => {
      const writeMs = await writeMany(IGNORED_FILES, (n) =>
        n % 2 === 0
          ? join(repo, `node_modules/pkg-${n % 200}/lib/file-${n}.js`)
          : join(repo, `target/debug/build/unit-${n % 100}/out-${n}.o`)
      )
      writeFileSync(join(repo, "build.log"), "a log file, ignored by *.log\n")
      await sleep(1000)
      const removeStarted = Date.now()
      rmSync(join(repo, "node_modules"), { recursive: true, force: true })
      rmSync(join(repo, "target"), { recursive: true, force: true })
      return { files: IGNORED_FILES, writeMs, removeMs: Date.now() - removeStarted }
    })
  },
  "untracked-burst": async () => {
    measures.untrackedBurst = await measure(appPid, webkit, 10_000, async () => {
      const writeMs = await writeMany(UNTRACKED_FILES, (n) =>
        join(repo, `gen/part-${n % 30}/file-${n}.txt`)
      )
      await sleep(2000)
      rmSync(join(repo, "gen"), { recursive: true, force: true })
      return { files: UNTRACKED_FILES, writeMs }
    })
  },
  "other-change": () => write(join(other, "x.txt"), "a change before archiving\n"),
  "archived-change": () => {
    write(join(other, "y.txt"), "a change after archiving\n")
    git(other, "add", "--all")
    git(other, "commit", "--quiet", "--message", "after archiving")
  },
  "touch-index": () => {
    // Same content, new time: git status then refreshes the index (a write), as an agent's
    // `git status` would.
    const later = new Date(Date.now() + 2000)
    utimesSync(join(repo, "src/b.ts"), later, later)
    git(repo, "status", "--porcelain")
  },
  "diff-edit": () =>
    write(
      join(repo, "z-last.txt"),
      "the last file in the diff, edited\nand edited again\nfrom outside\n"
    ),
  // Another file than the one opened in full (big.txt).
  "expanded-edit": () => write(join(repo, "src/c.ts"), 'export const c = "edited from outside"\n'),
  // An agent rewriting a file again and again: one more line every CHURN_EVERY_MS.
  "big-churn": async () => {
    const started = Date.now()
    let writes = 0
    while (Date.now() - started < CHURN_MS) {
      writes += 1
      write(
        join(big, "churn.txt"),
        Array.from({ length: writes }, (_, n) => `churn line ${n}\n`).join("")
      )
      await sleep(CHURN_EVERY_MS)
    }
    measures.bigChurn = { writes, ms: Date.now() - started, everyMs: CHURN_EVERY_MS }
  },
}
const done = {}

let running
process.on("exit", () => running?.kill("SIGKILL"))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1))

const webkitBeforeLaunch = webkitPids()
const report = await new Promise((finish) => {
  const child = spawn(app, [], {
    env: {
      ...process.env,
      GITOOL_SELFTEST: "watch",
      GITOOL_SELFTEST_ARGS: JSON.stringify(manifest),
      GITOOL_DATA_DIR: join(manifest.root, "selftest-data"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  running = child
  appPid = child.pid
  let stdout = ""
  let lastStep = "(the page logged no step)"
  let queue = Promise.resolve()
  child.stdout.on("data", (chunk) => (stdout += chunk))
  child.stderr.on("data", (chunk) => {
    const text = String(chunk)
    process.stderr.write(text.replace(/^/gm, "    "))
    for (const match of text.matchAll(/\[page\] watch \+[\d.]+s: (.*)/g)) {
      lastStep = match[1]
      // The page is up: WebKit processes that appeared since the launch are its.
      if (webkit.size === 0)
        webkit = new Set([...webkitPids()].filter((pid) => !webkitBeforeLaunch.has(pid)))
    }
    for (const match of text.matchAll(/\[page\] watch-cue (\S+)/g)) {
      const name = match[1]
      queue = queue.then(async () => {
        const action = actions[name]
        if (action === undefined) {
          console.error(`    [runner] unknown cue ${name}`)
          return
        }
        const started = Date.now()
        await action()
        done[name] = { doneAt: Date.now(), ms: Date.now() - started }
        console.error(`    [runner] ${name} done in ${done[name].ms} ms`)
      })
    }
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill("SIGTERM")
    setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS).unref()
  }, LAUNCH_MS)
  child.on("close", () => {
    clearTimeout(timer)
    running = undefined
    const line = stdout.split("\n").find((row) => row.startsWith("GITOOL_SELFTEST_RESULT "))
    if (line !== undefined) finish(JSON.parse(line.slice("GITOOL_SELFTEST_RESULT ".length)))
    else if (timedOut)
      finish({ error: `no report within ${LAUNCH_MS / 1000} s; last step: ${lastStep}` })
    else finish({ error: `the app exited without reporting; last step: ${lastStep}` })
  })
})

// From the change being made to the page showing it.
const latencies = {}
for (const [name, seen] of Object.entries(report.steps ?? {}))
  if (seen.seenAt !== undefined && done[name] !== undefined)
    latencies[name] = seen.seenAt - done[name].doneAt
console.log(
  JSON.stringify(
    { ...report, runner: { actions: done, latenciesMs: latencies, measures } },
    null,
    2
  )
)

const skipped = report.skipped ?? []
if (report.error !== undefined) {
  console.error(report.error)
  console.log("watch self-test: FAIL")
} else if (skipped.length > 0)
  console.log(`watch self-test: INCOMPLETE (window not drawn; skipped ${skipped.join(", ")})`)
else console.log("watch self-test: PASS")
process.exit(report.error === undefined && skipped.length === 0 ? 0 : 1)
