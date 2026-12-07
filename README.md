# gitool

A macOS desktop app for a small team to see, per repository: which tasks (branches)
exist, where each is checked out, what changed, and which agent sessions worked on it.

Status: repositories, tasks and their changes. Add a repository from the sidebar; its
page lists every branch (task) with where it is checked out (main checkout, a linked
worktree, or nowhere), its uncommitted-change counts, how it stands against its upstream
and the base branch, and a note and status you can edit (in the task's drawer, "Details and
note…" in its row's menu; the status also straight from the menu). A task's page shows its unstaged
changes (new files included), its staged changes and what its branch committed since it
left the base. What is on screen follows changes made outside the app (see "Watching"
below). Each task also says which agent sessions worked on it (see "Agent sessions" below):
how many and when the last was active on its row, the sessions themselves in a drawer, and
every session of a repository on a page of its own. Not yet: fetch, pull, merge, pull
requests.

Archiving a repository (Archive, in its row's menu in the sidebar) takes it out of the
sidebar: it moves to the archive (the entry at the bottom of the sidebar), keeps its notes
and statuses, and is no longer read from git.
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
by its last folder (the repository's own folder as "main checkout"), a program by its last
three parts (two folders and its name: every git is called `git`), a PATH folder by its last
two (nearly every one is called `bin`). Hovering or focusing one shows the whole path;
clicking copies it (through macOS's `pbcopy`, so it works whether or not the window has
focus) and says "Copied". A link that opens something (a repository in the sidebar) shows
its path on hover only, and its row's menu has "Copy path".

## Interface

The look and the rules follow Magpie (see `docs/ui-magpie-reference.md`): light or dark as
the system is, 13px system font, neutral selection with the accent kept for the main button,
focus and marks. Each page shows the little that is enough, the rest on demand: a row's
actions are in the "…" menu at its end (shown on hover, on keyboard focus and while open;
a right-click on the row opens the same menu), a task's details in a card on hovering its
name and in its drawer, an error as one line with git's own words under "Details". What a
menu item did (a copy, say) is said in a pill at the foot of the window. Motion is short
and eased, and off when macOS asks for reduced motion.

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

## Agent sessions

gitool links each task and checkout to the Claude Code, Claude Code Desktop and Codex
sessions that worked there. A session is only a link: its source, id, the directories and
branches it was in and when, its title, and the command that resumes it. What a session
said or did is never stored and never shown.

**Where records are read from.** A list of folders, each for one source, kept in the
settings. Until one is chosen the defaults apply: Claude Code's `~/.claude` (plus
`$CLAUDE_CONFIG_DIR` when the app has it, and every `~/.claude-*` folder that holds a
`projects` folder), Desktop's index in `~/Library/Application Support/Claude/claude-code-sessions`,
and Codex's `~/.codex` (its `sessions`, `archived_sessions` and `session_index.jsonl`; plus
`$CODEX_HOME` when the app has it). The agents' folders are only ever read.

**When.** A scan runs 3 s after start, when the window regains focus (if the last one
started at least 30 s before), every 10 minutes, and when asked (`sessionScan`). It runs on a
thread of its own with a database connection of its own, rests as long as it works (at most
half a core over time), and writes in short batches. Asks that come while a scan runs make
one more scan after it. The folders are not watched: agents write to them all the time, and
the index only needs to be fresh when someone looks. Self-tests never scan on their own.

**Incremental.** Each file's size, modification time and how far it was read are kept. An
unchanged file is not opened; a grown one is read from the end of its last complete line,
after checking that its first bytes are the ones read before (otherwise it was replaced and
is read again whole). A line still being written is read again once it is complete. Of a
Codex rollout only the first line is ever read, compressed (`.jsonl.zst`) or not.

**Lenient.** Lines that are not JSON, fields of an unexpected type, empty and half-written
files are counted (the scan summary says how many of each) and passed over. Claude Code's
subagent transcripts (one level down) are not read; lines a resumed session carried over
from its predecessor, and subagent lines inside a transcript, are left out. Codex threads
started by another thread (subagents, reviews) are indexed but not shown.

**Kept.** What a scan found stays when the agents clean their files up; such a session is
marked `recordMissing`. A session deleted in Desktop (its `deleted_<uuid>` marker) is marked
`deletedInApp`.

**Which task and location.** Worked out on every query against `git worktree list` and the
branch list, never stored, so repositories added later, worktrees removed and branches
renamed show as they are now. A session's directory belongs to the checkout that is its
longest prefix (Claude Code puts worktrees inside the main checkout), unless it lies in
another registered repository nested inside. Its task is the branch it recorded there. A
directory inside the main checkout that no longer exists (a removed worktree) still belongs
to the repository, and to the task its branch names, but to no location. GitButler's
workspace branch, a detached `HEAD` or no branch name no task: such sessions are only placed
by directory (in a linked worktree a detached `HEAD` or no branch takes the worktree's
branch; GitButler's workspace branch never does). Branches recorded but gone are
listed separately. A session can be bound to a task by hand (`sessionBind`); it then appears
there and nowhere else until unbound.

**Title.** Desktop's title, else Claude Code's custom title, its AI title or the older
summary line, else Codex's thread name. With none of these the title is null and the page
names the session from its source, folder and time; nothing a session said is used.

**On screen.** A task's row in the list shows how many sessions worked on it and how long
ago the last one was active (nothing when there are none; the column is there only when the
repository has sessions at all), the count and the exact time on hover; a click opens the
task's sessions in a drawer, as does "Sessions…" in the row's menu and the count on the task's
page. A checkout on no branch has its own count. One line under the list leads to the
sessions with no usable branch and to the branches that are gone; the top bar's "Sessions"
leads to every session of the repository (`/repos/<id>/sessions`), by task, with no task, on
gone branches, or by checkout (sessions in no checkout now last). Only the counts are asked
for until someone opens a drawer or that page, and long lists keep only the rows near the
window in the page.

A session's row: a mark for its source (CC Claude Code, CD Claude Code Desktop, CX Codex, the
name on hover), its title or, without one, a name made of its source, folder and start
("Claude Code in app, Nov 20, 10:41"), where it ran (the folder's last part, the checkout's
name for a checkout; whole on hover, copied on click; struck through and marked "gone" when
it is not there), when it was last active there ("3 h ago", the exact time on hover) and any
flags (moved by hand, deleted in Desktop, archived, record gone). A click on its name copies
its resume command (shown whole on hover). Its menu ("…" or a right-click): copy the resume
command, open the folder in Finder (not offered when the folder is gone), copy the session
id, move it to another task of the repository (a dialog that narrows the branches as you
type) and, once moved, put it back where it was found. Opening the folder goes by the
session's key: the backend looks the folder up and runs `/usr/bin/open` on it, so the page
cannot have just any folder opened; in a self-test nothing is opened and the folder comes
back unopened.

Settings has the folders scanned (each with its source and whether it is there), adding one
(typed or chosen), stopping one, going back to the defaults, and the scan: running and how
far, or what the last one found (per source on demand), with "Scan now". Changing the
folders starts no scan.

What is shown follows by itself: when a scan finishes every session query is marked stale
(the one subscription to the scan status lives in `features/sessions/scan-status.ts`), and the
session queries are keyed by the repository's branches and checkouts as the overview last read
them, so a branch renamed or a worktree removed (which the watcher reports) asks them again,
while a file edited does not. They are not asked again on focus: focus starts a scan when one
is due, and its end refreshes them.

**Resume.** `cd <dir> && claude --resume <id>` or `cd <dir> && codex resume <id>`, quoted
for the shell, with `CLAUDE_CONFIG_DIR` or `CODEX_HOME` when the session came from another
configuration folder than the default. For Claude Code the directory is the one whose
project folder holds the transcript (where `claude --resume` looks). When that directory is
gone the command is still given, with `directoryExists` false: any other directory could
resume the agent in the wrong checkout.

## Data

- git state is read live on every view, whenever the window regains focus and whenever the
  watcher reports a change; nothing of it is stored.
- The database (`gitool.sqlite3`, SQLite) holds only what git does not have: registered
  repositories (by the path of their main checkout, and when they were archived, if they
  were), per repository and branch name a description and a status (to do, in progress,
  in review, blocked, done), settings (the git and gh paths chosen by hand, the PATH the
  login shell gave at the last launch, the session folders chosen by hand), the session
  index (sessions, the directories and branches each was in and when, the agents' files
  read and how far, Codex thread names) and sessions bound to a task by hand. Its schema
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

```sh
# the interface holding still, its motion and its keys, on a sample with 400 more branches
# (built afresh every run, with a long new file so a diff runs past a screen): the long list
# scrolled a frame at a time (its p95 frame time is printed against the 20 ms line, not
# judged), the scroll capsule on the list and over a diff, a branch added above and taken
# away while the list is scrolled (the same row under the same point), a click on a row and
# a pick from its menu (nothing scrolls; where the focus goes after a mouse close and after
# Escape), to a task and back with the list cached and evicted, ⌘[ / ⌘] / Escape and the
# mouse's side buttons, the shell inert under the drawer, Escape in a menu, the tabs' thumb
# gliding and standing still with less motion, the sidebar's spring, an inner box holding
# the wheel only while it overflows, a row of Settings opening on a click, typing that moves
# nothing. The runner adds and deletes a branch when the page asks (`ui-cue`).
node bench/ui-selftest.mjs /tmp/gitool-ui
```

Scripted events are not a person's: the side buttons, ⌘[ and the wheel are events the page
makes for itself, so the check shows what the page does with them, not that WebKit delivers
them (see docs/ui-magpie-reference.md for what has to be tried by hand).

### PASS, FAIL, INCOMPLETE, VOID

Every runner ends with one of four words. `PASS`: every check held. `FAIL`: a check did not
hold, or the run stopped on an error, and the report says which check or which step.
`INCOMPLETE` (watch, tasks): the run went through but a part that needs something it did
not have (the window drawn for a scroll position) is listed as `skipped`. `VOID`: the window
stopped being drawn (the screen went off or locked, or the window was covered), so nothing
after that could be judged; the run ends within seconds instead of waiting out its limits,
says at which step frames stopped, and exits with 3. A failure decided before frames
stopped still makes it `FAIL`. A launch during which the machine slept (the lid closed:
the runner's own once-a-second beat stopped for more than 10 s) and then stopped (no
report in time, or a wait that ran out) is `VOID` too, its error kept as
`errorWhileFrozen`; checks it saw fail stay failures, and the report lists the sleep as
`frozen`. A void run proves nothing either way: run it
again. The diff-view check, launched without a runner, reports `void` the same way and the
app exits with 4.

A page that waits on frames (src/bench/frames.ts) gives up after 5 s without one. A check
that failed within a second of a gap of more than a second without frames is listed as
`unjudged`; when every failure is, the run is `VOID`, otherwise `FAIL`.
`GITOOL_SELFTEST_BLACKOUT=<start ms>+<length ms>` hides the window for a while to try this
without touching the screen: `4000+60000` hides it 4 s after it is first shown, for a minute;
a start of `0` opens it hidden. The start has to come before the launch would have ended:
on an idle machine the diff-view check and each of the tools runner's launches finish in
under 4 s, so a blackout at 4000 ms never happens there; `300+60000` does. The tools runner
passes it on only to the launch named in `GITOOL_SELFTEST_BLACKOUT_PHASE`, if set. Outside
self-test mode the variable is never read.

Runners read the app's output line by line: a cue or the result line cut across two reads
is put together before it is matched.

To look at a diff by hand, run the app and open the route `/diff?repo=/absolute/path`.

The pages can be looked at without anyone at the window: `shots` walks every page on a
synthetic sample (built in the system temp folder, with a fake login shell, so no real
path shows), in both colour schemes, with the states shown on demand (row menus, a right-
click menu, tooltips, the hover card, drawers, dialogs, empty and error states, long names,
the scroll capsule, the segmented control on another tab, the Appearance settings, and the
session pages: counts, their tooltip, the drawer, a row's menus, the move dialog, a moved
session, a folder that is gone, the sessions page's four views, Settings' session folders,
the last scan and the defaults), and saves a picture of each from the window's own web view (WebKit's snapshot, not a screen
capture: no Screen Recording permission, and an unfocused window works). The session folders
in Settings are synthetic in every launch: empty ones in the first three, and in the session
pages' launch the sample's, with a synthetic home folder so the defaults pictured are
synthetic too. Neither `:hover`
nor keyboard focus can be produced from the page (the window is not the key window, and
WebKit does not count a script's focus as the keyboard's), so the pictures show what open
menus reveal, never a focus ring; the snapshot also leaves out the blur behind popovers. It writes the pictures, `index.json` and an
`index.html` to look through. `GITOOL_SELFTEST=snapshot` saves one picture (`snapshot.png`,
of the route in `GITOOL_SELFTEST_ARGS`, the home page by default) into the folder named by
`GITOOL_SELFTEST_SHOTS`, to see that capturing works.

