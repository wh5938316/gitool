// Builds a throwaway git repository whose uncommitted changes are a worst-case diff:
// many changed files plus one file with a very large number of changed lines.
//
//   node bench/make-sample.mjs <target-dir> [--files 500] [--huge-lines 50000]
//
// The output is deterministic (fixed seed), so benchmark runs are comparable.
import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    files: { type: "string", default: "500" },
    "huge-lines": { type: "string", default: "50000" },
  },
})
const target = positionals[0]
if (target === undefined) {
  console.error("usage: node bench/make-sample.mjs <target-dir> [--files N] [--huge-lines N]")
  process.exit(2)
}
const FILE_COUNT = Number(values.files)
const HUGE_CHANGED_LINES = Number(values["huge-lines"])

// mulberry32: small deterministic PRNG.
let seed = 0x9e3779b9
function random() {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const between = (low, high) => low + Math.floor(random() * (high - low + 1))
const pick = (list) => list[Math.floor(random() * list.length)]

const NOUNS = [
  "branch",
  "worktree",
  "session",
  "commit",
  "remote",
  "task",
  "patch",
  "hunk",
  "index",
  "ref",
]
const VERBS = [
  "load",
  "resolve",
  "merge",
  "fetch",
  "parse",
  "render",
  "watch",
  "bind",
  "scan",
  "sync",
]

/** One plausible TypeScript source line, so syntax highlighting does real work. */
function sourceLine(n) {
  const noun = pick(NOUNS)
  const verb = pick(VERBS)
  switch (between(0, 6)) {
    case 0:
      return `export function ${verb}${noun[0].toUpperCase()}${noun.slice(1)}${n}(input: string, limit = ${between(1, 99)}): number {`
    case 1:
      return `  const ${noun}${n} = await ${verb}(input.slice(0, limit), { retries: ${between(0, 5)}, label: "${noun}-${n}" })`
    case 2:
      return `  if (${noun}${n} === undefined || limit > ${between(10, 500)}) return -1 // ${verb} guard`
    case 3:
      return `  return ${noun}${n}.length * ${between(2, 9)} + limit`
    case 4:
      return `}`
    case 5:
      return `/** ${verb[0].toUpperCase()}${verb.slice(1)}s the ${noun} for item ${n} and reports how many ${pick(NOUNS)}s changed. */`
    default:
      return `type ${noun[0].toUpperCase()}${noun.slice(1)}${n} = { id: string; ${verb}At: number; tags: Array<"${pick(NOUNS)}" | "${pick(NOUNS)}"> }`
  }
}

function makeLines(count, offset = 0) {
  const lines = []
  for (let i = 0; i < count; i += 1) lines.push(sourceLine(offset + i))
  return lines
}

function write(path, lines) {
  const full = join(target, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, `${lines.join("\n")}\n`)
}

function git(...args) {
  return execFileSync(
    "git",
    [
      "-C",
      target,
      "-c",
      "user.name=bench",
      "-c",
      "user.email=bench@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 30 }
  ).toString()
}

rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
git("init", "--quiet", "--initial-branch=main")

// 1. The committed state.
const files = []
for (let i = 0; i < FILE_COUNT - 1; i += 1) {
  const path = `src/module${String(i % 25).padStart(2, "0")}/file${String(i).padStart(3, "0")}.ts`
  const lines = makeLines(between(150, 500), i * 1000)
  files.push({ path, lines })
  write(path, lines)
}
const HUGE_PATH = "src/generated/huge.ts"
// Long enough that the scattered 5-line replacements below all fit.
const hugeTotal = Math.ceil(HUGE_CHANGED_LINES * 1.5) + 10_000
const hugeLines = makeLines(hugeTotal, 9_000_000)
write(HUGE_PATH, hugeLines)
write("assets/logo.bin", ["\u0000\u0001binary-v1\u0000"])
git("add", "--all")
git("commit", "--quiet", "--message", "base")

// 2. Uncommitted edits: a few small hunks in every ordinary file.
for (const [index, file] of files.entries()) {
  const lines = [...file.lines]
  const hunks = between(2, 7)
  for (let h = 0; h < hunks; h += 1) {
    const at = between(0, Math.max(0, lines.length - 20))
    const removed = between(0, 8)
    const added = makeLines(between(1, 12), 5_000_000 + index * 100 + h)
    lines.splice(at, removed, ...added)
  }
  write(file.path, lines)
}

// 3. The huge file: half of the changed lines are removals, half additions.
//    One block of 20% of them is contiguous (a single enormous hunk); the rest
//    is spread out as replacements of 5 lines every so often.
{
  const half = Math.floor(HUGE_CHANGED_LINES / 2)
  const block = Math.floor(half * 0.2)
  const next = [...hugeLines]
  // Replacement lines carry a unique marker so git cannot pair them with a removed
  // line that happens to read the same (a lone "}"), which would shrink the diff.
  const fresh = (count, offset) =>
    makeLines(count, offset).map((line, i) => `${line} // rev ${offset + i}`)
  next.splice(1000, block, ...fresh(block, 7_000_000))
  let remaining = half - block
  const stride = Math.max(12, Math.floor((next.length - block - 2000) / Math.ceil(remaining / 5)))
  for (let at = block + 1500; remaining > 0 && at < next.length - 5; at += stride) {
    const size = Math.min(5, remaining)
    next.splice(at, size, ...fresh(size, 8_000_000 + at))
    remaining -= size
  }
  write(HUGE_PATH, next)
}
write("assets/logo.bin", ["\u0000\u0001binary-v2 changed\u0000"])

const numstat = git("--no-optional-locks", "diff", "--numstat")
let added = 0
let removed = 0
let hugeChanged = 0
const rows = numstat.trim().split("\n")
for (const row of rows) {
  const [a, r, path] = row.split("\t")
  if (a === "-") continue
  added += Number(a)
  removed += Number(r)
  if (path === HUGE_PATH) hugeChanged = Number(a) + Number(r)
}
const patchBytes = Buffer.byteLength(git("--no-optional-locks", "diff", "--no-color"))
console.log(JSON.stringify({ target, files: rows.length, added, removed, hugeChanged, patchBytes }))
if (hugeChanged < HUGE_CHANGED_LINES || rows.length < FILE_COUNT) {
  console.error(
    `sample is smaller than requested: ${rows.length} files, ${hugeChanged} changed lines in ${HUGE_PATH}`
  )
  process.exit(1)
}
