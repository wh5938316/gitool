//! The operations that change a repository or talk to GitHub: fetch, pull, push, merge,
//! opening a pull request, staging, unstaging and committing. They are a small fixed set with
//! typed parameters ([`Operation`]), so that the page and, later, an embedded agent call
//! exactly the same thing. Staging and unstaging are asked without a confirmation on the page,
//! but they are previewed and run here like every other operation ([`run_now`] does both):
//! there is no other way to change the index.
//!
//! Each has three steps:
//! - [`preview`] reads the repository (never writes it, takes no lock an agent committing in
//!   it could trip over) and says in plain words what will happen, which commands will run,
//!   what stands in the way and what deserves a warning. What it read is kept in
//!   [`Preview::expected`].
//! - the person confirms (fetch skips this);
//! - [`run`] takes that snapshot, reads the repository again and refuses when anything
//!   differs, so nothing runs on a state nobody saw. Then it runs the very commands the preview
//!   showed (both come from one [`plan`]), streaming their output, and ends as done, refused,
//!   failed or cancelled with git's own words kept.
//!
//! What a person's configuration could change is pinned on the command line: pull never
//! rebases, push names its refspec in full and never forces, merge never fast-forwards,
//! squashes, autostashes or opens an editor. Pull autostashes only when asked to keep the
//! uncommitted changes a fast-forward would overwrite, and only when a preview worked out
//! that git can put them back cleanly (see `keep`). No step waits for a person: see `process`
//! (no terminal, closed stdin, time limits) and [`prompt_free`]. One changing operation runs
//! per repository at a time.

mod execute;
mod index;
mod inspect;
mod keep;
mod plan;
#[cfg(test)]
mod tests;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::branch::BaseBranch;
use crate::diff::ChangeStatus;
use crate::git::{self, GitError};
use crate::github::PullRequest;
pub use crate::process::{Cancel, OutputLine, Stream};
use crate::staging::FilePick;
use crate::tools::{self, ToolEnvironment};

pub use inspect::inspect;
pub use plan::plan;

/// What to do, with its parameters. The repository is passed alongside, by path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum Operation {
    /// Fetch every remote of the repository.
    Fetch,
    /// Fast-forward `branch` to its upstream, after fetching it. With `keep_changes`, for a
    /// branch whose folder has uncommitted changes the fast-forward would overwrite: git sets
    /// them aside, fast-forwards and puts them back (`git merge --autostash`); offered only
    /// when the preview found they go back cleanly (see `keep`).
    Pull {
        branch: String,
        #[serde(default)]
        keep_changes: bool,
    },
    /// Push `branch` to its upstream, or to the remote with an upstream set the first time.
    Push { branch: String },
    /// Merge `branch` into the local branch the repository's base stands for, in the folder
    /// where that branch is checked out.
    Merge { branch: String },
    /// Push `branch` when needed, then open a pull request for it with `gh pr create`.
    /// Without `form` the preview fills in the defaults; a run needs one.
    OpenPullRequest {
        branch: String,
        form: Option<PullRequestForm>,
    },
    /// Put files, some of their lines, or their permission changes in the index of the
    /// checkout the operation is asked in (see `staging`). Each file carries the fingerprint
    /// it was read with.
    Stage { files: Vec<FilePick> },
    /// Take files, some of their lines, or their permission changes out of the index again:
    /// back to HEAD's version.
    Unstage { files: Vec<FilePick> },
    /// Commit what is staged in the checkout the operation is asked in, on the branch checked
    /// out there, running the repository's hooks. Without a message the preview still says
    /// what would be committed; a run needs one.
    Commit { message: Option<String> },
}

impl Operation {
    /// The branch the operation is about; `None` for fetch and for the operations on a
    /// checkout's index (stage, unstage, commit).
    #[must_use]
    pub fn branch(&self) -> Option<&str> {
        match self {
            Self::Fetch | Self::Stage { .. } | Self::Unstage { .. } | Self::Commit { .. } => None,
            Self::Pull { branch, .. }
            | Self::Push { branch }
            | Self::Merge { branch }
            | Self::OpenPullRequest { branch, .. } => Some(branch),
        }
    }
}

