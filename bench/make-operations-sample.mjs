// Builds throwaway repositories for the `operations` self-test (fetch, pull, push, merge,
// pull requests) and writes what it built to <target-dir>/manifest.json:
//
//   node bench/make-operations-sample.mjs <target-dir>
//
// <target-dir> must be under the system's temporary folder: gitool runs git and gh offline
// in a self-test and refuses to change a repository anywhere else (gitool_core::guard).
//
// Layout under <target-dir>:
//   remotes/app.git   bare remote of `app`
//   remotes/hub.git   where `hub` pushes to
//   peer              another clone of app.git: someone else pushing
//   app               main checkout on main, cloned from app.git (origin/HEAD known)
//   hub               "on GitHub": origin's URL is https://github.com/acme/hub.git (so a
//                     fetch there is refused offline), its pushurl is remotes/hub.git
//   gh/gh             a fake gh (bench/fake-gh.mjs) answering for acme/hub
//
// app's branches:
//   main            behind origin/main (peer merged feat/merged and pushed after it); after
//                   the sample was fetched, peer pushed once more, so a Fetch brings 1 more
//   feat/clean      pushed, 1 more commit not pushed; merges into main without conflicts
//   feat/conflict   made from origin/main, changes the line main changed: a merge conflicts
//   feat/merged     merged into origin/main by a merge commit (peer): reads as merged
//   feat/behind     pushed; peer pushed 1 more: pulled on its ref alone (checked out nowhere)
//   feat/diverged   1 commit not pushed, and peer pushed 1 of its own: neither pull nor push
//   feat/new        made with `git switch -c feat/new origin/main`: follows origin/main
//   feat/creds      not pushed; app's pre-push hook prints git's words for a remote that
//                   needs a password it cannot ask for
//   feat/slow       not pushed; the pre-push hook hangs, for Cancel
//   fresh           just created at origin/main, no commits of its own: not merged
//   feat/keep       pushed, checked out in `keep`; peer changed the first line of keep.txt, and
//                   keep has an uncommitted change to its ninth, staged: a pull would
//                   overwrite it, and keeping it (git's autostash) puts it back cleanly, no
//                   longer staged (the dialog says so)
//   feat/keep-clash the same in `keep-clash`, but the uncommitted change is to the first line
//                   too: it would conflict when put back, so keeping it is not offered
// hub's branches:
//   feat/open-pr    pushed; pull request #11 open
//   feat/pr-merged  pushed; pull request #7 merged on GitHub (squashed: origin/main does not
//                   have its commits), the branch not moved since: reads as merged
//   feat/pr-moved   pull request #8 merged, but the branch moved on after: not merged
//   feat/ready      made from origin/main, one commit: Open pull request pushes it, then
//                   `gh pr create` answers #12 (and #12 is listed from then on)
//
// Every repository has its own user name and e-mail (a self-test sees no global git config)
// and commit times are fixed.
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { pullRequest, writeFakeGh } from "./fake-gh.mjs"

const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/make-operations-sample.mjs <target-dir>")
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
let clock = 1_780_000_000
function git(cwd, ...args) {
  clock += 60
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...ENV, GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}
function identity(repo, name) {
  git(repo, "config", "user.name", name)
  git(repo, "config", "user.email", `${name.toLowerCase()}@example.invalid`)
  git(repo, "config", "commit.gpgsign", "false")
  git(repo, "config", "tag.gpgsign", "false")
}
function commit(repo, file, text, message) {
  writeFileSync(join(repo, file), text)
  git(repo, "add", "--", file)
  git(repo, "commit", "--quiet", "-m", message)
  return git(repo, "rev-parse", "HEAD")
}

const remotes = join(root, "remotes")
mkdirSync(remotes)
const appRemote = join(remotes, "app.git")
const hubRemote = join(remotes, "hub.git")
git(root, "init", "--quiet", "--bare", "-b", "main", appRemote)
git(root, "init", "--quiet", "--bare", "-b", "main", hubRemote)

// app and peer, around app.git.
const peer = join(root, "peer")
const app = join(root, "app")
git(root, "init", "--quiet", "-b", "main", peer)
identity(peer, "Peer")
git(peer, "remote", "add", "origin", appRemote)
commit(peer, "README.md", "# app\n", "Start app")
commit(peer, "app.txt", "alpha\nbravo\ncharlie\n", "Add app.txt")
git(peer, "push", "--quiet", "-u", "origin", "main")
git(root, "clone", "--quiet", appRemote, app)
identity(app, "Ada")

