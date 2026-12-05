// Builds two throwaway repositories for the `watch` self-test and writes what it built to
// <target-dir>/manifest.json:
//
//   node bench/make-watch-sample.mjs <target-dir>
//
// Layout under <target-dir>:
//   repo              main checkout on main. Ignores node_modules/, target/ and *.log.
//                     Uncommitted: long.txt edited every 20 lines (a diff tall enough to
//                     scroll), a new big.txt over the diff view's 1 MB size limit (added
//                     with --intent-to-add, so it arrives as a header) and an untracked
//                     notes/todo.md.
//   worktrees/feat    feat/a, one commit ahead of main, clean
//   other             a second repository, for archiving
//   big               bench/make-sample.mjs's large diff
//
// bench/watch-selftest.mjs changes these from outside the app while it runs, so a sample is
// used for one run: regenerate it before the next.
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/make-watch-sample.mjs <target-dir>")
  process.exit(2)
}
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
const root = realpathSync(target)
const repo = join(root, "repo")
const feat = join(root, "worktrees", "feat")
const other = join(root, "other")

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
    { stdio: ["ignore", "pipe", "pipe"] }
  ).toString()
}

function write(base, path, contents) {
  mkdirSync(dirname(join(base, path)), { recursive: true })
  writeFileSync(join(base, path), contents)
}

const lines = (count, edit) =>
  Array.from({ length: count }, (_, n) =>
    edit !== undefined && n % 20 === 0 ? `line ${n}: ${edit}` : `line ${n}: the original text`
  )
    .join("\n")
    .concat("\n")

mkdirSync(repo, { recursive: true })
git(repo, "init", "--quiet")
write(repo, ".gitignore", "node_modules/\ntarget/\n*.log\n")
for (const name of ["a", "b", "c", "d", "e"])
  write(repo, `src/${name}.ts`, `export const ${name} = "${name}"\n`)
write(repo, "long.txt", lines(4000))
write(repo, "z-last.txt", "the last file in the diff\n")
git(repo, "add", "--all")
git(repo, "commit", "--quiet", "--message", "base")
git(repo, "worktree", "add", "--quiet", "-b", "feat/a", feat)
write(feat, "feature.txt", "feature work\n")
git(feat, "add", "--all")
git(feat, "commit", "--quiet", "--message", "feature")
write(repo, "long.txt", lines(4000, "edited"))
write(repo, "z-last.txt", "the last file in the diff, edited\n")
write(repo, "notes/todo.md", "- untracked notes\n")
// About 1.3 MB: over the view's default size limit of 1 MB.
write(
  repo,
  "big.txt",
  Array.from({ length: 24_000 }, (_, n) => `big line ${n}: a file too large to load unasked`)
    .join("\n")
    .concat("\n")
)
git(repo, "add", "--intent-to-add", "big.txt")

mkdirSync(other, { recursive: true })
git(other, "init", "--quiet")
write(other, "readme.txt", "other\n")
git(other, "add", "--all")
git(other, "commit", "--quiet", "--message", "other")

const big = join(root, "big")
execFileSync(process.execPath, [join(import.meta.dirname, "make-sample.mjs"), big], {
  stdio: ["ignore", "ignore", "inherit"],
})

const manifest = {
  root,
  repo,
  feat,
  featBranch: "feat/a",
  other,
  extra: join(root, "worktrees", "extra"),
  extraBranch: "feat/extra",
  big,
}
writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(JSON.stringify(manifest, null, 2))