/// What a person fills in to open a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PullRequestForm {
    /// The branch on GitHub the pull request asks to merge into.
    pub base: String,
    pub title: String,
    /// Given to gh on its standard input, never as an argument.
    pub body: String,
    pub draft: bool,
}

/// A program a step runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Program {
    Git,
    Gh,
}

/// One command of a plan, exactly as it will run (apart from `--no-optional-locks -C <folder>`,
/// which every step of git gets).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Step {
    pub program: Program,
    /// The folder it runs in.
    pub folder: String,
    pub args: Vec<String>,
    /// As a person would type it: `git push --porcelain origin refs/heads/a:refs/heads/a`.
    pub display: String,
    /// It talks to a remote or to GitHub: it can be cancelled, and has the network time limit.
    pub network: bool,
    /// What goes to its standard input, described (`the body from the form`); `None` when
    /// stdin is closed.
    pub input: Option<String>,
}

impl Step {
    fn new(program: Program, folder: &str, args: Vec<String>, network: bool) -> Self {
        let name = match program {
            Program::Git => "git",
            Program::Gh => "gh",
        };
        let display = std::iter::once(name.to_owned())
            .chain(args.iter().map(|arg| shell_quote(arg)))
            .collect::<Vec<_>>()
            .join(" ");
        Self {
            program,
            folder: folder.to_owned(),
            args,
            display,
            network,
            input: None,
        }
    }
}

/// `arg` as a POSIX shell would need it written: bare when it is plainly safe, otherwise in
/// single quotes.
fn shell_quote(arg: &str) -> String {
    let plain = !arg.is_empty()
        && arg.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '-' | '_' | '.' | '/' | ':' | '=' | '@' | '+' | ',' | '%')
        });
    if plain {
        arg.to_owned()
    } else {
        format!("'{}'", arg.replace('\'', "'\\''"))
    }
}

/// What a preview found and what a run must find again. Opaque to the page: it is handed back
/// to [`run`] unchanged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Snapshot {
    /// The main checkout (or bare repository) the operation is for.
    pub repository: String,
    pub remotes: Vec<RemoteState>,
    /// The branch the operation is about (all but fetch).
    pub branch: Option<BranchState>,
    /// The repository's base branch (merge, pull request).
    pub base: Option<BaseBranch>,
    /// The local branch a merge goes into, the base's local copy (merge).
    pub receiving: Option<BranchState>,
    /// How the branch stands against the receiving branch and what merging would do (merge).
    pub merge: Option<MergeState>,
    /// Where a push would go (push, pull request).
    pub push: Option<PushState>,
    /// The pull request the branch already has open, as last read from GitHub (pull request).
    pub open_pull_request: Option<PullRequest>,
    /// The checkout a stage, unstage or commit works in.
    pub checkout: Option<CheckoutState>,
    /// Each file of a stage or unstage, in the order asked, and what its index entry becomes.
    pub index_changes: Vec<IndexChange>,
    /// What a commit would commit, as whom, and which hooks would run.
    pub commit: Option<CommitState>,
    /// What a fast-forward would meet in the branch's folder, and whether the uncommitted
    /// changes there could be kept (pull).
    pub fast_forward: Option<FastForwardState>,
}

impl Snapshot {
    fn empty(repository: String) -> Self {
        Self {
            repository,
            remotes: Vec::new(),
            branch: None,
            base: None,
            receiving: None,
            merge: None,
            push: None,
            open_pull_request: None,
            checkout: None,
            index_changes: Vec::new(),
            commit: None,
            fast_forward: None,
        }
    }
}

