// Builds a throwaway repository for the Commits tab (the `commits` self-test and the shots)
// and writes what it built to <target-dir>/manifest.json:
//
//   node bench/make-commits-sample.mjs <target-dir>
//
// <target-dir> must be under the system's temporary folder (gitool_core::guard).
//
// Layout under <target-dir>:
//   remotes/app.git   bare remote of `app`
//   app               main checkout, on main. Its origin is named as acme/ledger on github.com
//                     (so the pictures of its commits' people are asked of GitHub; a fetch
//                     there is refused offline), pushes go to remotes/app.git, and what was
//                     pushed is origin's tracking refs
//   gh/gh             a fake gh (bench/fake-gh.mjs): no pull requests, and what GitHub knows
//                     of every commit on origin's tracking refs: Ada's and Grace's addresses
//                     belong to accounts (synthetic), Edsger's and the agent's to none
//
// app's branches (the base is origin/main):
//   main               120 commits from a first one ("Start the ledger"), all pushed: the base
//                      branch's list runs to three pages and ends at the first commit. Ada,
//                      Grace and Edsger take turns; the 60th has the agent as co-author
//   feat/ledger        7 commits of its own, checked out nowhere. Its upstream is
//                      origin/feat/ledger, which has the first two; after them come a merge
//                      of topic/rates (2 commits), a commit whose author's name is Latin-1
//                      (not UTF-8), and one with a very long title. The second has a message of
//                      several paragraphs. 5 of the 7 are not pushed.
//   topic/rates        what feat/ledger merged
//   feat/follows-main  follows origin/main (another branch than its own name): 2 commits, the
//                      first pushed to origin/feat/follows-main by name, the second not
//   feat/no-upstream   no upstream, never pushed: 2 commits
//   feat/message-shapes no upstream, never pushed: 5 commits written the ways messages are,
//                      oldest first: a Conventional Commit with a scope and a "!", a Markdown
//                      body and trailers (two co-authors, one of them an agent, and two other
//                      trailers); a fix naming four co-authors; one whose message is a subject
//                      and a co-author only; one of a type nobody lists; and one whose body is
//                      64 KB that micromark reads in seconds (unmatched `*a_`), so that it is
//                      shown as plain text when its time to be read runs out
//   feat/empty         at origin/main: no commits of its own
//
// The people of feat/message-shapes (not pushed) are found through main's commits (Ada, Grace,
// Edsger, the agent); 张三, and René on feat/ledger, are named by no pushed commit: nothing can be
// asked about them.
//
// The repository has its own user name and e-mail (a self-test sees no global git config), and
// every commit time is fixed.
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { writeFakeGh, writeGitHubCommits } from "./fake-gh.mjs"

const target = process.argv[2]
if (target === undefined) {
  console.error("usage: node bench/make-commits-sample.mjs <target-dir>")
  process.exit(2)
}
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
const root = realpathSync(target)
const temporary = [realpathSync(tmpdir()), realpathSync("/tmp")]
if (!temporary.some((folder) => root.startsWith(`${folder}/`))) {
  console.error(`${root} is not under the temporary folder; gitool would refuse to read it`)
  rmSync(root, { recursive: true, force: true })
  process.exit(2)
}

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  // origin ends up named as a github.com repository: nothing here may reach it.
  GIT_ALLOW_PROTOCOL: "file",
}
/** Commit times: a day apart, the last a few days before the sample is made. */
const MAIN_COMMITS = 120
let clock = Math.floor(Date.now() / 1000) - (MAIN_COMMITS + 20) * 86_400
const tick = (seconds = 86_400) => {
  clock += seconds
  return `${clock} +0000`
}
function git(cwd, args, input) {
  const when = tick(3600)
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...ENV, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  }).trim()
}
function commit(repo, file, text, message) {
  writeFileSync(join(repo, file), text)
  git(repo, ["add", "--", file])
  git(repo, ["commit", "--quiet", "-m", message])
  return git(repo, ["rev-parse", "HEAD"])
}

