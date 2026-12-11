# What gitool does, part by part

The README says what gitool is and what it will not do. This is the long version: each part of
the app, what it reads and writes, and why it behaves as it does. Building, releasing and
testing it are in [development.md](development.md).

A macOS desktop app for a small team to see, per repository: which branches
exist, where each is checked out, what changed, and which agent sessions worked on it.

Status: repositories, branches and their changes. Add a repository from the sidebar; its
page lists every branch with where it is checked out (main checkout, a linked
worktree, or nowhere), its uncommitted-change counts, how it stands against its upstream
and the base branch, and a note you can edit (in the branch's drawer, "Details and note…" in its
row's menu, or on the branch's Info tab). A branch's page is a top bar and a row of tabs: its
checkout's uncommitted changes as one list with a tick on every file, run of changed lines and
line (ticked is what the next commit takes; see "Staging and committing"), and what its branch
committed since it left the base. What is on screen follows changes made outside the app (see
"Watching" below). Each branch also says which agent sessions worked on it (see "Agent sessions" below):
how many and when the last was active on its row, the sessions themselves in a drawer and on
the branch page's Sessions tab, and every session of a repository on a page of its own. The Info
tab has the note and the facts (where it is checked out, its changes, the base, the upstream,
the last commit). Fetch, pull, push, merge and opening a
pull request are in each branch's menu (see "Operations" below); ticking files, runs of lines,
single lines and permission changes, and committing, are on its Uncommitted tab.

Archiving a repository (Archive, in its row's menu in the sidebar) takes it out of the
sidebar: it moves to the archive (the entry at the bottom of the sidebar), keeps its notes,
and is no longer read from git.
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
a right-click on the row opens the same menu; a menu or a select opens and closes when the
mouse button comes up, as Magpie's do, and pressing one shrinks what is inside it, never the
box its popup is placed against; a fold's toggle, as wide as its line, does the same), a branch's details in a card on hovering its
name and in its drawer, an error as one line with git's own words under "Details". What a
menu item did (a copy, say) is said in a pill at the foot of the window. On a row of the branch
list (a branch's, or a checkout's on no branch), of the Commits tab and of a list of sessions, a
press anywhere that is not one of the row's own controls (its padding, the room between its
parts, words and marks that only have a tooltip) is a press on its name, which opens
the branch, the checkout, the commit or the session (`src/components/row-press.ts`, in
`MenuRow`); the row has no cursor or tab stop of its own, and the keyboard goes to
the name as before. Such a row, and only such a row (one with a name to press), takes a faint
ground under the pointer, the file rows' own, as wide as the row and cut by its card's corners;
it is not kept while the row's menu is open. Not passed on: a press on a control (a link, a button, the path, the "…"),
one that began on a control and was let go beside it, the second click of a double click, a
click with a modifier key, and a click inside what the row opened (its menu, a hover card); a
session whose name cannot open it takes no press. Motion is short
and eased, and off when macOS asks for reduced motion. In a diff, the name of the file the top of the view is
in stays in a bar fixed over the top (`src/features/diff/TopFileBar.tsx`): the viewer's own
header of that file, drawn by the viewer's single-file component with no lines, in the viewer's
header slot made to stick with no height. The viewer's own headers no longer stick (one that
sticks is drawn with its file, and it went missing or out of place whenever scrolling outran the
drawing). Which file the bar names follows the scroll position by the viewer's own places for
the files (a binary search on each scroll event, set only when it changes): a file's own header
reaches the top just as the bar takes its name, and lies exactly under it. The first file's
header is at the top before any scrolling (the viewer's 8px above it is turned off,
`DIFF_LAYOUT` in `src/features/diff/options.ts`), under the bar. A line scrolled to stays clear
of the bar (the viewer leaves a header's height above it, as it did for its sticking headers). A file's header, and so the bar, is 36px
high, as high as the list's header row beside it ("N files"), so that their bottom lines are one
line across (`FILE_HEADER_HEIGHT` in `src/features/diff/options.ts`, which the viewer is told
and its header is drawn at; it must equal that row's height).

The changed-file lists beside a diff (`src/features/diff/FileList.tsx`, and
`src/features/staging/StagingList.tsx` with its ticks) show each file's type icon, and switch
between a tree of folders and a flat list (the switch at the right of their heading, kept on
this machine, a tree by default). In the tree, a folder holding nothing but one folder is one row
with it (`crates/doc-extract`); folders fold, and stay folded while that diff is open. In the
Uncommitted list a folder has a box of its own, for every file in it at any depth. The type
icons are Symbols' (miguelsolorio/vscode-symbols, MIT), drawn as images from
`public/file-icons/` with the licence beside them; `scripts/file-icons/update.ts` copies them
and writes the table of names and extensions (`src/features/diff/file-icons.json`) from one
fixed commit of it, and with `--check` says whether what is in the repository is still what it
would write. They are the only icons not from Nucleo besides the brand marks of the session
sources.

```sh
node scripts/file-icons/update.ts            # download the commit, copy the icons, write the table
node scripts/file-icons/update.ts --check    # compare with what is in the repository
```

## Content security policy

The page runs under a content security policy, written in one place: `app.security.csp` in
`src-tauri/tauri.conf.json` (the release configuration leaves it alone; `tests/csp.test.ts`
checks both). Tauri sends it as a header with every HTML file it serves and adds to `script-src`
a hash of each script file of the build. What it allows:

- `default-src 'none'`: whatever is not named below (fonts, media, manifests) is refused.
- `script-src 'self' 'wasm-unsafe-eval'`: the app's own files, and compiling WebAssembly, which
  the diff highlighter and the word diff do (`@pierre/highlights`, `@pierre/patches`). No inline
  script, no `eval`.
- `style-src 'self' 'unsafe-inline'`: the stylesheet, and the styles libraries write inline:
  `@pierre/diffs` puts the token colours in `style` attributes and its theme and the line marks
  in `<style>` elements of each diff's shadow root, Base UI a `<style>` in a select's popup.
- `img-src 'self' data: https://avatars.githubusercontent.com`: the file type icons, the masks
  drawn from `data:` (the ticks in a diff's line numbers; the self-tests' synthetic avatars) and
  GitHub's avatars (`AVATAR_HOST` in `crates/gitool-core/src/avatars.rs`), the only address
  outside the app the page loads anything from.
- `connect-src ipc://localhost`: Tauri's calls to the backend; the page fetches nothing else.
- `worker-src 'self'`: the highlighting and Markdown workers.
- `object-src`, `base-uri`, `form-action`, `frame-src`, `frame-ancestors`: `'none'`.

The workers have a policy of their own. A worker loaded from an address runs under the policy
of its own script's response, not the page's (the page's does not reach it, on this WebKit
too: see the control below), and Tauri gives a policy to HTML files only; so
every other file the app serves its web view gets `default-src 'none'; script-src 'self'
'wasm-unsafe-eval'` (`POLICY` in `src-tauri/src/worker_policy.rs`, the one place it is written):
the app's own scripts, which includes the grammars and themes the highlighter loads on demand,
and compiling WebAssembly; nothing else, no connection either (the workers fetch nothing, their
WebAssembly is inlined). On a stylesheet, a picture or a script the page loads, a policy has no
effect. A response that already has a policy (the page) is left exactly as Tauri made it.
Tauri's only hook on what it serves is a web view's `on_web_resource_request`, so the window is
not created from `tauri.conf.json` by Tauri but by the app at the start of `setup`, from the same
configuration (`claim_windows`, `create_windows`); any other web view must be built the same
way. `tests/csp.test.ts` checks the workers' policy: nothing wider than the page's, directive by
directive.

`pnpm tauri dev` loads the page from Vite's server, not through Tauri, and Tauri applies the
policies (and a `devCsp`, had it one) only to what it serves itself: in development neither the
page nor the workers have a policy, and a violation shows only in a built app.

Self-tests see every violation in the page. In self-test mode only, the app puts a script into the page
before it is parsed (`src-tauri/src/selftest-csp.js`); of each violation it keeps the directive
and where the blocked thing came from (scheme and host, never the whole address). Each is
logged as `[page] policy violation: …`, every report carries `policy` (the count and kinds, how
the report reached the backend, the policy as served), and `findReport` in `bench/launch.mjs`
fails, for every runner, a launch with a violation, one that does not count them, one served
without a policy and one whose calls fell back from Tauri's `ipc:` protocol to postMessage.
Each launch prints a `[policy]` line. `ping` proves the watch works: an image the policy refuses
(`https://csp-control.example.invalid`, never put in the page) is recorded and not counted, one
of the app's own loads. `branches` checks that a small diff is highlighted by the workers and
that the page can compile WebAssembly.

A violation in a worker is fired at the worker, not the page. Every worker of the app's own
imports `src/lib/worker-policy-watch.ts` first, which tells each one, cut down the same way, on
a `BroadcastChannel` the page listens to in self-tests; it is counted with the page's (and named
`… in the highlight worker`). **On the WebKit of macOS 27.2 no violation in a worker reaches
its scripts** (seen in `ping`, 2026-12-09): what the policy refuses is refused, but no
`securitypolicyviolation` event is fired at the worker and its `ReportingObserver` gets no
report. So a real worker's violation shows there only as what it breaks (a diff left without
colour in `branches`, a message shown as plain text in `commits`); the watch stays for an engine
that fires them. Workers start only through `startWorker` (`src/lib/workers.ts`, by name), and
every report lists the ones started; the app adds how many files it served with the workers'
policy and whether each started worker's script was one of them, and `findReport` fails a launch
in which no file got it or a worker's script did not.