/// What a pull's fast-forward would meet in the folder where the branch is checked out, as
/// far as the last fetch tells: read only when the branch is behind its upstream there and the
/// folder has changes to tracked files. Everything past `unsure` is read only when something
/// is overwritten and nothing is unsure, for the pull that keeps the changes (see `keep`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FastForwardState {
    /// The commit the fast-forward goes to: the upstream's tip as last fetched.
    pub target: String,
    /// Files whose uncommitted changes the fast-forward would overwrite: git refuses and
    /// changes nothing. Empty when nothing is in its way.
    pub overwritten: Vec<String>,
    /// Files changed both in the folder and by the fast-forward in a way not tried against
    /// git (see `keep::verdict`): whether git refuses is left to git, and nothing is offered.
    pub unsure: Vec<String>,
    /// Changes whenever `git status` says anything else about the tracked files (what is
    /// staged, which files changed and how).
    pub status_key: String,
    /// The post-merge hooks git would run in the folder (`post-merge`, or `post-merge: <name>`
    /// for one set in the configuration): git runs them while the changes are set aside, so
    /// the pull keeping them is not offered.
    pub post_merge_hooks: Vec<String>,
    /// Files with staged changes git puts back with all their content but not staged (a new
    /// file staged whole stays added and is not among them): a warning, not an obstacle.
    pub staged: Vec<String>,
    /// Files with staged content that is not all in the folder (staged, then changed again
    /// or undone): git puts back only what is in the folder, so it would be lost.
    pub staged_not_in_folder: Vec<String>,
    /// Files staged as deleted that are still in the folder (`git rm --cached`): git cannot
    /// set them aside.
    pub removed_but_present: Vec<String>,
    /// Files added with `git add -N`, which git cannot set aside.
    pub intent_to_add: Vec<String>,
    /// Files with unresolved conflicts.
    pub unmerged: Vec<String>,
    /// Submodules with changes.
    pub submodules: Vec<String>,
    /// Changes an earlier autostash set aside and never put back (`MERGE_AUTOSTASH`, its
    /// commit): git cannot set more aside while it is there.
    pub pending_autostash: Option<String>,
    /// Paths the fast-forward puts a file at where a file or folder git does not track (or
    /// ignores) is in the way. git's stash does not move them.
    pub untracked: Vec<String>,
    /// Files changed both in the folder and by the fast-forward that git cannot merge by
    /// content (deleted on one side, a link, its permissions changed, a filter or merge driver
    /// set in `.gitattributes`): with why, in words.
    pub unmergeable: Vec<UnmergeableFile>,
    /// Files changed both in the folder and by the fast-forward, merged when the changes go
    /// back: with the folder's version as git would store it (filters applied), so that a run
    /// notices an edit since the preview.
    pub merged: Vec<MergedFile>,
    /// What putting the changes back would give, worked out without touching the folder.
    pub prediction: KeepPrediction,
}

/// A file changed on both sides that git cannot merge by content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UnmergeableFile {
    pub path: String,
    /// Why, in words ("deleted upstream").
    pub why: String,
}

/// A file changed on both sides whose changes would be merged back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MergedFile {
    pub path: String,
    /// The id of its version in the folder, as git would store it.
    pub version: String,
}

/// Whether the uncommitted changes would go back cleanly after the fast-forward.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum KeepPrediction {
    /// Not worked out: nothing is in the way, or something else already rules it out.
    NotTried,
    Clean,
    /// Putting them back would conflict in these files.
    Conflicts {
        files: Vec<String>,
    },
    /// It could not be worked out (an old git, say); `reason` says why.
    Unknown {
        reason: String,
    },
}

/// A checkout as staging and committing see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CheckoutState {
    /// The top of its working tree; `None` when the folder has none (a bare repository).
    pub folder: Option<String>,
    /// The commit checked out; `None` before the first commit.
    pub head: Option<String>,
    /// What changes are measured against: `head`, or the empty tree before the first commit.
    pub base: String,
    /// The branch checked out; `None` when HEAD is detached.
    pub branch: Option<String>,
    /// A merge, rebase, cherry-pick, revert or bisect under way, in words.
    pub in_progress: Option<String>,
    /// Paths with unresolved conflicts (the first 20) and how many there are.
    pub conflicts: Vec<String>,
    pub conflict_count: u32,
}

