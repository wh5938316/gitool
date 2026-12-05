# gitool

A macOS desktop app for a small team to see, per repository: which tasks (branches)
exist, where each is checked out, what changed, and which agent sessions worked on it.

Status: repositories, tasks and their changes. Add a repository from the sidebar; its
page lists every branch (task) with where it is checked out (main checkout, a linked
worktree, or nowhere), its uncommitted-change counts, how it stands against its upstream
and the base branch, and a note and status you can edit. A task's page shows its unstaged
changes (new files included), its staged changes and what its branch committed since it
left the base. Not yet: fetch, pull, merge, pull requests, agent sessions, file watching.

Taking a repository out of the sidebar archives it: it moves to the archive (the entry at
the bottom of the sidebar), keeps its notes and statuses, and is no longer read from git.
From the archive it can be restored, at the end of the list, or deleted permanently, which
also deletes its notes; nothing on disk is touched either way. Adding the folder of an
archived repository again restores it, notes included. The archive lists the most
recently archived first.

## Data

- git state is read live on every view and whenever the window regains focus; nothing of
  it is stored.
- The database (`gitool.sqlite3`, SQLite) holds only what git does not have: registered
  repositories (by the path of their main checkout, and when they were archived, if they
  were) and, per repository and branch name, a description and a status (to do, in
  progress, in review, blocked, done). Its schema version is SQLite's `user_version`, and
  older databases are upgraded when they are opened. It lives in
  the app's data directory, or in `$GITOOL_DATA_DIR` when that is set. Self-tests that set
  no directory get a throwaway one.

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
would and compares the result with the targets at the top of `bench/run.mjs`. Leave the
window uncovered and the machine idle while it runs: a hidden window gets no animation
frames, and other load shows up as slow frames. Frame times depend on the display (its
refresh rate and pixel density), so the runner prints the display the runs were drawn on
and keeps it in the results file; set `GITOOL_SELFTEST_DISPLAY` to measure on another.
