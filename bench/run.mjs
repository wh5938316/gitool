// Runs the diff benchmark in the real app window, once per configuration, and prints
// how each did against the targets.
//
//   node bench/make-sample.mjs /tmp/gitool-bench-sample
//   pnpm tauri build --no-bundle
//   node bench/run.mjs /tmp/gitool-bench-sample [name-filter]
//
// Keep the machine otherwise idle and do not cover the window while it runs: the app
// puts its window on top, because a hidden window gets no animation frames.
//
// Every launch shares one data folder (under the system's temporary folder, emptied when
// the runner starts), as launches of the installed app share theirs. The first launch is a
// warm-up: it has no PATH remembered from an earlier launch, so its git calls wait for the
// login shell, as on the very first start of the app. Its first paint is reported on its
// own, not judged; the configurations after it start with the PATH it remembered.
import { spawn } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { eachLine, findReport, gateLaunch, policyLine } from "./launch.mjs"

const root = resolve(import.meta.dirname, "..")
const app = join(root, "target/release/gitool")
const [repo, filter] = process.argv.slice(2)
if (repo === undefined) {
  console.error("usage: node bench/run.mjs <sample-repo> [name-filter]")
  process.exit(2)
}

/** What "good enough" means. Changing these is a product decision, not a tuning knob. */
const TARGETS = { firstPaintMs: 300, p95FrameMs: 20, maxDomNodes: 20_000 }
const PER_RUN_TIMEOUT_MS = 16 * 60 * 1000

const CONFIGS = [
  {
    // The production DiffView with every file loaded whole: the worst case.
    name: "view, no size limit",
    target: "view",
    sizeLimit: "none",
  },
  {
    // The production DiffView with its default size limit: the largest file starts as
    // a header and is loaded through its button before it is scrolled.
    name: "view, default size limit, largest file on demand",
    target: "view",
    sizeLimit: "default",
  },
  {
    // The benchmark's original scaffolding (bare CodeView, highlights in workers), as
    // a same-session control for the numbers above.
    name: "scaffolding control: codeview / highlights in workers",
    target: "scaffolding",
  },
].filter((config) => filter === undefined || config.name.includes(filter))

/** The warm-up launch: the production view with its default size limit. */
const WARM_UP = { name: "first launch (warm-up, not judged)", target: "view", sizeLimit: "default" }
const dataDir = join(tmpdir(), "gitool-bench-data")

