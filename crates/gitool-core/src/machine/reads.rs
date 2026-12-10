//! What a machine answers without changing any repository or anything a person chose or wrote.
//! It may refresh what the machine works out by itself: the session index, the pull requests
//! and pictures read from GitHub.
//!
//! Two kinds of address: a registered repository by its id (refused when it is archived or its
//! folder is gone, see `Inner::repository_path`), and, for what the page reads of a checkout it
//! already shows, the checkout's folder itself (status, diffs, commits). A patch comes back as
//! bytes, never as JSON: a large one must not pay for encoding.

use std::path::{Path, PathBuf};

use crate::avatars::{CommitAvatarAnswer, CommitAvatarAsk};
use crate::commits::{self, CommitDetails, CommitPage, CommitRange};
use crate::diff::{self, ChangedFile, DiffTarget, PatchStreamOptions, PatchStreamSummary};
use crate::github::{RefreshReason, RepositoryPullRequests};
use crate::operations::{self, Context};
use crate::repository::{self, Repository, RepositoryOverview};
use crate::sessions::{self, Opening, RepositorySessions, ScanStatus, SessionRoots};
use crate::staging::{self, Uncommitted};
use crate::status::{self, LocationStatus};
use crate::store::{BranchNote, Store};
use crate::tools::{self, ToolsReport};
use crate::watch::{WatchStatus, Watcher};

use super::{Inner, locked};

/// See the module comment. Holds no way to the machine's other methods.
#[derive(Clone, Copy)]
pub struct Reads<'a> {
    inner: &'a Inner,
}

impl<'a> Reads<'a> {
    pub(super) fn new(inner: &'a Inner) -> Self {
        Self { inner }
    }

    /// `pong: <message>`: whether the machine answers at all.
    #[must_use]
    pub fn ping(self, message: &str) -> String {
        crate::ping(message)
    }

    /// The repositories in the list (not archived), in sidebar order.
    ///
    /// # Errors
    /// Fails when the database cannot be read.
    pub fn repositories(self) -> Result<Vec<Repository>, String> {
        self.inner
            .with_store(|store| repository::list(store).map_err(|error| error.to_string()))
    }

    /// The archived repositories, most recently archived first.
    ///
    /// # Errors
    /// Fails when the database cannot be read.
    pub fn archived_repositories(self) -> Result<Vec<Repository>, String> {
        self.inner
            .with_store(|store| repository::list_archived(store).map_err(|error| error.to_string()))
    }

    /// The notes people wrote on the branches of one repository.
    ///
    /// # Errors
    /// Fails when the database cannot be read.
    pub fn branch_notes(self, repository_id: i64) -> Result<Vec<BranchNote>, String> {
        self.inner.with_store(|store| {
            store
                .branch_notes(repository_id)
                .map_err(|error| error.to_string())
        })
    }

    /// Locations, branches and base branch of a registered repository, read live from git.
    /// The database is only held while looking up the path, not while git runs.
    ///
    /// # Errors
    /// Fails when the repository is not registered or git cannot list it.
    pub fn overview(self, id: i64) -> Result<RepositoryOverview, String> {
        let record = self
            .inner
            .with_store(|store| store.repository(id).map_err(|error| error.to_string()))?;
        let pulls = self.inner.pull_requests.pulls(&record.path);
        repository::overview_with(record.into(), pulls.as_deref())
            .map_err(|error| error.to_string())
    }

    /// When the repository's remotes were last fetched (by anyone), in milliseconds since 1970.
    ///
    /// # Errors
    /// Fails when the repository is not registered, is archived or its folder is gone.
    pub fn last_fetched(self, id: i64) -> Result<Option<i64>, String> {
        let path = self.inner.repository_path(id)?;
        Ok(operations::last_fetched(
            &Context::current(),
            Path::new(&path),
        ))
    }

    /// The repository's pull requests, read again with gh when `reason` calls for it (see
    /// `github::refresh_due`); never asks gh for a repository with no remote on github.com.
    ///
    /// # Errors
    /// Fails when the repository is not registered, is archived or its folder is gone.
    pub fn refresh_pull_requests(
        self,
        id: i64,
        reason: RefreshReason,
    ) -> Result<RepositoryPullRequests, String> {
        let path = self.inner.repository_path(id)?;
        Ok(self
            .inner
            .pull_requests
            .refresh(&Context::current(), Path::new(&path), reason))
    }

    /// The address of a repository's pull request (by number, as last read); only an https one.
    ///
    /// # Errors
    /// Fails when the repository cannot be asked about, or the pull request is not known.
    pub fn pull_request_url(self, id: i64, number: u64) -> Result<String, String> {
        let path = self.inner.repository_path(id)?;
        self.inner.pull_requests.url(&path, number)
    }