git(app, "switch", "--quiet", "-c", "feat/conflict", "origin/main")
commit(app, "app.txt", "alpha\nbravo, said the task\ncharlie\n", "Say bravo the task's way")
git(app, "switch", "--quiet", "main")
commit(app, "app.txt", "alpha\nbravo, said main\ncharlie\n", "Say bravo main's way")
git(app, "push", "--quiet", "origin", "main")

git(app, "switch", "--quiet", "-c", "feat/clean", "origin/main")
commit(app, "clean.txt", "clean\n", "Add clean.txt")
git(app, "push", "--quiet", "-u", "origin", "feat/clean")
commit(app, "clean-2.txt", "clean again\n", "Add clean-2.txt")

git(app, "switch", "--quiet", "-c", "feat/merged", "origin/main")
commit(app, "merged.txt", "merged\n", "Add merged.txt")
git(app, "push", "--quiet", "-u", "origin", "feat/merged")

git(app, "switch", "--quiet", "-c", "feat/behind", "origin/main")
commit(app, "behind.txt", "behind\n", "Add behind.txt")
git(app, "push", "--quiet", "-u", "origin", "feat/behind")

git(app, "switch", "--quiet", "-c", "feat/diverged", "origin/main")
commit(app, "diverged.txt", "one\n", "Start diverged.txt")
git(app, "push", "--quiet", "-u", "origin", "feat/diverged")
commit(app, "diverged.txt", "one\ntwo, here\n", "Go on here")

git(app, "switch", "--quiet", "-c", "feat/new", "origin/main")
commit(app, "new.txt", "new\n", "Add new.txt")
git(app, "switch", "--quiet", "-c", "feat/creds", "origin/main")
commit(app, "creds.txt", "creds\n", "Add creds.txt")
git(app, "switch", "--quiet", "-c", "feat/slow", "origin/main")
commit(app, "slow.txt", "slow\n", "Add slow.txt")
git(app, "branch", "--quiet", "fresh", "origin/main")
// keep.txt: ten lines, "1" to "10", some replaced (line number → text).
const tenLines = (changes) =>
  `${Array.from({ length: 10 }, (_, at) => changes[at + 1] ?? String(at + 1)).join("\n")}\n`
const keeping = ["feat/keep", "feat/keep-clash"]
for (const branch of keeping) {
  git(app, "switch", "--quiet", "-c", branch, "origin/main")
  commit(app, "keep.txt", tenLines({}), "Add keep.txt")
  git(app, "push", "--quiet", "-u", "origin", branch)
}
git(app, "switch", "--quiet", "main")
const keepFolder = join(root, "keep")
const clashFolder = join(root, "keep-clash")
git(app, "worktree", "add", "--quiet", keepFolder, "feat/keep")
git(app, "worktree", "add", "--quiet", clashFolder, "feat/keep-clash")

// Someone else: merges feat/merged with a merge commit, moves feat/behind, diverges.
git(peer, "fetch", "--quiet", "origin")
git(peer, "reset", "--quiet", "--hard", "origin/main")
git(peer, "merge", "--quiet", "--no-ff", "-m", "Merge feat/merged", "origin/feat/merged")
git(peer, "push", "--quiet", "origin", "main")
git(peer, "switch", "--quiet", "-c", "feat/behind", "origin/feat/behind")
commit(peer, "behind.txt", "behind\nand more\n", "More behind.txt")
git(peer, "push", "--quiet", "origin", "feat/behind")
git(peer, "switch", "--quiet", "-c", "feat/diverged", "origin/feat/diverged")
commit(peer, "diverged.txt", "one\ntwo, there\n", "Go on there")
git(peer, "push", "--quiet", "origin", "feat/diverged")
for (const branch of keeping) {
  git(peer, "switch", "--quiet", "-c", branch, `origin/${branch}`)
  commit(peer, "keep.txt", tenLines({ 1: "one, from peer" }), "Say the first line peer's way")
  git(peer, "push", "--quiet", "origin", branch)
}
git(app, "fetch", "--quiet", "origin")
// Uncommitted changes in the way of pulling those two: one that goes back cleanly after the
// pull, one that would conflict.
writeFileSync(join(keepFolder, "keep.txt"), tenLines({ 9: "nine, not committed" }))
git(keepFolder, "add", "--", "keep.txt")
writeFileSync(join(clashFolder, "keep.txt"), tenLines({ 1: "one, not committed" }))
// After app's last fetch: only a Fetch brings this one.
git(peer, "switch", "--quiet", "main")
commit(peer, "later.txt", "later\n", "Add later.txt")
git(peer, "push", "--quiet", "origin", "main")