const remote = join(root, "remotes/app.git")
mkdirSync(join(root, "remotes"))
git(root, ["init", "--quiet", "--bare", "-b", "main", remote])
const app = join(root, "app")
git(root, ["init", "--quiet", "-b", "main", app])
git(app, ["config", "user.name", "Ada Lovelace"])
git(app, ["config", "user.email", "ada@example.invalid"])
git(app, ["config", "commit.gpgsign", "false"])
git(app, ["remote", "add", "origin", remote])

// main's history in one stream: a first commit, then one change to the ledger a day.
const people = [
  ["Ada Lovelace", "ada@example.invalid"],
  ["Grace Hopper", "grace@example.invalid"],
  ["Edsger Dijkstra", "edsger@example.invalid"],
]
let stream = ""
for (let n = 1; n <= MAIN_COMMITS; n += 1) {
  const [name, email] = people[n % people.length]
  const when = tick()
  const message =
    n === 1
      ? "Start the ledger\n"
      : n === 60
        ? "Keep the ledger in cents\n\nAmounts were floats and drifted by a cent now and then.\nThey are whole cents from here on.\n\nCo-authored-by: Claude Opus 5.5 <noreply@anthropic.com>\n"
        : `Record entry ${n}\n`
  const body = Buffer.byteLength(message)
  stream += `commit refs/heads/main\nmark :${n}\nauthor ${name} <${email}> ${when}\ncommitter ${name} <${email}> ${when}\ndata ${body}\n${message}`
  if (n > 1) stream += `from :${n - 1}\n`
  const ledger = `entries: ${n}\n`
  stream += `M 100644 inline ledger.txt\ndata ${Buffer.byteLength(ledger)}\n${ledger}`
  if (n === 1) {
    const readme = "# Ledger\n\nA synthetic sample for gitool.\n"
    stream += `M 100644 inline README.md\ndata ${Buffer.byteLength(readme)}\n${readme}`
  }
  stream += "\n"
}
git(app, ["fast-import", "--quiet"], stream)
git(app, ["reset", "--quiet", "--hard", "main"])
const first = git(app, ["rev-list", "--max-parents=0", "main"])
git(app, ["push", "--quiet", "-u", "origin", "main"])
git(app, ["remote", "set-head", "origin", "main"])

// feat/ledger: two pushed, then a merge, a Latin-1 author and a long title.
git(app, ["switch", "--quiet", "--no-track", "-c", "topic/rates", "origin/main"])
const rates = [
  commit(app, "rates.txt", "EUR 1.08\n", "Add exchange rates"),
  commit(app, "rates.txt", "EUR 1.08\nGBP 1.27\n", "Add the pound"),
]
git(app, ["switch", "--quiet", "-c", "feat/ledger", "origin/main"])
const totals = commit(app, "totals.txt", "total: 0\n", "Add the ledger's totals")
const MESSAGE = [
  "Show totals per month",
  "",
  "A month's total is what its entries add up to, in cents, so that the",
  "page can show them without adding floats.",
  "",
  "Months without entries show nothing rather than a zero: a zero would",
  "read as a month that balanced.",
  "",
  "Refs: LEDGER-12",
].join("\n")
writeFileSync(join(app, "totals.txt"), "total: 0\nper month: yes\n")
git(app, ["add", "totals.txt"])
git(app, ["commit", "--quiet", "-m", MESSAGE])
const paragraphs = git(app, ["rev-parse", "HEAD"])
git(app, ["push", "--quiet", "-u", "origin", "feat/ledger"])
git(app, ["merge", "--quiet", "--no-ff", "-m", "Merge topic/rates into feat/ledger", "topic/rates"])
const merge = git(app, ["rev-parse", "HEAD"])

// `git commit` would turn the Latin-1 name into UTF-8; the object is written by hand.
writeFileSync(join(app, "notes.txt"), "Notes from René\n")
git(app, ["add", "notes.txt"])
const tree = git(app, ["write-tree"])
const when = tick()
const object = Buffer.concat([
  Buffer.from(`tree ${tree}\nparent ${merge}\nauthor Ren`),
  Buffer.from([0xe9]),
  Buffer.from(
    ` Latin <rene@example.invalid> ${when}\ncommitter Ada Lovelace <ada@example.invalid> ${when}\n\nAdd René's notes\n`
  ),
])
const latin = execFileSync("git", ["-C", app, "hash-object", "-t", "commit", "-w", "--stdin"], {
  input: object,
  env: ENV,
})
  .toString()
  .trim()
