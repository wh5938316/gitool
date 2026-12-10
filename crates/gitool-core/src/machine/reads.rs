//! What a machine answers without changing any repository or anything a person chose or wrote.
//! It may refresh what the machine works out by itself: the session index, the pull requests
//! and pictures read from GitHub.

use std::path::Path;

use crate::avatars::{CommitAvatarAnswer, CommitAvatarAsk};
use crate::github::{RefreshReason, RepositoryPullRequests};
use crate::operations::{self, Context};
use crate::repository::{self, RepositoryOverview};
use crate::sessions::ScanStatus;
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
}
