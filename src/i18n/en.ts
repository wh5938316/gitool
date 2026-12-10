/**
 * The interface's words in English: the source every other language is translated from
 * (docs/i18n.md says how to add one and how translations are made and checked).
 *
 * Keys are flat, `<area>.<place>.<purpose>`; a key is shared only where the meaning is the
 * same. Plurals are `_one` / `_other` with `{{count}}`; other values are `{{name}}`; words that
 * wrap a component are named tags (`<path/>`, `<b>…</b>`) for `<Trans>`.
 *
 * Comments are for whoever translates or reviews: `// @where …` names the place on screen of
 * the keys that follow it; a `/** … *\/` just above a key says what its placeholders hold,
 * how much room it has, or what it must not be confused with. scripts/i18n reads both.
 */
export const en = {
  // @where Shared: the hint and outcome under a path or hash that copies itself on click (a tooltip line, a few words)
  "common.copy.clickToCopy": "Click to copy",
  "common.copy.copied": "Copied",
  "common.copy.notCopied": "Could not copy",

  // @where Shared: a row's menu ("…" or right-click) and the status pill at the foot of the window after it
  /** Menu item of a repository, or of a folder scanned for sessions. */
  "common.menu.copyPath": "Copy path",
  /** Status pill after "Copy path" (when the row's name is not said). */
  "common.copy.pathCopied": "Copied the path",
  "common.copy.pathNotCopied": "Could not copy the path",
  /** Put between the items of a list in a sentence ("a, b, c"). */
  "common.list.separator": ", ",

  // @where Shared: an error box (one line: a red × and what failed, then the first line of why)
  /** The red ×'s name for screen readers. */
  "common.notice.error": "Error",
  /** The toggle at the end of the error's line that opens the whole message. */
  "common.notice.details": "Details",

  // @where Shared: small things every page has
  /** The (i) button's name for screen readers; its tooltip explains the thing next to it. */
  "common.infoTip.label": "More about this",
  /** The × button of a dialog or drawer, for screen readers; also the button that closes an operation's dialog once it ended. */
  "common.dialog.close": "Close",
  /** The red × in the status pill at the foot of the window when what it reports failed; for screen readers. */
  "common.pill.failed": "Failed",
  /** The × that closes a short notice line, for screen readers. */
  "common.notice.dismiss": "Dismiss",
  /** A dialog's button that closes it without doing anything. */
  "common.dialog.cancel": "Cancel",
  /** The name, for screen readers, of the "…" button at the end of a row that opens its menu. {{name}}: what the row is (a repository, a branch, a session's name). */
  "common.row.actions": "Actions for {{name}}",

  // @where The home page, when no repository is open
  "app.home.noRepositories": "No repositories yet",
  "app.home.noRepositoriesHelp":
    "Add one to see its branches: where each is checked out and what changed.",
  "app.home.chooseRepository": "Choose a repository on the left",

  // @where A path shown short; hovering shows it whole, a click copies it
  /** The button's name for screen readers. {{path}}: the whole path. */
  "paths.label.copyPath": "Copy {{path}}",

  // @where The small floating buttons at the bottom right of a long page (tooltip and screen-reader name)
  "scroll.ends.toTop": "Scroll to top",
  "scroll.ends.toBottom": "Scroll to bottom",

  // @where Adding a repository: the button (sidebar top, home page) and the line under it afterwards
  /** The button, its tooltip and its screen-reader name. */
  "repos.add.button": "Add repository",
  /** The title of macOS's own folder picker that the button opens. */
  "repos.add.pickerTitle": "Add a repository",
  /** {{name}}: the repository's name (its folder's name). */
  "repos.add.alreadyListed": "{{name}} is already in the list.",
  /** {{name}}: the repository's name. Its notes: the notes written on its branches. */
  "repos.add.restored": "{{name}} was archived; it is restored, with its notes.",

  // @where The sidebar on the left: the list of repositories, then links to the archive and Settings
  /** The list's heading (small capitals) and the sidebar's name for screen readers. */
  "repos.sidebar.repositories": "Repositories",
  /** The list's name for screen readers. */
  "repos.sidebar.list": "Repository list",
  "repos.sidebar.couldNotArchive": "Could not archive",
  "repos.sidebar.couldNotReadList": "Could not read the list",
  /** Under the heading when the list is empty. */
  "repos.sidebar.none": "No repositories yet.",

  // @where A repository's row (sidebar, archive page): its menu, and a badge
  /** Status pill after "Copy path". {{name}}: the repository's name. */
  "repos.menu.pathCopied": "Copied the path of {{name}}",
  "repos.menu.pathNotCopied": "Could not copy the path of {{name}}",
  /** Menu item: move this repository to the archive (it can be restored). A verb. */
  "repos.menu.archive": "Archive",
  /** Menu item on the archive page: bring the repository back to the sidebar. */
  "repos.menu.restore": "Restore",
  /** Menu item on the archive page; opens a confirmation. */
  "repos.menu.deletePermanently": "Delete permanently…",
  /** Narrow: a small badge: the repository's folder is no longer on disk. */
  "repos.row.missing": "missing",

  // @where The archive page (link at the foot of the sidebar): archived repositories
  /** The page's title and the sidebar's link to it: the archive, a noun. */
  "repos.archive.title": "Archive",
  "repos.archive.unreadable": "Could not read the archive",
  "repos.archive.couldNotRestore": "Could not restore",
  "repos.archive.empty": "Nothing is archived",
  "repos.archive.emptyHelp":
    "Archiving a repository (from its menu in the sidebar) takes it out of the list and stops reading it from git. Its notes are kept, and restoring it brings them back.",
  /** The list's heading, followed by a count. */
  "repos.archive.archived": "Archived",
  /** Tooltip of the (i) next to the heading. */
  "repos.archive.help":
    "Archived repositories are not read from git. Restoring one brings back its notes; deleting one forgets its notes. Nothing on disk is touched either way.",
  /** Under a repository's name. {{time}}: a relative time in the interface's language ("3 days ago", "just now"). */
  "repos.archive.archivedAgo": "Archived {{time}}",

  // @where The dialog that confirms deleting an archived repository for good
  /** {{name}}: the repository's name. */
  "repos.delete.title": "Delete {{name}} permanently?",
  "repos.delete.body":
    "gitool forgets {{name}}, and the notes written on its branches are deleted with it. The repository folder on disk is not affected.",
  "repos.delete.couldNotDelete": "Could not delete",
  /** The dialog's red button. */
  "repos.delete.confirm": "Delete permanently",

  // @where The Settings page (link at the foot of the sidebar)
  /** The page's title and the sidebar's link to it. */
  "settings.page.title": "Settings",

  // @where Settings page, Tools section: one row each for git, GitHub CLI and PATH
  "settings.tools.title": "Tools",
  /** Tooltip of the (i) next to the section's heading. */
  "settings.tools.help":
    "gitool runs your own git, with the PATH your login shell sets up, so your config, credentials and hooks apply.",
  "settings.tools.unreadable": "Could not read the environment",

  // @where Settings page, Tools section: the row of git or of GitHub CLI
  /** Under the tool's name: it was looked for on PATH and not found. */
  "settings.tool.notFound": "Not found on PATH.",
  /** The same, for GitHub CLI (gh), which pull requests need. */
  "settings.tool.notFoundGh":
    "Not found on PATH. Pull requests need it: their state on branch rows, and opening one.",
  /** Under the tool's name: the person chose its path. */
  "settings.tool.chosen": "Chosen by hand.",
  /** Under the tool's name: it was found on PATH (the opposite of "Not found on PATH."). */
  "settings.tool.found": "Found on PATH.",
  /** Narrow: at the row's end, after a green dot: the tool runs. Lower case, one or two words. */
  "settings.tool.works": "works",
  /** The green dot's name for screen readers. */
  "settings.tool.worksLabel": "Works",
  /** Narrow: at the row's end, after a grey dot: the tool was not found on PATH. Lower case. */
  "settings.tool.notFoundState": "not found",
  "settings.tool.notFoundLabel": "Not found",
  /** Narrow: at the row's end, after a red ×. Lower case. */
  "settings.tool.cannotRunState": "cannot run",
  "settings.tool.cannotRunLabel": "Cannot run",
  /** Error box title; its line goes on with the tool's own error, in English. {{tool}}: git or GitHub CLI. */
  "settings.tool.chosenUnusable": "The {{tool}} chosen cannot be used",
  /** Error box title. {{tool}}: git or GitHub CLI. */
  "settings.tool.cannotRun": "{{tool}} cannot run",
  /** A fold under the row: a field to type the tool's path. */
  "settings.tool.chooseByHand": "Choose by hand",
  /** The path field's name for screen readers. {{tool}}: git or GitHub CLI. */
  "settings.tool.pathOf": "Path of {{tool}}",
  "settings.tool.usePath": "Use this path",
  /** Button: stop using the chosen path and look the tool up on PATH again. */
  "settings.tool.findOnPath": "Find on PATH",
  /** Error box title when the typed path was refused. */
  "settings.tool.notUsed": "Not used",

  // @where Settings page, Tools section: the PATH row (where the programs gitool runs are looked up)
  "settings.path.asking": "Asking your login shell again…",
  "settings.path.notAsked": "Your login shell could not be asked.",
  /** {{count}}: how many folders PATH has. */
  "settings.path.folders_one": "{{count}} folder, where git and the programs git runs are found.",
  "settings.path.folders_other":
    "{{count}} folders, where git and the programs git runs are found.",
  /** Narrow: a small badge at the row's end: where PATH came from. */
  "settings.path.badgeLoginShell": "login shell",
  /** Narrow: badge: PATH as remembered from an earlier launch. */
  "settings.path.badgeRemembered": "remembered",
  /** Narrow: badge: a fixed list of usual folders, used when the shell cannot be asked. */
  "settings.path.badgeFallback": "fallback",
  /** Narrow: badge: the PATH this process was started with. */
  "settings.path.badgeInherited": "inherited",
  /** A fold under the row. */
  "settings.path.details": "Where it comes from, and its folders",
  /** In the fold. <shell/>: the login shell's path, shown short (it copies on click). */
  "settings.path.fallback": "A fixed list of the usual folders: <shell/> could not be asked.",
  /** <shell/>: the login shell's path. */
  "settings.path.rememberedAsking":
    "The PATH <shell/> gave at an earlier launch, while it is asked again.",
  "settings.path.rememberedNotAsked":
    "The PATH <shell/> gave at an earlier launch, as it could not be asked this time.",
  "settings.path.loginShell": "From your login shell, <shell/>, at this launch.",
  "settings.path.inherited": "This process's own PATH.",
  /** Error box title; the shell's own words follow, in English. */
  "settings.path.shellSaid": "The shell said",

  // @where Settings page, Watching section: whether changes made outside gitool (an editor, git in a terminal) are seen
  "settings.watch.title": "Watching",
  "settings.watch.name": "Changes made outside gitool",
  /** Part of the summary below. */
  "settings.watch.repositories_one": "{{count}} repository",
  "settings.watch.repositories_other": "{{count}} repositories",
  /** Part of the summary below. */
  "settings.watch.folders_one": "{{count}} folder",
  "settings.watch.folders_other": "{{count}} folders",
  /** {{repositories}}: "3 repositories"; {{folders}}: "2 folders" (both from the entries above). */
  "settings.watch.summary": "{{repositories}} in {{folders}}.",
  /** The same, when some repositories are not watched. {{unwatched}}: how many repositories of the list are not watched (their folder is missing, or git cannot read it). */
  "settings.watch.summaryUnwatched":
    "{{repositories}} in {{folders}}; {{unwatched}} not watched (folder missing or unreadable).",
  /** Narrow: at the row's end, after a yellow dot: how many problems the watcher had. */
  "settings.watch.problems_one": "{{count}} problem",
  "settings.watch.problems_other": "{{count}} problems",
  /** The yellow dot's name for screen readers. */
  "settings.watch.problemsLabel": "Problems",
  /** Narrow: at the row's end, after a green dot: watching works. Lower case. */
  "settings.watch.watching": "watching",
  "settings.watch.watchingLabel": "Watching",
  /** A fold under the row listing the watcher's latest errors (in English). */
  "settings.watch.latestProblems": "The latest problems",

  // @where The page shown in place of a repository's page when there is no git to run
  "settings.gitMissing.title": "git is missing",
  "settings.gitMissing.heading": "gitool cannot run git",
  "settings.gitMissing.why": "Repositories are read with git, so their pages wait until it works.",
  /** {{shell}}: the login shell's path. */
  "settings.gitMissing.notFoundLoginShell":
    "No git was found on the PATH from your login shell ({{shell}}).",
  "settings.gitMissing.notFoundRemembered":
    "No git was found on the PATH from your login shell ({{shell}}), as remembered from an earlier launch.",
  "settings.gitMissing.notFoundFallback":
    "No git was found on the PATH from the usual folders (your login shell could not be asked).",
  "settings.gitMissing.notFoundInherited":
    "No git was found on the PATH from this process's own environment.",
  /** {{problem}}: git's or the check's own words, in English. */
  "settings.gitMissing.foundBroken": "The git found does not work: {{problem}}.",
  /** {{path}}: the git's path; {{problem}}: its own words, in English. */
  "settings.gitMissing.pathBroken": "{{path}} does not work: {{problem}}.",
  "settings.gitMissing.chosenBroken": "The git chosen in Settings cannot be used: {{problem}}.",
  "settings.gitMissing.chosenPathBroken":
    "The git chosen in Settings, {{path}}, cannot be used: {{problem}}.",
  "settings.gitMissing.openSettings": "Open Settings",

  // @where Times shown in rows and tooltips. Short forms sit in narrow columns (about 8 characters)
  /** Narrow: a time less than a minute ago (rows have a narrow column for times). */
  "time.relative.justNow": "just now",
  /** Narrow: {{n}}: a number of years. Rows have a narrow column for it. */
  "time.short.years": "{{n}} yr ago",
  /** Narrow: {{n}}: a number of months (30 days). */
  "time.short.months": "{{n}} mo ago",
  /** Narrow: {{n}}: a number of weeks. */
  "time.short.weeks": "{{n}} wk ago",
  /** Narrow: {{n}}: a number of days. */
  "time.short.days": "{{n}} d ago",
  /** Narrow: {{n}}: a number of hours. */
  "time.short.hours": "{{n}} h ago",
  /** Narrow: {{n}}: a number of minutes. */
  "time.short.minutes": "{{n}} min ago",
  /** A full date and time in a tooltip. {{date}}: "Dec 6, 2026"; {{clock}}: "3:04 PM" (each already in the interface's language). */
  "time.format.exact": "{{date}}, {{clock}}",
  /** A short date and a 24-hour time. {{date}}: "Nov 20" (or "Nov 20, 2025"); {{clock}}: "10:41". */
  "time.format.dateAndClock": "{{date}}, {{clock}}",

  // @where Branches: how a checkout is named, and short descriptions of a branch's state, in branch rows and tooltips
  /** The repository's own folder, as a checkout's name (the other checkouts go by their folders' names). */
  "branches.location.main": "main checkout",
  /** The same when the repository is bare (has no files checked out). */
  "branches.location.bare": "bare repository",
  /** Uncommitted files of each kind, joined with " · ". {{n}}: how many files. Lower case, short. */
  "branches.counts.staged": "{{n}} staged",
  "branches.counts.unstaged": "{{n}} unstaged",
  "branches.counts.untracked": "{{n}} untracked",
  "branches.counts.conflicted": "{{n}} conflicted",
  /** Narrow: no uncommitted changes (in the branch row's narrow column for changes, and in tooltips). */
  "branches.counts.clean": "clean",
  /** Against the base branch. {{ahead}}: how many commits the branch has that the base lacks; {{behind}}: how many the base has that the branch lacks. Lower case, short. */
  "branches.base.even": "even with base",
  /** The branch's work is in the base already. */
  "branches.base.mergedBehind": "merged · {{behind}} behind",
  "branches.base.behind": "{{behind}} behind",
  "branches.base.ahead": "{{ahead}} ahead",
  "branches.base.aheadBehind": "{{ahead}} ahead, {{behind}} behind",
  /** Against the branch's upstream on the remote. Lower case. */
  "branches.upstream.notPushed": "not pushed yet",
  /** {{upstream}}: the remote branch it follows ("origin/main"), not its own name. */
  "branches.upstream.followsOther": "not pushed yet; follows {{upstream}} until its first push",
  /** {{upstream}}: "origin/feature": the branch no longer exists on the remote. */
  "branches.upstream.gone": "{{upstream}} is gone from the remote",
  /** {{ahead}}: how many commits there are to push; {{behind}}: how many to pull. */
  "branches.upstream.pushAndPull": "{{ahead}} to push, {{behind}} to pull",
  "branches.upstream.toPush": "{{ahead}} to push",
  "branches.upstream.toPull": "{{behind}} to pull",
  "branches.upstream.upToDate": "up to date",
  /** In place of a short commit hash, when a branch has no commit. */
  "branches.commit.none": "no commit",

  // @where A repository's page: the branch list (one row per branch) and its top bar
  /** The list's heading, followed by a count. */
  "branches.list.title": "Branches",
  /** Tooltip of the top bar's "Sessions" button. {{repository}}: the repository's name. */
  "branches.list.allSessions": "Every agent session of {{repository}}, by branch and by checkout",
  /** The top bar's refresh button: tooltip and screen-reader name. */
  "branches.list.refresh": "Refresh",
  /** In the top bar, after the repository's name. {{base}}: the base branch ("origin/main"). Lower case. */
  "branches.list.comparedWith": "compared with {{base}}",
  "branches.list.noBase": "no base branch",
  "branches.list.notesUnreadable": "Could not read the notes on these branches",
  "branches.list.empty": "No branches with commits yet",
  "branches.list.emptyHelp": "A branch shows here once it has its first commit.",
  /** Narrow: a small badge after a branch's name (in the branch list, and in a branch page's top bar): the base branch's own local copy. */
  "branches.row.base": "base",
  /** Narrow: a small badge after a branch's name: the branch's work is in the base. */
  "branches.row.merged": "merged",

  // @where A branch row's menu ("…" or right-click), and the buttons of its drawer
  "branches.menu.openChanges": "Open changes",
  /** Opens the branch's drawer: its details and note. */
  "branches.menu.details": "Details and note…",
  /** Opens the drawer listing the branch's agent sessions. */
  "branches.menu.sessions": "Sessions…",
  /** In a branch row's menu and in the "…" menu of a branch's page. */
  "branches.menu.copyBranch": "Copy branch name",
  /** Status pill after "Copy branch name" (a branch row's menu or a branch page's). */
  "branches.menu.branchCopied": "Copied the branch name",
  "branches.menu.branchNotCopied": "Could not copy the branch name",

  // @where A branch row: where it is checked out and what changed (narrow columns at the row's end)
  /** Narrow: in the branch row's column for where it is checked out, when it is not. Lower case. */
  "branches.where.notCheckedOut": "not checked out",
  /** Narrow: a small badge: the worktree's folder is no longer on disk. */
  "branches.where.missing": "missing",
  /** A lock after a worktree that git keeps locked: its screen-reader name and tooltip. */
  "branches.where.locked": "Locked",
  /** {{reason}}: the reason the worktree was locked with (as written by whoever locked it). */
  "branches.where.lockedWhy": "Locked: {{reason}}",
  /** Narrow: in the row's narrow column for changes (and as the value of "Changes" on a branch page's Info tab): `git status` failed for this checkout (the error is in the tooltip, in English). */
  "branches.changes.statusFailed": "status failed",
  /** Narrow: in that column (and as the value of "Changes" on a branch page's Info tab): a bare repository has no files checked out. */
  "branches.changes.noWorkingTree": "no working tree",
  /** The red ×'s screen-reader name (in a branch row's column for changes, and before a branch page's line naming the files with merge conflicts). */
  "branches.changes.conflictsLabel": "Conflicts",
  /** Narrow: in that column: how many files have merge conflicts. */
  "branches.changes.conflicts_one": "{{count}} conflict",
  "branches.changes.conflicts_other": "{{count}} conflicts",
  /** Narrow: in that column: how many files have uncommitted changes. */
  "branches.changes.files_one": "{{count}} change",
  "branches.changes.files_other": "{{count}} changes",

  // @where A branch's facts: in the card on hovering its name, in its drawer, and on a branch page's Info tab (label on the left, value on the right)
  "branches.facts.changes": "Changes",
  "branches.facts.againstBase": "Against base",
  "branches.facts.upstream": "Upstream",
  "branches.facts.pullRequest": "Pull request",
  "branches.facts.lastCommit": "Last commit",
  "branches.facts.checkedOut": "Checked out",
  /** The value of "Checked out" when it is not. */
  "branches.facts.nowhere": "nowhere",
  /** After the session count. {{time}}: a relative time ("3 days ago"). */
  "branches.facts.lastActive": "the last active {{time}}",
  /** The branch's note (what people write about it: a line or several); also the drawer's field label, and the heading over the field on a branch page's Info tab. */
  "branches.facts.note": "Note",

  // @where A branch's drawer (from "Details and note…"): its note, then its facts; the note's field is also on a branch page's Info tab
  /** Under the branch's name. {{repository}}: the repository's name. */
  "branches.drawer.branchIn": "Branch in {{repository}}",
  /** Under the note's field (in the drawer, and on a branch page's Info tab). */
  "branches.drawer.keptHere": "Notes are kept on this Mac only.",
  /** The note field's placeholder. */
  "branches.note.placeholder": "Add a note",
  "branches.note.noteOn": "Note on {{branch}}",
  /** {{reason}}: why, in English. */
  "branches.note.notSaved": "Not saved: {{reason}}",

  // @where Under the branch list: sessions on no branch of it, as links
  "branches.leftovers.also": "Also:",
  "branches.leftovers.noBranch_one": "{{count}} session with no branch",
  "branches.leftovers.noBranch_other": "{{count}} sessions with no branch",
  "branches.leftovers.gone_one": "{{count}} branch with sessions, now gone",
  "branches.leftovers.gone_other": "{{count}} branches with sessions, now gone",

  // @where The branch list's second section: checkouts on no branch of the list
  "branches.other.title": "Other checkouts",
  /** Tooltip of the (i) next to the heading. */
  "branches.other.help":
    "Checkouts that are not on a branch of the list: a detached HEAD, a bare repository, or a branch with no commits yet.",
  /** Under the checkout's name. {{commit}}: a short commit hash. */
  "branches.other.detached": "detached at {{commit}}",
  "branches.other.bare": "bare",
  /** {{branch}}: the branch checked out, which has no commit yet. */
  "branches.other.unborn": "on {{branch}}, no commits yet",

  // @where A repository's page in place of its branches, when it cannot be shown
  /** {{name}}: the repository's name. */
  "branches.repository.missing": "{{name}} is missing",
  /** <path/>: the repository's path, shown short (a click copies it). */
  "branches.repository.missingHelp":
    "There is no folder at <path/> any more. Put it back, or archive the repository from its menu in the sidebar.",
  "branches.repository.archived": "{{name}} is archived",
  /** <archive>…</archive>: a link to the archive page. */
  "branches.repository.archivedHelp":
    "Restore it from the <archive>archive</archive> to see its branches again.",
  /** The page's title when the repository's name is not known. */
  "branches.repository.title": "Repository",
  "branches.repository.unreadable": "Could not read this repository",

  // @where A branch's page (a click on a branch row): its top bar, and the tabs under it (its diffs, its commits, its sessions, its info; a tab's name may be followed by a count)
  /** A tab: what the branch committed since it left the base, as one diff. {{base}}: the base branch ("origin/main"). */
  "branches.detail.committed": "Committed vs {{base}}",
  /** A tab: the branch's list of commits (the Commits tab). */
  "branches.detail.commits": "Commits",
  /** A tab: the agent sessions that worked on the branch (or ran in the checkout). A count follows. */
  "branches.detail.sessions": "Sessions",
  /** A tab, the last: the branch's note, where it is checked out and the rest of its facts. */
  "branches.detail.info": "Info",
  /**
   * On the Info tab: the heading over the branch's details (where it is checked out, its changes,
   * its upstream, its last commit…). The same details the branch's drawer lists, which a branch
   * row's menu opens as "Details and note…" (branches.menu.details): the same word for both.
   */
  "branches.detail.facts": "Details",
  /** The page's title when it was for a checkout on no branch, and that checkout is not there any more. */
  "branches.detail.checkout": "Checkout",
  /** The heading when the branch or the checkout of the page is not there any more. */
  "branches.detail.notFound": "Not found",
  /** {{repository}}: the repository's name. */
  "branches.detail.checkoutGone": "No checkout of {{repository}} is there any more.",
  /** {{repository}}: the repository's name; {{branch}}: the branch the page was for. */
  "branches.detail.branchGone": "{{repository}} has no branch called {{branch}} any more.",
  /** The top bar's button that reads the branch and its diff again: its tooltip and screen-reader name. */
  "branches.detail.reload": "Reload",
  /** On the Info tab, under where the checkout is, when its HEAD is detached. <hash/>: the short commit hash. */
  "branches.detail.detachedAt": "detached at <hash/>",
  /** The start of a red line; the files with merge conflicts follow it (no colon in English), separated as in a list. */
  "branches.detail.conflictsIn": "Merge conflicts in",
  /** On the Info tab of a checkout with no files to show (a bare repository, or a worktree whose folder is gone), which then has no tab of changes. */
  "branches.detail.noWorkingTree": "This checkout has no working tree.",

  // @where A branch page's Commits tab: the list of commits (cards of rows, a page at a time)
  /** A card's heading when the branch is compared with the base: its own commits. {{branch}}: the branch. A count follows. */
  "commits.list.own": "On {{branch}}",
  /** A card's heading when there is no base: the branch's whole history. */
  "commits.list.history": "History of {{branch}}",
  /** Stands for the base branch in the lines below when its name is not known. */
  "commits.list.theBase": "the base",
  "commits.list.noCommits": "{{branch}} has no commits.",
  /** {{base}}: the base branch ("origin/main"). */
  "commits.list.nothingOwn": "Nothing on {{branch}} that {{base}} does not have.",
  /** The last row of a card. {{n}}: how many more it shows (50). */
  "commits.list.more": "Show {{n}} more",
  /** A second card: the history the branch shares with the base. */
  "commits.list.shared": "Shared with {{base}}",
  "commits.list.noShared": "{{branch}} shares no history with {{base}}.",
  "commits.list.older": "Show older commits",
  /** Button under the first card that opens the second. */
  "commits.list.earlier": "Show earlier history, shared with {{base}}",
  "commits.list.unreadable": "Could not list the commits",
  "commits.list.branchUnreadable": "Could not read the branch",

  // @where A commit's row in the Commits tab, the card on hovering its subject, and its menu
  /** The row's "…" button, for screen readers. {{hash}}: the short commit hash. */
  "commits.row.actions": "Actions for commit {{hash}}",
  /** The subject's screen-reader name; a click shows the commit. {{subject}}: the commit's title line, free text: after a colon or in “”. */
  "commits.row.showLabel": "Show commit {{hash}}: {{subject}}",
  /** In place of the subject when the commit has no message (say "commit message" in full). */
  "commits.row.noMessage": "(no message)",
  /** The short hash's screen-reader name; a click copies the whole hash. {{id}}: the whole hash. */
  "commits.hash.copyLabel": "Copy commit hash {{id}}",
  /** The screen-reader name of the faces under a row's subject (the author's, then the co-authors'), which show a card of who they are. {{names}}: their names, already joined as a list in the interface's language ("Ada, Grace and Claude"). */
  "commits.row.people": "Written by {{names}}",
  /** Read out after the type of a subject written as "type!: …" (the "!" is drawn in red): the commit breaks something that used to work. */
  "commits.subject.breaking": "Breaking change",
  /** Narrow: a small badge at a commit row's end: the commit is not on the remote yet. */
  "commits.mark.unpushed": "not pushed",
  /** Narrow: a small badge after a commit's subject: it is a merge commit. */
  "commits.mark.merge": "merge",
  /** Labels in the hover card (left column). "Author" is also the role beside the author's name in the card of a commit's people and in the tip on their name at the top of a commit (the other role is "Co-author"). */
  "commits.card.author": "Author",
  /** When the commit was written (its author time); also names that time in tooltips. */
  "commits.card.written": "Written",
  /** When it was committed, if later than written (rebased or amended). */
  "commits.card.committed": "Committed",
  /** The label of the hover card's line with the whole commit hash (the line under it is the parent's hash). */
  "commits.card.commit": "Commit",
  "commits.card.parent": "Parent",
  "commits.card.parents": "Parents",
  /** Tooltip of "not pushed" when the repository has no remote. */
  "commits.unpushed.noRemote": "Not pushed: the repository has no remote",
  /** {{target}}: the upstream branch ("origin/feature"). */
  "commits.unpushed.upstream": "Not on {{target}} yet",
  /** {{target}}: a remote ("origin"). */
  "commits.unpushed.remote": "On no branch of {{target}} yet",
  "commits.unpushed.anyRemote": "On no remote's branch yet",
  /** Tooltip of "merge". {{n}}: how many parents the merge commit has; {{first}}: the first parent's short hash. */
  "commits.merge.words": "A merge of {{n}} parents; its changes are shown against the first",
  "commits.merge.wordsFirst":
    "A merge of {{n}} parents; its changes are shown against the first, {{first}}",
  /** Menu items. "Show changes" opens the commit. */
  "commits.menu.showChanges": "Show changes",
  "commits.menu.copyHash": "Copy commit hash",
  "commits.menu.hashCopied": "Copied the commit hash",
  "commits.menu.hashNotCopied": "Could not copy the commit hash",
  "commits.menu.copyMessage": "Copy message",
  "commits.menu.messageCopied": "Copied the commit message",
  "commits.menu.messageNotCopied": "Could not copy the commit message",
  "commits.menu.messageUnreadable": "Could not read the commit message",

  // @where One commit, shown over the Commits tab: its title, author and time, its message folded, then its diff
  /** The back button, to the list of the Commits tab (the tab's own name). */
  "commits.view.back": "Commits",
  /** The fold holding the whole commit message. */
  "commits.view.message": "Message",
  /** A tooltip line. {{time}}: a full date and time. */
  "commits.view.committedAt": "Committed {{time}}",
  /** After the author and time, for a commit with no parent: everything in it is shown as added. */
  "commits.view.firstCommit": "the first commit, shown against nothing",
  "commits.view.unreadable": "Could not read this commit",
  /** At the end of the unfolded message when it was too long to show whole. */
  "commits.view.messageCut": "The message goes on: only its first 64 KiB are shown.",
  /** The screen-reader name of the list under the message of its trailers other than co-authors (lines such as "Signed-off-by: …" or "Refs: …" at its end; their keys are shown as written, never translated). */
  "commits.view.trailers": "Trailers",

  // @where The people of a commit (its author and its co-authors, named by "Co-authored-by" lines at the end of its message): a card on hovering their faces in a commit's row; a tip on each of them at the top of one commit
  /** The role beside a co-author's name (the author's is "Author"). */
  "commits.people.coAuthor": "Co-author",
  /** The screen-reader name of a person's e-mail address, or of their name at the top of a commit: a click copies the address. {{email}}: the address. */
  "commits.people.copyAddress": "Copy {{email}}",
  /** In the status pill after a click on an address (a person's, or a mail link in a message). */
  "commits.people.addressCopied": "Copied the address",
  "commits.people.addressNotCopied": "Could not copy the address",
  /** In place of the address of a co-author whose line gives only a name. */
  "commits.people.noAddress": "No e-mail address",
  /** A line in the tip on a person at the top of a commit, when their face is the picture of the GitHub account GitHub matched their address to (only then; otherwise their face is drawn from their initials). {{login}}: that account's user name, shown after an "@" as GitHub does, never translated. */
  "commits.people.githubPicture": "Picture from GitHub: @{{login}}",
  /** The screen-reader name of the "+N" after the names at the top of a commit (which shows a card of the rest); also shown at the foot of a card of a commit's people when the commit names more co-authors than are listed. {{count}}: how many more people. */
  "commits.people.more_one": "{{count}} more person",
  "commits.people.more_other": "{{count}} more people",

  // @where One commit's message, unfolded at its top: drawn from its Markdown (links copy their address when clicked, images are never loaded)
  /** A link's screen-reader name. {{url}}: where it goes. */
  "commits.message.copyLink": "Copy link {{url}}",
  /** In the status pill after a click on a link. */
  "commits.message.linkCopied": "Copied the link",
  "commits.message.linkNotCopied": "Could not copy the link",
  /** Shown in place of an image, which is never loaded. {{what}}: the image's description as the message gives it, or its address when it has none (free text). */
  "commits.message.image": "Image: {{what}}",
  /** Screen-reader names of a task list's boxes, ticked and not. */
  "commits.message.taskDone": "Done",
  "commits.message.taskOpen": "Not done",

  // @where A diff (a branch's tabs, a commit): the list of changed files on its left
  /** The list's name for screen readers. Also the name of the list beside the Uncommitted diff (where files are ticked). */
  "diff.list.label": "Changed files",
  /** The list's heading until its files are known. Also used by the list beside the Uncommitted diff. */
  "diff.list.title": "Files",
  /** The list's heading. {{count}}: how many files changed. Also used by the list beside the Uncommitted diff, after its box that ticks every file. */
  "diff.list.files_one": "{{count, number}} file",
  "diff.list.files_other": "{{count, number}} files",
  /** Narrow: after the heading while the diff loads. Lower case. */
  "diff.list.loading": "loading…",
  /** Narrow: at a file's row end, in place of its line counts: nothing in it changed. Lower case. */
  "diff.list.unchanged": "unchanged",
  /** Narrow: in that place: a binary file. Lower case. */
  "diff.list.binary": "binary",
  /** Narrow: in that place: too large to load by default (its header in the diff has a button that loads it). Lower case. */
  "diff.list.notLoaded": "not loaded",
  /** Narrow: in that place: the file has merge conflicts. Lower case. */
  "diff.list.conflict": "conflict",
  /** For screen readers: the switch at the right of the list's heading, between its two ways of showing the files (the two entries below). Also used by the list beside the Uncommitted diff. */
  "diff.list.view": "Show files as",
  /** Its first choice: one option of that two-icon segmented control, named for screen readers and in its icon's tooltip. A short noun (the group's name above already says "show files as"): one row per file, its folders faint before its name. */
  "diff.list.viewList": "List",
  /** Its second choice, the other option of that segmented control, likewise a short noun: the files under their folders, which fold (a folder tree, not a chart). */
  "diff.list.viewTree": "Tree",

  // @where A diff: what its area says when there is no diff to look at (loading, nothing to show), and the error boxes over it
  "diff.status.loading": "Loading diff…",
  "diff.status.noChanges": "No changes",
  /** There are changed files, but none is left to show. */
  "diff.status.nothingLeft": "No changes left to show",
  /** Error box titles; the error follows, in English. */
  "diff.status.couldNotLoad": "Could not load the diff",
  "diff.status.couldNotRefresh": "Could not refresh the diff",
  "diff.status.highlightFailed": "Syntax highlighting failed",
  /** Workers: the background threads that colour the code. */
  "diff.status.highlightFailedEverywhere":
    "Syntax highlighting failed in every worker; highlighting on the main thread",
  /** One line of the error box above (its details, among the browser's own words): a worker whose script did not load. {{type}}: the browser's name for what happened ("error"). */
  "diff.status.workerNotStarted": "a highlighting worker could not start ({{type}})",

  // @where A diff: the right of a file's header when it has no lines to count, and the button that loads a file over the size limit
  "diff.note.emptyAdded": "Empty file added",
  "diff.note.emptyDeleted": "Empty file deleted",
  "diff.note.renamedOnly": "Renamed, contents unchanged",
  "diff.note.noContentChanges": "No content changes",
  /** Only the file's mode (its permissions) changed. {{old}}, {{now}}: the modes before and now ("100644", "100755"). */
  "diff.note.mode": "Mode {{old}} → {{now}}",
  "diff.note.binary": "Binary file",
  "diff.note.conflict": "Merge conflict, not shown",
  /** A file whose diff is larger than the size limit, so not loaded until asked. {{size}}: its size ("2.4 MB"); {{limit}}: the limit ("1 MB"). */
  "diff.note.overLimitSized": "{{size}} diff, over the {{limit}} limit; not loaded",
  "diff.note.notLoadedSized": "{{size}} diff, not loaded",
  "diff.note.overLimit": "Diff over {{limit}}, not loaded",
  "diff.note.notLoaded": "Not loaded",
  /** The button that loads such a file, and what it says while it loads and after a failure. */
  "diff.note.load": "Load diff",
  "diff.note.loading": "Loading…",
  "diff.note.retry": "Retry",
  /** In red next to that button when loading failed because the file is no longer changed. */
  "diff.note.gone": "git no longer reports changes in this file",

  // @where The operations (fetch, pull, push, merge, open a PR; stage, unstage, commit): the button that runs one, in its dialog and in menus; also the dialog's title until its preview is read
  "operations.verb.fetch": "Fetch",
  "operations.verb.pull": "Pull",
  "operations.verb.push": "Push",
  "operations.verb.merge": "Merge",
  "operations.verb.openPullRequest": "Open pull request",
  "operations.verb.stage": "Stage",
  "operations.verb.unstage": "Unstage",
  "operations.verb.commit": "Commit",
  /** The pull that sets the uncommitted changes in its way aside, pulls, and puts them back (git's autostash); offered only when a plain pull would stop because of those changes. While it runs, the button says the same as a plain pull's. */
  "operations.verb.pullKeepingChanges": "Keep changes and pull",
  /** The same button while the operation runs. */
  "operations.running.fetch": "Fetching…",
  "operations.running.pull": "Pulling…",
  "operations.running.push": "Pushing…",
  "operations.running.merge": "Merging…",
  /** Opening a PR. */
  "operations.running.openPullRequest": "Opening…",
  "operations.running.stage": "Staging…",
  "operations.running.unstage": "Unstaging…",
  "operations.running.commit": "Committing…",

  // @where A branch's menu ("…" or right-click): the operations, each with a second line (what it would do, or why it cannot run, in the core's words), and its PR's items
  /** Opens the merge's dialog when the branch it goes into is not known. */
  "operations.menu.merge": "Merge…",
  /** {{into}}: the local branch it is merged into ("main"). */
  "operations.menu.mergeInto": "Merge into {{into}}…",
  "operations.menu.openPullRequest": "Open pull request…",
  /** Narrow: an item's second line while what it would do is asked. */
  "operations.menu.checking": "Checking…",
  /** Narrow: Pull's second line when uncommitted changes stand in its way and its dialog offers "Keep changes and pull". */
  "operations.menu.keepChanges": "Can keep your changes and pull",
  /** {{number}}: the PR's number. */
  "operations.menu.openOnGitHub": "Open #{{number}} on GitHub",
  /** Copies the PR's link. */
  "operations.menu.copyLink": "Copy link",
  /** Status pill after "Copy link". */
  "operations.menu.linkCopied": "Copied the link",
  "operations.menu.linkNotCopied": "Could not copy the link",

  // @where A branch's PR: the small mark after its name (its number and state), its tooltip, the branch's facts, and what opening it says
  /** A PR's state, after its number ("#12 · open"). Lower case. */
  "operations.pullRequest.open": "open",
  "operations.pullRequest.draft": "draft",
  "operations.pullRequest.merged": "merged",
  "operations.pullRequest.closed": "closed",
  /** The mark's screen-reader name; a click opens it. {{number}}: the PR's number; {{state}}: its state, one of the four entries above. */
  "operations.pullRequest.markLabel": "Pull request #{{number}}, {{state}}: open on GitHub",
  /** The tooltip's last line. */
  "operations.pullRequest.clickToOpen": "Click to open it on GitHub",
  /** Status pill. {{number}}: the PR's number. */
  "operations.pullRequest.opened": "Opened #{{number}} on GitHub",
  /** Status pill. {{number}}: the PR's number; {{reason}}: why, in English. */
  "operations.pullRequest.notOpened": "Could not open #{{number}}: {{reason}}",

  // @where A repository's top bar: the Fetch button's tooltip and what fetching says, and a faint mark when its PRs cannot be read
  /** Tooltip while it fetches. */
  "operations.fetch.runningHelp": "Fetching every remote; click to stop",
  "operations.fetch.never": "Fetch every remote. Not fetched yet",
  /** {{time}}: a relative time ("3 h ago"); the full time is on a line below. */
  "operations.fetch.last": "Fetch every remote. Last fetched {{time}}",
  /** Status pill. {{reason}}: why, in English (the core's or git's words). */
  "operations.fetch.notFetched": "Not fetched: {{reason}}",
  /** Status pill after Fetch was clicked again to stop it. */
  "operations.fetch.stopped": "Stopped fetching",
  /** Narrow: a small faint mark, struck through: the repository's PRs could not be read. */
  "operations.pullRequests.mark": "PRs",
  /** The mark's screen-reader name. */
  "operations.pullRequests.unreadableLabel": "Pull requests could not be read",
  /** The mark's tooltip; the reason follows on the next line, in English. {{repository}}: the repository on GitHub ("owner/name"). */
  "operations.pullRequests.unreadable": "Pull requests of {{repository}} could not be read:",

  // @where An operation's dialog: what it would do (the core's words, in English) with the commands and their output a fold away, and what stands in the way
  /** A fold's label: the one command it runs. */
  "operations.dialog.command": "Command",
  /** The same, for several commands. */
  "operations.dialog.commands": "Commands",
  /** Under a command: where it runs. <folder/>: the folder, shown short. */
  "operations.dialog.runsIn": "in <folder/>",
  /** After that and a "·", for a command that goes over the network. */
  "operations.dialog.network": "uses the network",
  /** A fold's label: what the commands printed. */
  "operations.dialog.output": "Output",
  /** In the output, for a command that did not run. {{reason}}: why, in the core's words (English). */
  "operations.dialog.skipped": "skipped: {{reason}}",
  "operations.dialog.copyOutput": "Copy output",
  /** Status pill after "Copy output". */
  "operations.dialog.outputCopied": "Copied the output",
  "operations.dialog.outputNotCopied": "Could not copy the output",
  /** Screen-reader names of the dots before lines in the core's words: why it cannot run now, a warning, a reason it was refused. */
  "operations.dialog.blocker": "Not possible now",
  "operations.dialog.warning": "Warning",
  "operations.dialog.reason": "Reason",
  /** Before the files a merge would conflict in. */
  "operations.dialog.wouldConflict": "Would conflict in:",
  /** Error box titles; the error follows, in English. */
  "operations.dialog.unreadable": "Could not read the repository",
  "operations.dialog.couldNotStart": "The run could not start",
  /** The Cancel button after it was clicked, until the run stops. */
  "operations.dialog.stopping": "Stopping…",
  /** A button after a refusal because the repository changed since it was read: read it again. */
  "operations.dialog.lookAgain": "Look again",
  /** A button after a run that failed or was refused. */
  "operations.dialog.tryAgain": "Try again",

  // @where A pull's dialog when uncommitted changes in the folder stand in its way: a box offering the pull that keeps them (git sets them aside, pulls, and puts them back), with what it does or why it cannot, in the core's words (English)
  /** The box's heading. */
  "operations.keep.title": "Pull, keeping your changes",
  /** Before the files changed both in the folder and by the pull, whose changes git merges back into the new versions. */
  "operations.keep.merged": "Your changes are merged into:",

  // @where The dialog that opens a PR: its fields
  "operations.form.title": "Title",
  "operations.form.description": "Description",
  /** The description field's placeholder. */
  "operations.form.optional": "Optional",
  /** The label of the field naming the branch the PR goes into. */
  "operations.form.into": "Into",
  /** A checkbox: open the PR as a draft. */
  "operations.form.draft": "Draft",

  // @where An operation's dialog after a run that did not go through: how it ended (a sentence in the core's words, then git's own) and what to do next
  /** Screen-reader names of the dot before the sentence about how it ended. */
  "operations.outcome.done": "done",
  "operations.outcome.failed": "failed",
  "operations.outcome.cancelled": "cancelled",
  "operations.outcome.refused": "refused",
  "operations.ending.restored": "The folder is as it was before.",
  "operations.ending.notRestored":
    "The folder could not be put back as it was; look at it in a terminal.",
  /** Over a command to run once in a terminal (to sign in, say). <folder/>: the folder to run it in, shown short. */
  "operations.ending.signInWhere": "Once in a terminal, in <folder/>",
  "operations.ending.copyCommand": "Copy command",
  /** Status pill after "Copy command". */
  "operations.ending.commandCopied": "Copied the command",
  "operations.ending.commandNotCopied": "Could not copy the command",
  /** Under git's or gh's own words. {{tool}}: git or gh. */
  "operations.ending.copySaid": "Copy what {{tool}} said",
  /** Status pill after it. */
  "operations.ending.saidCopied": "Copied what {{tool}} said",
  "operations.ending.saidNotCopied": "Could not copy what {{tool}} said",

  // @where A branch's page: the name of the tab that shows the checkout's uncommitted changes and ticks what the next commit takes (a count follows it)
  /** A tab: the changes not committed yet (HEAD against the files, untracked ones included). One of a pair with the tab "Committed vs {{base}}" (branches.detail.committed). */
  "staging.tab.uncommitted": "Uncommitted",

  // @where The Uncommitted tab: the bar over its diff (how much is ticked, what stands in the way, and the button that opens the commit's dialog)
  /** Narrow: at the bar's left end: no file has anything staged. */
  "staging.bar.nothingStaged": "Nothing staged",
  /** Narrow: at the bar's left end: every changed file is staged (wholly or in part). {{count}}: how many files changed. */
  "staging.bar.staged_one": "{{count, number}} file staged",
  "staging.bar.staged_other": "{{count, number}} files staged",
  /** Narrow: in that place: some of the changed files are staged. {{staged}}: how many files have something staged; {{count}}: how many files changed. */
  "staging.bar.someStaged_one": "{{staged, number}} of {{count, number}} file staged",
  "staging.bar.someStaged_other": "{{staged, number}} of {{count, number}} files staged",
  /** Narrow: in the bar after a yellow dot (also the dot's screen-reader name): changes staged and then undone in the folder (or added and then deleted), which the diff no longer shows but a commit takes. {{count}}: how many such changes. */
  "staging.bar.hidden_one": "{{count, number}} staged change not in the files",
  "staging.bar.hidden_other": "{{count, number}} staged changes not in the files",
  /** Tooltip of the (i) after that count, and of the (i) after the heading "Staged, not in the files" in the list. */
  "staging.bar.hiddenHelp":
    "Staged, then changed back in the folder (or added and then deleted): the diff no longer shows it, but a commit includes it as staged. They are listed at the end of the file list.",
  /** For screen readers, while what is staged is read. */
  "staging.bar.reading": "Reading what is staged…",
  /** In red in the bar. {{reason}}: why, in English (git's or the core's words). */
  "staging.bar.unreadable": "Could not read what is staged: {{reason}}",
  /** The button at the bar's right end; it opens the commit's dialog. */
  "staging.bar.commit": "Commit…",
  /** Tooltip of that button while nothing is staged. */
  "staging.bar.commitNothing": "Tick what to commit first",
  /** Tooltip of that button while something stands in the way (a merge under way, …). The reason is in the red band just below the bar, under the button (the tooltip itself opens above the button): "below", not "above". */
  "staging.bar.commitBlocked": "Not possible here now; see the reason below",
  /** The (i) button's screen-reader name; its tooltip is the next entry. */
  "staging.bar.howLabel": "How ticking works",
  /** Tooltip of that (i). A tick (to tick: to mark for the next commit) is staging, as `git add` does; "a run" is a run of changed lines next to each other (one block of a change); "the strip" is the narrow bar at the left edge of a run's line numbers. */
  "staging.bar.how":
    "A tick is what the next commit takes: ticking stages it in git's index, as git add does, so what an agent or a terminal staged shows ticked here too. In the diff each changed line's number is a switch: the accent with a tick when the line is staged, grey when not. Pressing a number switches that line at once; keep the button down and drag over others to switch them the same way, and back to leave them as they were (the pressed line stays switched). It is staged when you let go. The strip at the left of a run of changed lines switches the whole run. A new, deleted or untracked file is one run: any of its numbers switches the whole file. Whole files are ticked in the list; in the tree, a folder's box ticks every file in it. A file with no lines to click (binary, permissions only, empty) has one row under its title, whose number switches the whole file; a file whose permissions changed along with its lines has a row of its own for the permission change, above its lines. Hold Shift to take everything from the last click to this one: files in the list, runs by their strips (across files), lines of one file by their numbers. A range takes what the last click did: ticked, or unticked.",
  /** In place of that (i), when this version of the diff viewer cannot mark lines: its screen-reader name and its tooltip. */
  "staging.bar.noLineMarks":
    "Runs, lines and permission changes cannot be ticked in the diff with this version of the diff viewer; tick whole files in the list (a permission change then goes with its file).",
  /** The start of a red band under the bar (also its dot's screen-reader name); the reasons follow, one to a line, in English (the core's words: a merge under way, unresolved conflicts, …). */
  "staging.bar.blocked": "Nothing can be ticked here now",

  // @where The Uncommitted tab: the list of changed files beside its diff, each with its tick box (a box's name is for screen readers and says what a press on it does). Its heading and its name are the diff's list's ("Files", "N files", "Changed files")
  /** The box at the head of the list: stages every file. */
  "staging.list.stageAll": "Stage all changes",
  /** The same box once everything is staged: unstages everything. */
  "staging.list.unstageAll": "Unstage all changes",
  /** A file's box. {{path}}: the file's path. */
  "staging.list.stageFile": "Stage {{path}}",
  "staging.list.unstageFile": "Unstage {{path}}",
  /** A folder's box in the tree view: every file in it, at any depth. {{folder}}: the folder's path. */
  "staging.list.stageFolder": "Stage every file in {{folder}}",
  "staging.list.unstageFolder": "Unstage every file in {{folder}}",
  /** In place of a file's box: the file has merge conflicts. The mark's screen-reader name. {{path}}: the file's path. */
  "staging.list.conflicted": "{{path}} has unresolved conflicts",
  /** That mark's tooltip. */
  "staging.list.conflictedHelp":
    "Unresolved conflicts: resolve them in the folder, then the file can be ticked.",
  /** A heading (small capitals) near the end of the list, over the staged changes the files no longer show (see "N staged changes not in the files" in the bar). */
  "staging.list.hiddenHeading": "Staged, not in the files",
  /** The box of one of those changes: unstaging it puts back in git's index what HEAD has. {{path}}: the file's path. */
  "staging.list.unstageHidden": "Unstage {{path}} (put back what HEAD has)",

  // @where The Uncommitted diff: a row in place of code that is no line of the file, in the interface's font (its line number cell, where there is one, switches what the row stands for)
  /** A file with no lines to click: under its title, in place of its lines. */
  "staging.row.binary": "Binary file",
  "staging.row.emptyAdded": "Empty file, added",
  "staging.row.emptyDeleted": "Empty file, deleted",
  /** A file that changed but has no changed lines to show (a change git describes with no lines). */
  "staging.row.noLines": "No lines changed",
  /** A file whose permissions changed: in place of its lines (only they changed), or above its lines (they changed too). {{old}}, {{now}}: the modes before and now ("100644", "100755"). */
  "staging.row.mode": "Permissions {{old}} → {{now}}",
  /** Above a file's lines, when what is staged of it matches none of its lines as they are now: its lines show no ticks, and a press on a line number stages or unstages the whole file. */
  "staging.row.unreproducible":
    "What is staged here matches none of these lines: a line number stages the whole file as it is now, and unstages it again.",

  // @where The Uncommitted tab: what a tick that did not go through says, in red in the bar over the diff and in the status pill at the foot of the window
  /** {{reason}}: why, in English (the core's words, or git's). */
  "staging.tick.notStaged": "Not staged: {{reason}}",
  "staging.tick.notUnstaged": "Not unstaged: {{reason}}",
  /** The {{reason}} of the two entries above when git failed: {{message}}: what was tried, a sentence in English (the core's words); {{said}}: the line git printed about it. */
  "staging.tick.gitSaid": "{{message}} git said: {{said}}",
  /** The file changed on disk after the diff on screen was read. */
  "staging.tick.diffWasOld":
    "The diff on screen was older than the file; it is read again. Tick again.",
  "staging.tick.dragDropped":
    "The diff was read again while the lines were dragged over; nothing was ticked. Drag again.",
  /** A Shift-click takes everything from the last click to this one; the last click failed. */
  "staging.tick.rangeWithoutStart":
    "The click a Shift-click starts from did not go through; click once without Shift first",
  /** Files of a Shift-click range not ticked, because they changed on disk after the diff was read. {{first}}: the first such file's path. */
  "staging.tick.leftOut":
    "{{first}} was left out of the range: the diff on screen is older than the file; it is read again",
  /** The same for more files. {{first}}: the first one's path; {{count}}: how many others. */
  "staging.tick.leftOutMore_one":
    "{{first}} and {{count, number}} more file were left out of the range: the diff on screen is older than those files; it is read again",
  "staging.tick.leftOutMore_other":
    "{{first}} and {{count, number}} more files were left out of the range: the diff on screen is older than those files; it is read again",

  // @where The commit's dialog (from "Commit…" over the Uncommitted diff): the commit message, then the staged files a fold away
  /** The label of the commit message's box (say "commit message" in full). */
  "staging.commit.message": "Message",
  /** That box's placeholder. */
  "staging.commit.messagePlaceholder":
    "What this commit does: a summary on the first line, details below",
  /** Not shown: what a screen reader says for the count at the end of the label's line ("73/72", shown only while the message's first line is longer than {{limit}}), and the box's description meanwhile. {{length}}: how many characters the first line has; {{limit}}: 72. */
  "staging.commit.summaryLength": "First line: {{length}} characters, more than {{limit}}",
  /** That count's tooltip. A reminder only: the commit can be made all the same. The tools that list commits are other places that show a repository's commits, such as GitHub's list of commits: not the list of files in this dialog, nor this app's Commits tab (which shortens a title to the width it has). {{limit}}: 72. */
  "staging.commit.summaryLongHelp":
    "The first line is the commit's title. Tools that list commits, such as GitHub, often truncate a title longer than {{limit}} characters. Put the details on the lines below.",
  /** A fold's label: the files the commit takes. {{count}}: how many. */
  "staging.commit.files_one": "File · {{count, number}}",
  "staging.commit.files_other": "Files · {{count, number}}",
  /** Narrow: after a file's path in that list: a staged change the folder's files no longer show. Lower case. */
  "staging.commit.notInFolder": "not in the files",
  /** The list's last line when it shows only the first files. {{count}}: how many it leaves out. */
  "staging.commit.moreFiles_one": "and {{count, number}} more file",
  "staging.commit.moreFiles_other": "and {{count, number}} more files",

  // @where Agent sessions: their sources' names and how a session without a title is named
  /** macOS's own Terminal app, by name (the other terminals keep their names: Warp, iTerm2, Ghostty). */
  "sessions.terminal.system": "Terminal",
  /** A session's name when it has no title. {{source}}: Claude Code, Claude Code Desktop or Codex; {{folder}}: the folder's name; {{time}}: when it started ("Nov 20, 05:09"). */
  "sessions.name.timed": "{{source}} in {{folder}}, {{time}}",
  /** The same without a time. */
  "sessions.name.untimed": "{{source}} in {{folder}}",
  /** In place of {{folder}} above when the session's folder is not known. */
  "sessions.name.unknownFolder": "an unknown folder",
  /** "3 sessions" (on rows, in tooltips). */
  "sessions.count.total_one": "{{count}} session",
  "sessions.count.total_other": "{{count}} sessions",
  /** Tooltip of a branch row's session count. {{time}}: a short relative time ("3 h ago"). */
  "sessions.count.withLast_one": "{{count}} session, the last active {{time}}",
  "sessions.count.withLast_other": "{{count}} sessions, the last active {{time}}",
  /** The count button's name for screen readers: a click lists them. */
  "sessions.count.show_one": "{{count}} session; show them",
  "sessions.count.show_other": "{{count}} sessions; show them",

  // @where A session's row: its name (a click opens or copies), where it ran, small badges, when it was active
  /** Tooltip line under the session's name: what a click on the name does. */
  "sessions.title.clickToCopy": "Click to copy the resume command",
  "sessions.open.hintClaudeDesktop": "Click to open in Claude Desktop",
  /** "the Codex app": Codex's desktop app (it may be called ChatGPT on the Mac). */
  "sessions.open.hintCodexApp": "Click to open in the Codex app",
  "sessions.open.hintTerminal": "Click to resume in a terminal",
  /** Where a session's folder would be named, when it has none. */
  "sessions.folder.none": "no folder",
  /** Narrow: a small badge after the folder: it is no longer on disk. */
  "sessions.folder.goneBadge": "gone",
  "sessions.folder.goneWhy": "The folder is not there any more; the resume command still names it.",
  /** Narrow: a small badge after the folder: someone moved the session to this branch by hand. Its tooltip says more. */
  "sessions.flag.moved": "moved",
  /** {{branch}}: the branch it was moved to. "Put back" is the menu item "Put back where it was found". */
  "sessions.flag.movedWhy": 'Moved to {{branch}} by hand; "Put back" in its menu undoes that.',
  /** Narrow: a small badge: the session was deleted in Claude Code Desktop. */
  "sessions.flag.deleted": "deleted",
  /** Tooltip of the "deleted" badge. */
  "sessions.flag.deletedWhy": "Deleted in Claude Code Desktop.",
  /** Narrow: a small badge: the session was archived in Claude Code Desktop or Codex. */
  "sessions.flag.archived": "archived",
  /** Tooltip of the "archived" badge for a Codex session. */
  "sessions.flag.archivedInCodex": "Archived in Codex.",
  /** Tooltip of the "archived" badge for a Claude Code Desktop session. */
  "sessions.flag.archivedInDesktop": "Archived in Claude Code Desktop.",
  /** Narrow: a small badge: the agent deleted its own record (transcript) of the session; gitool still has the link. */
  "sessions.flag.recordGone": "record gone",
  "sessions.flag.recordGoneWhy":
    "The agent has deleted its record of this session; gitool keeps the link.",
  /** Narrow: shown in a row's time column when there is no time. */
  "sessions.time.none": "no time",
  /** Tooltip of a short time: what the time is, then the full time. {{what}}: "Last active", "Started", "Written"…; {{time}}: "Dec 6, 2026, 3:04 PM". */
  "sessions.time.whatAndWhen": "{{what}} {{time}}",
  /** What the time is, in a tooltip ("Last active Dec 6, 2026, 3:04 PM"): when the session was last active. */
  "sessions.time.lastActive": "Last active",
  /** A second tooltip line. {{time}}: a full date and time. */
  "sessions.row.started": "started {{time}}",

  // @where A session's menu (the row's "…" and right-click)
  /** The name, for screen readers, of the "…" button at the end of a session's row. {{session}}: the session's name, free text (often Chinese): goes in “”. */
  "sessions.row.actions": "Actions for {{session}}",
  /** Opens the session where it was started: Claude Desktop, the Codex app or a terminal. */
  "sessions.menu.openSession": "Open session",
  "sessions.menu.copyResume": "Copy resume command",
  "sessions.menu.resumeCopied": "Copied the resume command",
  "sessions.menu.resumeNotCopied": "Could not copy the resume command",
  /** Opens the session's folder in Finder. */
  "sessions.menu.openFolder": "Open folder",
  /** Status pill. {{folder}}: the folder's name. */
  "sessions.menu.folderOpened": "Opened {{folder}}",
  /** Status pill. {{session}}: the session's name, free text (often Chinese): goes in “”. */
  "sessions.menu.folderNotOpened": "Could not open the folder of {{session}}",
  /** The greyed-out item in place of "Open folder". */
  "sessions.menu.folderGone": "Folder is gone",
  "sessions.menu.copyId": "Copy session id",
  "sessions.menu.idCopied": "Copied the session id",
  "sessions.menu.idNotCopied": "Could not copy the session id",
  /** Opens a dialog to bind the session to another branch by hand. */
  "sessions.menu.move": "Move to another branch…",
  /** Undoes a move by hand. */
  "sessions.menu.putBack": "Put back where it was found",

  /** Status pill after "Put back where it was found". */
  "sessions.menu.putBackDone": "Put back: placed by its folders and branches again",

  // @where The dialog that moves a session to another branch by hand
  "sessions.move.title": "Move to another branch",
  /** The field's placeholder and screen-reader name: type to narrow the list of branches. */
  "sessions.move.find": "Find a branch",
  /** The list's name for screen readers. */
  "sessions.move.branches": "Branches",
  /** Narrow: at the end of the branch the session is on now. One short word. */
  "sessions.move.here": "here",
  "sessions.move.noMatch": "No branch is called that.",
  /** Under the list. {{n}}: how many more branches match than are shown. */
  "sessions.move.more": "{{n}} more; type to narrow them down.",
  /** Error box title. */
  "sessions.move.failed": "Not moved",
  "sessions.move.help": "It then shows under that branch only, until it is put back from its menu.",
  /** Status pill. {{session}}: the session's name, free text (often Chinese): goes in “”; {{branch}}: the branch. */
  "sessions.move.done": "Moved {{session}} to {{branch}}",

  // @where The sessions drawer (a branch's sessions, opened from its row), a branch page's Sessions tab (the same list) and the repository's Sessions page
  /** The drawer's and the page's title. */
  "sessions.page.title": "Sessions",
  /** The drawer's line under its title. {{name}}: the branch (it may be Chinese: set it apart, with a colon, say); {{repository}}: the repository's name. A count may follow (" · 3 sessions"). */
  "sessions.drawer.ofBranch": "Branch {{name}} in {{repository}}",
  /** The same for a checkout on no branch. {{name}}: the checkout's name ("main checkout" in the interface's language, or its folder): set it apart, as in the line above. */
  "sessions.drawer.ofCheckout": "Checkout {{name}} in {{repository}}",
  /** In place of the list when the branch (or checkout) has no sessions: in the drawer and on a branch page's Sessions tab. */
  "sessions.drawer.empty": "No sessions here yet",
  /** Button at the drawer's foot (and under the list on a branch page's Sessions tab), to the repository's Sessions page. */
  "sessions.drawer.all": "All sessions of {{repository}}",
  "sessions.list.unreadable": "Could not read the sessions",
  /** "Scan now" is the button in Settings' Agent sessions section. */
  "sessions.list.emptyHelp":
    "Sessions of Claude Code, Claude Code Desktop and Codex show here once a scan has found them (Settings has Scan now).",
  /** Tooltip of the (i) in the page's top bar. A session moved by hand stays under the branch it was moved to. */
  "sessions.page.help":
    "Sessions are matched to branches by the folder they ran in and the branch they recorded, each time this is shown; a session moved by hand stays where it was put. What a session said is never read.",
  /** The segmented control's name for screen readers: how the list is grouped. */
  "sessions.page.listBy": "List the sessions",
  /** The back arrow's screen-reader name, on the Sessions page and on a branch's page: both go back to the repository's branch list. */
  "sessions.page.backLabel": "Back to the branch list",
  /** The same arrow's tooltip, on the Sessions page and on a branch's page. It goes back to the list of branches, not to one branch (the page is one branch's already). */
  "sessions.page.back": "Back to branches",
  /** The top bar's trail ("repository / Sessions" on the Sessions page, "repository / branch" on a branch's page), for screen readers. */
  "sessions.page.breadcrumb": "Breadcrumb",
  /** Narrow: a choice in the segmented control at the top right of the Sessions page; two of the choices are followed by " · <count>". */
  "sessions.views.byBranch": "By branch",
  /** Narrow: a choice in that segmented control; also a group's heading: sessions that belong to no branch. */
  "sessions.views.noBranch": "No branch",
  /** Narrow: a choice in that segmented control: branches that no longer exist, with sessions on them. */
  "sessions.views.goneBranches": "Gone branches",
  /** Narrow: a choice in that segmented control. */
  "sessions.views.byCheckout": "By checkout",
  /** Each view's empty state. */
  "sessions.empty.branches": "No sessions on a branch of this repository yet",
  "sessions.empty.none": "Every session here has a branch",
  "sessions.empty.gone": "No sessions on branches that are gone",
  "sessions.empty.locations": "No sessions in a checkout of this repository yet",

  // @where The Sessions page: the heads of the groups in its list
  /** Narrow: a small badge after a branch's name: the branch no longer exists. */
  "sessions.group.branchGone": "gone",
  "sessions.group.branchGoneWhy": "No branch is called that any more.",
  /** After a checkout's name. {{branch}}: the branch checked out there. */
  "sessions.group.onBranch": "on {{branch}}",
  /** Tooltip of the (i) after "No branch". GitButler is a product name; its workspace branch is the branch named gitbutler/workspace. */
  "sessions.group.noBranchWhy":
    "Sessions that recorded no branch to go by: none at all, a detached checkout, or GitButler's workspace branch. Move one to a branch from its menu.",
  /** Heading of the group of sessions whose folder is in no checkout. */
  "sessions.group.elsewhere": "In no checkout now",
  "sessions.group.elsewhereWhy":
    "Sessions whose folder is in no checkout git lists now: a worktree since removed, a folder since deleted, or a session moved here by hand from elsewhere.",
  /** In a row listed by checkout, where its branches would be, when it worked on none. */
  "sessions.row.noBranch": "no branch",

  // @where Settings page, Agent sessions section: where sessions are read from, the scan, the terminal
  "sessions.settings.title": "Agent sessions",
  /** Tooltip of the (i) next to the section's heading. */
  "sessions.settings.help":
    "gitool reads the records Claude Code, Claude Code Desktop and Codex keep, to link each session to the branch and checkout it worked in. It only reads them, and never what a session said.",
  /** The scan row's name. */
  "sessions.scan.title": "Last scan",
  /** Under the row's name while a scan runs, and on its button. */
  "sessions.scan.scanning": "Scanning…",
  /** While a scan runs. {{count}}: how many files were looked at; {{read}}: how many of them were read; {{size}}: how much was read ("1.2 MB"). */
  "sessions.scan.progress_one":
    "Scanning… {{count, number}} file looked at, {{read}} read ({{size}}).",
  "sessions.scan.progress_other":
    "Scanning… {{count, number}} files looked at, {{read}} read ({{size}}).",
  "sessions.scan.pending": "A scan is about to start.",
  "sessions.scan.none": "No scan since gitool started.",
  /** After a scan. <when/>: when it started, as a short time ("3 h ago", the full time on hover); {{count}}: how many sessions the index holds; {{added}}: how many sessions this scan added; {{duration}}: "340 ms" or "2.5 s". */
  "sessions.scan.last_one":
    "<when/>: {{count, number}} session in the index; this scan added {{added}} and took {{duration}}.",
  "sessions.scan.last_other":
    "<when/>: {{count, number}} sessions in the index; this scan added {{added}} and took {{duration}}.",
  /** What the time above is, in its tooltip ("Started Dec 6, 2026, 3:04 PM"). */
  "sessions.scan.started": "Started",
  /** The row's button. */
  "sessions.scan.now": "Scan now",
  /** Error box title; the reason follows in English. */
  "sessions.scan.stoppedEarly": "The last scan stopped early",
  "sessions.scan.couldNotStart": "Could not start a scan",
  /** A fold under the row: what the last scan read, a line per source. */
  "sessions.scan.details": "What it read",
  /** Parts of a source's line, joined with " · " after its name. */
  "sessions.scan.folders_one": "{{count, number}} folder",
  "sessions.scan.folders_other": "{{count, number}} folders",
  /** {{folders}}: "2 folders" (above); {{missing}}: how many of those folders do not exist. */
  "sessions.scan.foldersMissing": "{{folders}} ({{missing}} missing)",
  "sessions.scan.files_one": "{{count, number}} file",
  "sessions.scan.files_other": "{{count, number}} files",
  /** {{files}}: "10 files" (above); {{read}}: how many files were read; {{unchanged}}: how many were the same as at the last scan, so not read again. */
  "sessions.scan.filesRead": "{{files}}: {{read}} read, {{unchanged}} unchanged",
  /** The same, when some files are gone since the last scan. {{gone}}: how many files no longer exist. */
  "sessions.scan.filesGone": "{{files}}: {{read}} read, {{unchanged}} unchanged, {{gone}} gone",
  /** {{size}}: how much was read ("1.2 MB"). */
  "sessions.scan.bytesRead": "{{size}} read",
  "sessions.scan.sessionsChanged_one": "{{count, number}} session added or changed",
  "sessions.scan.sessionsChanged_other": "{{count, number}} sessions added or changed",
  /** A second line: records the scan passed over. {{list}}: the kinds below, joined. */
  "sessions.scan.passedOver": "Passed over: {{list}}",
  /** Kinds of records passed over, each with how many. Counts only: nothing of the records is ever shown. */
  "sessions.skipped.badLines_one": "{{count, number}} line that is not a record",
  "sessions.skipped.badLines_other": "{{count, number}} lines that are not records",
  "sessions.skipped.partialLines_one": "{{count, number}} line still being written",
  "sessions.skipped.partialLines_other": "{{count, number}} lines still being written",
  "sessions.skipped.oversizedLines_one": "{{count, number}} line over the size limit",
  "sessions.skipped.oversizedLines_other": "{{count, number}} lines over the size limit",
  /** Lines copied into a session's record from another session (a resumed session starts with the old one's lines). */
  "sessions.skipped.foreignLines_one": "{{count, number}} line carried over from another session",
  "sessions.skipped.foreignLines_other": "{{count, number}} lines carried over from other sessions",
  /** Lines of a subagent's work inside a session. */
  "sessions.skipped.sidechainLines_one": "{{count, number}} subagent line",
  "sessions.skipped.sidechainLines_other": "{{count, number}} subagent lines",
  "sessions.skipped.unrecognizedFiles_one": "{{count, number}} file with no session in it",
  "sessions.skipped.unrecognizedFiles_other": "{{count, number}} files with no session in them",
  "sessions.skipped.unreadableFiles_one": "{{count, number}} file that could not be read",
  "sessions.skipped.unreadableFiles_other": "{{count, number}} files that could not be read",
  "sessions.skipped.emptyFiles_one": "{{count, number}} empty file",
  "sessions.skipped.emptyFiles_other": "{{count, number}} empty files",
  /** Codex threads started by another thread (subagents); they are not listed. */
  "sessions.skipped.childThreads_one": "{{count, number}} thread started by another (not shown)",
  "sessions.skipped.childThreads_other": "{{count, number}} threads started by others (not shown)",
  /** Desktop: Claude Code Desktop's short name, kept as it is. */
  "sessions.skipped.recordsWithoutSessionId_one":
    "{{count, number}} Desktop record with no session",
  "sessions.skipped.recordsWithoutSessionId_other":
    "{{count, number}} Desktop records with no session",
  "sessions.skipped.unknownDeletions_one": "{{count, number}} deletion of a session never seen",
  "sessions.skipped.unknownDeletions_other": "{{count, number}} deletions of sessions never seen",
  /** The row listing the folders read. */
  "sessions.roots.title": "Folders scanned",
  "sessions.roots.custom": "Chosen here. A change counts from the next scan.",
  "sessions.roots.defaults": "The defaults, found in your home folder.",
  /** Button: go back to the default folders. */
  "sessions.roots.useDefaults": "Use the defaults",
  /** No folder is set to be scanned, so nothing will be scanned. */
  "sessions.roots.none": "No folder: nothing is scanned.",
  "sessions.roots.unreadable": "Could not read the folders scanned",
  /** Error box title when the list of folders could not be changed. */
  "sessions.roots.notChanged": "Not changed",
  /** A folder's menu item. */
  "sessions.roots.stop": "Stop scanning this folder",
  /** Narrow: at a folder's row end, after a green dot: the folder exists. Lower case. */
  "sessions.roots.found": "found",
  "sessions.roots.foundLabel": "Found",
  /** Narrow: after a grey dot: the folder does not exist. Lower case. */
  "sessions.roots.missing": "not there",
  "sessions.roots.missingLabel": "Not there",
  /** A fold to add a folder by hand. */
  "sessions.roots.add": "Add a folder",
  /** The control choosing which agent's records the folder holds (Claude Code, Claude Code Desktop, Codex); for screen readers. */
  "sessions.roots.whose": "Whose records",
  /** The path field's name for screen readers. */
  "sessions.roots.folder": "Folder to scan",
  /** Button: pick the folder in a dialog. */
  "sessions.roots.choose": "Choose…",
  /** The title of macOS's own folder picker that "Choose…" opens. {{source}}: Claude Code, Claude Code Desktop or Codex (whose records the folder holds). */
  "sessions.roots.pickerTitle": "Choose a {{source}} folder",
  /** Button: add the typed folder. */
  "sessions.roots.addButton": "Add",
  "sessions.roots.notAdded": "Not added",
  /** The row choosing the terminal app sessions started in a terminal resume in; also the select's screen-reader name. */
  "sessions.terminal.row": "Terminal",
  "sessions.terminal.help": "Where a session started in a terminal resumes when opened.",
  /** The list of terminals (and which are installed) could not be read. {{reason}}: the system's words, in English. */
  "sessions.terminal.unreadable": "Could not look: {{reason}}",
  /** Narrow: after a terminal's name in the list, greyed out. */
  "sessions.terminal.notInstalled": "not installed",
  "sessions.terminal.notInstalledLabel": "Not installed",
  /** {{terminal}}: the chosen terminal's name. */
  "sessions.terminal.chosenMissing": "{{terminal}} is not installed: sessions will not open.",
  /** {{reason}}: why, in English. */
  "sessions.terminal.notChanged": "Not changed: {{reason}}",

  // @where The status pill at the foot of the window after "Open session"
  "sessions.open.handedToClaudeDesktop": "Handed the session to Claude Desktop",
  "sessions.open.handedToCodexApp": "Handed the session to the Codex app",
  /** {{terminal}}: the terminal app's name ("Warp", or Terminal in the interface's language). */
  "sessions.open.handedToTerminal": "Handed the session to {{terminal}}",
  "sessions.open.handedToATerminal": "Handed the session to a terminal",
  /** {{reason}}: why, in the system's own words (English). */
  "sessions.open.failedClaudeDesktop": "Could not open in Claude Desktop: {{reason}}",
  "sessions.open.failedCodexApp": "Could not open in the Codex app: {{reason}}",
  "sessions.open.failedTerminal": "Could not open in a terminal: {{reason}}",

  // @where Settings page, Appearance section: one row per preference, each a small segmented control
  "settings.appearance.title": "Appearance",
  "settings.appearance.colorScheme": "Colour scheme",
  /** Narrow: a choice in a small segmented control (with Light, Dark; or Reduced; or the two languages): follow the system's setting. */
  "settings.appearance.system": "System",
  /** Narrow: a choice in the Colour scheme segmented control. */
  "settings.appearance.light": "Light",
  /** Narrow: a choice in the Colour scheme segmented control. */
  "settings.appearance.dark": "Dark",
  "settings.appearance.motion": "Motion",
  /** Narrow: a choice in the Motion segmented control: less animation. */
  "settings.appearance.reduced": "Reduced",
  "settings.appearance.motionHelp":
    "Reduced: nothing slides or springs, as with the system's Reduce Motion.",
  /** The row and its control. The other two choices are "English" and "简体中文", each always in its own language. */
  "settings.appearance.language": "Language",

  // @where Settings page, About section (last on the page): the app's version, where updating stands with one button, automatic checks
  "settings.about.title": "About",
  "settings.about.version": "Version",
  /** Tooltip of the version number. {{commit}}: the first seven characters of a commit id; {{date}}: a date in the interface's language. */
  "settings.about.builtFrom": "Built from {{commit}} on {{date}}",
  /** Tooltip of the version number, in a copy not made by the release workflow. */
  "settings.about.builtHere": "Built outside the release workflow",
  /** Screen-reader name of the version number, which copies itself on click. {{version}}: like 1.2.3. */
  "settings.about.copyVersion": "Copy the version, {{version}}",
  /** Status pill after clicking the version number. */
  "settings.about.versionCopied": "Copied the version",
  "settings.about.versionNotCopied": "Could not copy the version",
  "settings.about.updates": "Updates",
  "settings.about.autoCheck": "Check automatically",
  /** Status pill when turning automatic checks on or off failed. {{reason}}: the error's own words, in English. */
  "settings.about.autoCheckNotSaved": "Could not save the setting: {{reason}}",
  /** Below "Check automatically". A downloaded version is installed only by the "Restart to update" button (update.action.restart); quitting and opening gitool again installs nothing. */
  "settings.about.autoCheckHelp":
    "A minute after gitool starts, then every six hours. A new version downloads by itself; it is installed only when you click “Restart to update”.",
  /** A choice in the "Check automatically" segmented control (it has room for a few words). */
  "settings.about.on": "On",
  /** A choice in the "Check automatically" segmented control (it has room for a few words). */
  "settings.about.off": "Off",

  // @where Updates: the one line saying where updating stands (Settings › About and the update dialog), one line that shortens with "…"
  "update.state.localBuild": "This is a local build; it does not update itself.",
  /** A build made by the release workflow but released without in-app updates. Say only that, in the same plain way as the two lines beside it; do not mention keys, signing or settings. */
  "update.state.notConfigured":
    "This build was released without in-app updates; it does not update itself.",
  /** The program runs on its own, not from inside gitool.app. */
  "update.state.notInAppBundle": "This copy runs outside an app bundle; it does not update itself.",
  /** Only seen in the app's own tests. */
  "update.state.offline": "Updates are off while testing.",
  "update.state.idle": "Not checked for updates yet.",
  "update.state.checking": "Checking for updates…",
  /** {{time}}: a time of day in the interface's language, like 14:05. */
  "update.state.upToDate": "gitool is up to date (checked at {{time}}).",
  /** {{version}}: like 1.2.3. */
  "update.state.available": "gitool {{version}} is available.",
  /** {{percent}}: how much has arrived, like 45%. */
  "update.state.downloadingPercent": "Downloading gitool {{version}}: {{percent}}",
  /** When the size is not known. {{size}}: how much has arrived, like 3.2 MB. */
  "update.state.downloadingSize": "Downloading gitool {{version}}: {{size}}",
  "update.state.verifying": "Checking the signature of gitool {{version}}…",
  /** The "Restart to update" button (update.action.restart) is right beside this line and installs it; quitting and opening gitool again does not. */
  "update.state.ready": "gitool {{version}} is downloaded and ready to install.",
  "update.state.installing": "Installing gitool {{version}}…",
  "update.state.cannotReplace":
    "gitool {{version}} is available, but this copy cannot replace itself.",

  // @where Updates: why this copy cannot replace itself (hover on the (i) beside the line in Settings › About; written out under the line in the update dialog)
  "update.cannotReplace.translocated":
    "macOS runs this copy from a hidden read-only place because it was opened where it was downloaded. Move gitool to Applications and open it from there.",
  "update.cannotReplace.readOnlyVolume":
    "This copy runs from a read-only volume, such as the disk image. Copy gitool to Applications and open it from there.",
  "update.cannotReplace.notWritable":
    "You do not have permission to change this copy of gitool or the folder it is in.",

  // @where Updates: the line when a step failed (Settings › About and the update dialog); the error's own words show on hover
  "update.failed.checkNetwork": "Could not reach GitHub to check for updates.",
  "update.failed.noManifest": "The newest release has no update information.",
  "update.failed.checkUnreadable": "The newest release's update information cannot be read.",
  "update.failed.check": "Could not check for updates.",
  /** {{version}}: like 1.2.3. */
  "update.failed.downloadNetwork":
    "The download of gitool {{version}} stopped: GitHub could not be reached.",
  "update.failed.downloadUnreadable":
    "The download of gitool {{version}} is not an app gitool can install.",
  "update.failed.badSignature":
    "The download of gitool {{version}} is not signed with gitool's key, so it was not installed.",
  "update.failed.download": "Could not download gitool {{version}}.",
  "update.failed.install": "gitool {{version}} could not be installed; this copy is unchanged.",
  /** Tooltip heading above the error's own words (in English). */
  "update.failed.detail": "What the updater said",

  // @where Updates: the one button beside the line (Settings › About) and the update dialog's main button
  /** Narrow: a button of fixed width. */
  "update.action.check": "Check now",
  /** Narrow: a button of fixed width. */
  "update.action.download": "Download",
  /** Narrow: a button of fixed width. Installs the downloaded version and starts gitool again. */
  "update.action.restart": "Restart to update",
  /** Narrow: a button of fixed width. */
  "update.action.retry": "Try again",
  /** Narrow: a button of fixed width. Opens the newest release's page on GitHub in the browser. */
  "update.action.releasePage": "Open release page",

  // @where Updates: the status pill at the foot of the window after "Restart to update" did not restart, after a download, or when a button's request failed
  /** {{operations}}: a list like "a pull and a commit" (update.operation.*), joined by the language's own list format. */
  "update.restart.busy": "Not restarted: waiting for {{operations}} to finish",
  "update.restart.dialogOpen":
    "Another dialog is open and what is in it would be lost; click again to restart",
  /** The update was not downloaded completely after all (rare); the line beside the button says where updating stands. */
  "update.restart.notReady": "Not restarted: the update is not ready",
  /** The line beside the button then says why (update.state.cannotReplace). */
  "update.restart.cannotReplace": "Not restarted: this copy of gitool cannot replace itself",
  /** {{reason}}: the error's own words, in English. */
  "update.restart.error": "Could not restart: {{reason}}",
  /** {{reason}}: the error's own words, in English. */
  "update.announce.releasePageNotOpened": "Could not open the release page: {{reason}}",
  /** gitool itself could not start a check or a download (before GitHub was asked at all). {{reason}}: the error's own words, in English. */
  "update.announce.notAsked": "Could not start the check or download: {{reason}}",
  /** A download finished by itself, wherever the person is. {{version}}: like 1.2.3. */
  "update.announce.ready": "gitool {{version}} is downloaded; restart to update",
  /** An operation a restart waits for, as an item of update.restart.busy's list. */
  "update.operation.fetch": "a fetch",
  "update.operation.pull": "a pull",
  "update.operation.push": "a push",
  "update.operation.merge": "a merge",
  "update.operation.openPullRequest": "a pull request being opened",
  "update.operation.stage": "staging",
  "update.operation.unstage": "unstaging",
  "update.operation.commit": "a commit",

  // @where Updates: the small pill at the end of the sidebar's Settings row when a new version is known, and the dialog it opens
  /** Narrow: a pill a few letters wide at the end of the Settings row. */
  "update.pill.label": "Update",
  /** Tooltip of the pill. {{version}}: like 1.2.3. */
  "update.pill.tooltip": "gitool {{version}} is available",
  /** The dialog's title. {{version}}: like 1.2.3. */
  "update.dialog.title": "gitool {{version}}",
  /** {{date}}: a date in the interface's language. */
  "update.dialog.released": "Released {{date}}",
  /** Heading above the release's notes, which are shown as written (in English). */
  "update.dialog.notes": "Release notes",
  "update.dialog.noNotes": "This release has no notes.",
  "update.dialog.later": "Later",

  // @where Machines: the switcher at the top of the sidebar (only when other machines are in the list), its "…" menu, and the line under it while the chosen machine is not connected
  /** The switcher's name for screen readers. */
  "machines.switcher.label": "Machine",
  /** Narrow: this computer, as an item of the switcher (beside other machines' names). */
  "machines.switcher.thisMac": "This Mac",
  /** Menu item: try to connect now. */
  "machines.menu.retry": "Retry",
  /** Menu item: opens the machine's drawer (helper, tools, watching, session folders). */
  "machines.menu.details": "Details…",
  /** Menu item: copies how the machine is reached with ssh (like user@host). */
  "machines.menu.copyTarget": "Copy SSH target",
  /** Menu item of a machine in Settings: opens its form to change it. */
  "machines.menu.edit": "Edit…",
  /** Menu item of a machine in Settings: asks before taking it out of the list. */
  "machines.menu.remove": "Remove…",
  /** Status pill. {{machine}}: the machine's name as the person gave it. */
  "machines.announce.targetCopied": "Copied the SSH target of {{machine}}",
  /** Status pill when copying failed. {{machine}}: the machine's name. */
  "machines.announce.targetNotCopied": "Could not copy the SSH target of {{machine}}",
  /** Tooltip of the sidebar's add button while another machine is chosen. {{machine}}: its name. */
  "machines.sidebar.addOn": "Add a repository on {{machine}}",

  // @where Machines: a machine's state, beside its dot (the switcher's list, Settings › Machines, the breadcrumb's tooltip)
  /** Narrow: connected to the machine's helper. */
  "machines.state.connected": "Connected",
  /** Narrow: connecting now. */
  "machines.state.connecting": "Connecting…",
  /** Narrow: not tried yet (a moment after the app starts). */
  "machines.state.waiting": "Not connected yet",
  /** Narrow: not connected; gitool tries again by itself. */
  "machines.state.retrying": "Not connected, retrying",
  /** Narrow: not connected, and it needs the person (see the reason). */
  "machines.state.needsYou": "Not connected",
  /** Under a reason that gitool retries by itself. */
  "machines.advice.retrying": "gitool tries again by itself.",

  // @where Machines: why a machine is not connected (one sentence each, then what to do; the hover card of its state, the machine's page, its drawer). {{machine}}: the machine's name as the person gave it; {{target}}: its SSH target as typed; {{folder}}: the helper's folder as typed (like ~/.local/share/gitool-helper)
  /** Reason: ssh, the program, is not on this Mac at that place; keep the path as written. */
  "machines.problem.sshMissing": "This Mac has no ssh at /usr/bin/ssh.",
  /** What to do after the reason above: ssh is part of macOS, so it should be there. */
  "machines.advice.sshMissing": "gitool connects with macOS's own ssh, which every Mac has.",
  /** Reason: gitool is running offline (in tests), so it reaches no machine. */
  "machines.problem.offline": "Machines are not reached while gitool runs offline.",
  /** Reason: the machine's name was not found, or nothing answered there (refused, timed out, no route). */
  "machines.problem.unreachable": "{{machine}} could not be found or reached on the network.",
  /** Reason: SSH has not yet been told to trust the machine's host key (it never accepts one by itself). */
  "machines.problem.hostKeyUnknown": "The host key of {{machine}} is not accepted yet.",
  /** What to do: in Terminal, run the command in the parentheses as written ({{target}} is the SSH target), accept the key, then press Retry. */
  "machines.advice.hostKeyUnknown":
    "Connect once from Terminal (ssh {{target}}) and accept it, then Retry.",
  /** Reason: the machine's host key differs from the one accepted before (it may have been reinstalled, or it may be another computer). */
  "machines.problem.hostKeyChanged":
    "The host key of {{machine}} has changed since it was accepted.",
  /** What to do: known_hosts is the name of SSH's file of accepted host keys (keep it as written); then press Retry. */
  "machines.advice.hostKeyChanged":
    "If you expected this, update its entry in your known_hosts file from Terminal, then Retry.",
  /** Reason: SSH could not log in without prompting for a password or a key's passphrase (gitool never shows such a prompt). */
  "machines.problem.authFailed": "SSH could not sign in to {{machine}} without a password prompt.",
  /** What to do: an "agent" here is an SSH agent (a program that holds keys), not a coding agent; then press Retry. */
  "machines.advice.authFailed":
    "gitool never shows a password prompt: set up a key or an agent for {{target}} in your SSH configuration, then Retry.",
  /** Reason: ssh failed in a way none of the other reasons names; what it said is under Details. */
  "machines.problem.sshFailed":
    "SSH could not connect to {{machine}}, for a reason gitool does not recognize.",
  /** Reason: the program gitool runs on that machine (its helper) is not in that folder. */
  "machines.problem.helperMissing": "There is no gitool helper in {{folder}} on {{machine}}.",
  /** "Settings › Machines" names the place in the app: Settings, its Machines section. */
  "machines.advice.helperMissing": "Check the helper folder in Settings › Machines.",
  "machines.problem.helperNotRunnable":
    "The gitool helper in {{folder}} on {{machine}} could not run.",
  /** What to do: the helper must be built for that machine's system (like Linux on x86-64) and be allowed to run there. */
  "machines.advice.helperNotRunnable":
    "It has to be the helper for that machine's system, and allowed to run.",
  "machines.problem.helperUnavailable": "The helper on {{machine}} is not answering yet.",
  "machines.problem.helperRefused": "The helper on {{machine}} refused to start.",
  /** "Details" is the fold under the reason (machines.problem.details). */
  "machines.advice.helperRefused": "Its reason is under Details.",
  "machines.problem.helperTooOld": "The helper on {{machine}} is older than this gitool can use.",
  "machines.advice.helperTooOld": "The helper on {{machine}} needs updating.",
  "machines.problem.appTooOld": "The helper on {{machine}} is newer than this gitool can use.",
  "machines.advice.appTooOld": "Update gitool on this Mac.",
  /** Reason: the helper has as many connections as it serves at once, or another helper process on that machine is using its data. gitool tries again by itself. */
  "machines.problem.busy": "The helper on {{machine}} is busy and cannot take this connection now.",
  "machines.problem.stopping": "The helper on {{machine}} is stopping.",
  /** Reason: the helper closed this connection so that another computer could connect. */
  "machines.problem.evicted":
    "The helper on {{machine}} let this connection go to make room for another.",
  /** Reason: the folder where the helper keeps its data on that machine has been deleted. */
  "machines.problem.folderGone": "The helper's data folder on {{machine}} is gone.",
  "machines.problem.lost": "The connection to {{machine}} was lost.",
  /** Reason: the connection seems open, but the machine stopped replying to gitool's regular checks. */
  "machines.problem.noHeartbeat": "{{machine}} stopped answering.",
  "machines.problem.protocol": "The helper on {{machine}} said something gitool cannot read.",
  /** "Details" is the fold under the reason; "its words" are what the helper sent, shown as written. */
  "machines.advice.protocol": "Its words are under Details.",
  /** Reason: two entries of the list lead to one and the same helper (the same computer, reached two ways). */
  "machines.problem.sameAsOther":
    "{{machine}} reaches the same helper as another machine of the list.",
  "machines.advice.sameAsOther": "Remove one of the two in Settings › Machines.",
  /** Reason when none of the above applies. */
  "machines.problem.other": "Something went wrong reaching {{machine}}.",
  /** The fold under a reason with what ssh or the helper said, shown as written (in English). */
  "machines.problem.details": "Details",
  /** The button that tries to connect now. */
  "machines.problem.retry": "Retry",

  // @where Machines: another machine's own page (chosen in the switcher), and what shows in place of a page of a machine that cannot be shown
  /** The page's title when the machine is not in the list (any more). */
  "machines.page.unknown": "No such machine",
  /** Under "No such machine". */
  "machines.page.unknownHelp":
    "It is not in the list of machines; it may have been removed in Settings.",
  /** Title over the reason while a machine has not been reached in this run. {{machine}}: its name. */
  "machines.page.notConnected": "{{machine}} is not connected",
  /** While connecting the first time. {{machine}}: its name. */
  "machines.page.connecting": "Connecting to {{machine}}…",
  /** The machine's page when it has no repositories. {{machine}}: its name. */
  "machines.home.noRepositories": "No repositories on {{machine}} yet",
  /** Under "No repositories on … yet": the add button at the top of the sidebar opens a dialog to choose the repository's folder on that machine. */
  "machines.home.noRepositoriesHelp":
    "Add one with the button at the top of the sidebar: choose its folder on that machine.",
  /** Tooltip of the machine's name in a page's breadcrumb while it is not connected: what is shown was read before. */
  "machines.crumb.stale": "Not connected: this was read before.",
  /** Shown once on a page of a machine that went down before anything of the page was read. */
  "machines.page.unreadable": "Not read: {{machine}} is not connected.",

  // @where Machines: adding a repository on another machine (the sidebar's add button while it is chosen opens this dialog)
  /** The dialog's title. {{machine}}: the machine's name. */
  "machines.addRepository.title": "Add a repository on {{machine}}",
  /** Under the dialog's title: go through the folders of that machine to the repository's folder (or type its path in the field), then press Add. */
  "machines.addRepository.body":
    "Go to the repository's folder on that machine, or type its path, then add it.",
  /** The name, for screen readers, of the field at the top that holds the path of the folder shown (it can be typed in; Enter goes there). */
  "machines.addRepository.folder": "Folder on the machine",
  /** Tooltip and screen readers' name of the button left of the path: goes to the folder the shown one is in. */
  "machines.addRepository.up": "Enclosing folder",
  /** The screen readers' name of the list of folders in the folder shown. */
  "machines.addRepository.folders": "Folders",
  /** The screen readers' name of the list while the folder is being read. */
  "machines.addRepository.reading": "Reading the folder",
  /** Narrow: at the end of a row of the list, after the name of a folder that is a Git repository. */
  "machines.addRepository.isRepository": "Repository",
  /** In place of the list: the folder shown has no folders in it (hidden ones are not listed). */
  "machines.addRepository.empty": "No folders here",
  /** In place of the list: what was typed or gone to does not exist on that machine. */
  "machines.addRepository.notFound": "There is no such folder",
  /** In place of the list: what was typed is a file. */
  "machines.addRepository.notAFolder": "This is a file, not a folder",
  /** In place of the list: the folder exists but the helper's user may not read it. */
  "machines.addRepository.noPermission": "The helper is not allowed to read this folder",
  /** In place of the list: the folder could not be read for another reason. */
  "machines.addRepository.unreadable": "This folder could not be read",
  /** Title of the error shown in place of the list when asking the machine failed (its own words follow). */
  "machines.addRepository.notRead": "Could not read the folder",
  /** Under the list: the folder holds more folders than are listed. */
  "machines.addRepository.truncated": "Not every folder here is listed. Type a path to go further.",
  /** Under the list, after Enter in the path field with something that is not an absolute path. */
  "machines.addRepository.notAbsolute": "Type a path that starts with /.",
  /** Left of the Add button, which is off: only the folder shown is added, and it is not a repository. */
  "machines.addRepository.notRepository": "This folder is not a Git repository.",
  /** The dialog's main button: adds the folder shown. */
  "machines.addRepository.add": "Add",
  /** Title of the error shown when the machine refused to add the folder (its own words follow). */
  "machines.addRepository.notAdded": "Could not add the repository",

  // @where Settings › Machines: the list of other machines, the form that adds one (or changes one, in a dialog), and the dialog that removes one
  /** The heading of the Settings section that lists other machines (computers reached over SSH). */
  "machines.settings.title": "Machines",
  /** The (i) beside the heading. "Keys" are SSH keys; "its helper" is a small gitool program that runs on that machine. */
  "machines.settings.help":
    "gitool can show the repositories of other computers. It reaches each with your own SSH configuration and keys, and runs its helper there; it never shows a password prompt. Repositories on another machine can be looked at, not changed.",
  /** The section's list when no machine has been added. */
  "machines.settings.none": "No other machines.",
  /** Entries of the saved list that could not be read are left out. {{count}}: how many. */
  "machines.settings.skipped_one": "{{count}} saved machine could not be read and is left out.",
  "machines.settings.skipped_other": "{{count}} saved machines could not be read and are left out.",
  /** The fold that opens the form. */
  "machines.settings.add": "Add a machine",
  /** Label of the form's field: how ssh reaches the machine, as typed on a command line (host or user@host). */
  "machines.form.target": "SSH target",
  /** Narrow: example in the empty field. */
  "machines.form.targetPlaceholder": "host or user@host",
  /** Label of the form's field: the machine's name as gitool shows it (optional). */
  "machines.form.name": "Name",
  /** Narrow: example in the empty field. */
  "machines.form.namePlaceholder": "As shown in the sidebar (optional)",
  /** Label of the form's field: the folder on that machine where the gitool helper is. */
  "machines.form.folder": "Helper folder",
  /** The (i) beside the helper folder. {{folder}}: the default folder. */
  "machines.form.folderHelp":
    "Where the gitool helper is on that machine: a folder under its home folder (~/…) or an absolute path. Empty: {{folder}}.",
  /** The form's button: adds the machine to the list (and connects to it). */
  "machines.form.add": "Add",
  /** The button of the dialog that changes a machine: keeps the changes. */
  "machines.form.save": "Save",
  /** The form's dialog title when changing a machine. {{machine}}: its name. */
  "machines.form.editTitle": "Edit {{machine}}",
  /** Title of the error shown when the changed list of machines could not be saved (the reason follows). */
  "machines.form.notSaved": "Could not save the list of machines",
  /** What is wrong with a field, under it (a short sentence). */
  "machines.formProblem.target.empty": "Type the machine's SSH target.",
  /** Under the SSH target field. */
  "machines.formProblem.target.tooLong": "This target is too long.",
  /** Under the SSH target field: a dash is "-". */
  "machines.formProblem.target.leadingDash": "A target cannot start with a dash.",
  /** Under the SSH target field. Keep the characters ". _ @ : -" as written, separated by spaces. */
  "machines.formProblem.target.character":
    "Only letters, digits and . _ @ : - can be used; a port goes in your SSH configuration.",
  /** Under the SSH target field: "@" as written. */
  "machines.formProblem.target.twoAts": "A target has at most one @.",
  /** Under the SSH target field: another machine of the list has the same SSH target. */
  "machines.formProblem.target.taken": "Another machine is reached this way already.",
  /** Under the SSH target field: this gitool cannot use it (as when it runs offline, in tests). */
  "machines.formProblem.target.notOffered": "This target cannot be reached from here.",
  /** Under the name field. */
  "machines.formProblem.name.tooLong": "This name is too long.",
  /** Under the name field: control characters are invisible ones like a tab or a line break. */
  "machines.formProblem.name.character": "A name cannot hold control characters.",
  /** Under the name field. */
  "machines.formProblem.name.taken": "Another machine has this name.",
  /** Under the helper folder field: what was typed (the folder's path) is too long. */
  "machines.formProblem.helperDir.tooLong": "This folder's path is too long.",
  /** Under the helper folder field. Keep the three characters ' \ ! as written (a single quote, a backslash, an exclamation mark), separated by spaces. */
  "machines.formProblem.helperDir.character":
    "A folder's path cannot hold ' \\ ! or control characters.",
  /** Under the helper folder field: the path must start with "~/" (the home folder) or "/" (an absolute path); keep both as written. */
  "machines.formProblem.helperDir.notAbsolute": "Start with ~/ or /.",
  /** Under the helper folder field: "~/" alone or "/" alone is not a folder for the helper. */
  "machines.formProblem.helperDir.noFolder": "Name a folder, not the home folder or the root.",
  /** Under the helper folder field: ".." (two dots, a path's step to the folder above) is not allowed in the path; keep ".." as written. */
  "machines.formProblem.helperDir.parentStep": "A folder's path cannot go up with ..",
  /** Under the form: the machine being changed was removed meanwhile. */
  "machines.formProblem.machine.unknown": "This machine is not in the list any more.",
  /** Under a field, when no other reason applies. */
  "machines.formProblem.other": "This value cannot be used.",
  /** The remove dialog's title. {{machine}}: the machine's name. */
  "machines.remove.title": "Remove {{machine}} from gitool?",
  /** The remove dialog's text: removing only takes the machine out of this Mac's list. */
  "machines.remove.body":
    "Nothing on that machine changes: its repositories stay registered there, and its helper keeps running.",
  /** The remove dialog's main button. */
  "machines.remove.confirm": "Remove",
  /** Title of the error shown when the machine could not be taken out of the list (the reason follows). */
  "machines.remove.notRemoved": "Could not remove the machine",

  // @where Machines: a machine's drawer (from its "…" menu: Details…)
  /** Heading of the drawer's part on how the machine is reached. */
  "machines.drawer.connection": "Connection",
  /** Label of a line under Connection: the SSH target. */
  "machines.drawer.target": "SSH target",
  /** Label of a line under Connection: the folder of the helper on that machine. */
  "machines.drawer.folder": "Helper folder",
  /** Label of a line under Connection: the helper's version and system. */
  "machines.drawer.helper": "Helper",
  /** {{version}}: like 1.2.3; {{platform}}: like linux-x86_64. */
  "machines.drawer.helperFacts": "{{version}} on {{platform}}",
  /** Before the helper has been reached in this run. */
  "machines.drawer.helperUnknown": "Not reached yet",
  /** Heading of the drawer's part on git and gh as found on that machine. */
  "machines.drawer.tools": "Tools there",
  /** Heading of the drawer's part on the helper watching the repositories' files for changes. */
  "machines.drawer.watching": "Watching files",
  /** The drawer's part on the machine's agent sessions: its scan and the folders it reads. */
  "machines.drawer.sessions": "Sessions",
  /** {{count}}: repositories watched on the machine. */
  "machines.drawer.watched_one": "{{count}} repository watched",
  "machines.drawer.watched_other": "{{count}} repositories watched",
  /** Under "Watching files": watching works, nothing went wrong. */
  "machines.drawer.noProblems": "No problems",
  /** In place of a part of the drawer (Tools there, Watching files) when asking the machine for it failed. */
  "machines.drawer.unreadable": "Could not read this from the machine",

  // @where Branch page of a repository on another machine: the line above the Uncommitted tab's files, where this Mac's commit bar is
  /** {{machine}}: the machine's name. */
  "machines.readOnly.uncommitted": "Viewing only. Stage and commit on {{machine}}.",
  /** The (i) at the line's end. */
  "machines.readOnly.help":
    "gitool shows another machine's repositories without changing them: nothing there is staged, committed, fetched or pushed from here.",
} as const
