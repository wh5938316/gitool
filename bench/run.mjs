// Runs the diff benchmark in the real app window, once per configuration, and prints
// how each did against the targets.
//
//   node bench/make-sample.mjs /tmp/gitool-bench-sample
//   pnpm tauri build --no-bundle
//   node bench/run.mjs /tmp/gitool-bench-sample [name-filter]
//
// Keep the machine otherwise idle and do not cover the window while it runs: the app
// puts its window on top, because a hidden window gets no animation frames.
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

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

function runOne(config) {
  const { name: _name, ...args } = config
  return new Promise((done) => {
    const child = spawn(app, [], {
      env: {
        ...process.env,
        GITOOL_SELFTEST: "diff-bench",
        GITOOL_SELFTEST_ARGS: JSON.stringify({ repo: resolve(repo), ...args }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => process.stderr.write(String(chunk).replace(/^/gm, "    ")))
    const timer = setTimeout(() => child.kill(), PER_RUN_TIMEOUT_MS)
    child.on("close", () => {
      clearTimeout(timer)
      const line = stdout.split("\n").find((row) => row.startsWith("GITOOL_SELFTEST_RESULT "))
      done(
        line === undefined
          ? { error: "the app exited without reporting" }
          : JSON.parse(line.slice("GITOOL_SELFTEST_RESULT ".length))
      )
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

const results = []
for (const config of CONFIGS) {
  console.error(`\n== ${config.name}`)
  const report = await runOne(config)
  const summary = verdict(report)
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
  `${JSON.stringify({ targets: TARGETS, sample: results[0]?.report.sample, display, results }, null, 2)}\n`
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
console.log(`full results: ${out}`)