git(app, ["update-ref", "refs/heads/feat/ledger", latin])
git(app, ["reset", "--quiet", "--hard", "feat/ledger"])
const LONG_TITLE = `Make the totals page say which entries were left out of a month's total because their amounts could not be read, ${"and say it once per entry rather than once per month, ".repeat(4)}so that nothing is missed`
const long = commit(app, "totals.txt", "total: 0\nper month: yes\nleft out: listed\n", LONG_TITLE)

// feat/follows-main: follows origin/main; its first commit pushed by name, the second not.
git(app, ["switch", "--quiet", "-c", "feat/follows-main", "--track", "origin/main"])
const followsPushed = commit(app, "release.txt", "release: soon\n", "Note the release date")
git(app, ["push", "--quiet", "origin", "feat/follows-main:feat/follows-main"])
const followsLocal = commit(app, "release.txt", "release: friday\n", "Pick the release day")

// feat/no-upstream: never pushed.
git(app, ["switch", "--quiet", "--no-track", "-c", "feat/no-upstream", "origin/main"])
const lonely = [
  commit(app, "draft.txt", "draft\n", "Draft the export"),
  commit(app, "draft.txt", "draft 2\n", "Export as CSV"),
]

// feat/message-shapes: messages as they are written. `--cleanup=verbatim`: as given.
function commitMessage(repo, file, text, message) {
  writeFileSync(join(repo, file), text)
  git(repo, ["add", "--", file])
  git(repo, ["commit", "--quiet", "--cleanup=verbatim", "-F", "-"], message)
  return git(repo, ["rev-parse", "HEAD"])
}
const AGENT = "Claude Opus 5.5 <noreply@anthropic.com>"
const FEAT_MESSAGE = [
  "feat(ledger)!: keep amounts in whole cents",
  "",
  "Amounts were floats and drifted by a cent now and then. From here on",
  "every amount is a whole number of **cents**, and the ledger says so:",
  "",
  "- `amount` is an integer, never a float",
  "- totals add cents, then show them as euros",
  "- old files are read once and written again",
  "",
  "```text",
  "entries: 3",
  "amount: 1250",
  "```",
  "",
  "| Before | After |",
  "|:-------|------:|",
  "| 12.5   | 1250  |",
  "",
  "See [the format](https://example.com/ledger/format) or write to",
  "<ledger@example.com>. Rates come from https://example.com/rates.",
  "",
  "- [x] read old files",
  "- [ ] warn about rounding",
  "",
  "<b>Not bold</b>: HTML stays as written. ![a chart](https://example.com/chart.png)",
  "",
  "Co-authored-by: Grace Hopper <grace@example.invalid>",
  `Co-authored-by: ${AGENT}`,
  "Refs: LEDGER-31",
  "Signed-off-by: Ada Lovelace <ada@example.invalid>",
  "",
].join("\n")
git(app, ["switch", "--quiet", "--no-track", "-c", "feat/message-shapes", "origin/main"])
const feat = commitMessage(app, "cents.txt", "amount: 1250\n", FEAT_MESSAGE)
const fix = commitMessage(
  app,
  "rates.txt",
  "EUR 1.08\nGBP 1.27\n",
  [
    "fix(rates): round the pound the same way as the euro",
    "",
    "The pound was rounded down and the euro to the nearest cent.",
    "",
    "Co-authored-by: 张三 <zhang@example.invalid>",
    "Co-authored-by: Grace Hopper <grace@example.invalid>",
    "Co-authored-by: Edsger Dijkstra <edsger@example.invalid>",
    `Co-authored-by: ${AGENT}`,
    "Reviewed-by: Edsger Dijkstra <edsger@example.invalid>",
    "",
  ].join("\n")
)
const docs = commitMessage(
  app,
  "EXPORT.md",
  "# Export\n",
  "docs: describe the export\n\nCo-authored-by: Grace Hopper <grace@example.invalid>\n"
)
const wip = commitMessage(app, "light.txt", "lighter\n", "wip: try a lighter ledger\n")
// 16,000 unmatched `*a_`: micromark's reading of them grows with the square of their number.
const SLOW_BODY = "*a_ ".repeat(16_000).trimEnd()
const slow = commitMessage(
  app,
  "slow.txt",
  "slow\n",
  `perf: show a message that takes too long to read\n\n${SLOW_BODY}\n`
)

