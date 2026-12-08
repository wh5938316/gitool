// Builds a throwaway repository for ticking lines, runs and files and committing (the
// `staging` self-test and the shots) and writes what it built to <target-dir>/manifest.json:
//
//   node bench/make-staging-sample.mjs <target-dir>
//
// <target-dir> must be under the system's temporary folder (gitool_core::guard: gitool refuses
// to change a repository anywhere else in a self-test).
//
// Layout under <target-dir>:
//   app        main checkout, on main, with every kind of uncommitted change (below)
//   blocked    linked worktree on fix/merge, stopped in a merge with a conflict
//   detached   linked worktree, HEAD detached at main, one untracked file
//
// app's uncommitted changes, against HEAD:
//   lines.txt           40 lines; three runs of changed lines: lines 5 and 6 changed in place
//                       (two pairs), line 15 replaced by three lines, line 30 removed
//   partly.txt          two changed lines, the first staged (a file partly staged by lines)
//   both.sh             a line changed and made executable (lines and the permission apart)
//   mode.sh             only made executable (whole file only)
//   logo.png            a binary file changed (whole file only)
//   unreproducible.txt  staged, then changed again in a way that takes the staged line back
//   big-run.txt         100 changed lines in runs of one, every other one staged: more runs of
//                       staged lines than the list carries (read apart)
//   twin.txt            its deletion staged while the file is still there (two records)
//   added.txt           a new file, staged
//   new.txt             a new file, not tracked
//   hidden.txt          staged, then changed back in the folder (a staged change not shown)
//   trail.txt           160 lines, eight of them changed, one run each: the diff runs on below
//                       the files before it
//
// Every content is written down in the manifest, so that the runner can work out on its own
// what the index must hold after each tick. The repository has its own identity, no automatic
// maintenance or gc (a commit must not pack objects while the runner compares), and fixed times.
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/make-staging-sample.mjs <target-dir>")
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
let clock = Math.floor(Date.now() / 1000) - 10 * 86_400
const tick = () => {
  clock += 3600
  return `${clock} +0000`
}

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    env: { ...ENV, GIT_AUTHOR_DATE: tick(), GIT_COMMITTER_DATE: tick() },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

function gitMayFail(cwd, ...args) {
  try {
    return git(cwd, ...args)
  } catch {
    return undefined
  }
}

function write(folder, path, contents, mode) {
  const file = join(folder, path)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, contents)
  if (mode !== undefined) chmodSync(file, mode)
}

const numbered = (count, word) =>
  Array.from({ length: count }, (_, at) => `${word} ${at + 1}\n`).join("")

// HEAD's versions.
const head = {
  "lines.txt": numbered(40, "line"),
  "partly.txt": "alpha\nbravo\ncharlie\ndelta\n",
  "both.sh": "echo one\necho two\n",
  "mode.sh": "echo mode\n",
  "unreproducible.txt": "one\ntwo\n",
  "big-run.txt": numbered(200, "row"),
  "twin.txt": "a twin\n",
  "hidden.txt": "keep\n",
  "conflict.txt": "base\n",
  "trail.txt": numbered(160, "trail"),
}
const LOGO_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255])
const LOGO_WORK = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 8, 7, 0, 255, 0])

/** lines.txt in the folder: lines 5 and 6 changed, 15 replaced by three, 30 removed. */
function linesWorktree() {
  const out = []
  for (let line = 1; line <= 40; line += 1) {
    if (line === 5 || line === 6) out.push(`changed ${line}\n`)
    else if (line === 15) out.push("new 15a\n", "new 15b\n", "new 15c\n")
    else if (line !== 30) out.push(`line ${line}\n`)
  }
  return out.join("")
}

/** trail.txt in the folder: lines 10, 30 … 150 changed, eight runs in eight hunks. */
const trailWorktree = () =>
  Array.from({ length: 160 }, (_, at) => {
    const line = at + 1
    return line % 20 === 10 ? `TRAIL ${line}\n` : `trail ${line}\n`
  }).join("")