`ping` has the workers' control too (`src/bench/policy-worker.ts`): `eval`, `new Function` and a
fetch of its own script (all of which work in a worker without a policy) must be refused, a
fetch and an `import()` of the control address too, while compiling WebAssembly and importing a
chunk of the app's own must work. That the refusals come from the workers' own policy was seen
on 2026-12-09 in one `ping` with it switched off (`stamp` made to return at once): the three
worked there, everything else ended as with the policy, the page heard nothing either time,
and the launch failed on the control and on the scripts served without the workers' policy. The way a violation would travel is proven apart from the
engine: the control dispatches a violation event of its own (blocking
`https://csp-probe.example.invalid`), which must be heard in the worker and reach the page on
the channel. Once the engine fires any real violation at the worker, every kind the control
caused must be heard, enforced and told to the page; when it fires none, the report says so
(`workerEvents`, and the end of the `[policy]` line) without failing. The control's violations
are not counted; the verdict is a pure function (`src/bench/worker-control.ts`) whose tests show
it fails a worker without a policy and a channel that does not carry the probe.

To let the page load something from another address: add it to the directive in
`tauri.conf.json` and to the allowed addresses in `tests/csp.test.ts`, for a picture also to
`allowed_picture` in `avatars.rs`, and say why in `docs/requirements.md`. A library that needs
inline scripts or `eval` does not run here; look for another way rather than loosen `script-src`.

## Languages

