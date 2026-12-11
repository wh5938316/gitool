# Building, releasing and testing gitool

Where things are in the repository, the commands, how a release is made, the self-tests that
drive the real window, and the diff benchmark. What each part of the app does is in
[how-it-works.md](how-it-works.md).

## Layout

| Path                 | What it is                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `crates/gitool-core` | git, session index and storage logic. No Tauri dependency, so it is tested without a window.                                         |
| `…/src/machine`      | One machine's core (`Machine`): reads, bookkeeping, operations; database, watcher, startup.                                          |
| `…/src/remote`       | Serving a machine to another computer: the protocol, its server and client, the helper's startup; the app's links to other machines. |
| `…/src/bin`          | `gitool-helper`, the helper program another computer starts (`connect`, `serve`, `stop`, …).                                         |
| `src-tauri`          | The Tauri 3 shell. Commands forward to the one `Machine`; it keeps this computer's own things.                                       |
| `src`                | The page: React, TanStack Router (file routes in `src/routes`), Tailwind 4, shadcn/ui on Base UI.                                    |
| `src/lib/backend.ts` | The only place the page calls the Rust side: one typed function per command.                                                         |
| `src/lib/bindings`   | TypeScript types generated from Rust by `cargo test` (ts-rs). Do not edit.                                                           |
| `bench`              | Sample generators, the diff benchmark and the self-test runners.                                                                     |

Everything gitool keeps and runs on the machine where the repositories are is one value,
`Machine` (`crates/gitool-core/src/machine`): the database, the watcher and the one listener of
its reports, the session indexer, what was read from GitHub, the operations running now with
the gate a restart into an update holds, and the startup that asks the login shell for PATH.
The shell manages one and forwards its commands to it. Its methods come in three groups, each a
type of its own that leads to neither of the others:

- `reads()` changes no repository and nothing a person chose or wrote. A registered repository
  is named by its id (refused, in the same words everywhere, when it is archived or its folder
  is gone); what the page reads of a checkout it already shows is named by that checkout's
  folder. Patches come back as bytes, never as JSON.
- `bookkeeping()` changes what a person chose or wrote: the list of repositories, notes on
  branches, sessions placed on a branch by hand, the folders scanned for sessions, the git and
  gh paths.
- `operations()` changes repositories, every run through the gate.

What belongs to the computer in front of the person stays in the shell: the clipboard, opening
Finder, a browser, a session's app or a terminal (where to is looked up by the machine from a
session's key or a pull request's number, never taken from the page), updating the app, the
windows and the self-tests. That computer's two settings (the terminal, automatic update
checks) are kept in the same database, each behind methods of its own (`Machine::terminal`,
`set_terminal`, `set_auto_check`). Besides the machine's own connections, only the update
check opens the database from outside it: at startup, read-only, on a connection of its own
(`store::setting_in`), so as not to wait for the machine's lock.
The helper on another machine (`gitool-helper`, below) runs the same `Machine` there, handing
on only `Served`: some of the reads, with a checkout named by its key (its path exactly as git
lists it) instead of a folder, and some of the bookkeeping, with nothing that changes a
repository.

The helper (`gitool-helper`, a program of the core crate, so it has the crate's version)
serves one machine to gitool on another computer. It answers only the requests in
`remote/requests.rs`, through `Served`, in the protocol of `crates/gitool-core/src/remote`.
Every command takes `[--data-dir <dir>]`; the data (a database of the app's schema,
`avatars.json`, a random `machine-id`, `helper.lock`, and for the resident helper `helper.log`
and the folder `run`) lives in `data` next to the program, or in `--data-dir` or
`$GITOOL_DATA_DIR`. One helper at a time uses it. A missing data folder is created readable by
its owner only (the folders above it as usual); an existing one must be the user's own and
closed to others, and is refused otherwise, never changed (exit code 78); in offline mode it
must lie under the temporary folder.

- `gitool-helper connect` is what another computer runs (over ssh): it passes its stdin to the
  resident helper's socket (`run/helper.sock`, its owner's only) and the answers to its stdout,
  byte for byte, and starts the resident helper when none answers (exit code 69 when none could
  be reached).