```sh
node bench/shots.mjs /tmp/gitool-shots
mkdir -p /tmp/gitool-shot && GITOOL_SELFTEST=snapshot GITOOL_SELFTEST_SHOTS=/tmp/gitool-shot ./target/release/gitool
```

```sh
# agent sessions: scan roots pointed at synthetic Claude Code, Desktop and Codex folders (the
# defaults are never scanned in a self-test), the scan's counts, every task and location
# group, binding by hand, a rescan that reads nothing; then the runner grows, deletes, adds,
# compresses and removes things and a second launch checks that only what was added is read
# and the groups follow. Builds its sample afresh every run. Needs no animation frames.
node bench/sessions-selftest.mjs /tmp/gitool-sessions

# the session pages on screen, one launch, with a synthetic home folder and a fake login
# shell: the task list's counts and leftovers (and no full list asked for), a task's drawer
# (names, marks, times, folders), each row's menu and its right-click twin (copy the resume
# command and the id with the clipboard replaced, open the folder with the opener replaced and
# the backend's answer checked), moving a session by hand and putting it back, the
# repository's sessions in each view, the counts following a scan, a renamed branch and a
# removed worktree without a reload (the runner changes the sample on `sessions-ui-cue`),
# Settings' folders (add, refuse a relative one, stop, the defaults and back) and Scan now;
# then a repository with 2,000 sessions (`--bulk <n>` for another number): the time to its
# counts and its first rows, the list's size, the rows and elements in the page at its top,
# middle and end, the biggest task's drawer, coming back to the list where it was left, and
# nothing asked again while nothing changes. Put the sample under the system's temporary
# folder; the runner deletes its database afterwards.
node bench/sessions-ui-selftest.mjs "$TMPDIR/gitool-sessions-ui"
```