The interface is in English or Simplified Chinese, chosen in Settings → Appearance → Language
(System, English, 简体中文; kept in the web view's local storage like the colour scheme). System
means Chinese when the system's first preferred language is any Chinese, English otherwise.
Switching changes the page at once, without a reload. The words come from `src/i18n/en.ts`
(the source) and `src/i18n/zh-Hans.json` (translated from it by Codex and reviewed; see
`docs/i18n.md` for how to add a text and how translations are made and checked). Every page's
own words are translated, the staging and commit interface included. Not translated yet: the
sentences the core writes (operation previews, refusals, git's own errors), shown as they are,
and the native menu bar. Tests and self-tests always run in English.

```sh
node scripts/i18n/export.ts --out <dir>          # entries without Chinese, in batches
scripts/i18n/translate.sh <dir>/batch-01.json <keep-dir>   # Codex, read-only, audited
node scripts/i18n/merge.ts <keep-dir>/out.json --batch <dir>/batch-01.json
node scripts/i18n/table.ts <keep-dir>… > table.md          # the review table, latest notes
```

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

A checkout's list of uncommitted changes on screen is read again too, except after a change of
its index alone that the list already shows: a tick, which the staging controller reads back
itself. The watcher says when nothing but a checkout's index changed in a burst, with a stamp of
what the index holds then, and every list read carries the stamp of the index it was read from
(the same before its first read of the index and after its last, or none). The stamp
(`crates/gitool-core/src/index_stamp.rs`) is taken from the index file's entries (path, mode,
object, stage, the flags that change what git reports), not its times or size: a `git status`
that only refreshes file times keeps it, two changes within one second do not. Files changed
too, refs moved, a merge, rebase, cherry-pick, revert or bisect starting, moving on or ending
(its markers in the checkout's git directory, the ones the list reads: what can be ticked
changes with them, the index need not), events lost, a split index, a stamp that differs or is
missing: read as before. A report that comes before the controller's own read still costs both
reads.

gitool's own reads never cause a refresh: git runs with `--no-optional-locks`, and in the
git directory only the files git writes when something changed count. Writes to ignored
files (builds, installed dependencies) cause none either: `git check-ignore` sorts them out,
and folders it reports ignored are remembered so later events under them are dropped as
they arrive. Watching follows repositories being added, archived, restored or deleted,
worktrees added or removed outside the app, and a folder going missing or coming back.

## Agent sessions

gitool links each branch and checkout to the Claude Code, Claude Code Desktop and Codex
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

**Which branch and location.** Worked out on every query against `git worktree list` and the
branch list, never stored, so repositories added later, worktrees removed and branches
renamed show as they are now. A session's directory belongs to the checkout that is its
longest prefix (Claude Code puts worktrees inside the main checkout), unless it lies in
another registered repository nested inside. Its branch is the one it recorded there. A
directory inside the main checkout that no longer exists (a removed worktree) still belongs
to the repository, and to the branch it names, but to no location. GitButler's
workspace branch, a detached `HEAD` or no branch at all name none: such sessions are only placed
by directory (in a linked worktree a detached `HEAD` or no branch takes the worktree's
branch; GitButler's workspace branch never does). Branches recorded but gone are
listed separately. A session can be bound to a branch by hand (`sessionBind`); it then appears
there and nowhere else until unbound.

**Title.** Desktop's title, else Claude Code's custom title, its AI title or the older
summary line, else Codex's thread name. With none of these the title is null and the page
names the session from its source, folder and time; nothing a session said is used.

**On screen.** A branch's row in the list shows how many sessions worked on it and how long
ago the last one was active (nothing when there are none; the column is there only when the
repository has sessions at all), the count and the exact time on hover; a click opens the
branch's sessions in a drawer, as does "Sessions…" in the row's menu; the branch's page has them
on its Sessions tab, the count on the tab. A checkout on no branch has its own count. One line under the list leads to the
sessions with no usable branch and to the branches that are gone; the top bar's "Sessions"
leads to every session of the repository (`/repos/<id>/sessions`), by branch, with no branch, on
gone branches, or by checkout (sessions in no checkout now last). Only the counts are asked
for until someone opens a drawer or that page, and long lists keep only the rows near the
window in the page.

A session's row: a mark for its source (the tool's logo: Claude Code's, Claude's for Claude
Code Desktop, Codex's in the text colour; the name on hover), its title or, without one, a name made of its source, folder and start
("Claude Code in app, Nov 20, 10:41"), where it ran (the folder's last part, the checkout's
name for a checkout; whole on hover, copied on click; struck through and marked "gone" when
it is not there), when it was last active there ("3 h ago", the exact time on hover) and any
flags (moved by hand, deleted in Desktop, archived, record gone). A click on its name opens
the session where it was started, as "Open session" below does, when it can be opened now (its
record still there, and for a terminal its folder); otherwise it copies the resume command. A
press anywhere else on the row but its folder and its "…" opens it too, where the name opens
it; where the name copies (and on another machine's rows) it does nothing. The name's tooltip shows the
title and the resume command whole and says what a click does. Its menu ("…" or a
right-click): "Open session" (first, and only for the sessions that can be opened; the row's
mark already says which tool a session is from, so the item does not name the app or the
terminal), copy the
resume command, open the folder in Finder (not offered when the folder is gone), copy the
session id, move it to another branch of the repository (a dialog that narrows the list as
you type) and, once moved, put it back where it was found. Opening the folder goes by the
session's key: the backend looks the folder up and runs `/usr/bin/open` on it, so the page
cannot have just any folder opened; in a self-test nothing is opened and the folder comes back
unopened.

Opening a session's drawer puts the focus on the drawer, not on its first row (Tab goes on to
it); and no tooltip opens on a focus that follows a click, only on hover and on keyboard focus.

**Open session.** Where a session goes is decided by where it was started (`opensWith` on each
session; `sessionOpen` takes the session's key and nothing else):

| Started in              | Opens in                                                           | How                                             |
| ----------------------- | ------------------------------------------------------------------ | ----------------------------------------------- |
| Claude Code Desktop     | Claude Desktop                                                     | `/usr/bin/open -u claude://resume?session=<id>` |
| Codex                   | the Codex app (or the ChatGPT desktop app, which keeps the scheme) | `/usr/bin/open -u codex://threads/<thread-id>`  |
| Claude Code, a terminal | the terminal chosen in Settings, running its resume command        | `/usr/bin/open -a <the app> <script>.command`   |

- Claude Desktop's link takes the id `claude --resume` takes (Desktop's index calls it
  `cliSessionId`, not its own `local_<uuid>`). It is not a documented interface: the owner found
  that it opens the session in Claude Code Desktop, and Claude Code's documentation mentions it
  only in the example of one error message ("Couldn't open Claude Desktop"), with no
  parameters, versions or promise that it stays; it looks like what `/desktop` and
  `claude --desktop --resume <id>` hand to Desktop, which is a guess. What the documentation
  says of continuing a session in Desktop: it needs a Claude subscription sign-in; a session
  open in another terminal or still running in the background is not moved over; Desktop
  continues the same session, not a copy.
- The Codex app's link is documented (the Codex app's Commands page, "Deep links":
  `codex://threads/<thread-id>`, "A local chat"), and Codex's own `/app` opens it. The thread
  id is the `id` of a rollout's `session_meta` line, the id indexed here.
- Offered only for an id that is a UUID (the link is made in the backend from it, so nothing
  else can get into it) and for a session whose resume command names no `CLAUDE_CONFIG_DIR` or
  `CODEX_HOME`: the link goes to whichever app registered the scheme, which would not know a
  session another configuration folder keeps (a second Desktop started with
  `CLAUDE_CONFIG_DIR`, say). A Desktop session whose transcript was never found counts as one of
  `~/.claude`, as for its resume command. Greyed out once the record is gone.
- In a self-test nothing is opened and the link comes back unopened; under `cargo test` the
  opener refuses. The status pill says to which app it was handed, or why not: "no app opens
  claude:// links (not installed?)" (or codex://) when `open` fails with LaunchServices' -10814
  (the error the documentation shows for a Mac without Desktop), otherwise `open`'s own words
  without the link or the id.
- A terminal (`crates/gitool-core/src/terminal.rs`): Terminal (the default), Warp, iTerm2 or
  Ghostty, chosen in Settings (kept in the database; the page sends one of those four, never a
  path). Each is looked for in its usual place (`/System/Applications/Utilities/Terminal.app`,
  `/Applications/Warp.app`, `/Applications/iTerm.app`, `/Applications/Ghostty.app`) when
  Settings or "Open session" asks, never at startup, and launched by that path. The core writes
  the session's resume command (the one the row shows, `CLAUDE_CONFIG_DIR` included) into a
  script of its own in `$TMPDIR/gitool-resume` (a folder only its owner can enter; the script
  readable and runnable by its owner only, under a random name with nothing of the session in
  it) and has `open` give it to the terminal, as a double-click in Finder would. The script
  deletes itself first, then runs the command in the person's own interactive shell
  (`exec "${SHELL:-/bin/zsh}" -i -c '<command>'`), so `claude` is found as when they type it,
  aliases and functions included. The app never deletes a script it has just handed over;
  scripts left unrun for an hour are deleted the next time a session is opened in a terminal.
  No AppleScript, no terminal's settings folder, no URL scheme. Warp documents opening a
  `.command` file ("Files and links", Scripts); that it runs one in the script's folder with no
  question, iTerm2 asking "OK to run …?" and Ghostty "Allow Ghostty to execute …?" first are
  read in their sources only, and none of it has been tried by a test. Offered for a UUID id,
  greyed out when the record or the folder is gone; refused, with no other terminal used
  instead, when the chosen one is not installed ("Ghostty is not installed; pick another in
  Settings"). The pill names the terminal ("Handed the session to Warp"), never the folder,
  the id or the command. In a self-test no script is written and nothing is opened: the
  terminal and the command come back unopened, and the self-test's list of installed
  terminals is fixed (Terminal, Warp and iTerm2, not Ghostty).

Settings has the folders scanned (each with its source and whether it is there), adding one
(typed or chosen), stopping one, going back to the defaults, and the scan: running and how
far, or what the last one found (per source on demand), with "Scan now". Changing the
folders starts no scan. Then the terminal sessions started in a terminal resume in: a select of
the four, those not installed listed but not to be picked; one chosen before it was removed
stays chosen and says it is not installed.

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

## Operations

Fetch, pull, push, merge and opening a pull request are in `gitool-core` (`operations`): a
small fixed set with typed parameters, so that the page and later an embedded agent call the
same thing. Each has three steps.

- **Preview** reads and never writes: `git status` runs with `--no-optional-locks` (no index
  refresh, no lock an agent committing in that folder could trip over), and the merge
  prediction (`git merge-tree --write-tree`) writes its trees into a throwaway object directory
  under the system's temporary folder, with the repository's objects as an alternate, so
  nothing is left in the repository and the watcher sees nothing. It returns a title naming
  the branch and the folder ("Merge feat/login into main, in app"), what will happen in plain
  words, the exact commands (as a person would type them, without the options every git call
  shares), what stands in the way (the operation is then unavailable), warnings, the files a
  merge would conflict on, and the snapshot it read.
- **Confirm** is the page's (fetch skips it).
- **Run** takes the snapshot back, reads again and refuses, running nothing, when anything
  differs (the page previews again). Only one operation runs per repository at a time. Each
  command's output is passed on line by line (a progress line ending in a carriage return
  marked as such). A run ends done, refused, failed or cancelled, with git's or gh's own
  words kept. Steps that use the network can be cancelled; every step is stopped after 300 s
  (SIGTERM to its whole process group, SIGKILL 3 s later).

Nothing waits for a person: every command runs in a session of its own (no terminal, so ssh,
gpg's pinentry and hooks cannot open one) with stdin closed (the pull request's description is
the only input), and with `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=` (empty: no askpass program),
`SSH_ASKPASS_REQUIRE=never`, `GCM_INTERACTIVE=never`, `GIT_EDITOR=false`,
`GIT_SEQUENCE_EDITOR=false`, `GIT_MERGE_AUTOEDIT=no`, `GIT_PAGER=cat`, `PAGER=cat`, no
`GPG_TTY`. gh also gets `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`,
`GH_NO_EXTENSION_UPDATE_NOTIFIER=1`, `GH_SPINNER_DISABLED=1`, `GH_TELEMETRY=false`,
`DO_NOT_TRACK=1`, `NO_COLOR=1`, `CLICOLOR=0`, `GH_PAGER=cat`, `GH_EDITOR=false`, and never
an inherited `GH_HOST`, `GH_REPO`, `GH_FORCE_TTY`, `GH_DEBUG`. Hooks run as git runs them,
with the same PATH as every other git call, and their output is part of the stream. A commit
signing program runs as configured; one that hangs is stopped with the step.

What each runs (every git step also gets `--no-optional-locks -C <folder>` and the environment
above, but not the reads' `--literal-pathspecs` and `-c core.quotePath=false`, which git would
pass on to hooks):

| Operation                      | Commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fetch (repository)             | `git fetch --all --prune --no-prune-tags --no-recurse-submodules --progress`, in the main checkout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Pull (branch with an upstream) | `git fetch --no-prune --no-prune-tags --no-recurse-submodules <remote> refs/heads/<x>` (not for a local upstream); then, only if that shows a fast-forward: `git -c branch.<b>.mergeOptions= merge --ff-only --no-squash --no-autostash --no-overwrite-ignore refs/remotes/<remote>/<x>` in the folder where the branch is checked out, or `git fetch --no-prune --no-prune-tags --no-write-fetch-head . refs/remotes/<remote>/<x>:refs/heads/<b>` when it is checked out nowhere (FETCH_HEAD stays: it says when the remotes were last fetched). Diverged: says so, nothing else changes. Never a merge commit, never a rebase |
| Push                           | `git push --porcelain --progress --no-follow-tags --recurse-submodules=no [--set-upstream] <remote> refs/heads/<b>:refs/heads/<b>`: to the upstream when the branch follows its own name there; otherwise it is a first push (also for a branch made with `git switch -c feat/x origin/main`, which follows `origin/main`, and for one following a local branch): to `branch.<b>.pushRemote`, `remote.pushDefault`, `origin` or the only remote, under its own name, and afterwards it follows `<remote>/<b>`. Never forced; nothing goes to the branch it followed before                                                      |
| Merge                          | `git -c branch.<into>.mergeOptions= merge --no-ff --commit --no-squash --no-edit --no-autostash --no-overwrite-ignore --strategy=ort --no-strategy-option -m "Merge branch '<b>' into <into>" refs/heads/<b>`, in the folder where `<into>` is checked out. `<into>` is the local branch named like the base (`origin/main` → `main`, `origin/release/2.0` → `release/2.0`). Not offered when that folder has uncommitted changes to tracked files or something under way, or when conflicts are predicted (the files are listed). A merge that fails is aborted (`git merge --abort`) and the folder checked to be as it was   |
| Open a pull request            | the push above when the branch is not pushed or has unpushed commits, then `gh pr create --repo=github.com/<owner>/<name> --base=<base> --head=<x> --title=<title> --body-file=- [--draft]` with the description on stdin                                                                                                                                                                                                                                                                                                                                                                                                       |
| Stage, unstage (a checkout)    | per file, the index entry it gets: new versions put together from some lines are written with `git hash-object -w -t blob --no-filters --stdin` (several: `--stdin-paths`, from files in the temporary folder), entries set back to HEAD's or removed with `git update-index --add -z --index-info`, whole files taken from the folder with `git update-index --add --remove -z --stdin` (what `git add` does for them). Paths on stdin, never as arguments. No hooks, no network; a held `index.lock` fails the step once, with git's words                                                                                    |
| Commit (a checkout)            | `git -c i18n.commitEncoding=UTF-8 commit --cleanup=whitespace --untracked-files=no --file=-` with the message on stdin: only what is staged, the repository's hooks, identity and signing; never `-a`, `--amend`, `--allow-empty` or `--no-verify`                                                                                                                                                                                                                                                                                                                                                                              |

**Pull, keeping uncommitted changes** (`operations/keep.rs`). When, as last fetched, git would
certainly refuse a pull's fast-forward because it would overwrite uncommitted changes in the
branch's folder (only the cases tried against git count, see `keep::verdict`; anything else,
a folder that cannot be read or a prediction that cannot be made leaves the pull to git, as
before), the pull is unavailable and its dialog offers the pull that keeps them instead: the
same fetch, then `git -c branch.<b>.mergeOptions= merge --ff-only --no-squash --autostash
--no-overwrite-ignore <commit>` to the very commit the preview saw (git sets the changes aside,
fast-forwards, and puts them back with `git stash apply`, without `--index`, as the folder had
them). What is staged comes back with its content but not staged (a new file stays added); the
dialog warns of it. It is offered only when no staged content is missing from the folder (staged,
then changed again or undone: it would be lost), no file is staged as deleted while still in
the folder (`git rm --cached`: git's own autostash stops on it), there is no `git add -N` entry, conflict,
changed submodule or leftover `MERGE_AUTOSTASH`, git would run no post-merge hook (it runs while
the changes are set aside), nothing git does not track is in the way, every file changed on both
sides is a text file both only edited (no `filter` or `merge` attribute), and putting the
changes back is predicted to be clean. The prediction writes only into a
throwaway object directory and index: the folder's versions of those files as `git hash-object
-w --stdin-paths` stores them, a tree of the old tip with them (`read-tree`, `update-index
--index-info`, `write-tree`) and a commit on the old tip (`commit-tree`), which `git merge-tree
--write-tree` merges with the upstream (git 2.38 or later; older: not offered). When the fetch
shows the upstream moved on, nothing more is done. git exits 0 when putting the changes back
conflicts, so afterwards the run looks for unmerged files, a new stash entry and
`MERGE_AUTOSTASH`, and says where the changes are.

Pull request state is `gh pr list --repo=github.com/<owner>/<name> --state=all --limit=200
--json=number,state,isDraft,title,headRefName,headRefOid,baseRefName,url,isCrossRepository,updatedAt`
for the repository of `origin` (or the first other remote) on github.com, kept in memory only.
It is asked for when the page opens a repository (unless read in the last 5 minutes), after an
operation, on a manual refresh, and on focus when older than 5 minutes. A branch's pull request
is the newest one from the same repository (never a fork's) whose head is the branch's name
(a branch is only ever pushed under its own name), open before merged before closed. A pull request is opened in the browser by its number: the core
looks up the URL gh gave and refuses anything that is not https.

**Merged.** A branch reads as merged when its pull request was merged and the branch has not
moved since (its tip is the pull request's head commit), or when the base has every commit of
it and it had commits of its own: its tip came in through a merge commit (`git name-rev` names
it with a `^` from the base), or this clone's reflog shows it moved after it was created (it
was committed to, then fast-forward merged). A branch created at a commit of the base and never
committed to is not merged. Limits: a fast-forward merged branch without a reflog (expired, or
made by `git fetch`) reads as not merged, as does one checked out from a teammate's branch and
fast-forward merged without a commit here; a branch created at another branch's tip that later
came in through a merge reads as merged, and so does one moved by hand onto a commit of the
base. The base's local copy is never "merged".

**On screen.** The repository's top bar has **Fetch**: it runs at once, without asking; its
tooltip says when the remotes were last fetched (the newest `FETCH_HEAD` of the repository's
checkouts, so a fetch from a terminal or by an agent counts too); clicked while it runs, it
stops the fetch. Done, the status pill says so; a failure opens the dialog below with git's
words. A branch's row shows its pull request as a small mark (`#12`, its state as an icon, the
title on hover; a click opens it on GitHub) and `↑n ↓m` only when the branch was pushed and
differs from its upstream. A branch that does not follow its own name on a remote (made with
`git switch -c feat/x origin/main`, it follows `origin/main`) is "not pushed yet" and shows no
counts: its distance from `origin/main` is already how far it is ahead of the base. The row's
menu (and the branch page's "…") has **Pull**, **Push**, **Merge into `<branch>`…** and, in a
repository on GitHub, **Open pull request…**, or **Open #n on GitHub** and **Copy link** when
its pull request is open. What each would do is asked in one call when the menu opens; each
item has a second line from the start ("Checking…", then what it would do or why it cannot),
so nothing moves when the answers come, and one that cannot run is drawn faint with the reason
and still opens its dialog, where the whole reason is. The dialog's title names the branch and
the folder ("Merge feat/login into main, in app", never "the base"); then what will happen,
warnings, what stands in the way, the conflicting files, and the commands a fold away. While it
runs, the output is a fold away with its last line showing, and network steps have Cancel.
Done, the dialog closes and the status pill says what happened; refused, failed or cancelled,
it stays with git's or gh's words (copyable, paths shown short) and Try again. When a network
step fails because git could not sign in (it cannot ask for a password, a passphrase or a new
host key without a terminal), the dialog says to run the shown command once in a terminal and
then try again, with a button that copies it with a `cd` to its folder; for gh not logged in,
the command is `gh auth login`. A repository on GitHub whose pull requests cannot be read (no
gh, not logged in, no network) shows a faint struck-out "PRs" in its top bar, the reason on
hover; nothing else changes, and a repository not on GitHub never runs gh.

**Offline mode.** In `gitool-core`'s tests and in every self-test (any process with
`GITOOL_SELFTEST` set), every git command gets `GIT_ALLOW_PROTOCOL=file` (git refuses https,
ssh and git transports before connecting; local bare repositories still work as remotes) and
leaves out the global and system git configuration (`GIT_CONFIG_GLOBAL=/dev/null`,
`GIT_CONFIG_NOSYSTEM=1`), a gh that does not live under the system's temporary folder (or
`/tmp`) is refused before it starts (`--version` included), and an operation refuses to change a
repository outside those folders. Tests use local bare repositories as remotes and a fake gh
script; no test has run a real push or a real `gh pr create`.