- `gitool-helper daemon` is the resident helper: one machine for every connection, in a session
  of its own with no terminal, its stdin on `/dev/null`, its stdout and stderr in `helper.log`
  (its owner's only, times in UTC, turned over to `helper.log.1` past 1 MiB). It leaves when
  asked (the request `shutdown`; every connection then gets a goodbye with the reason as its
  last message), when its data folder is gone, and, in offline mode only, when nobody was
  connected for 20 seconds. On Linux it closes a connection from another user.
- `gitool-helper stop` asks it to stop, over the protocol only (no signal), and waits until it
  is gone: 0 also when none runs, 75 when it does not answer or does not stop in time (nothing
  is done to it then).
- `gitool-helper serve` serves one client on its own stdin and stdout, which belong to the
  protocol alone: it takes them before anything else and points its own at `/dev/null` and
  stderr, where it logs. It and a resident helper never share a data folder.
- `gitool-helper version` prints its version, the protocols it serves and its platform.

Do not run any command but `version` by hand: tests start the helper with an emptied
environment, `GITOOL_SELFTEST` and a temporary data folder (`crates/gitool-core/tests/common`;
`helper_process.rs` for `serve`, `daemon_process.rs` for the resident helper;
`GITOOL_HELPER_BIN` points them at another build), and put every resident helper they started
away. Releases do not ship it yet. To build it:
`cargo build --release -p gitool-core --bin gitool-helper` for this Mac, and
`cargo zigbuild --release -p gitool-core --bin gitool-helper --target x86_64-unknown-linux-musl`
for a static Linux one (with zig and cargo-zigbuild installed).

The app reaches other machines through their helpers (`remote/links.rs`; the page has no screen
for them yet). The list of machines is a setting of the computer in front of the person
(`machines.list`, read and written through `Machine::other_machines` and
`update_other_machines`, never served): each has an id made up by the app, a name, an ssh target
(a host, maybe with a user, as typed after `ssh`) and the helper's folder (`~/…` or `/…`;
provisionally `~/.local/share/gitool-helper`). At start every machine connects in the
background, one thread each: `/usr/bin/ssh` with fixed options (`BatchMode=yes`, so it never
asks; the person's own configuration and agent otherwise) runs `'<folder>/gitool-helper'
connect` there (`remote/ssh.rs`, the only place that builds it; the target and folder are
checked so that nothing in them is read as an option or by a shell). A link subscribes to the
helper's topics, pings it every minute, and after a connection ends tries again after 2, 5, 15,
30, then every 60 seconds, unless the person has something to fix first (an unknown host key, a
refused login, no helper there, a helper too old). The page asks through the shell's
`machine_*` commands (`src-tauri/src/machines.rs`), naming the machine and the helper it read
from there; what it may ask is `MachineAsk` (`remote/page.rs`), the protocol's requests without
`ping`, `focused`, `subscribe`, `shutdown` and `stagedLines`. In tests and self-tests ssh is
never started: a self-test reaches helpers its runner set up (`GITOOL_SELFTEST_HELPER`,
`GITOOL_SELFTEST_MACHINES`), and `tests/links_process.rs` the resident helper of a test folder.

## Requirements

- Rust 1.100.1 (pinned in `rust-toolchain.toml`; rustup installs it on first use)
- Node 26 and pnpm 11
- Xcode command line tools

Tauri is on a 3.0 alpha. Every `tauri*` crate and `@tauri-apps/*` package is pinned to
an exact version on purpose: bump them together and re-run the checks below. `@pierre/diffs` is
pinned exactly too: the Uncommitted diff's ticks use a hook of it that is not documented
(`src/features/staging/line-marks.ts`).

## Commands

```sh
pnpm install
pnpm tauri dev                 # run the app with hot reload
pnpm check                     # format, lint, typecheck, tests (page and Rust)
pnpm tauri build --no-bundle   # release binary at target/release/gitool
```

Formatting and linting are oxfmt and oxlint (type-aware); Rust uses rustfmt and clippy.

## Releases

A push to `main` whose version has not been released yet builds the macOS app and publishes it
as a GitHub release of this repository (`.github/workflows/release.yml`). Every other push only
checks and stops.

**The version** is written in five places: `src-tauri/tauri.conf.json` (the one the app and the
release take), `package.json`, the workspace version in `Cargo.toml` and the two workspace
packages in `Cargo.lock`. One command changes all of them, and nothing else in those files:

```sh
node scripts/release/set-version.ts 0.2.0     # then commit and push to main
node scripts/release/set-version.ts --check   # print the version; exit 1 if the places disagree
```

Only `MAJOR.MINOR.PATCH` with digits is taken (no `-beta.1`): the version becomes the app's
`CFBundleShortVersionString`, which macOS defines as three integers. `pnpm check` fails when the
places disagree (`tests/release.test.ts`, the same code the workflow runs).

**After a push to `main`**, one run at a time (a newer push waits; a run that has not started
yet is replaced by the newest one):

1. `decide` (Linux, under a minute) compares the version with the repository's tags
   (`scripts/release/ci.ts decide`). Tag `v<version>` exists: stop, quietly. The version is
   lower than the highest released one, or not `MAJOR.MINOR.PATCH`: the run fails. Otherwise:
2. `build` (macOS, Apple silicon, `macos-26`) installs Node 26, the pnpm of `packageManager` in
   `package.json` and the Rust of `rust-toolchain.toml`, then runs
   `pnpm tauri build --bundles app,dmg --config src-tauri/tauri.release.conf.json` and checks the
   app's signature and version. The app is built knowing this repository (`github.repository`,
   where it looks for updates) and the commit. With updates on (below), the build also makes
   `gitool.app.tar.gz` and signs it, and `scripts/release/ci.ts stage` checks that signature
   with the public key in the configuration before anything is handed on. Nothing is cached
   between runs.
3. `publish` (Linux) decides again (a re-run can come after the tags moved), creates a draft
   release `v<version>` with `gitool_<version>_aarch64.dmg` (with updates on, also
   `gitool_<version>_aarch64.app.tar.gz`, its `.sig` and `latest.json`) and notes made of the
   commit subjects since the previous release followed by how to install it (`latest.json`,
   which the app's update dialog shows, carries the subjects only), and publishes it once every
   file is up, as the latest release. Publishing creates the tag. A draft that an earlier,
   failed attempt left for the same version is deleted first.

The workflow does not run `pnpm check`: run it before pushing. "Run workflow" on the workflow's
page (from `main`) runs the same steps by hand, for instance after a failure; so does "Re-run
all jobs". "Re-run failed jobs" should reuse the disk image of a build that succeeded (kept 7
days); that has not been tried yet.

**The release build** differs from `pnpm tauri build --no-bundle` only through
`src-tauri/tauri.release.conf.json`, merged in with `--config`: it makes `gitool.app` and the
disk image, gives the app its icons and category, signs it ad hoc (`signingIdentity: "-"`; the
workflow signs with a Developer ID instead, see below) and sets the oldest macOS it runs on to 14.0. 14.0 because the page is built
for Safari 17 (`build.target` in `vite.config.ts`), which came with macOS 14; Tailwind 4 alone
would need Safari 16.4 (macOS 13.3), Rust on Apple silicon macOS 11, Tauri 10.13. The same build
locally:

```sh
CI=true pnpm tauri build --bundles app,dmg --config src-tauri/tauri.release.conf.json
# target/release/bundle/macos/gitool.app, target/release/bundle/dmg/gitool_<version>_aarch64.dmg
```

`CI=true` matters: without it the disk image script lays out its window by driving Finder with
AppleScript. The build also replaces `target/release/gitool`; `pnpm tauri build --no-bundle`
puts the everyday build back.

**Developer ID signing and notarization.** With six repository secrets set, the build step
signs the app and the disk image with a Developer ID (hardened runtime), Tauri notarizes and
staples the app, and the step then notarizes and staples the disk image as well; "Check what was built" checks
both with `stapler validate` and `spctl`. Without any of them the app is signed ad hoc as above
(a fork's build is); with only some of them the build fails.

| Secret                       | What it holds                                                          |
| ---------------------------- | ---------------------------------------------------------------------- |
| `APPLE_CERTIFICATE`          | the Developer ID Application certificate and its key, a `.p12`, base64 |
| `APPLE_CERTIFICATE_PASSWORD` | the `.p12`'s password                                                  |
| `APPLE_SIGNING_IDENTITY`     | `Developer ID Application: <name> (<team id>)`                         |
| `APPLE_API_KEY`              | an App Store Connect API key's id                                      |
| `APPLE_API_ISSUER`           | that key's issuer id                                                   |
| `APPLE_API_PRIVATE_KEY`      | the text of that key's `AuthKey_<id>.p8`                               |

```sh
base64 -i developer-id.p12 | gh secret set APPLE_CERTIFICATE
gh secret set APPLE_API_PRIVATE_KEY < AuthKey_<id>.p8
```

**Opening it the first time.** A notarized release opens like any other downloaded app. A build
without the Apple secrets is not notarized, and macOS refuses to open a downloaded copy: after
dragging it to Applications and before opening it, remove the download mark in Terminal (only
from a copy you got from this repository's releases):

```sh
xattr -dr com.apple.quarantine /Applications/gitool.app
```

It then opens like any other app, with nothing to approve. The same line is the fix if macOS
says the app "is damaged".

macOS's own way is the other one: try to open the app once, then in System Settings › Privacy &
Security, under Security, click "Open Anyway" (offered for about an hour after the attempt) and
authenticate. Since macOS 15, Control-click › Open no longer skips this. Do not cancel that
prompt: on macOS 27.2 it has been seen to stop responding after "Use Password" although the
password was right, and once it was cancelled every later launch of the app hung in the Dock
without opening, also after the download mark was removed. What cleared it: force-quit gitool,
run the `xattr` line above, then `sudo killall syspolicyd` (the part of macOS that was still
waiting for the prompt; macOS starts it again by itself). Restarting the Mac should do the same
and has not been tried.

**In-app updates.** A release build checks this repository's newest release by itself, a minute
after launch and then every six hours (Settings › About turns that off and has a button to check
now): it reads `https://github.com/<repository>/releases/latest/download/latest.json`, where
`<repository>` is the one the workflow built it from, so a fork's build updates from the fork.
A newer version is downloaded at once and its signature checked against the public key built
into the app; it is installed only when you click "Restart to update" (never on quit). An app
that cannot replace itself says why and offers the release page instead: opened from the disk
image or from Downloads without being moved to Applications first (macOS then runs it from a
hidden read-only copy), or in a folder you may not write. A build made on your machine, or one
without the public key, never checks.

Updates are off until the configuration holds a public key. To turn them on (once):

1. In your own terminal, make the key pair, with a password when it asks:

   ```sh
   pnpm tauri signer generate -w ~/.tauri/gitool-updates.key
   ```

   This writes the private key to `~/.tauri/gitool-updates.key` and the public key beside it
   (`.key.pub`), and prints both. Never commit the private key, paste it anywhere else or share
   the password.

2. Back up the private key file and its password, apart from each other (a password manager is
   fine for both).
3. Give them to the workflow as the repository's two secrets, before the public key goes in
   (a release built with the key but without the secrets fails):

   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/gitool-updates.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD   # asks for the password
   gh secret list                                     # both names, no values
   ```

   Only the build step gets them (`tests/release-workflow.test.ts` checks that no other step and
   no other secret appears). Only pushes to `main` and "Run workflow" start the workflow; a pull
   request, from a fork or not, never does, and Actions gives no secret to a fork's own runs.

4. Write the public key into `src-tauri/tauri.release.conf.json` (the command checks it is one):

   ```sh
   node scripts/release/enable-updates.ts "$(cat ~/.tauri/gitool-updates.key.pub)"
   node scripts/release/enable-updates.ts --check   # updates are on, key <id>
   ```

   Commit it with the next version (`set-version.ts`) and push. That release and every one after
   it carries the update files. Apps from before it have no updater: install that release by
   hand once; from then on they update themselves.

With updates on, the local release build above needs the key too, or it stops:
`TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/gitool-updates.key)"` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD=…` in front of the command.

**Losing** the private key or its password: no release can be signed for the apps already out,
and they accept no other key, so they never update themselves again; everyone downloads the next
release by hand, built with a new key pair (repeat the steps). **Leaking** both: whoever has them
can sign a file every installed app accepts as an update. It still has to come from this
repository's latest release (which needs write access to the repository) or from someone able to
impersonate github.com; make a new key pair, replace both secrets and the public key, and
release. Either way, the release that brings a new key must be signed with the old one for the
installed apps to take it, which this workflow does not do (it checks the signature against the
new key): after a change of key everyone installs one release by hand.

**Cost.** The repository is public, and GitHub's standard runners are free and unlimited in
public repositories, macOS included (`macos-26` is a standard runner: Apple silicon, three
cores); only the larger runners are billed. A release takes one macOS job, which builds
everything from scratch, and two short Linux jobs; any other push one Linux job of under a
minute. How long the macOS job takes has not been measured yet (an estimate: 15 to 30 minutes;
the first run's time on the workflow's page tells). Were the repository private again, the
minutes would be paid from the account's monthly credit (at the time of writing $0.062 a macOS
minute and $0.006 a Linux minute, each job rounded up to whole minutes).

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

**Displays.** Before every launch, `bench/launch.mjs` (which every runner goes through, the
diff benchmark and the `sessions` runner included) asks macOS whether the lid is open
(`ioreg`) and how many displays are online (`system_profiler`; mirrored displays count as
one), and launches nothing unless the lid is open and at least two displays are online.
Otherwise the runner ends at once, before the launch, with `<name>: NOT LAUNCHED (<why>)` and
exit code 5, which is neither a pass nor a failure; a question macOS does not answer refuses
too. `GITOOL_SELFTEST_ONE_DISPLAY_OK=1` lets any one display do, lid open or not: set it only
when the owner has said that one display is fine (the window then comes to the front and takes
the keyboard). A check without a runner of its own goes through the same gate with
`node bench/launch.mjs <check>`; starting the binary directly, as below, is not gated.

```sh
node bench/launch.mjs ping                       # page-to-Rust round trip and the policy control, gated
node bench/launch.mjs frames                     # is the window getting animation frames
GITOOL_SELFTEST=ping ./target/release/gitool     # the same, not gated
# another binary, gated: the one inside a bundled app (see "Releases")
GITOOL_SELFTEST_APP=target/release/bundle/macos/gitool.app/Contents/MacOS/gitool \
  node bench/launch.mjs ping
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
# repositories, branches and locations: adds a sample through the sidebar against a throwaway
# database, compares the branch list and every kind of diff with what the generator built,
# then relaunches with one repository moved aside to see it marked missing, archive it,
# restore it, add an archived path back and delete it permanently
node bench/make-branches-sample.mjs /tmp/gitool-branches
node bench/branches-selftest.mjs /tmp/gitool-branches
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
# missing, and a shell that fails keeps the remembered PATH. The gh on PATH is refused
# (offline mode); a fake gh under the scratch folder is chosen in Settings and works. Prints no
# PATH; says when the login shell's git is the bare PATH's too.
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
# Escape), to a branch and back with the list cached and evicted, ⌘[ / ⌘] / Escape and the
# mouse's side buttons, the shell inert under the drawer, Escape in a menu, pressing the branch
# page's "…" and the settings' terminal select (each opens and closes on the release, not the press; a
# right-click first, an arrow key and a keyboard click still open it; the box its popup is
# placed against does not scale while pressed and the popup holds still, the press played from
# the stylesheets' :active rules, while a raw Base UI menu does open on a press alone and a
# scaled box does move the popup; a plain button still gives as a whole; a fold's toggle as
# wide as a dialog, and one in Settings, keep their box while their chevron and words give, the
# chevron's turn still its own, while a button as wide that gives as a whole moves its ends),
# the tabs' thumb gliding and standing still with less motion, a page's view as wide when it
# scrolls as when it does not (a short one not scrollable at all; a box with the room kept as
# it was, `scrollbar-gutter: stable`, is the control that changes width), the sidebar's
# spring, an inner box holding the wheel only while it overflows, a row of Settings opening on
# a click, typing that moves nothing, and a drawer's body, a dialog's body and the sidebar's
# list as wide when they scroll as when they do not; last, the language chosen in Settings,
# Simplified Chinese and back: `<html lang>` follows, nothing reloads (what was typed stays) and
# a few words turn Chinese and English again (the rest of the check is in English). The runner
# adds and deletes a branch when the page asks (`ui-cue`).
node bench/ui-selftest.mjs /tmp/gitool-ui

# ticking and committing on screen, on bench/make-staging-sample.mjs (built afresh every run,
# under the temporary folder): the list as the core read it (each record its own row, the
# whole-only files known with their reason but no hint shown, the hidden change listed and counted, partly staged
# files); a click on a run's strip ticking the whole run (no reload, the row in view not moving),
# a press switching its line at once, a drag over two more lines and back to one ticking two in
# one operation (drawn as it will be while the button is down; the click after it not a second
# tick), Shift on a number the lines between, drags let go
# outside their file or cut short by the window losing focus sending nothing, a run and a file
# ticked one right after the other (neither refused), lines read apart (more runs than the list carries), an
# untracked file whole (its row not moving, the diff not read again),
# Shift on a file's box unticking the files between and Shift on a run's strip ticking the runs
# between across files (each range one operation), a permission change apart from the lines (its
# row above them), the hidden change put back, files read only whole as one run in the diff (no
# line ticks of their own; a new file unticked from its number and ticked from its strip), the
# stand-in rows of files with no lines to click (a binary file, a permissions-only one, as their
# rows; their titles in line with the others; unticked and ticked from the row, no reload) and no
# tick box anywhere in the diff, a commit through its dialog (no Commit without a message, the title
# naming the branch and folder); a checkout in a merge (the reasons in words, every box
# disabled, no Commit) and one with a detached HEAD (ticking works, the commit's dialog refuses
# in words). The clicks carry the keys held. After each step the page cues the runner
# (`staging-cue`), which checks every index entry with git against what it works out itself
# from the sample's contents; whether only reading wrote the index is reported (a known issue).
node bench/staging-selftest.mjs "$TMPDIR/gitool-staging"

# in-app updates on screen, offline: a self-test never asks the network (it starts with
# updates off), so the page has the backend rehearse what a check finds and how a download
# ends, through the same state machine. Settings › About in every state (the card, the line
# and the one button stay put), a check that finds nothing, one that finds a version that then
# downloads by itself (progress in percent, the status pill, the sidebar's pill), the dialog
# (release notes as plain text, fixed at the top), "Restart to update" rehearsed (nothing is
# installed), a download that fails and its retry, a copy that cannot replace itself (the
# release page instead, the reason written out in the dialog), automatic checks off and on.
node bench/update-selftest.mjs "$TMPDIR/gitool-update"

# ASK BEFORE RUNNING IT (it opens a window and ticks in a large diff for about a minute; with
# one display, the window comes to the front): what a tick costs on the page with many
# uncommitted files (bench/make-tick-sample.mjs: 300 by default, a third untracked, three near
# 1 MB). The Uncommitted diff scrolled to its middle, then a new file ticked whole and back, a
# run, a line, every file (select-all), three rounds: per tick the time until everything it set
# off settled, the longest gap between frames and how many were over 50 ms, how often the list
# and the whole diff were read again, how many files were highlighted again. Numbers only,
# nothing judged. `GITOOL_TICKS_APP=<path>` measures another build (one kept from before a
# change). The core's side is timed by the staging example below (300 and 1000 files).
node bench/tick-selftest.mjs "$TMPDIR/gitool-ticks"

# the operations on screen, offline, on a sample made afresh every run (under the temporary
# folder, or the runner stops: gitool refuses to change a repository anywhere else in a
# self-test): two repositories, one with a local bare remote and someone else pushing to it,
# one named as acme/hub on github.com that pushes to a local bare repository, and a fake gh
# (bench/fake-gh.mjs) chosen in Settings. Fetch (and its time), pull in a folder and on a ref
# alone, push, a first push of a branch made from origin/main (it then follows its own name;
# the remote's main untouched), merge into main and push main (the branch then reads merged),
# a merge predicted to conflict, a push that cannot sign in (a pre-push hook prints git's
# words), a push cancelled while it hangs, a branch merged by a merge commit, one whose pull
# request was merged, one moved after that, a just-created branch (not merged), pull request
# marks, open and copy, opening a pull request through its form, a fetch that fails, the branch
# page; pull requests not read again on refreshes or focus. Afterwards the runner checks the
# remotes, what gh was asked and the description it got on stdin.
node bench/operations-selftest.mjs /tmp/gitool-operations

# the Commits tab on screen, on bench/make-commits-sample.mjs (built afresh every run): order,
# "not pushed" against each kind of push target (an upstream of its own name, a branch that
# follows another, no upstream), the merge mark, a name that is not UTF-8, a long title on one
# line, copying the hash and the whole message (never the real clipboard), the menu (reads
# only), the hover card, the shared history and the base's list a page at a time with no row
# moving, a merge's diff against its first parent and the first commit's against nothing,
# Escape and the way back to the same place, a branch without commits of its own, the list and a
# commit keeping their shape while their answers are held back; messages as they are written
# (types as tags, faces and the card of a commit's people with an address copied, the body drawn
# from its Markdown with its trailers apart and a link copied, a 64 KB body too slow to read
# shown as plain text within the time limit while frames keep coming). The runner then checks that
# nothing in the repository changed (`commits-cue read-only`), edits a file (no page is read
# again) and puts a commit on the branch (each part read again once, as deep as it was shown,
# the row in view staying put).
node bench/commits-selftest.mjs /tmp/gitool-commits

# the same operations without a window: previews and runs every one on the sample (and
# changes it: make it again before the self-test)
node bench/make-operations-sample.mjs /tmp/gitool-operations
cargo run -p gitool-core --example operations -- /tmp/gitool-operations
```

Scripted events are not a person's: the side buttons, ⌘[ and the wheel are events the page
makes for itself, so the check shows what the page does with them, not that WebKit delivers
them (see docs/ui-magpie-reference.md for what has to be tried by hand).

### PASS, FAIL, INCOMPLETE, VOID, NOT LAUNCHED

Every runner ends with one of these words. `NOT LAUNCHED` (exit 5): the display check above
refused, so nothing was opened and nothing judged; run it again when the lid is open and two
displays are online. Otherwise one of four. `PASS`: every check held. `FAIL`: a check did not
hold, or the run stopped on an error, and the report says which check or which step.
`INCOMPLETE` (watch, branches): the run went through but a part that needs something it did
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
click menu, the branch page's menu button and a select drawn pressed (from the
stylesheets' :active rules), tooltips, the hover card, drawers, dialogs, empty and error states, long names,
the scroll capsule, the segmented control on another tab, the Appearance settings, and the
session pages: counts, their tooltip, the drawer, a row's menus, the move dialog, a moved
session, a folder that is gone, "Open session" for each destination (Claude Desktop's menu,
tooltip and failed open; a terminal session handed to the terminal and refused when the chosen
one is not installed; a Codex thread of the synthetic home's ~/.codex, which the runner
writes, with its tooltip and menu), the sessions page's four views, Settings' session folders,
the last scan, the defaults and the terminal (its select open, and one chosen that is not
installed)), and saves a picture of each from the window's own web view (WebKit's snapshot, not a screen
capture: no Screen Recording permission, and an unfocused window works). The session folders
in Settings are synthetic in every launch: empty ones in the first three, and in the session
pages' launch the sample's, with a synthetic home folder so the defaults pictured are
synthetic too. gh in Settings is a fake one under the temporary folder (the real one is refused
offline). A last launch pictures the operations on bench/make-operations-sample.mjs: menus
while asking and answered, the dialogs (conflicts, merge, first push, pull, running, output,
cancelled, sign-in failure, pull request form, failed fetch), the dialogs while their previews
are read (merge, pull, pull request form), pull request marks and the quiet
note when they cannot be read. One more pictures the Commits tab on
bench/make-commits-sample.mjs: the list with both marks, the hover card, a row's menu, the
earlier history, a merge's diff, a message unfolded, the first commit, the base's list, a branch
without commits, the list and a commit while they are read, and messages as they are written
(Conventional Commit titles and faces, the card of a commit's people, a message drawn from its
Markdown). One more pictures ticking on
bench/make-staging-sample.mjs (two copies, one per scheme): the Uncommitted list, a run ticked
by its strip and one line of another by its number, lines dragged over before the button comes
up, a permission change's row above its file's lines, the stand-in rows of a binary file and a
permissions-only one (not ticked, then ticked), a range of runs across files ticked with
Shift, files read only whole (one run each), a staged change the files no
longer show, the commit's dialog while it is read and ready, the pill after the commit, a
checkout in a merge, a detached HEAD's commit refused. Neither `:hover`
nor keyboard focus can be produced from the page (the window is not the key window, and
WebKit does not count a script's focus as the keyboard's), so the pictures show what open
menus reveal, never a focus ring; the snapshot also leaves out the blur behind popovers. It writes the pictures, `index.json` and an
`index.html` to look through. `GITOOL_SELFTEST=snapshot` saves one picture (`snapshot.png`,
of the route in `GITOOL_SELFTEST_ARGS`, the home page by default) into the folder named by
`GITOOL_SELFTEST_SHOTS`, to see that capturing works.

The runner launches the app seven times, once per phase: `main`, `states` and `git-missing`
share one database and build on each other (in that order); `sessions`, `operations`, `commits`
and `staging` each have their own. `--only` takes some of them (a phase of the first three brings
the ones before it). No picture is deleted before it is taken again: the app saves into
`.taking/` in the folder, and after each launch the pictures it reported move into the folder,
each over the earlier one of its name, and `index.json` is written again. A run that stops (NOT
LAUNCHED, VOID, an error) leaves every picture it did not take again, with its entry, as it was,
and prints which of the pictures it was to take are still the earlier ones. Only a complete run
(every phase walked to its end, no `--shot` or `--scheme`) then deletes the pictures in its
language that it did not take, so the folder ends as a full run always left it
(`bench/shots-plan.mjs`, tested in `tests/shots-plan.test.ts`). `--language
zh-Hans` walks the same pages with the interface in Simplified Chinese, the pictures named
`zh-Hans-light-01-home-empty.png` and so on beside the English ones, which keep their names.
Every picture records the elements it cuts short (`scrollWidth > clientWidth`, boxes that scroll
left out) and, in Chinese, the text nodes left in English (names, paths and code left out); the
runner prints a summary and writes `zh-Hans-cuts.json`, where each Chinese picture lists what
only it cuts short against the English picture of the same name in the folder (written again
after every run, from whatever pictures the folder's index has; take both languages into one
folder). Both are reports, not checks: the sample's branch names, notes and commit subjects are
English, and so is what the core and git say.

After a change to a few pages, take only their pictures. `--list` prints every state phase by
phase, in order, without starting anything (the list is `src/bench/shots-states.ts`; the walk
stops at a picture that is not the next one listed, a full run fails when one listed is missing,
and `tests/shots-states.test.ts` reads every `snap` in `shots-check.ts` against it). `--shot`
takes state names, with or without their number (`sessions-drawer`, `85-sessions-drawer`, `85`),
whole file names, and `*` for any run of characters, separated by commas; `--scheme light|dark`
keeps to one scheme. A name that matches nothing stops the runner before it starts anything and
says the nearest names. Only the phases with a chosen picture are launched (with the ones they
build on, which only set up what the next needs and take no picture); inside one, the walk goes
through every step as in a full run, both schemes (the light pass leaves things the dark one
starts from), saves only the chosen pictures and ends after the last of them. Only those are
replaced in the folder and in `index.json`; the rest stay. With `--shot`, `--scheme` or
`--against` the runner prints only what goes wrong, a line per launch and one saying where the
time went (samples, launches, waiting before pictures, snapshots).

`--against <folder>` compares the pictures just taken with the same names in an earlier folder,
and `node bench/shots-compare.mjs <before> <after> [--out <folder>]` compares two folders (all
pictures with the same names). A line per picture that differs, with the number of pixels and
the box around them; pictures of states known to vary from run to run (the list says why: a
clock, a commit hash made at the moment) are listed apart; then the counts. The places that
changed are cut out of both, side by side at their own pixels (before on the left, a magenta
line between), into `changed/` of the after folder (or `--out`), with `changed/index.json`
naming each crop and its box. Changes less than 48 px apart share a crop; when a picture has
more than six crops, the nearest are joined first (the distance doubling) until six or fewer
are left, and one box around everything is the last resort. Differences do not change the exit
code. Only the app's own snapshots
are read (8-bit RGBA PNG, `bench/png.mjs`).

```sh
node bench/shots.mjs /tmp/gitool-shots
node bench/shots.mjs /tmp/gitool-shots --language zh-Hans
node bench/shots.mjs /tmp/gitool-shots --only operations,commits
node bench/shots.mjs --list --shot 'sessions-page-*'
node bench/shots.mjs /tmp/gitool-shots-2 --shot sessions-drawer,90 --scheme light --against /tmp/gitool-shots
node bench/shots-compare.mjs /tmp/gitool-shots /tmp/gitool-shots-2 --out /tmp/gitool-shots-diff
mkdir -p /tmp/gitool-shot && GITOOL_SELFTEST=snapshot GITOOL_SELFTEST_SHOTS=/tmp/gitool-shot ./target/release/gitool
```

```sh
# agent sessions: scan roots pointed at synthetic Claude Code, Desktop and Codex folders (the
# defaults are never scanned in a self-test), the scan's counts, every branch and location
# group, binding by hand, a rescan that reads nothing; then the runner grows, deletes, adds,
# compresses and removes things and a second launch checks that only what was added is read
# and the groups follow. Builds its sample afresh every run. Needs no animation frames.
node bench/sessions-selftest.mjs /tmp/gitool-sessions

# the session pages on screen, one launch, with a synthetic home folder and a fake login
# shell: the branch list's counts and leftovers (and no full list asked for), a branch's drawer
# (names, marks, times, folders; nothing popped up as it opens and the focus not on a row; a
# focus that follows a click opens no tooltip, one that follows a key does), each row's menu
# and its right-click twin (copy the resume command and the id with the clipboard replaced,
# open the folder with the opener replaced and the backend's answer checked; "Open session"
# first for D2, the sample's one session of the synthetic home's ~/.claude, to Claude Desktop,
# and for CX, a Codex thread the runner writes into the synthetic home's ~/.codex, to the Codex
# app, absent for C1, a Codex session of another CODEX_HOME, the link the backend makes for
# each, a click on their names doing the same and copying nothing while C1's name copies, the
# status pill after it and after a failed open (not cut short), the backend refusing C1; for S9,
# started in a terminal and kept in another CLAUDE_CONFIG_DIR, to the chosen terminal: the
# terminal and S9's own resume command coming back unopened, the pill naming the terminal, a
# chosen terminal that is not installed refused; the item greyed out once the runner deletes
# D2's record and once S8's folder is removed, their names copying then), moving a
# session by hand and putting it back, the
# repository's sessions in each view, the counts following a scan, a renamed branch and a
# removed worktree without a reload (the runner changes the sample on `sessions-ui-cue`),
# Settings' folders (add, refuse a relative one, stop, the defaults and back) and Scan now,
# and its terminal (one chosen before it was removed says so, Warp picked in the select has S9
# handed to Warp, one not installed cannot be picked, back to Terminal);
# then a repository with 2,000 sessions (`--bulk <n>` for another number): the time to its
# counts and its first rows, the list's size, the rows and elements in the page at its top,
# middle and end, the biggest branch's drawer, coming back to the list where it was left, and
# nothing asked again while nothing changes. Put the sample under the system's temporary
# folder; the runner deletes its database afterwards.
node bench/sessions-ui-selftest.mjs "$TMPDIR/gitool-sessions-ui"
```

`node bench/make-sessions-sample.mjs <dir> --bulk-sessions <n>` adds a repository of its own
(`repos/big`: 40 branches named `task/NN`, three linked worktrees) with `<n>` more synthetic sessions;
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

To time the branch list's overview call on any repository (one `git worktree list`, two
`for-each-ref`, one `git status` per checkout):

```sh
node bench/make-branches-sample.mjs /tmp/gitool-branches-400 --bulk-branches 400
cargo run --release -p gitool-core --example overview -- /tmp/gitool-branches-400/repo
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
What the app does on each wheel event, and the shell around a branch's diff, are measured by
the `wheel` self-test: the base branch of the same sample on the branch page (sidebar and top bar
mounted), scrolled a frame at a time with a wheel event on a deep code row each frame, once
as the app is and once with the marking of inner scrollers taken away (`--all` also takes
away the reader's watch and the dialog observer, one at a time and all together). Its frame
times are reported, not judged:

```sh
node bench/wheel-selftest.mjs /tmp/gitool-bench-sample [--rounds 2] [--all]
```

Whether single changed lines can be marked on the diff (to stage them one by one later) is
measured by the `line-marks` self-test: the same sample loaded whole into the production diff
parts (session, file list, viewer with DiffView's options) in a layer of its own, every other
changed line marked through the viewer's row decoration (an undocumented hook of
`@pierre/diffs` 1.7.2, patched in for the test only), the marks turned on and off (by
re-laying out the items on screen, and by raising every item's version), and the benchmark's
scroll segments run with marks off and on. It judges that the marks show where they were set
and nowhere else; times are reported, not judged:

```sh
node bench/line-marks-selftest.mjs /tmp/gitool-bench-sample [--rounds 1] [--trigger rerender|version]
```
