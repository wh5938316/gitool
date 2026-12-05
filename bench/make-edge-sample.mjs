// Builds a small throwaway git repository whose unstaged changes hold one file of each
// kind the diff view has to show differently, for the `diff-view` self-test:
//
//   node bench/make-edge-sample.mjs <target-dir>           # the edge cases
//   node bench/make-edge-sample.mjs <target-dir> --empty   # a checkout with no changes
//   node bench/make-edge-sample.mjs <target-dir> --change  # change an existing edge sample
//
// `--change` only writes files (no git command): one more line changed in modified.ts
// and 文件.ts put back as committed, so a reload has something to find.
//
// Added files and the rename's new path are marked with `git add -N` (intent to add):
// that is how a new file shows up in the unstaged diff at all.
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    empty: { type: "boolean", default: false },
    change: { type: "boolean", default: false },
  },
})
const target = positionals[0]
if (target === undefined) {
  console.error("usage: node bench/make-edge-sample.mjs <target-dir> [--empty]")
  process.exit(2)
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
    { stdio: ["ignore", "pipe", "inherit"] }
  ).toString()
}

const write = (path, contents) => writeFileSync(join(target, path), contents)
const lines = (count, label) =>
  Array.from({ length: count }, (_, n) => `export const ${label}${n} = ${n} // ${label} line ${n}`)
    .join("\n")
    .concat("\n")

if (values.change) {
  write(
    "modified.ts",
    lines(40, "value").replace("value7 = 7", "value7 = 70").replace("value9 = 9", "value9 = 90")
  )
  write("文件.ts", lines(3, "named"))
  process.exit(0)
}

rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
git("init", "--quiet", "--initial-branch=main")

write("modified.ts", lines(40, "value"))
write("deleted.ts", lines(5, "gone"))
write("rename-me.ts", lines(5, "moved"))
write("run.sh", "#!/bin/sh\necho hello\n")
write("image.bin", Buffer.from([0, 1, 2, 3, 0, 255]))
write("文件.ts", lines(3, "named"))
git("add", "--all")
git("commit", "--quiet", "--message", "base")

if (!values.empty) {
  write("modified.ts", lines(40, "value").replace("value7 = 7", "value7 = 70"))
  rmSync(join(target, "deleted.ts"))
  rmSync(join(target, "rename-me.ts"))
  write("renamed.ts", lines(5, "moved"))
  chmodSync(join(target, "run.sh"), 0o755)
  write("image.bin", Buffer.from([0, 1, 2, 3, 0, 254, 253]))
  write("文件.ts", lines(3, "named").replace("named1 = 1", "named1 = 10"))
  write("added.ts", lines(3, "fresh"))
  write("empty.ts", "")
  // Over the view's default size limit of 1 MB, so it arrives as a header.
  write("large.ts", lines(24_000, "large"))
  git("add", "--intent-to-add", "renamed.ts", "added.ts", "empty.ts", "large.ts")
}

console.log(git("--no-optional-locks", "-c", "core.quotePath=false", "diff", "--name-status"))
