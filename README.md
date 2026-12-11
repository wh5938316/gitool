# gitool

An opinionated Git client for macOS.

gitool is for a small team whose code is mostly written by coding agents, one branch and often
one worktree per piece of work. For each repository it shows which branches exist, where each is
checked out, what changed there, and which agent sessions worked on it. It is not a complete Git
client and does not try to become one.

## What it has opinions about

- **A branch is a piece of work.** Everything hangs on branches: where a branch is checked out
  (the main checkout, a linked worktree, nowhere), its uncommitted changes, how it stands against
  its upstream and the base branch, its pull request, a note of your own.
- **Agents are looked at, not launched.** gitool reads what Claude Code, Claude Code Desktop and
  Codex leave on disk and puts each session on the branch it worked on. It starts no agent and
  shows no transcript: a session is a link, to reopen where it was started.
- **Git is asked, not mirrored.** What is on screen is read from the repository and follows
  changes made outside the app. gitool keeps only what git does not have: the list of
  repositories, your notes, an index of sessions.
- **Your git, your gh.** It runs the git and gh you already use, so your keys, credentials and
  hooks work as they do in a terminal. Pull requests are GitHub's only.
- **Few operations, and no surprises.** Fetch, pull, push, merge and opening a pull request show
  the commands they will run before running them, and refuse when the repository has changed in
  between. Staging is by file, run of lines or single line; committing is previewed like the
  rest. There is no force push, no rebase, no stash list and no conflict editor: those stay in
  your terminal.
- **Other computers are for looking.** Repositories on another machine can be shown over ssh;
  nothing there changes a repository. The helper this needs is not in the releases yet: it is
  built from this repository and put on that machine by hand.

macOS 14 or later, Apple silicon. English and Simplified Chinese.

## Releases

Download `gitool_<version>_aarch64.dmg` from the [latest release](../../releases/latest), open it
and drag gitool to Applications.

**Opening it the first time.** Releases are signed with a Developer ID and notarized by Apple, and
open like any other downloaded app. A build without that (a fork's, say) is refused by macOS, or
called "damaged": for a copy you got from this repository's releases, remove the download mark in
Terminal before opening it.

```sh
xattr -dr com.apple.quarantine /Applications/gitool.app
```

**Updates.** The app looks for a newer release by itself and downloads it; it is installed when
you click "Restart to update", never on quit. Settings › About turns the checks off.

How a release is made and signed, and what to do when macOS still will not open the app, is in
[docs/development.md](docs/development.md#releases).

## Building it yourself

### Requirements

- Rust 1.100.1 (pinned in `rust-toolchain.toml`; rustup installs it on first use)
- Node 26 and pnpm 11
- Xcode command line tools

```sh
pnpm install
pnpm tauri dev                 # run the app with hot reload
pnpm check                     # format, lint, typecheck, tests (page and Rust)
pnpm tauri build --no-bundle   # release binary at target/release/gitool
```

## More

- [docs/how-it-works.md](docs/how-it-works.md): each part of the app in detail (git and PATH,
  the interface, watching, agent sessions, operations, commits, staging, what is stored).
- [docs/development.md](docs/development.md): where things are, releases, the self-tests that
  drive the real window, the diff benchmark.
- [docs/requirements.md](docs/requirements.md) (Chinese): the requirements and every decision
  made since, with the reasons.
- [AGENTS.md](AGENTS.md) (Chinese): the rules for whoever writes code here, agents included.
