// Builds the sample of the `ticks` measurement (bench/tick-selftest.mjs): one repository with
// many uncommitted files, as a busy checkout has them, under the system's temporary folder:
//
//   node bench/make-tick-sample.mjs <target-dir> [count]
//
// `count` files (300 by default): two thirds tracked and changed (20 to 320 lines each, every
// 25th line changed in place, one run each), a third new and untracked (the same lengths),
// and three of about 900 KB (two tracked and changed throughout, one new): under the diff's
// 1 MB limit, so loaded with the rest. Writes <target-dir>/manifest.json with the files the
// measurement ticks. The repository has its own identity and no automatic maintenance.
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const target = process.argv[2]
const count = Number(process.argv[3] ?? 300)
if (target === undefined || !Number.isInteger(count) || count < 30) {
  console.error("usage: node bench/make-tick-sample.mjs <target-dir> [count, at least 30]")
  process.exit(2)
}
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
const root = realpathSync(target)
const temporary = [realpathSync(tmpdir()), realpathSync("/tmp")]
if (!temporary.some((folder) => root.startsWith(`${folder}/`))) {
  console.error(`${root} is not under the temporary folder; gitool would refuse to change it`)
  rmSync(root, { recursive: true, force: true })
  process.exit(2)
}

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
}
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })

function write(folder, path, contents) {
  const file = join(folder, path)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, contents)
}

/** File `n` in a version: 20 to 320 lines, every 25th line (from the 8th) naming the version. */
function lines(n, version) {
  const out = []
  for (let line = 0; line < 20 + ((n * 37) % 300); line += 1)
    out.push(
      line % 25 === 7 ? `let item_${n}_${line} = "${version}";\n` : `// file ${n}, line ${line}\n`
    )
  return out.join("")
}

/** About 900 KB of text: 15,000 lines naming the version. */
const big = (version) =>
  Array.from(
    { length: 15_000 },
    (_, line) =>
      `// big file, line ${String(line).padStart(6, "0")}, ${version} ....................\n`
  ).join("")

const app = join(root, "app")
mkdirSync(app)
git(app, "init", "--quiet", "--initial-branch=main")
for (const [key, value] of [
  ["user.name", "Ada Lovelace"],
  ["user.email", "ada@example.invalid"],
  ["maintenance.auto", "false"],
  ["gc.auto", "0"],
])
  git(app, "config", key, value)

const tracked = Math.floor((count * 2) / 3)
const name = (folder, n) =>
  `${folder}/${folder === "src" ? "m" : "n"}_${String(n).padStart(4, "0")}.rs`
for (let n = 0; n < tracked; n += 1) write(app, name("src", n), lines(n, "old"))
write(app, "big/one.txt", big("old"))
write(app, "big/two.txt", big("old"))
git(app, "add", "--all")
git(app, "commit", "--quiet", "--message", "Start the sample")
for (let n = 0; n < tracked; n += 1) write(app, name("src", n), lines(n, "new"))
write(app, "big/one.txt", big("new"))
write(app, "big/two.txt", big("new"))
for (let n = tracked; n < count; n += 1) write(app, name("new", n), lines(n, "fresh"))
write(app, "new/big.txt", big("fresh"))

// What is ticked: a new file in the middle of the new ones, and a tracked file in the middle,
// its first changed line's run (old and new line 8) and its second changed line alone (new 33).
const manifest = {
  app,
  files: count + 3,
  newFile: name("new", tracked + Math.floor((count - tracked) / 2)),
  trackedFile: name("src", Math.floor(tracked / 2)),
  runLine: 8,
  oneLine: 33,
}
writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(JSON.stringify(manifest))
