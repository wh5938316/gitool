// Builds a throwaway repository with branches checked out in every kind of place, for the
// `branches` self-test, and writes what it built to <target-dir>/manifest.json:
//
//   node bench/make-branches-sample.mjs <target-dir> [--bulk-branches N] [--long]
//
// Layout under <target-dir>:
//   origin.git            bare remote; `repo` is cloned from it, so origin/HEAD is known
//   repo                  main checkout, on main, with staged, unstaged and untracked changes
//   repo/.claude/worktrees/agent-a   a linked worktree inside the main checkout
//   worktrees/login       feat/login: staged, unstaged, untracked (in a new directory, one binary)
//   worktrees/rename      feat/rename: staged renames, one of them over the view's 1 MB limit
//   worktrees/conflict    fix/conflict: a merge stopped on a conflict
//   worktrees/detached    detached HEAD with uncommitted changes
//   worktrees/gone        stale/gone: deleted from disk, so git reports it prunable
//   doomed                a second repository, for the self-test to see go missing
//   plain                 a folder that is not a repository
//
// Commit times are fixed, so tip times and the order of branches are the same each run.
// `--bulk-branches N` adds N more branches (bulk/NNN, one commit each, checked out
// nowhere) through one `git fast-import`, for timing the overview with many branches.
// `--long` adds names longer than any layout expects, for the `shots` pictures: a branch
// checked out in a worktree with a long folder name, and a second repository with a long
// name (`long` in the manifest).
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "bulk-branches": { type: "string", default: "0" },
    long: { type: "boolean", default: false },
  },
})
if (positionals[0] === undefined) {
  console.error(
    "usage: node bench/make-branches-sample.mjs <target-dir> [--bulk-branches N] [--long]"
  )
  process.exit(2)
}
const BULK = Number(values["bulk-branches"])
const LONG = values.long
const LONG_BRANCH =
  "feature/a-branch-name-long-enough-to-run-past-every-column-of-the-task-list-and-wrap"
const LONG_WORKTREE = "worktrees/an-unusually-long-worktree-folder-name-for-checking-truncation"
const LONG_REPOSITORY = "a-repository-whose-name-is-much-longer-than-the-sidebar-is-wide"

rmSync(positionals[0], { recursive: true, force: true })
mkdirSync(positionals[0], { recursive: true })
// git reports canonical paths (/private/tmp, not /tmp); the manifest must match.
const root = realpathSync(positionals[0])
const repo = join(root, "repo")
const wt = (name) => join(root, "worktrees", name)