`node bench/make-sessions-sample.mjs <dir> --bulk-sessions <n>` adds a repository of its own
(`repos/big`: 40 task branches, three linked worktrees) with `<n>` more synthetic sessions;
without the flag the sample and its manifest are what the `sessions` self-test expects.

To time the session index: `query` writes 20,000 synthetic transcripts (40 repositories,
one with a quarter of them), scans them and times the per-repository query; `scan` scans the
default roots (your own agents' folders, read only) into the database folder you name,
twice, and prints counts and timings only. Delete that folder afterwards.

```sh
cargo run --release -p gitool-core --example sessions -- query /tmp/gitool-sessions-query
/usr/bin/time -l cargo run --release -p gitool-core --example sessions -- scan /tmp/gitool-sessions-data
rm -rf /tmp/gitool-sessions-data
```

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

Its last line is the verdict, and so is its exit code: `diff benchmark: FAIL: …` (exit 1)
names each product view (`view, …`) that missed a target and which; `diff benchmark: PASS`
(exit 0) when both product views met every target. The scaffolding control is a reference
measured in the same session, not a product: when it alone misses, the run passes and the
line says so (a busy machine usually shows in the control first, and the product views met
their targets in that same session).

The benchmark scrolls by setting `scrollTop`, with no wheel event, inside a page of its own.
What the app does on each wheel event, and the shell around a task's diff, are measured by
the `wheel` self-test: the base task of the same sample on the task page (sidebar and top bar
mounted), scrolled a frame at a time with a wheel event on a deep code row each frame, once
as the app is and once with the marking of inner scrollers taken away (`--all` also takes
away the reader's watch and the dialog observer, one at a time and all together). Its frame
times are reported, not judged:

```sh
node bench/wheel-selftest.mjs /tmp/gitool-bench-sample [--rounds 2] [--all]
```