function runOne(config) {
  const { name: _name, ...args } = config
  // Before every launch: with the lid closed or one display the runner ends here, unlaunched.
  gateLaunch({ name: "diff benchmark" })
  return new Promise((done) => {
    const child = spawn(app, [], {
      env: {
        ...process.env,
        GITOOL_SELFTEST: "diff-bench",
        GITOOL_SELFTEST_ARGS: JSON.stringify({ repo: resolve(repo), ...args }),
        GITOOL_DATA_DIR: dataDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    // Whole lines, decoded as UTF-8 across chunks (launch.mjs).
    const stdout = []
    eachLine(child.stdout, (line) => stdout.push(line))
    eachLine(child.stderr, (line) => process.stderr.write(`    ${line}\n`))
    const timer = setTimeout(() => child.kill(), PER_RUN_TIMEOUT_MS)
    child.on("close", () => {
      clearTimeout(timer)
      const report = findReport(stdout)
      if (report !== undefined) process.stderr.write(`    ${policyLine(report)}\n`)
      done(report ?? { error: "the app exited without reporting" })
    })
  })
}

function verdict(report) {
  const segments = Object.values(report.segments ?? {})
  const worstP95 = segments.length > 0 ? Math.max(...segments.map((stats) => stats.p95)) : null
  const worstFrame = segments.length > 0 ? Math.max(...segments.map((stats) => stats.max)) : null
  const slowFrames = segments.reduce((sum, stats) => sum + stats.over20ms, 0)
  const frames = segments.reduce((sum, stats) => sum + stats.frames, 0)
  const jumps = Object.values(report.jumps ?? {})
  const firstPaintMs = report.load?.firstPaintAtMs ?? null
  const maxNodes = report.dom?.maxNodes ?? null
  // Highlighted wherever it was looked at, unless the configuration asks for plain text.
  const looks = [report.highlight, ...jumps].filter((look) => look !== undefined)
  const highlighted = looks.length > 0 && looks.every((look) => look.highlighted)
  const checks = {
    highlighted,
    firstPaint: firstPaintMs !== null && firstPaintMs <= TARGETS.firstPaintMs,
    scroll: worstP95 !== null && worstP95 <= TARGETS.p95FrameMs,
    dom: maxNodes !== null && maxNodes > 0 && maxNodes <= TARGETS.maxDomNodes,
    completed: report.error === undefined,
  }
  // With the size limit: the largest file showed as a header, then loaded and coloured.
  if (report.onDemand !== undefined)
    checks.onDemand =
      report.onDemand.collapsedLines === 0 &&
      report.onDemand.shown === true &&
      report.onDemand.highlighted === true
  return {
    firstPaintMs,
    allLoadedMs: report.load?.patchReceivedAtMs ?? null,
    worstP95,
    worstFrame,
    slowFramePct: frames > 0 ? Number(((slowFrames / frames) * 100).toFixed(1)) : null,
    slowestJumpMs: jumps.length > 0 ? Math.max(...jumps.map((jump) => jump.ms)) : null,
    firstHighlightMs: report.highlight?.firstScreenAtMs ?? null,
    slowestJumpHighlightMs:
      jumps.length > 0 ? Math.max(...jumps.map((jump) => jump.highlightMs)) : null,
    fewestColors: looks.length > 0 ? Math.min(...looks.map((look) => look.colors)) : null,
    partlyBlankFrames: report.blank?.partlyBlankFrames ?? null,
    maxNodes,
    blankFrames: report.blank?.blankFrames ?? null,
    onDemandPaintMs: report.onDemand?.paintMs ?? null,
    onDemandColourMs: report.onDemand?.highlightMs ?? null,
    onDemandWorstFrame: report.onDemand?.framesWhileLoading?.max ?? null,
    checks,
    pass: Object.values(checks).every(Boolean),
  }
}

rmSync(dataDir, { recursive: true, force: true })
console.error(`\n== ${WARM_UP.name}`)
const warmUp = await runOne(WARM_UP)
const firstLaunch = {
  firstPaintMs: warmUp.load?.firstPaintAtMs ?? null,
  environment: warmUp.environment ?? null,
  error: warmUp.error,
}
console.error(`   ${JSON.stringify(firstLaunch)}`)

const results = []
const notRemembered = []
for (const config of CONFIGS) {
  console.error(`\n== ${config.name}`)
  const report = await runOne(config)
  const summary = verdict(report)
  // Measured as intended only when the launch started with the remembered PATH.
  summary.pathSource = report.environment?.source ?? null
  if (summary.pathSource !== "remembered") notRemembered.push(config.name)
  results.push({ name: config.name, summary, report })
  console.error(
    `   ${summary.pass ? "PASS" : "FAIL"} ${JSON.stringify(summary)}${report.error ? `\n   error: ${report.error}` : ""}`
  )
}

mkdirSync(join(root, "bench/results"), { recursive: true })
const stamp = new Date().toISOString().replaceAll(":", "-").slice(0, 19)
const out = join(root, "bench/results", `diff-${stamp}.json`)
// Which display the runs were drawn on (the app adds it to every self-test result):
// frame times depend on its refresh rate and pixel density.
const display = results.find(({ report }) => report.display !== undefined)?.report.display
writeFileSync(
  out,
  `${JSON.stringify({ targets: TARGETS, sample: results[0]?.report.sample, display, firstLaunch, results }, null, 2)}\n`
)

console.log(
  `\ntargets: first paint <= ${TARGETS.firstPaintMs} ms, p95 frame <= ${TARGETS.p95FrameMs} ms (50 fps), DOM nodes <= ${TARGETS.maxDomNodes}`
)
console.table(
  Object.fromEntries(
    results.map(({ name, summary }) => [
      name,
      {
        pass: summary.pass,
        "first paint ms": summary.firstPaintMs,
        "all loaded ms": summary.allLoadedMs,
        "worst p95 ms": summary.worstP95,
        "worst frame ms": summary.worstFrame,
        "slow frames %": summary.slowFramePct,
        "slowest jump ms": summary.slowestJumpMs,
        "colour at ms": summary.firstHighlightMs,
        "jump colour ms": summary.slowestJumpHighlightMs,
        "fewest colours": summary.fewestColors,
        "max DOM nodes": summary.maxNodes,
        "blank frames": summary.blankFrames,
        "partly blank": summary.partlyBlankFrames,
        "on-demand colour ms": summary.onDemandColourMs,
      },
    ])
  )
)
console.log(`display: ${JSON.stringify(display ?? null)}`)
console.log(
  `first launch (no remembered PATH, not judged): first paint ${firstLaunch.firstPaintMs ?? "?"} ms, PATH ${JSON.stringify(firstLaunch.environment)}`
)
if (notRemembered.length > 0)
  console.log(
    `WARNING: these runs did not start with a remembered PATH, so their git calls may have waited for the login shell: ${notRemembered.join(", ")}`
  )
console.log(`full results: ${out}`)

// The verdict, as the last line and the exit code: a product view (`target: "view"`) that
// misses a target fails the run (exit 1). The scaffolding control is a same-session
// reference, not a product: when it alone misses, the run passes and says so, since the
// product views met their targets in the same session (a busy machine shows in the control
// first). The warm-up launch is never judged.
const missed = (list) =>
  list.map(
    ({ name, summary }) =>
      `${name} (${Object.entries(summary.checks)
        .filter(([, ok]) => !ok)
        .map(([check]) => check)
        .join(", ")})`
  )
const products = results.filter(
  ({ name }) => CONFIGS.find((c) => c.name === name)?.target === "view"
)
const productMisses = products.filter(({ summary }) => !summary.pass)
const controlMisses = results.filter(
  ({ name, summary }) => !summary.pass && !products.some((product) => product.name === name)
)
if (productMisses.length > 0) {
  console.log(`diff benchmark: FAIL: ${missed(productMisses).join("; ")}`)
  process.exit(1)
}
console.log(
  `diff benchmark: PASS${controlMisses.length > 0 ? ` (the control alone missed: ${missed(controlMisses).join("; ")})` : ""}`
)