// A remote that wants a password, and one that never answers, as app's pre-push hook plays
// them: git's own words, and a wait Cancel has to stop.
const hook = join(app, ".git", "hooks", "pre-push")
writeFileSync(
  hook,
  `#!/bin/sh
while read local_ref local_oid remote_ref remote_oid; do
  case "$local_ref" in
    refs/heads/feat/creds)
      echo "fatal: could not read Username for 'https://git.example.invalid': terminal prompts disabled" >&2
      exit 128;;
    refs/heads/feat/slow)
      echo "waiting for the remote" >&2
      sleep 600;;
  esac
done
exit 0
`
)
chmodSync(hook, 0o755)

// hub: named as a GitHub repository, pushing to a local bare one.
const hub = join(root, "hub")
git(root, "init", "--quiet", "-b", "main", hub)
identity(hub, "Grace")
git(hub, "remote", "add", "origin", "https://github.com/acme/hub.git")
git(hub, "config", "remote.origin.pushurl", hubRemote)
commit(hub, "README.md", "# hub\n", "Start hub")
git(hub, "push", "--quiet", "-u", "origin", "main")
const pushed = (branch, file, message) => {
  git(hub, "switch", "--quiet", "-c", branch, "origin/main")
  const tip = commit(hub, file, `${branch}\n`, message)
  git(hub, "push", "--quiet", "-u", "origin", branch)
  return tip
}
const openTip = pushed("feat/open-pr", "open.txt", "Open a pull request")
const mergedTip = pushed("feat/pr-merged", "merged.txt", "Merged on GitHub")
const movedAt = pushed("feat/pr-moved", "moved.txt", "Merged, then moved")
const movedTip = commit(hub, "moved.txt", "moved on\n", "Moved on after the merge")
git(hub, "switch", "--quiet", "-c", "feat/ready", "origin/main")
const readyTip = commit(hub, "ready.txt", "ready\n", "Add the ready feature")
git(hub, "switch", "--quiet", "main")

const repo = "acme/hub"
const listed = [
  pullRequest({
    number: 11,
    state: "OPEN",
    head: "feat/open-pr",
    headOid: openTip,
    title: "Open a pull request",
    repo,
  }),
  pullRequest({
    number: 7,
    state: "MERGED",
    head: "feat/pr-merged",
    headOid: mergedTip,
    title: "Merged on GitHub",
    repo,
  }),
  pullRequest({
    number: 8,
    state: "MERGED",
    head: "feat/pr-moved",
    headOid: movedAt,
    title: "Merged, then moved",
    repo,
  }),
]
const created = pullRequest({
  number: 12,
  state: "OPEN",
  head: "feat/ready",
  headOid: readyTip,
  title: "Add the ready feature",
  repo,
})
const gh = writeFakeGh(join(root, "gh"), {
  list: listed,
  listAfterCreate: [created, ...listed],
  createOut: `${created.url}\n`,
})

const manifest = {
  root,
  app,
  hub,
  peer,
  appRemote,
  hubRemote,
  gh,
  ghDir: join(root, "gh"),
  appFolder: "app",
  base: { app: "origin/main", hub: "origin/main" },
  // origin/main of app before and after the Fetch the self-test runs.
  appOriginMain: git(app, "rev-parse", "refs/remotes/origin/main"),
  appRemoteMain: git(appRemote, "rev-parse", "refs/heads/main"),
  hubRemoteMain: git(hubRemote, "rev-parse", "refs/heads/main"),
  tips: Object.fromEntries(
    [
      "main",
      "feat/clean",
      "feat/conflict",
      "feat/merged",
      "feat/behind",
      "feat/diverged",
      "feat/new",
      "feat/creds",
      "feat/slow",
      "fresh",
    ].map((branch) => [branch, git(app, "rev-parse", `refs/heads/${branch}`)])
  ),
  hubTips: { "feat/ready": readyTip, "feat/pr-merged": mergedTip, "feat/pr-moved": movedTip },
  pullRequests: { open: 11, merged: 7, moved: 8, created: 12 },
  createdUrl: created.url,
  conflictFile: "app.txt",
  // The file whose uncommitted changes stand in the way of pulling feat/keep (in `keep`) and
  // feat/keep-clash (in `keep-clash`).
  keepFolder: "keep",
  keepFile: "keep.txt",
}
writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`sample in ${root}`)
