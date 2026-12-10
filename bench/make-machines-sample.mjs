// The sample of the `machines` self-test and of the shots' `machines` phase: one repository,
// registered on this Mac and on the synthetic machine `alpha` alike (so that each has it as its
// repository 1), and one Claude Code session in it under the synthetic home folder the
// machines' helpers run with. Everything is made up.
//
//   node bench/make-machines-sample.mjs <target-dir> <home>
//
// prints the manifest; bench/machines-selftest.mjs and bench/shots.mjs call `makeMachinesSample`.
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

/** When everything in the sample happened: fixed, so that its pictures do not vary. */
const AT = "2026-11-20T10:00:00.000Z"

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_DATE: AT, GIT_COMMITTER_DATE: AT },
  }).toString()
}

/** Claude Code's project folder name for a working directory. */
const folderFor = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, "-")

/** The session's id: a made-up UUID. */
export const SESSION_ID = "0000aaaa-0000-4000-8000-000000000001"
export const SESSION_TITLE = "Remote review"

/**
 * Makes the sample in `target` (a new folder under the temporary folder) and its session in
 * `home`; gives the manifest.
 */
export function makeMachinesSample(target, home) {
  mkdirSync(target, { recursive: true })
  // git reports canonical paths (/private/var, not /var); agents record real paths too.
  const root = realpathSync(target)
  const repo = join(root, "shared")
  mkdirSync(repo)
  git(repo, "init", "--quiet", "--initial-branch=main")
  // Its own identity, and nothing git does by itself while the app reads it.
  for (const [name, value] of [
    ["user.name", "bench"],
    ["user.email", "bench@example.invalid"],
    ["commit.gpgsign", "false"],
    ["maintenance.auto", "false"],
    ["gc.auto", "0"],
  ])
    git(repo, "config", name, value)
  writeFileSync(join(repo, "README.md"), "synthetic\n")
  git(repo, "add", "README.md")
  git(repo, "commit", "--quiet", "-m", "first")
  git(repo, "switch", "--quiet", "-c", "feat/remote")
  writeFileSync(join(repo, "remote.txt"), "made on a branch\n")
  git(repo, "add", "remote.txt")
  git(repo, "commit", "--quiet", "-m", "feat(remote): a file of the branch")
  // Uncommitted: one file changed, one not tracked.
  writeFileSync(join(repo, "README.md"), "synthetic\nchanged, not committed\n")
  writeFileSync(join(repo, "notes.txt"), "not tracked\n")
  // Beside the repository, for choosing its folder on a machine: a plain folder is listed, a
  // hidden folder and a file are not.
  mkdirSync(join(root, "scratch"))
  mkdirSync(join(root, ".cache"))
  writeFileSync(join(root, "todo.txt"), "not a folder\n")

  const at = AT
  const transcript = join(home, ".claude/projects", folderFor(repo), `${SESSION_ID}.jsonl`)
  mkdirSync(dirname(transcript), { recursive: true })
  const lines = [
    { type: "queue-operation", operation: "enqueue", sessionId: SESSION_ID, timestamp: at },
    {
      parentUuid: null,
      isSidechain: false,
      userType: "external",
      cwd: repo,
      sessionId: SESSION_ID,
      version: "2.0.0",
      gitBranch: "feat/remote",
      type: "user",
      message: { role: "user", content: "synthetic prompt" },
      uuid: "u-1",
      timestamp: at,
      entrypoint: "cli",
    },
    { type: "custom-title", customTitle: SESSION_TITLE, sessionId: SESSION_ID },
  ]
  writeFileSync(transcript, lines.map((line) => `${JSON.stringify(line)}\n`).join(""))
  utimesSync(transcript, new Date(AT), new Date(AT))
  return {
    repo,
    branch: "feat/remote",
    changed: "README.md",
    untracked: "notes.txt",
    session: SESSION_ID,
    sessionTitle: SESSION_TITLE,
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, home] = process.argv.slice(2)
  if (target === undefined || home === undefined) {
    console.error("usage: node bench/make-machines-sample.mjs <target-dir> <home>")
    process.exit(2)
  }
  console.log(JSON.stringify(makeMachinesSample(target, home), null, 2))
}
