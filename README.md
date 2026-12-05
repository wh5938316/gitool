# gitool

A macOS desktop app for a small team to see, per repository: which tasks (branches)
exist, where each is checked out, what changed, and which agent sessions worked on it.

Status: repositories, tasks and their changes. Add a repository from the sidebar; its
page lists every branch (task) with where it is checked out (main checkout, a linked
worktree, or nowhere), its uncommitted-change counts, how it stands against its upstream
and the base branch, and a note and status you can edit. A task's page shows its unstaged
changes (new files included), its staged changes and what its branch committed since it
left the base. What is on screen follows changes made outside the app (see "Watching"
below). Not yet: fetch, pull, merge, pull requests, agent sessions.

Taking a repository out of the sidebar archives it: it moves to the archive (the entry at
the bottom of the sidebar), keeps its notes and statuses, and is no longer read from git.
From the archive it can be restored, at the end of the list, or deleted permanently, which
also deletes its notes; nothing on disk is touched either way. Adding the folder of an
archived repository again restores it, notes included. The archive lists the most
recently archived first.

## git, gh and PATH

An app started from Finder gets launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), not the
one your shell builds. At startup gitool asks your login shell (`$SHELL -l -i -c`, in a
session of its own, 5 s at most) for PATH and gives it to every program it runs: git, and
whatever git starts (credential helpers, hooks, git-lfs). Only PATH is taken from the shell.
When the shell cannot be asked, PATH is a fixed list of the usual folders (Homebrew,
MacPorts, the system's) and Settings says so. The window does not wait for any of this.

The shell's answer is remembered (in the database) for the next launch, which starts with it
at once and asks the shell again in the background: git calls never wait for the shell
except on the very first launch, or when git can no longer be found on the remembered PATH
(then they wait for the new answer rather than report git missing). When the new answer
differs, it replaces the remembered one and everything on screen is read again, once; when
the shell cannot be asked, the remembered PATH stays in use. Settings says which of these it
is: remembered (while the shell is asked again, or why it could not be), from the login shell
at this launch, or the fallback. Only a login shell's answer is remembered, never the
fallback.

Settings (bottom of the sidebar) shows where PATH came from, which git and gh are used and
their versions, and lets you choose either by hand (checked: the file exists, is executable
and reports that tool's version) or go back to finding it on PATH. gh is not used yet; a
missing gh is shown as "not found". When there is no git to run, the pages that read git
say so once and point to Settings instead of failing one request at a time.

Paths are never shown whole, since nobody knows how long they are: a repository or checkout
by its last folder, a program or PATH folder by its last three parts (every git is called
`git`). Hovering or focusing one shows the whole path; clicking copies it (through macOS's
`pbcopy`, so it works whether or not the window has focus) and says "Copied". A link that
opens something (a repository in the sidebar) shows its path on hover only.

## Watching

Every repository in the list (not archived, folder present) is watched: each checkout's
working tree and the git directory (one FSEvents stream for all). A change made outside the
app is reported once its burst has been quiet for 0.2 s (at most 1 s after it started), and
a repository reports at most once a second. The page then refreshes only what the change
concerns: refs moving refetch that repository's overview, a checkout's files or index
changing reads that checkout's status, and a diff on screen compares a cheap fingerprint and
reloads in place only when its content moved, no sooner after its last load than ten times
what that load took (two seconds per MB of patch; between 1 s and 60 s). Refreshes of one
repository never overlap. Regaining focus still refetches what is on screen.

gitool's own reads never cause a refresh: git runs with `--no-optional-locks`, and in the
git directory only the files git writes when something changed count. Writes to ignored
files (builds, installed dependencies) cause none either: `git check-ignore` sorts them out,
and folders it reports ignored are remembered so later events under them are dropped as
they arrive. Watching follows repositories being added, archived, restored or deleted,
worktrees added or removed outside the app, and a folder going missing or coming back.

## Data

- git state is read live on every view, whenever the window regains focus and whenever the
  watcher reports a change; nothing of it is stored.
- The database (`gitool.sqlite3`, SQLite) holds only what git does not have: registered
  repositories (by the path of their main checkout, and when they were archived, if they
  were), per repository and branch name a description and a status (to do, in progress,
  in review, blocked, done), and settings (the git and gh paths chosen by hand, and the
  PATH the login shell gave at the last launch). Its schema
  version is SQLite's `user_version`, and older databases are upgraded when they are
  opened. It lives in the app's data directory, or in `$GITOOL_DATA_DIR` when that is set.
  Self-tests that set no directory get a throwaway one.

## Layout

| Path                 | What it is                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `crates/gitool-core` | git, session index and storage logic. No Tauri dependency, so it is tested without a window.      |
| `src-tauri`          | The Tauri 3 shell. Commands only forward to `gitool-core`.                                        |
| `src`                | The page: React, TanStack Router (file routes in `src/routes`), Tailwind 4, shadcn/ui on Base UI. |
| `src/lib/backend.ts` | The only place the page calls the Rust side: one typed function per command.                      |
| `src/lib/bindings`   | TypeScript types generated from Rust by `cargo test` (ts-rs). Do not edit.                        |
| `bench`              | Sample generators, the diff benchmark and the self-test runners.                                  |

## Requirements

- Rust 1.100.1 (pinned in `rust-toolchain.toml`; rustup installs it on first use)
- Node 26 and pnpm 11
- Xcode command line tools

Tauri is on a 3.0 alpha. Every `tauri*` crate and `@tauri-apps/*` package is pinned to
an exact version on purpose: bump them together and re-run the checks below.

## Commands

```sh
pnpm install
pnpm tauri dev                 # run the app with hot reload
pnpm check                     # format, lint, typecheck, tests (page and Rust)
pnpm tauri build --no-bundle   # release binary at target/release/gitool
```

Formatting and linting are oxfmt and oxlint (type-aware); Rust uses rustfmt and clippy.

## Self-test mode

Launched with `GITOOL_SELFTEST=<check>`, the app runs that check in its real window,
prints one `GITOOL_SELFTEST_RESULT {json}` line and quits.

The window must be drawn to get animation frames, without getting in the way of whoever is
at the machine. On a MacBook with another display attached it opens on the built-in display,
stays on top there, and the app is never activated: the app in front keeps the keyboard.
With one display it comes to the front and takes focus. `GITOOL_SELFTEST_DISPLAY` picks
another place:

| Value               | Window                                                              |
| ------------------- | ------------------------------------------------------------------- |
| `builtin` (default) | the built-in display, not activated                                 |
| `external`          | the first other display, not activated (to compare the two)         |
| `current`           | wherever macOS puts it, in front and focused (the behaviour before) |

Every result carries `display`: where the window was (`placement`, `activated`), the
display's name, scale factor, size in points and pixels, whether it is built in, and
whether the window lies wholly inside its free area.

```sh
GITOOL_SELFTEST=ping ./target/release/gitool     # page-to-Rust round trip
GITOOL_SELFTEST=frames ./target/release/gitool   # is the window getting animation frames
```

```sh
# the production diff view against a repository: lists, on-demand loading, reload, edge cases
node bench/make-edge-sample.mjs /tmp/gitool-edge
node bench/make-edge-sample.mjs /tmp/gitool-empty --empty
GITOOL_SELFTEST=diff-view \
  GITOOL_SELFTEST_ARGS='{"repo":"/tmp/gitool-bench-sample","edgeRepo":"/tmp/gitool-edge","emptyRepo":"/tmp/gitool-empty"}' \
  ./target/release/gitool
```

Each of the three must be a directory of its own; the check refuses at once when two are
the same. Every wait in it has a limit and names what it waited for when it runs out.

```sh
# repositories, tasks and locations: adds a sample through the sidebar against a throwaway
# database, compares the task list and every kind of diff with what the generator built,
# then relaunches with one repository moved aside to see it marked missing, archive it,
# restore it, add an archived path back and delete it permanently
node bench/make-tasks-sample.mjs /tmp/gitool-tasks
node bench/tasks-selftest.mjs /tmp/gitool-tasks
```

The runner moves that repository back when it is done, so the same sample can be run
again (it also puts it back at the start, if an earlier run was stopped half way; a
sample it cannot put right makes it stop at once and say to regenerate it). Every wait in
the check has a limit and names what it waited for when it runs out; each launch has 240 s
(the page itself gives up after 180 s and reports what it has) and the whole run 420 s.

```sh
# PATH and the tools, each launch with the bare environment Finder gives an app: git must be
# the one on the login shell's PATH; a git chosen in Settings is checked, used, and when it
# disappears the app says so and leads back to Settings; a shell that does not answer gives
# the fallback PATH. Then five launches with a fake login shell that takes 3 s to answer:
# the first waits for it, the next show the repository before it answers (with the PATH
# remembered from before), a different answer is taken over and read with once, the same
# answer reads nothing again, a remembered PATH without git waits instead of saying git is
# missing, and a shell that fails keeps the remembered PATH. Prints no PATH; says when the
# login shell's git is the bare PATH's too.
node bench/tools-selftest.mjs /tmp/gitool-tools

# watching: the page asks, the runner changes the sample from outside (edits, a new file, a
# commit, a worktree added and removed, 20,000 writes in ignored folders, 3,000 new files,
# an archived repository, an open diff, a file over the size limit opened by hand, a large
# diff rewritten every 0.3 s for 12 s), and the page checks what followed without focus
# events: 30 s idle with nothing refreshed, the time from each change to the screen, the
# refreshes and the app's CPU during the bursts, that the opened file stays open across an
# automatic reload, and that the large diff's reloads keep their gap and end on what is on
# disk. Regenerate the sample before every run.
node bench/make-watch-sample.mjs /tmp/gitool-watch
node bench/watch-selftest.mjs /tmp/gitool-watch
```

The watch check needs the window drawn for its open-diff part (scroll position); without
frames that part is `skipped` and the runner says `INCOMPLETE`.

The tasks check does not wait on animation frames, so it also runs while the screen is
locked: a window that is not drawn gets no frames and its timers are slowed to about one
a minute, so it also keeps time through the backend (`selftest_wait`). The one check that
needs the window drawn, the size shown in an over-limit file's header, is then listed as
`skipped`, and the runner says `INCOMPLETE` instead of `PASS`.

To look at a diff by hand, run the app and open the route `/diff?repo=/absolute/path`.

To time the task list's overview call on any repository (one `git worktree list`, two
`for-each-ref`, one `git status` per checkout):

```sh
node bench/make-tasks-sample.mjs /tmp/gitool-tasks-400 --bulk-branches 400
cargo run --release -p gitool-core --example overview -- /tmp/gitool-tasks-400/repo
```

## Diff benchmark

Large diffs are the main performance risk, so every change to how diffs are loaded or
drawn should be re-measured:

```sh
node bench/make-sample.mjs /tmp/gitool-bench-sample   # 500 files, one with 50,000 changed lines
pnpm tauri build --no-bundle
node bench/run.mjs /tmp/gitool-bench-sample
```

The runner opens the app once per configuration, scrolls the diff the way a person
would and compares the result with the targets at the top of `bench/run.mjs`. All launches
share one data folder (`gitool-bench-data` in the system's temporary folder, emptied first),
as launches of the installed app share theirs. The first is a warm-up with nothing
remembered yet, whose git calls wait for the login shell as on the app's very first start:
its first paint is reported on its own and not judged. The configurations after it start
with the PATH it remembered, and each says so (`pathSource`); the runner warns when one did
not. Leave the
window uncovered and the machine idle while it runs: a hidden window gets no animation
frames, and other load shows up as slow frames. Frame times depend on the display (its
refresh rate and pixel density), so the runner prints the display the runs were drawn on
and keeps it in the results file; set `GITOOL_SELFTEST_DISPLAY` to measure on another.