let clock = 1_780_000_000
function git(cwd, ...args) {
  clock += 60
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
      "-c",
      "advice.detachedHead=false",
      ...args,
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${clock} +0000`,
        GIT_COMMITTER_DATE: `${clock} +0000`,
      },
    }
  ).toString()
}
/** For commands expected to fail (a conflicting merge). */
function gitMayFail(cwd, ...args) {
  try {
    git(cwd, ...args)
  } catch {
    // expected
  }
}
function write(dir, path, contents) {
  const full = join(dir, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, contents)
}
function commit(dir, message) {
  git(dir, "add", "--all")
  git(dir, "commit", "--quiet", "--message", message)
}
const lines = (count, label) =>
  Array.from({ length: count }, (_, n) => `export const ${label}${n} = ${n}`)
    .join("\n")
    .concat("\n")
const bigJson = (revised) =>
  Array.from({ length: 30_000 }, (_, n) =>
    revised && n % 3 === 0
      ? `  "key_${n}": "revised value number ${n} with padding text",`
      : `  "key_${n}": "original value number ${n} with padding",`
  )
    .join("\n")
    .concat("\n")

// C0: the starting point, pushed to origin and cloned.
const seed = join(root, "seed")
mkdirSync(seed)
git(seed, "init", "--quiet")
write(seed, "README.md", "# Sample\n\nfirst line\n")
write(seed, "src/app.ts", lines(20, "app"))
write(seed, "src/util.ts", lines(30, "util"))
write(seed, "docs/guide.md", "# Guide\n\nStep one.\n")
write(seed, "rename-me.txt", "keep these words\nas they are\n")
write(seed, "data/big.json", bigJson(false))
write(seed, ".gitignore", "*.log\n")
commit(seed, "Start the sample")
git(root, "init", "--quiet", "--bare", "origin.git")
git(seed, "remote", "add", "origin", join(root, "origin.git"))
git(seed, "push", "--quiet", "origin", "main")
git(root, "clone", "--quiet", join(root, "origin.git"), "repo")
rmSync(seed, { recursive: true, force: true })
const c0 = git(repo, "rev-parse", "HEAD").trim()

// Branches from C0.
for (const [branch, path, contents, message] of [
  ["chore/merged", "docs/merged.md", "merged work\n", "Merged work"],
  ["fix/conflict", "README.md", "# Sample\n\nconflicting first line\n", "Change the first line"],
  ["idea/someday", "IDEA.md", "maybe later\n", "An idea for later"],
]) {
  git(repo, "switch", "--quiet", "-c", branch, c0)
  write(repo, path, contents)
  commit(repo, message)
}
git(repo, "switch", "--quiet", "-c", "feat/login", c0)
write(repo, "src/auth.ts", lines(8, "auth"))
commit(repo, "Add auth")
write(repo, "src/app.ts", lines(20, "app").replace("app3 = 3", "app3 = login()"))
commit(repo, "Call login from the app")

// main moves on: C1 changes README (conflicts with fix/conflict), C2 merges chore/merged.
git(repo, "switch", "--quiet", "main")
write(repo, "README.md", "# Sample\n\nmain's first line\n")
commit(repo, "Reword the README")
git(repo, "merge", "--quiet", "--no-ff", "--message", "Merge chore/merged", "chore/merged")
git(repo, "push", "--quiet", "origin", "main")

// Branches from C2.
git(repo, "switch", "--quiet", "-c", "feat/rename", "main")
write(repo, "docs/guide.md", "# Guide\n\nStep one.\nStep two.\n")
commit(repo, "Add step two")
const unicode = "fix/ünïcode-名前"
git(repo, "switch", "--quiet", "-c", unicode, "main")
write(repo, "u1.txt", "u1\n")
commit(repo, "U1")
write(repo, "u2.txt", "u2\n")
commit(repo, "U2")
git(repo, "push", "--quiet", "--set-upstream", "origin", unicode)
git(repo, "reset", "--quiet", "--hard", "HEAD~1")
write(repo, "u3.txt", "u3\n")
commit(repo, "U3: diverge from the upstream")
git(repo, "switch", "--quiet", "-c", "agent/a", "main")
write(repo, "agent.txt", "agent work\n")
commit(repo, "Agent work")
git(repo, "switch", "--quiet", "main")
git(repo, "branch", "stale/gone", "main")
if (LONG) {
  git(repo, "switch", "--quiet", "-c", LONG_BRANCH, "main")
  write(repo, "long.txt", "a long name\n")
  commit(repo, "Work under a long name")
  git(repo, "switch", "--quiet", "main")
}

if (BULK > 0) {
  // One fast-import for every bulk branch: one commit each on top of C0.
  let stream = ""
  for (let n = 0; n < BULK; n += 1) {
    const name = `bulk/${String(n).padStart(4, "0")}`
    const message = `Bulk commit ${n}`
    const content = `bulk ${n}\n`
    stream +=
      `commit refs/heads/${name}\ncommitter bench <bench@example.invalid> ${1_770_000_000 + n} +0000\n` +
      `data ${Buffer.byteLength(message)}\n${message}\nfrom ${c0}\n` +
      `M 100644 inline bulk/${n}.txt\ndata ${Buffer.byteLength(content)}\n${content}\n`
  }
  execFileSync("git", ["-C", repo, "fast-import", "--quiet"], { input: stream })
}

// Worktrees.
mkdirSync(join(root, "worktrees"))
git(repo, "worktree", "add", "--quiet", wt("login"), "feat/login")
git(repo, "worktree", "add", "--quiet", wt("rename"), "feat/rename")
git(repo, "worktree", "add", "--quiet", wt("conflict"), "fix/conflict")
git(repo, "worktree", "add", "--quiet", "--detach", wt("detached"), "main~1")
git(repo, "worktree", "add", "--quiet", wt("gone"), "stale/gone")
const agent = join(repo, ".claude/worktrees/agent-a")
git(repo, "worktree", "add", "--quiet", agent, "agent/a")
if (LONG) git(repo, "worktree", "add", "--quiet", join(root, LONG_WORKTREE), LONG_BRANCH)
rmSync(wt("gone"), { recursive: true, force: true })

// Uncommitted changes, location by location.
// Main checkout: staged edit and rename; unstaged edit; two untracked files. The
// agent's worktree inside it is not an untracked file.
write(repo, "README.md", "# Sample\n\nmain's first line\n\nstaged paragraph\n")
git(repo, "add", "README.md")
git(repo, "mv", "rename-me.txt", "renamed.txt")
write(repo, "src/app.ts", lines(20, "app").replace("app5 = 5", "app5 = 500"))
write(repo, "notes/todo 1.md", "- [ ] write the tests\n")
write(repo, "新文件.txt", "内容\n")
write(repo, "debug.log", "ignored\n")

// feat/login: a staged new file, an unstaged edit, untracked files in a new directory.
write(wt("login"), "src/login.ts", lines(5, "login"))
git(wt("login"), "add", "src/login.ts")
write(wt("login"), "src/app.ts", lines(20, "app").replace("app3 = 3", "app3 = login(true)"))
write(wt("login"), "src/login/form.tsx", "export const Form = () => null\n")
write(wt("login"), "src/login/style.css", ".form { color: red }\n")
write(wt("login"), "assets/logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255]))

// feat/rename: three staged changes, two of them renames. data/large.json is renamed and
// edited so that its patch is over the view's 1 MB limit.
git(wt("rename"), "mv", "data/big.json", "data/large.json")
write(wt("rename"), "data/large.json", bigJson(true))
mkdirSync(join(wt("rename"), "src/utils"), { recursive: true })
git(wt("rename"), "mv", "src/util.ts", "src/utils/index.ts")
write(wt("rename"), "docs/guide.md", "# Guide\n\nStep one.\nStep two.\nStep three.\n")
git(wt("rename"), "add", "--all")

// fix/conflict: merging main stops on README.md; docs/merged.md comes in staged.
gitMayFail(wt("conflict"), "merge", "--no-edit", "main")

// Detached at main~1: an unstaged edit and an untracked file.
write(wt("detached"), "docs/guide.md", "# Guide\n\nEdited while detached.\n")
write(wt("detached"), "scratch.txt", "scratch\n")

// The agent's worktree: one untracked file.
write(agent, "agent-notes.md", "notes\n")

// Another repository, which the self-test registers and then sees go missing.
const doomed = join(root, "doomed")
mkdirSync(doomed)
git(doomed, "init", "--quiet")
write(doomed, "x.txt", "x\n")
commit(doomed, "doomed")
mkdirSync(join(root, "plain"))
mkdirSync(join(repo, "src/deep/er"), { recursive: true })
// A second repository with a long name: two branches, one with changes.
const longRepository = join(root, LONG_REPOSITORY)
if (LONG) {
  mkdirSync(longRepository)
  git(longRepository, "init", "--quiet")
  write(longRepository, "README.md", "# Long\n")
  commit(longRepository, "Start")
  git(longRepository, "switch", "--quiet", "-c", LONG_BRANCH)
  write(longRepository, "work.txt", "work\n")
  commit(longRepository, "Work")
  git(longRepository, "switch", "--quiet", "main")
  write(longRepository, "README.md", "# Long\n\nedited\n")
}

const counts = (staged, unstaged, untracked, conflicted) => ({
  staged,
  unstaged,
  untracked,
  conflicted,
})
const base = { ahead: 0, behind: 0 }
const branches = {
  main: { location: repo, againstBase: base, upstream: { ahead: 0, behind: 0 } },
  "chore/merged": { location: null, againstBase: { ahead: 0, behind: 2 }, merged: true },
  "feat/login": { location: wt("login"), againstBase: { ahead: 2, behind: 3 } },
  "fix/conflict": { location: wt("conflict"), againstBase: { ahead: 1, behind: 3 } },
  "idea/someday": { location: null, againstBase: { ahead: 1, behind: 3 } },
  "feat/rename": { location: wt("rename"), againstBase: { ahead: 1, behind: 0 } },
  [unicode]: {
    location: null,
    againstBase: { ahead: 2, behind: 0 },
    upstream: { ahead: 1, behind: 1 },
  },
  "agent/a": { location: agent, againstBase: { ahead: 1, behind: 0 } },
  // Created at main's tip and never committed to: not merged (the rule since 2026-12-06).
  "stale/gone": { location: wt("gone"), againstBase: { ahead: 0, behind: 0 }, merged: false },
}
if (LONG)
  branches[LONG_BRANCH] = {
    location: join(root, LONG_WORKTREE),
    againstBase: { ahead: 1, behind: 0 },
  }
for (let n = 0; n < BULK; n += 1)
  branches[`bulk/${String(n).padStart(4, "0")}`] = {
    location: null,
    againstBase: { ahead: 1, behind: 3 },
  }

const manifest = {
  root,
  repo,
  base: "origin/main",
  // Paths that must all register as `repo`.
  aliases: [join(repo, "src/deep/er"), wt("login"), agent],
  notARepository: join(root, "plain"),
  doomed,
  branches,
  // Every location, with the counts the branch list must show (null: no working tree).
  locations: [
    { path: repo, branch: "main", counts: counts(2, 1, 2, 0) },
    { path: wt("login"), branch: "feat/login", counts: counts(1, 1, 3, 0) },
    { path: wt("rename"), branch: "feat/rename", counts: counts(3, 0, 0, 0) },
    { path: wt("conflict"), branch: "fix/conflict", counts: counts(1, 0, 0, 1) },
    { path: wt("detached"), branch: null, detached: true, counts: counts(0, 1, 1, 0) },
    { path: wt("gone"), branch: "stale/gone", prunable: true, counts: null },
    { path: agent, branch: "agent/a", counts: counts(0, 0, 1, 0) },
    ...(LONG
      ? [{ path: join(root, LONG_WORKTREE), branch: LONG_BRANCH, counts: counts(0, 0, 0, 0) }]
      : []),
  ],
  // `--long` only: the long names (the branch is also in `branches` and `locations`).
  ...(LONG
    ? {
        long: {
          branch: LONG_BRANCH,
          worktree: join(root, LONG_WORKTREE),
          repository: longRepository,
        },
      }
    : {}),
  // What each kind of diff must list: "<status> <path>" (renames: "<from> -> <to>"). A
  // checkout's Uncommitted diff is HEAD against its files, staged or not, untracked ones
  // included, and finds no renames (a moved file is a deletion and an addition).
  diffs: {
    uncommitted: {
      location: wt("login"),
      files: [
        "modified src/app.ts",
        "added src/login.ts",
        "added assets/logo.png",
        "added src/login/form.tsx",
        "added src/login/style.css",
      ],
      binary: ["assets/logo.png"],
    },
    uncommittedMain: {
      location: repo,
      files: [
        "modified README.md",
        "deleted rename-me.txt",
        "added renamed.txt",
        "modified src/app.ts",
        "added notes/todo 1.md",
        "added 新文件.txt",
      ],
    },
    uncommittedOverLimit: {
      location: wt("rename"),
      files: [
        "deleted data/big.json",
        "added data/large.json",
        "modified docs/guide.md",
        "deleted src/util.ts",
        "added src/utils/index.ts",
      ],
      tooLarge: "data/large.json",
    },
    branch: { branch: "feat/login", files: ["added src/auth.ts", "modified src/app.ts"] },
  },
}
writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(
  JSON.stringify({ root, branches: Object.keys(branches).length, manifest: "manifest.json" })
)