## Commits

A branch's Commits tab lists what it has that the base does not, newest first, 50 at a
time; the history it shares with the base comes on demand below, a page at a time, and the
base's own branch lists its history. A row says the subject, the author, when, the short hash
(a click copies the whole one) and two marks: "not pushed" (not on what a push of the branch
would go to: its upstream when that has the branch's own name, else the remote it would push
to, else any remote; the same rule as the push preview) and "merge". The rest of the message,
the address and the exact times are in the hover card on the subject; the "…" menu (and a
right-click) copies the hash or the whole message and never changes anything. A click on a
commit (its subject, or anywhere on its row but its hash, its people and its "…") shows it over
the list (in the URL as `commit`): its subject, its people and time, the
message folded under them, and its changes in the diff view, a merge against its first parent
and a first commit against nothing; the way back (or Escape) finds the list where it was.
Everything is read-only (`git log -z`, `rev-list`, `for-each-ref`, `merge-base`). A list is read
again only when a tip it depends on moves (the branch, the base, the push target's branches),
never because a file changed; a commit's diff never reloads on its own.

A subject written as a Conventional Commit (`type(scope)!: description`,
`src/features/commits/conventional.ts`) shows its type as a small tag (the common types in
colours of their own, any other in an outline), its scope in quieter type and its `!` in red;
any other subject is shown as written, and copying, searching and the tooltip use it as
written. A commit's people are its author and the `Co-authored-by` trailers' names, read by git
(`%(trailers:key=Co-authored-by,unfold,valueonly)`, at most 20, each once): a row shows up to
three small faces and "+N", the top of a commit their names, and a hover or keyboard focus
shows who they are; a click on an address copies it. A face is first drawn without asking
anyone: an agent known by its address (`src/features/commits/person.ts`:
`noreply@anthropic.com` gets Claude's mark) or initials on a colour kept per address. The
picture of the GitHub account GitHub matched the address to replaces it once loaded (agents
too), and the card and the tip name that account; anything that goes wrong leaves the drawing.
The pictures come from the backend (`gitool-core/src/avatars.rs`, one `commit_avatars` call for
the faces of one moment, `src/features/commits/avatars.ts`). It asks GitHub by commit, never by
address: `gh api graphql` with the repository and up to 50 commit ids, for each the people
GitHub reads in it (`Commit.authors`: the author and the `Co-authored-by` lines) and their
account (`GitActor.user`: `login`, `avatarUrl`). No address is sent to anyone, and nothing goes
anywhere but GitHub through the person's own gh. Only commits on the github.com remote's
tracking refs are asked about; someone only unpushed commits name is looked for among that
remote's 2,000 newest commits. Nothing is asked without a github.com remote and a usable gh,
and a failure is quiet (gh is not run again for that repository for 2 minutes). The page loads
a picture straight from `https://avatars.githubusercontent.com` (the only host the core lets
through), with no referrer. What GitHub said is kept by address, in lower case, in
`avatars.json` in the app's data folder, not in the database: an account for 7 days (and for
30 days when asking again fails), "no account" for a day, 2,000 addresses at most; a damaged
file is read as empty. In tests and self-tests the core gives a picture it makes itself (a
`data:` SVG) instead, and the fake gh (`bench/fake-gh.mjs`) answers for GitHub. The
unfolded message is drawn from its Markdown (CommonMark with GitHub's tables, task lists,
strikethrough and bare addresses), with React elements made by the page: HTML is shown as text,
images are never loaded (their description stands in), only http, https and mailto become
links and a click copies them. The Markdown is read in a worker
(`src/features/commits/message-reader.ts`): micromark takes seconds for some 32 KiB texts, so
a message not read within 3 seconds is shown as plain text, and so is one of more than 20,000
parts (`MOST_NODES`); past 200 links the rest are shown as their words. The other trailers git finds at
the end of the message (`Signed-off-by`, `Refs`…) are listed under it with their keys as
written; "Copy message" copies the message as written, trailers and all.

```sh
# the first pages on a 20,000-commit repository made with git fast-import in a temporary folder,
# and looking through a remote's newest commits for a person none of them names
cargo run --release -p gitool-core --example commits
# what the commits self-test expects of bench/make-commits-sample.mjs's sample (pictures
# included, through its fake gh), without a window
cargo run -p gitool-core --example commits -- --sample <dir>
```

## Staging and committing

One list of a checkout's uncommitted changes: HEAD against the working tree, staged or not,
untracked files included (`DiffTarget::Uncommitted`, `git diff HEAD` with every option that
could change which lines count as changed pinned: no renames, git's default algorithm with the
indent heuristic, three lines of context, full ids on the `index` lines, no text conversion,
whatever the configuration says). Before the first commit it compares with the empty tree.
Staging changes neither this diff nor its fingerprint.

`staging::uncommitted` says, for each file of that list, whether nothing, part or all of it is
staged, read from the real index: what an agent or a terminal staged shows the same way. A text
file whose content changed is staged line by line: a removed line by its number in HEAD's
version, an added line by its number in the working tree's. Which lines are staged is only said
when HEAD's version with exactly those lines changed is, byte for byte, the index's version;
otherwise (staged, then the file changed again in a way that took back something staged) the
file is staged and unstaged whole, and says why. New, untracked, deleted, binary, renamed (a
deletion and an addition: no renames), permission-only, symbolic-link, submodule and
kind-changed files are whole-file only too. A file whose content and permissions both changed
has its lines and its permission change staged apart. Changes staged that the list no longer
shows (staged, then changed back) are listed apart, and the commit preview lists them as well.
Each file carries a fingerprint (HEAD's, the index's and the working tree's versions); a stage
names its files with it and is refused when a file is no longer what the page read. Up to 64
runs of staged lines come with each file; a file with more has them from `staging::staged_lines`
(two bytes per run in its compact form).

A stage or unstage (`Operation::Stage`, `Operation::Unstage`) picks whole files, changed lines
(as spans of one side) and the permission change. What lines mean is what editing a hunk in
`git add -p` means: a removed line not picked stays, an added line not picked is left out. Every
version is compared as git stores it (after `core.autocrlf`, `eol` and clean filters), so
picking every line of a file stores the blob `git add` stores; the working tree is never
written. A pick that would put a line after one without a line end (a file's old or new last
line) is refused with the reason. They go through `operations::preview` and `operations::run`
like every other operation; `operations::run_now` does both, for staging without a
confirmation. Committing (`Operation::Commit`) is previewed and confirmed: the preview names the
branch, the identity, the signing, every staged file with its lines added and removed, the hooks
that will run and the command. A hook's output streams as any step's; a hook that fails stops
the commit and its words come back; a hook may change files or what is staged, and the result
names the commit made. Like a merge, a commit cannot be cancelled and is stopped after 300 s.

| State                                | Stage, unstage | Commit  |
| ------------------------------------ | -------------- | ------- |
| A merge, rebase, cherry-pick, revert | refused        | refused |
| A bisect                             | allowed        | refused |
| Unresolved conflicts                 | refused        | refused |
| Detached HEAD                        | allowed        | refused |
| No working tree (a bare repository)  | refused        | refused |
| No commit yet                        | allowed        | allowed |
| Nothing staged, or an empty message  |                | refused |

```sh
# stages, unstages and commits on synthetic repositories in the temporary folder, checks each
# result against git, and times the calls (a 50,000-line file, 500 changed files, 500 untracked
# files)
cargo run --release -p gitool-core --example staging
```

**On screen.** A branch checked out somewhere has an **Uncommitted** tab (it replaced Unstaged and
Staged): the diff above, HEAD against the files (`kind: "uncommitted"`), and beside it the
core's list (`staging_uncommitted`), one row per record (keyed by path, `path#2` for the second
record of a path: a deletion staged while the file is still there), not the diff's own file
list. It is listed by path, untracked files among the others, so a file ticked whole (which
leaves the untracked files for git's own list, see below) keeps its row's place. Ticked is what the next commit takes; a tick stages in the real index, so what an agent
or a terminal staged shows ticked too.

- A file's box in the list: ticked, partly (some of it) or not; a click stages the whole file
  (`Pick::File`), or unstages it when it is all staged. A file the core reads only whole (new,
  untracked, deleted, binary, permissions only, a link, a submodule, changed kind, staged then
  changed back, a conflict) shows no hint of it (the owner asked for none; the core's reason is
  kept on the row as data only). A file with unresolved conflicts has the conflict's mark (a
  warning triangle, its words on hover) in place of its box, and is not counted as staged in the
  bar. Every text file's row comes with its lines added and removed, the same as its header in
  the diff says, an untracked file's too: the core counts its lines as its patch is made
  (`untracked::COUNTED_BYTES`), none for a binary or empty one or one over the diff's 1 MB
  limit, whose patch is its header alone until it is opened. The list has one row per file and
  does not open: runs and
  lines are ticked in the diff. A press anywhere else on a file's row (its icon, its name, its
  counts, the room around them, above and below its box) brings the file to the top of the diff;
  the rows of the staged changes the files no longer show have nowhere to go and take no press.