/// One file of a stage or unstage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexChange {
    pub path: String,
    /// The file's fingerprint as read now: the operation is refused when it is not the one the
    /// page asked with.
    pub fingerprint: String,
    pub action: IndexAction,
    /// What happens to it, in words ("Stage 2 lines of a.txt").
    pub summary: String,
    /// Why it cannot be done.
    pub problem: Option<String>,
}

/// What a file's index entry becomes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum IndexAction {
    /// It stays as it is.
    Nothing,
    /// The file as it is in the folder, as `git add` takes it; a file gone from the folder
    /// leaves the index.
    FromFolder,
    /// HEAD's version back: this mode and blob.
    Set { mode: String, blob: String },
    /// A new version put together from some of the lines, with this mode: written to the
    /// object store, then set. `digest` names its content (not a git id: that is known once it
    /// is written, and a preview writes nothing).
    Write { mode: String, digest: String },
    /// The path leaves the index (a file HEAD does not have, unstaged).
    Remove,
}

/// What a commit would commit and how.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitState {
    /// The staged files against HEAD, renames found (the first 1,000).
    pub files: Vec<StagedFile>,
    pub file_count: u32,
    /// Lines added and removed in all of them (binary files count none).
    pub added: u32,
    pub removed: u32,
    /// Changes whenever what is staged does.
    pub index_key: String,
    /// `Name <address>`, as git will record them.
    pub author: Option<String>,
    pub committer: Option<String>,
    /// Why git has no identity to commit with, in its own words.
    pub identity_problem: Option<String>,
    /// How the commit will be signed (`commit.gpgSign`): `openpgp`, `ssh`, `x509`.
    pub signing: Option<String>,
    /// The hooks that will run, by event (`pre-commit`) and, for one set in the configuration
    /// rather than the hooks folder, with its name (`pre-commit: lint`).
    pub hooks: Vec<String>,
}

/// One staged file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StagedFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub status: ChangeStatus,
    /// `None` for a binary file.
    pub added: Option<u32>,
    pub removed: Option<u32>,
    /// The uncommitted diff does not show this change (see `staging::HiddenChange`).
    pub hidden: bool,
}

/// A remote and its URLs, with `insteadOf` rewriting applied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RemoteState {
    pub name: String,
    pub fetch_url: Option<String>,
    pub push_url: Option<String>,
    /// `remote.<name>.mirror`: a push there would mirror every ref.
    pub mirror: bool,
}

/// A local branch as an operation sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BranchState {
    pub name: String,
    pub tip: String,
    /// First line of the tip's message.
    pub subject: String,
    pub upstream: Option<UpstreamState>,
    /// The folder where it is checked out, if any.
    pub folder: Option<FolderState>,
}

/// A branch's upstream: where pull takes from and push goes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpstreamState {
    /// Short name, as git shows it: `origin/feat/x`.
    pub name: String,
    /// The remote, or `.` for a local branch.
    pub remote: String,
    /// The branch on the remote: `refs/heads/feat/x`.
    pub merge_ref: String,
    /// Where the remote's branch is kept locally: `refs/remotes/origin/feat/x`.
    pub tracking_ref: String,
    /// Its commit as last fetched; `None` when it is gone (deleted on the remote, pruned).
    pub tip: Option<String>,
    /// Commits on the branch the upstream does not have, as last fetched.
    pub ahead: u32,
    /// Commits on the upstream the branch does not have, as last fetched.
    pub behind: u32,
}

/// A checkout's state, as far as an operation in it cares.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FolderState {
    pub path: String,
    /// The folder exists (a removed worktree is still listed by git until pruned).
    pub present: bool,
    pub head: Option<String>,
    /// The branch checked out there.
    pub branch: Option<String>,
    /// A merge, rebase, cherry-pick, revert or bisect that is under way there.
    pub in_progress: Option<String>,
    /// Staged or unstaged changes to tracked files (new files do not count).
    pub tracked_changes: bool,
}