git(app, ["branch", "--no-track", "feat/empty", "origin/main"])
git(app, ["switch", "--quiet", "main"])

// On GitHub from here on, as far as gitool can tell; pushes still go to the local bare one.
const GITHUB = "acme/ledger"
git(app, ["remote", "set-url", "origin", `https://github.com/${GITHUB}.git`])
git(app, ["remote", "set-url", "--push", "origin", remote])

// What GitHub knows: every commit on origin's tracking refs, with its people (the author, then
// the co-authors) and the synthetic account each address belongs to, if any.
const ACCOUNTS = {
  "ada@example.invalid": { login: "ada-lovelace", id: 1001 },
  "grace@example.invalid": { login: "grace-hopper", id: 1002 },
}
const pushedLog = execFileSync(
  "git",
  [
    "-C",
    app,
    "log",
    "-z",
    "--format=%H%x00%ae%x00%(trailers:key=Co-authored-by,unfold,valueonly)",
    "--remotes=origin",
  ],
  { env: ENV, encoding: "utf8" }
).split("\0")
const known = []
for (let at = 0; at + 2 < pushedLog.length; at += 3) {
  const emails = [
    pushedLog[at + 1],
    ...pushedLog[at + 2]
      .split("\n")
      .map((line) => /<([^>]*)>/.exec(line)?.[1])
      .filter((email) => email !== undefined),
  ]
  known.push({
    id: pushedLog[at].trim(),
    people: emails.map((email) => ({ email, account: ACCOUNTS[email.toLowerCase()] ?? null })),
  })
}
const ghDir = join(root, "gh")
const gh = writeFakeGh(ghDir)
writeGitHubCommits(ghDir, known)

const manifest = {
  root,
  app,
  remote,
  base: "origin/main",
  baseRef: "refs/remotes/origin/main",
  mainCount: MAIN_COMMITS,
  mainTip: git(app, ["rev-parse", "refs/heads/main"]),
  first,
  ledger: {
    branch: "feat/ledger",
    // Newest first, as the list shows them.
    own: [long, latin, merge, paragraphs, totals, rates[1], rates[0]],
    pushed: [paragraphs, totals],
    merge,
    latin,
    long,
    longTitle: LONG_TITLE,
    paragraphs,
    message: MESSAGE,
  },
  follows: {
    branch: "feat/follows-main",
    own: [followsLocal, followsPushed],
    pushed: [followsPushed],
  },
  noUpstream: { branch: "feat/no-upstream", own: [lonely[1], lonely[0]], pushed: [] },
  shapes: {
    branch: "feat/message-shapes",
    own: [slow, wip, docs, fix, feat],
    pushed: [],
    feat,
    fix,
    docs,
    wip,
    slow,
    featMessage: FEAT_MESSAGE,
    slowBody: SLOW_BODY,
  },
  empty: { branch: "feat/empty" },
  identity: { name: "Ada Lovelace", email: "ada@example.invalid" },
  gh,
  ghDir,
  github: {
    repository: GITHUB,
    // The address of each person GitHub has an account for, and its login.
    accounts: Object.fromEntries(
      Object.entries(ACCOUNTS).map(([email, account]) => [email, account.login])
    ),
    // Asked about (a pushed commit names them), but GitHub has no account for them.
    noAccount: ["edsger@example.invalid", "noreply@anthropic.com"],
    // No pushed commit names them: never asked about.
    neverAsked: ["zhang@example.invalid", "rene@example.invalid"],
    pushedCommits: known.length,
  },
}
writeFileSync(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`sample in ${root}`)