- The diff's gutter is drawn as GitHub Desktop draws it (the owner's reference). Each changed
  line's number is a switch: the accent with a tick (Nucleo micro `check`) when the line is
  staged, grey when not (grey, not the diff's green or red, as the owner asked; the code beside
  keeps its green and red). Pressing a number switches that line at once (no line paired with
  it); dragging over others with the button down gives every changed line from the pressed one
  to the one under the pointer, in the diff's order, the same new state, and coming back shrinks
  that again down to the pressed line, which stays switched (the owner's words: “应该鼠标按下就
  切换，拖动再回到原点，切换状态不恢复”). One stage or unstage goes when the button comes up;
  until then, and until it is through, the lines are drawn as they will be (an attribute set on
  the cells drawn, nothing laid out again). A drag stays in its file and does not scroll the
  diff; let go outside its file, cut short by the window losing focus or being hidden, a
  cancelled pointer or Escape, it sends nothing and the lines go back, and so does one whose
  diff was read again while the button was down (`src/features/staging/drag.ts`). The click the
  browser adds after the press is not a second tick.
- A strip at the left edge of each run of changed lines (a run is removed lines then added lines
  with no unchanged line between: what the core's blocks are), 12px wide along all its lines,
  stands for the run; each line's piece is as that line stands, the accent when staged, grey when
  not, so a run all staged is one coloured bar and a run partly staged a broken one (no glyph on
  it: in the dark scheme a small tick or minus was all that told them apart). A 2px line of the
  card's colour sets it off from the number cell, so it reads as a handle. A click on it (its
  first 16px) ticks the rest of a run partly ticked and unticks one all ticked.