/// What a merge of the branch into the receiving branch would do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MergeState {
    /// Commits of the branch the receiving branch does not have.
    pub ahead: u32,
    /// Commits of the receiving branch the branch does not have.
    pub behind: u32,
    pub prediction: MergePrediction,
}

/// What `git merge-tree` says merging would give, worked out without touching any folder,
/// index or ref.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum MergePrediction {
    Clean,
    Conflicts {
        files: Vec<String>,
    },
    /// It could not be worked out (an old git, say); `reason` says why.
    Unknown {
        reason: String,
    },
    /// Nothing to work out: the branch has no commits the receiving branch lacks, or there is
    /// nowhere to merge into.
    NotNeeded,
}

/// Where a push of the branch would go.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PushState {
    /// The remote; `None` when none can be chosen (`problem` says why).
    pub remote: Option<String>,
    /// The branch on the remote: `refs/heads/feat/x`.
    pub remote_ref: String,
    /// The first push: the upstream is set by it (to `<remote>/<branch>`).
    pub set_upstream: bool,
    /// What the branch follows now, when that is not its own name on a remote (`origin/main`
    /// for a branch made with `git switch -c feat origin/main`, or a local branch): the push
    /// treats it as not pushed yet and makes it follow its own name instead.
    pub replaces_upstream: Option<String>,
    /// The remote's branch as last fetched (`refs/remotes/<remote>/<name>`), if it has one.
    pub remote_tip: Option<String>,
    /// Commits the push would send that the remote is not known to have.
    pub unpushed: u32,
    /// Commits on the remote's branch (as last fetched) that the branch does not have.
    pub remote_ahead: u32,
    /// Why there is nowhere to push, if there is not.
    pub problem: Option<String>,
}

/// What [`preview`] says about an operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Preview {
    pub operation: Operation,
    /// One line naming what and where: "Merge feat/login into main, in app".
    pub title: String,
    /// What will happen, in plain words.
    pub summary: Vec<String>,
    /// The commands, in order. A step may be skipped at run time when it turns out to have
    /// nothing to do (pull's fast-forward when the fetch brought nothing new).
    pub steps: Vec<Step>,
    /// What stands in the way; the operation is unavailable while there is any.
    pub blockers: Vec<String>,
    pub warnings: Vec<String>,
    /// Files a merge would conflict on.
    pub conflicts: Vec<String>,
    /// Whether a run can be cancelled (it has a step that uses the network).
    pub cancellable: bool,
    /// The form a pull request run would use when none was given: the defaults.
    pub form: Option<PullRequestForm>,
    /// A pull the uncommitted changes in its folder stand in the way of: the pull that keeps
    /// them, previewed on the same snapshot (its own blockers say when it cannot run). The page
    /// offers it in the same dialog; it runs like any other preview.
    pub keep_changes: Option<Box<Preview>>,
    /// Hand this back to [`run`].
    pub expected: Snapshot,
}

impl Preview {
    #[must_use]
    pub fn available(&self) -> bool {
        self.blockers.is_empty()
    }
}

/// How long a step may run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// A step that talks to a remote or to GitHub.
    pub network: Duration,
    /// A step that only works locally (a merge, with its hooks and commit signing).
    pub local: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            network: Duration::from_secs(300),
            local: Duration::from_secs(300),
        }
    }
}

/// What operations run with: the tool environment, the gh to use, and time limits.
#[derive(Debug, Clone, Default)]
pub struct Context {
    /// `None`: this process's own environment (tests, examples).
    pub environment: Option<Arc<ToolEnvironment>>,
    /// The gh to run instead of the environment's (tests point this at a fake one).
    pub gh: Option<PathBuf>,
    pub limits: Limits,
}

impl Context {
    /// The installed tool environment and the usual limits.
    #[must_use]
    pub fn current() -> Self {
        Self {
            environment: tools::current(),
            gh: None,
            limits: Limits::default(),
        }
    }