    /// The pictures of commits' people in a repository, by address: asks GitHub (with gh, by
    /// commit, never sending an address) about those not known yet when it can, and keeps what
    /// it says (see `avatars`). Never fails for want of an answer: what could not be asked is
    /// said so. Reads the repository only.
    ///
    /// # Errors
    /// Fails when the repository is not registered, is archived or its folder is gone.
    pub fn commit_avatars(
        self,
        id: i64,
        asks: &[CommitAvatarAsk],
    ) -> Result<Vec<CommitAvatarAnswer>, String> {
        let path = self.inner.repository_path(id)?;
        Ok(self
            .inner
            .avatars
            .lookup(&Context::current(), Path::new(&path), asks))
    }

    /// What the watcher covers and has reported so far.
    #[must_use]
    pub fn watch_status(self) -> WatchStatus {
        locked(&self.inner.watcher)
            .as_ref()
            .map(Watcher::status)
            .unwrap_or_default()
    }

    /// Asks for a scan of the agents' session records, after the running one if any.
    #[must_use]
    pub fn scan_sessions(self) -> ScanStatus {
        self.inner.sessions.request()
    }

    /// Whether a scan runs, how far it is, and what the last one did.
    #[must_use]
    pub fn scan_status(self) -> ScanStatus {
        self.inner.sessions.status()
    }

    /// How many sessions each branch and location of a repository has. Quick enough for every
    /// refresh of the branch list. None for a repository archived or whose folder is gone.
    ///
    /// # Errors
    /// Fails when the repository is not registered, or git or the database cannot be read.
    pub fn session_counts(self, repository_id: i64) -> Result<RepositorySessions, String> {
        self.repository_sessions(repository_id, false)
    }

    /// A repository's sessions, each with its title, times and resume command, by branch and
    /// location. None for a repository archived or whose folder is gone.
    ///
    /// # Errors
    /// Fails when the repository is not registered, or git or the database cannot be read.
    pub fn session_list(self, repository_id: i64) -> Result<RepositorySessions, String> {
        self.repository_sessions(repository_id, true)
    }

    /// A repository's sessions by branch and location: counts only (`detailed` false) or
    /// every session with its resume command. Where a session belongs is worked out now
    /// against git's worktrees and branches (`sessions::for_repository`), never stored. git
    /// runs without the database lock, as for the overview: the lock is taken twice.
    fn repository_sessions(
        self,
        repository_id: i64,
        detailed: bool,
    ) -> Result<RepositorySessions, String> {
        let (record, others) = self.inner.with_store(|store| {
            let record = store
                .repository(repository_id)
                .map_err(|error| error.to_string())?;
            let others: Vec<String> = store
                .repositories()
                .map_err(|error| error.to_string())?
                .into_iter()
                .filter(|other| other.id != repository_id)
                .map(|other| other.path)
                .collect();
            Ok((record, others))
        })?;
        let repository = Repository::from(record);
        if repository.missing || repository.archived_at.is_some() {
            return Ok(RepositorySessions::empty(repository_id));
        }
        let shape = sessions::read_shape(repository_id, &PathBuf::from(&repository.path), &others)
            .map_err(|error| error.to_string())?;
        self.inner.with_store(|store| {
            sessions::for_repository(store, &shape, &self.inner.home, detailed)
                .map_err(|error| error.to_string())
        })
    }

    /// The folders scanned for session records, and whether they exist.
    ///
    /// # Errors
    /// Fails when the database cannot be read.
    pub fn session_roots(self) -> Result<SessionRoots, String> {
        self.inner
            .with_store(|store| describe_roots(store, &self.inner.home))
    }

    /// The folder of the session with `key` (as its row in a list shows it), to open: looked
    /// up here, so that whoever asks names a session and never a path.
    ///
    /// # Errors
    /// Fails for a key no indexed session has, a session that recorded no folder, or one whose
    /// folder is gone.
    pub fn session_folder(self, key: i64) -> Result<String, String> {
        self.inner.with_store(|store| {
            sessions::session_folder(store, key).map_err(|error| error.to_string())
        })
    }

    /// Where the session with `key` opens (`sessions::opening`): its app's link, or the resume
    /// command for a terminal. Decided here, from the session's row, so that whoever asks names
    /// a session and never a link or a command.
    ///
    /// # Errors
    /// Fails for a key no indexed session has, and for a session that cannot be opened (see
    /// `sessions::OpeningError`).
    pub fn session_opening(self, key: i64) -> Result<Opening, String> {
        self.inner.with_store(|store| {
            sessions::opening(store, key, &self.inner.home).map_err(|error| error.to_string())
        })
    }