- A file the core reads only whole (a new, untracked or deleted file, one staged then changed
  back) is one run in the diff: its numbers and its strip are the accent when it is all staged,
  a pale accent when partly, grey when not; its strip, a click on any of its numbers or a drag
  over them ticks or unticks the whole file (`Pick::File`). A file staged then changed again in a
  way that takes back something staged (what is staged matches none of its lines as they are
  now: the core's reason "unreproducible") has a row of words above its lines saying so, and
  that a line number stages the whole file as it is now and unstages it again; no other file
  read only whole has it.
- There is no tick box on the right (the owner: “不要用checkbox，可以在文件标题下放一个占位空间，左侧和普通文本一样”).
  A file with no lines to click (a binary file, permissions only, an empty file added or
  removed) gets one stand-in row under its title: a changed line the diff object is given
  before the viewer has it (`src/features/diff/placeholder.ts`, made in
  `src/features/staging/stand-in.ts`), so its left side is a line's own (the same strip and
  number cell, no number shown) and it is a whole file's switch like any line of such a file;
  where the code would be it says what the file is ("Binary file", "Permissions 100644 →
  100755", "Empty file, added"), and the header's own note for the file is left out so it is
  said once. The file's title lines up with every other. Links and submodules have real lines,
  so they get no stand-in. A file whose content and permissions both changed has a row of its
  own for the permission change, right before its first row, its left side drawn like a whole
  file's switch and its text the change: a press switches the permission change alone, drawn
  at once. That row is injected through the renderer (`getUnifiedInjectedRowsForLine`,
  `getSplitInjectedRowsForLine`, which the library asks a renderer for), so when the file's
  first hunk starts below its first line, the bar of the unchanged lines above it comes first.
- The gutter, the stand-in rows and the permission row are drawn through undocumented hooks of
  `@pierre/diffs`, which is therefore pinned to an exact version (see
  `src/features/staging/line-marks.ts`: check the hooks before upgrading); tests fail when they
  are missing, and without them at run time there are no stand-in rows and no permission row:
  the page offers whole files in the list only (a permission change then goes with its file)
  and says so.
- Shift ticks a range, from the last click without Shift (the anchor) to this one, and gives
  every part of it what the anchor's click did (ticked, or unticked), as Shift does in a list of
  mail or files. A file's box with Shift: every file between, in the list's order. A run's strip
  with Shift: every run between, in the diff's order and across files, a file only ticked whole
  counting as one run (it is taken whole). A number with Shift: every changed line between, in
  the diff's order, in the anchor's file (from a line of another file it is a click of its own;
  after a drag the anchor is where it ended). A range is one stage or unstage of all its files,
  parts already as wanted left out; a file read by lines whose diff on screen is older than the
  file is left out, the bar says so, and the diff is read again. Shift after a click of another
  kind is a plain click.
- Staged changes the files no longer show are listed at the end ("Staged, not in the files",
  each with the core's words, a box to put back HEAD's version) and counted in the bar above.
- Nothing is drawn before the core answers but a press on a line number: its lines are drawn as
  the press made them, not faint, from the press until the tick is through (part of the marks,
  so the viewer's own redraws keep them; the owner saw them flicker back otherwise). Any other
  tick on its way makes its marks faint. The list's box of a file goes faint only for a tick
  asked for in the list itself (its box, a range of boxes, select-all); for a tick asked for in
  the diff it changes once, straight to the outcome: at the press for a press on a line number
  (worked out from its staged lines as the core does, when they are known line by line), when
  the list is read back otherwise (the owner saw it flicker). The list read back at the end of a
  tick and the end of its being on its way are one change. Everything is redrawn from the list
  read back after it (where lines are equal, the one staged may not be the one clicked; a
  refused press goes back). Ticks run one after another, each planned on the list read after the
  one before (`operations::run_now`, never `afterOperation`: no pull request read per tick).
  Line, run and range ticks go only when the diff's `index` line names the blobs the core read
  (`headBlob`, `worktreeBlob`); otherwise both are read again and the bar says so. A refusal or
  a failure stays in the bar (git's own words) until the next tick, and the status pill says it.
- A tick never reloads the diff: the uncommitted fingerprint leaves out what staging changes, so
  the watcher's report of the index only reads the checkout's status and compares the
  fingerprint; the list read back by the controller is not read again (see Watching). A whole
  untracked file ticked (or unticked again) too: its section of the patch is the same either
  way, and the fingerprint takes an untracked file as the entry of a file added to the index (in
  path order), so it does not move. The file's section stays where the diff had it (at the end, with the untracked
  files) until the diff is next read; a range (Shift) follows the order on screen.
- Every diff item whose `index` line names both sides by their full ids (the Uncommitted diff's)
  has a highlight cache key (`highlightKey` in `src/features/diff/patch.ts`): a file scrolled
  out of view and back is not highlighted again. The highlighter keeps up to 100 results (its
  own least-recently-used cache).
- The bar above the diff: how much is ticked ("3 of 11 files staged"; the lines are counted in the commit's preview),
  staged changes not in the files, a tick that did not go through, how ticking works (an (i)),
  and **Commit…**. What stands in the way of ticking (a merge, rebase, cherry-pick or revert
  under way, unresolved conflicts) is a band under it, the core's words one to a line, and every
  box is disabled; the diff is then a plain diff (no switch on the numbers, no strip, the plain
  cursor, a press sends nothing; a stand-in line still reads as words and a permission change is
  said with no switch). What stands only in the way of a commit (a detached HEAD, a bisect)
  does not stop ticking. Commit… opens the commit's dialog: its preview (read once, without the
  message: what would be committed does not depend on it) with the branch and folder in its
  title, the identity, the hooks, the staged files a fold away (those the files no longer show
  marked), what stands in the way (a detached HEAD, a bisect, nothing staged) and the message
  box, which takes typing from the start and is kept as a draft per checkout until a commit is
  made. Commit is offered once the message has something in it.

## Data

- git state is read live on every view, whenever the window regains focus and whenever the
  watcher reports a change; nothing of it is stored.
- The database (`gitool.sqlite3`, SQLite) holds only what git does not have: registered
  repositories (by the path of their main checkout, and when they were archived, if they
  were), per repository and branch name a description (and, from versions that had one, a
  status the app no longer reads or writes), settings (the git and gh paths chosen by hand, the PATH the
  login shell gave at the last launch, the session folders chosen by hand), the session
  index (sessions, the directories and branches each was in and when, the agents' files
  read and how far, Codex thread names) and sessions bound to a branch by hand. Its schema
  version is SQLite's `user_version`, and older databases are upgraded when they are
  opened. It lives in the app's data directory, or in `$GITOOL_DATA_DIR` when that is set.
  Self-tests that set no directory get a throwaway one.