    pub(crate) fn environment(&self) -> Option<&ToolEnvironment> {
        self.environment.as_deref()
    }

    /// The gh to run, or why there is none.
    pub(crate) fn gh_program(&self) -> Result<PathBuf, String> {
        if let Some(gh) = &self.gh {
            return Ok(gh.clone());
        }
        match self.environment() {
            Some(environment) => environment.gh_program().map(Path::to_path_buf),
            None => tools::find_in_path("gh", &std::env::var_os("PATH").unwrap_or_default())
                .ok_or_else(|| "gh was not found on PATH; choose it in Settings".to_owned()),
        }
    }
}

/// Sets what keeps a git command from ever waiting for a person, beyond what every git call
/// has (`GIT_TERMINAL_PROMPT=0`, closed stdin) and the session of its own `process` gives it:
/// no editor (a merge message never opens one; `false` makes any attempt fail instead of
/// wait), no askpass program for credentials or ssh, no credential manager dialogs, no pager,
/// no terminal for gpg's pinentry.
pub(crate) fn prompt_free(command: &mut std::process::Command) {
    command
        .env("GIT_EDITOR", "false")
        .env("GIT_SEQUENCE_EDITOR", "false")
        .env("GIT_MERGE_AUTOEDIT", "no")
        // Empty, not unset: git then neither asks a program nor falls back to SSH_ASKPASS.
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_PAGER", "cat")
        .env("PAGER", "cat")
        .env_remove("GPG_TTY");
}

/// How a run ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum Outcome {
    Done,
    /// Nothing was run, or the run stopped before changing anything, because of `reasons`.
    /// `changed` when the repository is no longer what the preview saw: preview again.
    Refused {
        reasons: Vec<String>,
        changed: bool,
    },
    /// A command failed. `restored` says, for a merge, whether the folder was put back as it
    /// was (`None` when nothing needed putting back).
    Failed {
        restored: Option<bool>,
    },
    /// Stopped by the person (network steps only); what was done before stays done.
    Cancelled,
}

/// A command that ran (or was skipped) during a run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StepResult {
    pub display: String,
    pub folder: String,
    /// The exit code; `None` when it was stopped, or skipped.
    pub code: Option<i32>,
    pub skipped: bool,
    pub timed_out: bool,
    pub cancelled: bool,
}

/// What a run did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunResult {
    pub operation: Operation,
    pub outcome: Outcome,
    /// What happened, in plain words.
    pub message: String,
    /// git's or gh's own words about what went wrong (the end of the failed command's
    /// output), or what the last command said when all went well.
    pub details: String,
    pub steps: Vec<StepResult>,
    /// The pull request a run opened.
    pub pull_request: Option<CreatedPullRequest>,
    /// Set when a network step failed because git or gh could not sign in without a
    /// terminal: what to run once in one before trying again.
    pub sign_in: Option<SignIn>,
    /// The commit a commit run made.
    pub commit: Option<String>,
}

/// A command to run once in a terminal, where git or gh can ask for a password, a passphrase
/// or whether to trust a new host, and remember the answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SignIn {
    /// As shown: the command alone (`git fetch …`, `gh auth login`).
    pub display: String,
    /// The folder it runs in.
    pub folder: String,
    /// What to paste into a terminal: `cd` to the folder, then the command.
    pub command: String,
}

/// A pull request `gh pr create` reported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CreatedPullRequest {
    pub number: u64,
    pub url: String,
}

/// Something a run reports while it goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum RunEvent {
    /// Step `index` of the plan starts.
    Started {
        index: u32,
        display: String,
    },
    Output {
        index: u32,
        line: OutputLine,
    },
    /// Step `index` will not run: `reason`.
    Skipped {
        index: u32,
        reason: String,
    },
    /// Step `index` ended with `code` (`None` when stopped).
    Ended {
        index: u32,
        code: Option<i32>,
    },
}