/** big-run.txt with every even row changed; `staged` only every fourth. */
function bigRun(every) {
  return Array.from({ length: 200 }, (_, at) => {
    const row = at + 1
    return row % every === 0 ? `ROW ${row}\n` : `row ${row}\n`
  }).join("")
}

const worktree = {
  "lines.txt": linesWorktree(),
  "partly.txt": "alpha\nBRAVO\ncharlie\nDELTA\n",
  "both.sh": "echo one\necho 2\n",
  "mode.sh": head["mode.sh"],
  "unreproducible.txt": "one\n2\n",
  "big-run.txt": bigRun(2),
  "twin.txt": head["twin.txt"],
  "added.txt": "added and staged\n",
  "new.txt": "brand new\n",
  "hidden.txt": head["hidden.txt"],
  "trail.txt": trailWorktree(),
}
// What the index holds where it is not HEAD's version.
const staged = {
  "partly.txt": "alpha\nBRAVO\ncharlie\ndelta\n",
  "unreproducible.txt": "one\nTWO\n",
  "big-run.txt": bigRun(4),
  "added.txt": worktree["added.txt"],
  "hidden.txt": "staged, then undone in the folder\n",
}

const app = join(root, "app")
mkdirSync(app)
git(app, "init", "--quiet", "--initial-branch=main")
for (const [key, value] of [
  ["user.name", "Ada Lovelace"],
  ["user.email", "ada@example.invalid"],
  ["maintenance.auto", "false"],
  ["gc.auto", "0"],
  ["core.fileMode", "true"],
])
  git(app, "config", key, value)
for (const [path, contents] of Object.entries(head))
  write(app, path, contents, path.endsWith(".sh") ? 0o644 : undefined)
write(app, "logo.png", LOGO_HEAD)
git(app, "add", "--all")
git(app, "commit", "--quiet", "--message", "Start the sample")
const base = git(app, "rev-parse", "HEAD")

// A branch that conflicts with main, stopped in a merge in its own worktree.
git(app, "branch", "fix/merge", base)
write(app, "conflict.txt", "main's line\n")
git(app, "commit", "--quiet", "--all", "--message", "Change the line on main")
const blocked = join(root, "blocked")
git(app, "worktree", "add", "--quiet", blocked, "fix/merge")
write(blocked, "conflict.txt", "fix's line\n")
git(blocked, "commit", "--quiet", "--all", "--message", "Change the line on fix/merge")
gitMayFail(blocked, "merge", "--no-edit", "main")

// A worktree with HEAD detached at main, one untracked file in it.
const detached = join(root, "detached")
git(app, "worktree", "add", "--quiet", "--detach", detached, "main")
write(detached, "detached.txt", "made while detached\n")

// The main checkout's uncommitted changes: first what is staged, then the folder's versions.
for (const [path, contents] of Object.entries(staged)) write(app, path, contents)
git(app, "add", "--", ...Object.keys(staged))
git(app, "rm", "--cached", "--quiet", "--", "twin.txt")
for (const [path, contents] of Object.entries(worktree))
  write(app, path, contents, path === "both.sh" || path === "mode.sh" ? 0o755 : undefined)
write(app, "logo.png", LOGO_WORK)

const manifest = {
  root,
  app,
  blocked,
  detached,
  head: git(app, "rev-parse", "HEAD"),
  headContents: head,
  worktreeContents: worktree,
  stagedContents: staged,
  /** The three runs of lines.txt, as the diff shows them (old and new line numbers). */
  lineRuns: [
    { old: [5, 6], new: [5, 6] },
    { old: [15], new: [15, 16, 17] },
    { old: [30], new: [] },
  ],
  blockedConflicts: ["conflict.txt"],
}
writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(JSON.stringify({ root, manifest: "manifest.json" }))