    /// Where PATH came from, and which git and gh are used. Waits for the startup resolution
    /// only when no remembered PATH could be started with.
    #[must_use]
    pub fn tools_report(self) -> ToolsReport {
        tools::report()
    }

    /// Staged, unstaged, untracked and conflicted files of the checkout at `checkout`.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout.
    pub fn location_status(self, checkout: &Path) -> Result<LocationStatus, String> {
        status::location_status(checkout).map_err(|error| error.to_string())
    }

    /// The uncommitted changes of the checkout at `checkout` (HEAD against the working tree,
    /// untracked files included) and what of each is staged, line by line where it can be
    /// told.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout.
    pub fn uncommitted(self, checkout: &Path) -> Result<Uncommitted, String> {
        staging::uncommitted(checkout).map_err(|error| error.to_string())
    }

    /// Every staged line of one file of the checkout, for a file with more runs of them than
    /// [`Reads::uncommitted`] carries, in its compact form (`FileLines::to_bytes`).
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the file.
    pub fn staged_lines(self, checkout: &Path, path: &str) -> Result<Vec<u8>, String> {
        staging::staged_lines(checkout, path)
            .map(|lines| lines.to_bytes())
            .map_err(|error| error.to_string())
    }

    /// The files `target` changes in the checkout, without their content.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the target.
    pub fn changed_files(
        self,
        checkout: &Path,
        target: &DiffTarget,
    ) -> Result<Vec<ChangedFile>, String> {
        diff::list_changes(checkout, target).map_err(|error| error.to_string())
    }

    /// The patch of `target` for the whole checkout or one path, as git's bytes.
    /// `previous_path` lets git pair a renamed file with where it came from.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the target.
    pub fn patch(
        self,
        checkout: &Path,
        target: &DiffTarget,
        path: Option<&str>,
        previous_path: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        diff::patch(checkout, target, path, previous_path).map_err(|error| error.to_string())
    }

    /// Streams the patch of `target` to `on_batch` in batches of whole files, and answers a
    /// summary once git is done. `on_batch` answering `false` (nobody receives any more) stops
    /// the stream.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the target.
    pub fn stream_patch(
        self,
        checkout: &Path,
        target: &DiffTarget,
        options: PatchStreamOptions,
        on_batch: impl FnMut(&[u8]) -> bool,
    ) -> Result<PatchStreamSummary, String> {
        diff::stream_patch(checkout, target, options, on_batch).map_err(|error| error.to_string())
    }

    /// A short text that changes when the patch of `target` may have, so that a diff on
    /// screen reloads only when its content moved.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the target.
    pub fn diff_fingerprint(self, checkout: &Path, target: &DiffTarget) -> Result<String, String> {
        diff::fingerprint(checkout, target).map_err(|error| error.to_string())
    }

    /// A page of a branch's commits (its own, the history it shares with the base, or a
    /// branch's whole history), newest first, each marked when its push target does not have
    /// it.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the range.
    pub fn commit_page(
        self,
        checkout: &Path,
        range: &CommitRange,
        skip: u32,
        count: u32,
    ) -> Result<CommitPage, String> {
        commits::page(checkout, range, skip, count).map_err(|error| error.to_string())
    }

    /// A short text that changes when a list of `branch`'s commits may have (its tip, the
    /// base's, its push target's), and never because a file was edited.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the branch.
    pub fn commit_list_key(
        self,
        checkout: &Path,
        branch: &str,
        base: Option<&str>,
    ) -> Result<String, String> {
        commits::list_key(checkout, branch, base).map_err(|error| error.to_string())
    }

    /// One commit with its whole message, marked against `branch`'s push target when given.
    ///
    /// # Errors
    /// Fails when git cannot read the checkout or the commit.
    pub fn commit_details(
        self,
        checkout: &Path,
        id: &str,
        branch: Option<&str>,
    ) -> Result<CommitDetails, String> {
        commits::details(checkout, id, branch).map_err(|error| error.to_string())
    }
}

/// The session roots in use (chosen, or the defaults under `home` and the agents' variables of
/// this process) and whether each exists.
pub(super) fn describe_roots(store: &Store, home: &Path) -> Result<SessionRoots, String> {
    let variable = |name: &str| std::env::var(name).ok();
    let (roots, custom) =
        sessions::roots(store, home, &variable).map_err(|error| error.to_string())?;
    Ok(sessions::describe(roots, custom))
}