/// Why a preview could not be made at all (as opposed to an operation being unavailable,
/// which a preview says with its blockers).
#[derive(Debug, thiserror::Error)]
pub enum PreviewError {
    #[error(transparent)]
    Git(#[from] GitError),
    #[error("{0}")]
    Invalid(String),
}

/// Reads the repository at `repository` and says what `operation` would do there. Never
/// changes anything; see the module comment. `pull_requests` is what was last read from
/// GitHub for the repository, used to say that a branch already has an open pull request.
///
/// # Errors
/// Fails when the repository cannot be read, or the branch does not exist.
pub fn preview(
    context: &Context,
    repository: &Path,
    operation: &Operation,
    pull_requests: Option<&[PullRequest]>,
) -> Result<Preview, PreviewError> {
    let snapshot = inspect(context, repository, operation, pull_requests)?;
    Ok(plan(operation, snapshot))
}

/// What one of several previews came to: the preview, or why there is none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PreviewAnswer {
    pub preview: Option<Preview>,
    pub error: Option<String>,
}

/// [`preview`] for several operations at once, side by side: the actions of one branch's
/// menu, asked when the menu opens.
#[must_use]
pub fn previews(
    context: &Context,
    repository: &Path,
    operations: &[Operation],
    pull_requests: Option<&[PullRequest]>,
) -> Vec<PreviewAnswer> {
    git::parallel_map(operations, operations.len(), |operation| {
        match preview(context, repository, operation, pull_requests) {
            Ok(preview) => PreviewAnswer {
                preview: Some(preview),
                error: None,
            },
            Err(error) => PreviewAnswer {
                preview: None,
                error: Some(error.to_string()),
            },
        }
    })
}

/// Repositories with an operation running, by main checkout path.
static RUNNING: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

/// Holds a repository for one operation; released when dropped.
struct Running(PathBuf);

impl Running {
    fn claim(repository: &Path) -> Option<Self> {
        let key = repository
            .canonicalize()
            .unwrap_or_else(|_| repository.to_path_buf());
        let inserted = RUNNING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get_or_insert_with(HashSet::new)
            .insert(key.clone());
        // Built only once the lock is released: dropping one takes the lock.
        inserted.then(|| Self(key))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(running) = RUNNING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_mut()
        {
            running.remove(&self.0);
        }
    }
}

/// When the remotes of the repository at `repository` were last fetched, in milliseconds
/// since 1970: the newest `FETCH_HEAD` of its checkouts, written by any fetch, gitool's or
/// one run in a terminal or by an agent. `None` when it was never fetched (a fresh clone
/// has no `FETCH_HEAD`) or cannot be read.
#[must_use]
pub fn last_fetched(context: &Context, repository: &Path) -> Option<i64> {
    let raw = git::output_in(
        context.environment(),
        repository,
        &["rev-parse", "--git-common-dir"],
    )
    .ok()?;
    // Relative to the folder git ran in, unless git printed it whole.
    let common = repository.join(String::from_utf8_lossy(&raw).trim_end_matches('\n'));
    // FETCH_HEAD belongs to each checkout: the main one's in the common folder, a linked
    // worktree's under worktrees/<name>.
    let mut heads = vec![common.join("FETCH_HEAD")];
    if let Ok(entries) = std::fs::read_dir(common.join("worktrees")) {
        heads.extend(
            entries
                .flatten()
                .map(|entry| entry.path().join("FETCH_HEAD")),
        );
    }
    heads
        .iter()
        .filter_map(|head| {
            std::fs::metadata(head)
                .and_then(|meta| meta.modified())
                .ok()
        })
        .max()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|since| i64::try_from(since.as_millis()).ok())
}

/// The checkout `folder` names, among the checkouts of the repository at `repository` as git
/// lists them, for the operations asked in one checkout (stage, unstage, commit). The page
/// names the folder; only one of the repository's own working trees is taken, so it cannot
/// have the index of any other folder changed. Compared as real paths (a link to a checkout,
/// `/private/var` for `/var`, counts as that checkout); the path is returned as git lists it.
///
/// # Errors
/// Fails when git cannot list the checkouts, or `folder` is not one of them with a working
/// tree (a bare repository, a worktree whose folder is gone).
pub fn checkout_folder(
    context: &Context,
    repository: &Path,
    folder: &Path,
) -> Result<PathBuf, String> {
    let raw = git::output_in(
        context.environment(),
        repository,
        &["worktree", "list", "--porcelain", "-z"],
    )
    .map_err(|error| error.to_string())?;
    let locations =
        crate::worktree::parse_worktree_list(&raw).map_err(|error| error.to_string())?;
    let wanted = folder.canonicalize().map_err(|_| {
        format!(
            "{} is not a folder on this disk",
            plan::folder_name(&folder.to_string_lossy())
        )
    })?;
    locations
        .iter()
        .filter(|location| location.has_working_tree())
        .find(|location| Path::new(&location.path).canonicalize().ok().as_deref() == Some(&wanted))
        .map(|location| PathBuf::from(&location.path))
        .ok_or_else(|| {
            format!(
                "{} is not a checkout of this repository",
                plan::folder_name(&folder.to_string_lossy())
            )
        })
}

/// Whether an operation is running in `repository` now.
#[must_use]
pub fn is_running(repository: &Path) -> bool {
    let key = repository
        .canonicalize()
        .unwrap_or_else(|_| repository.to_path_buf());
    RUNNING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .is_some_and(|running| running.contains(&key))
}

/// Previews `operation` and runs it with that preview's snapshot at once, for the operations
/// the page asks without a confirmation: stage and unstage (the fingerprints they carry are
/// what the page saw). Anything else is refused: it needs a person to look at the preview.
#[must_use]
pub fn run_now(
    context: &Context,
    repository: &Path,
    operation: &Operation,
    on_event: &mut dyn FnMut(RunEvent),
) -> RunResult {
    let refused = |message: String, reasons: Vec<String>, changed: bool| RunResult {
        operation: operation.clone(),
        outcome: Outcome::Refused { reasons, changed },
        message,
        details: String::new(),
        steps: Vec::new(),
        pull_request: None,
        sign_in: None,
        commit: None,
    };
    if !matches!(
        operation,
        Operation::Stage { .. } | Operation::Unstage { .. }
    ) {
        let reason = "only staging and unstaging run without a preview being confirmed".to_owned();
        return refused(format!("Nothing was run: {reason}."), vec![reason], false);
    }
    let preview = match preview(context, repository, operation, None) {
        Ok(preview) => preview,
        Err(error) => {
            let reason = error.to_string();
            return refused(format!("Nothing was run: {reason}."), vec![reason], false);
        }
    };
    if !preview.available() {
        let changed = preview
            .expected
            .index_changes
            .iter()
            .zip(match operation {
                Operation::Stage { files } | Operation::Unstage { files } => files.as_slice(),
                _ => &[],
            })
            .any(|(change, pick)| change.fingerprint != pick.fingerprint);
        return refused(
            format!("Nothing was run: {}.", preview.blockers.join("; ")),
            preview.blockers,
            changed,
        );
    }
    run(
        context,
        repository,
        operation,
        &preview.expected,
        None,
        &Cancel::new(),
        on_event,
    )
}

/// Runs `operation` in `repository` if the repository is still what `expected` (a preview's
/// snapshot) says, reporting progress to `on_event`. `pull_requests` is what was last read
/// from GitHub, as for [`preview`]. `cancel` stops a step that uses the network; a local step
/// (a merge, a fast-forward) is never interrupted by it.
#[must_use]
pub fn run(
    context: &Context,
    repository: &Path,
    operation: &Operation,
    expected: &Snapshot,
    pull_requests: Option<&[PullRequest]>,
    cancel: &Cancel,
    on_event: &mut dyn FnMut(RunEvent),
) -> RunResult {
    execute::run(
        context,
        repository,
        operation,
        expected,
        pull_requests,
        cancel,
        on_event,
    )
}
