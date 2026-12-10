//! What a machine serves to another computer: a face of its own, holding only what may be asked
//! from there. Some of the reads, with a checkout named by its key (what git lists it as) rather
//! than by a folder, and some of the bookkeeping (the list of repositories, the branches' notes,
//! the sessions' bindings, the session roots). It has no way to the operations that change
//! repositories, to the paths of git and gh, to opening a session's folder or the session itself,
//! or to the settings of the computer in front of the person; and only this crate can make one,
//! so code handed a `Served` can reach nothing else of the machine.

use std::path::{Path, PathBuf};

use crate::avatars::{CommitAvatarAnswer, CommitAvatarAsk};
use crate::commits::{self, CommitDetails, CommitPage, CommitRange};
use crate::diff::{self, ChangedFile, DiffTarget, PatchStreamOptions, PatchStreamSummary};
use crate::folders::{self, FolderLook};
use crate::github::{RefreshReason, RepositoryPullRequests};
use crate::remote::limits;
use crate::repository::{Added, Repository, RepositoryOverview};
use crate::sessions::{RepositorySessions, ScanStatus, SessionRoot, SessionRoots};
use crate::staging::{self, Uncommitted};
use crate::status::{self, LocationStatus};
use crate::store::BranchNote;
use crate::tools::ToolsReport;
use crate::watch::{ChangeBatch, WatchStatus};
use crate::worktree::{self, Location};

use super::{Machine, RecordsChanged};

/// See the module comment.
#[derive(Clone)]
pub struct Served {
    machine: Machine,
}

impl Served {
    /// Only this crate serves a machine (the helper's startup): whoever holds the machine itself
    /// holds every face, and must not pass it on.
    #[must_use]
    pub(crate) fn new(machine: Machine) -> Self {
        Self { machine }
    }

    /// Where the database and the other files of the machine live.
    #[must_use]
    pub fn data_dir(&self) -> &Path {
        self.machine.data_dir()
    }

    /// See [`super::Reads::ping`].
    #[must_use]
    pub fn ping(&self, message: &str) -> String {
        self.machine.reads().ping(message)
    }

    /// See [`super::Reads::repositories`].
    ///
    /// # Errors
    /// As there.
    pub fn repositories(&self) -> Result<Vec<Repository>, String> {
        self.machine.reads().repositories()
    }

    /// See [`super::Reads::archived_repositories`].
    ///
    /// # Errors
    /// As there.
    pub fn archived_repositories(&self) -> Result<Vec<Repository>, String> {
        self.machine.reads().archived_repositories()
    }

    /// See [`super::Reads::branch_notes`].
    ///
    /// # Errors
    /// As there.
    pub fn branch_notes(&self, repository: i64) -> Result<Vec<BranchNote>, String> {
        self.machine.reads().branch_notes(repository)
    }

    /// See [`super::Reads::overview`].
    ///
    /// # Errors
    /// As there.
    pub fn overview(&self, repository: i64) -> Result<RepositoryOverview, String> {
        self.machine.reads().overview(repository)
    }

    /// See [`super::Reads::last_fetched`].
    ///
    /// # Errors
    /// As there.
    pub fn last_fetched(&self, repository: i64) -> Result<Option<i64>, String> {
        self.machine.reads().last_fetched(repository)
    }

    /// See [`super::Reads::refresh_pull_requests`].
    ///
    /// # Errors
    /// As there.
    pub fn refresh_pull_requests(
        &self,
        repository: i64,
        reason: RefreshReason,
    ) -> Result<RepositoryPullRequests, String> {
        self.machine
            .reads()
            .refresh_pull_requests(repository, reason)
    }

    /// See [`super::Reads::commit_avatars`].
    ///
    /// # Errors
    /// As there.
    pub fn commit_avatars(
        &self,
        repository: i64,
        asks: &[CommitAvatarAsk],
    ) -> Result<Vec<CommitAvatarAnswer>, String> {
        self.machine.reads().commit_avatars(repository, asks)
    }

    /// See [`super::Reads::watch_status`].
    #[must_use]
    pub fn watch_status(&self) -> WatchStatus {
        self.machine.reads().watch_status()
    }

    /// See [`super::Reads::scan_sessions`].
    #[must_use]
    pub fn scan_sessions(&self) -> ScanStatus {
        self.machine.reads().scan_sessions()
    }

    /// See [`super::Reads::scan_status`].
    #[must_use]
    pub fn scan_status(&self) -> ScanStatus {
        self.machine.reads().scan_status()
    }

    /// See [`super::Reads::session_counts`].
    ///
    /// # Errors
    /// As there.
    pub fn session_counts(&self, repository: i64) -> Result<RepositorySessions, String> {
        self.machine.reads().session_counts(repository)
    }

    /// See [`super::Reads::session_list`].
    ///
    /// # Errors
    /// As there.
    pub fn session_list(&self, repository: i64) -> Result<RepositorySessions, String> {
        self.machine.reads().session_list(repository)
    }

    /// See [`super::Reads::session_roots`].
    ///
    /// # Errors
    /// As there.
    pub fn session_roots(&self) -> Result<SessionRoots, String> {
        self.machine.reads().session_roots()
    }

    /// See [`super::Reads::tools_report`]. Only read: the paths of git and gh are not changed
    /// from elsewhere (choosing one runs it at once, and every git call after).
    #[must_use]
    pub fn tools_report(&self) -> ToolsReport {
        self.machine.reads().tools_report()
    }

    /// See [`Machine::focused`].
    pub fn focused(&self) {
        self.machine.focused();
    }

    /// See [`Machine::listen_changes`]: the one listener of the machine.
    pub fn listen_changes(&self, sink: impl Fn(ChangeBatch) + Send + Sync + 'static) {
        self.machine.listen_changes(sink);
    }

    /// See [`Machine::listen_scan_status`]: the one listener of the machine.
    pub fn listen_scan_status(&self, sink: impl Fn(&ScanStatus) + Send + Sync + 'static) {
        self.machine.listen_scan_status(sink);
    }

    /// See [`Machine::listen_records`]: the one listener of the machine.
    pub fn listen_records(&self, sink: impl Fn(RecordsChanged) + Send + Sync + 'static) {
        self.machine.listen_records(sink);
    }

    /// A checkout of a registered repository, named by its key: its path exactly as git lists
    /// it (`Location.path` in the overview, as the watcher's reports and the sessions' places
    /// name it too). The key is only compared with what `git worktree list` says now, byte for
    /// byte; it is never opened or resolved as a path, so a link to a checkout, or its path with
    /// a slash added, is not one. Only a checkout with a working tree is: a bare repository, or a
    /// worktree whose folder is gone, has nothing to read there.
    ///
    /// # Errors
    /// Fails when the repository is not registered, is archived or its folder is gone, when git
    /// cannot list its checkouts, or when `key` names none of them with a working tree.
    pub fn checkout(&self, repository: i64, key: &str) -> Result<Checkout, String> {
        let path = self.machine.inner.repository_path(repository)?;
        let locations = worktree::locations(Path::new(&path)).map_err(|error| error.to_string())?;
        checkout_named(&locations, key)
    }

    /// The registered folder of a repository, for what is read of the repository rather than of
    /// one of its checkouts (commits, and diffs between commits): what the page reads those in.
    ///
    /// # Errors
    /// Fails when the repository is not registered, is archived or its folder is gone.
    pub fn repository_folder(&self, repository: i64) -> Result<RepositoryFolder, String> {
        let path = self.machine.inner.repository_path(repository)?;
        Ok(RepositoryFolder {
            folder: PathBuf::from(path),
        })
    }

    /// The folders in a folder of this computer (`path` absolute; none: the home folder), for
    /// choosing a repository's folder from another computer: see [`folders::look`], within
    /// the protocol's bounds. Read-only, and not limited to the registered repositories.
    ///
    /// # Errors
    /// As there: only a path that is not absolute.
    pub fn folders(&self, path: Option<&str>) -> Result<FolderLook, String> {
        let path = path.map_or_else(|| self.machine.inner.home.clone(), PathBuf::from);
        folders::look(&path, limits::FOLDER_LOOK)
    }

    /// See [`super::Bookkeeping::add_repository`].
    ///
    /// # Errors
    /// As there.
    pub fn add_repository(&self, path: &Path) -> Result<Added, String> {
        self.machine.bookkeeping().add_repository(path)
    }

    /// See [`super::Bookkeeping::archive_repository`].
    ///
    /// # Errors
    /// As there.
    pub fn archive_repository(&self, repository: i64) -> Result<Repository, String> {
        self.machine.bookkeeping().archive_repository(repository)
    }

    /// See [`super::Bookkeeping::restore_repository`].
    ///
    /// # Errors
    /// As there.
    pub fn restore_repository(&self, repository: i64) -> Result<Repository, String> {
        self.machine.bookkeeping().restore_repository(repository)
    }

    /// See [`super::Bookkeeping::delete_repository`]: only an archived one.
    ///
    /// # Errors
    /// As there.
    pub fn delete_repository(&self, repository: i64) -> Result<(), String> {
        self.machine.bookkeeping().delete_repository(repository)
    }

    /// See [`super::Bookkeeping::set_branch_note`].
    ///
    /// # Errors
    /// As there.
    pub fn set_branch_note(
        &self,
        repository: i64,
        branch: &str,
        description: &str,
    ) -> Result<Option<BranchNote>, String> {
        self.machine
            .bookkeeping()
            .set_branch_note(repository, branch, description)
    }

    /// See [`super::Bookkeeping::bind_session`].
    ///
    /// # Errors
    /// As there.
    pub fn bind_session(&self, session: i64, repository: i64, branch: &str) -> Result<(), String> {
        self.machine
            .bookkeeping()
            .bind_session(session, repository, branch)
    }

    /// See [`super::Bookkeeping::unbind_session`].
    ///
    /// # Errors
    /// As there.
    pub fn unbind_session(&self, session: i64) -> Result<(), String> {
        self.machine.bookkeeping().unbind_session(session)
    }

    /// See [`super::Bookkeeping::set_session_roots`].
    ///
    /// # Errors
    /// As there.
    pub fn set_session_roots(
        &self,
        roots: Option<Vec<SessionRoot>>,
    ) -> Result<SessionRoots, String> {
        self.machine.bookkeeping().set_session_roots(roots)
    }
}

/// The checkout of `locations` whose path is exactly `key`, when it has a working tree.
fn checkout_named(locations: &[Location], key: &str) -> Result<Checkout, String> {
    let Some(location) = locations.iter().find(|location| location.path == key) else {
        return Err(format!(
            "{} is not a checkout of this repository",
            last_part(key)
        ));
    };
    if !location.has_working_tree() {
        return Err(format!("{} has no working tree", last_part(key)));
    }
    Ok(Checkout {
        folder: PathBuf::from(&location.path),
    })
}

/// The last part of a path, as messages name a folder; the whole text when it has none.
fn last_part(path: &str) -> String {
    Path::new(path).file_name().map_or_else(
        || path.to_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}

/// A checkout [`Served`] found by its key, to read its working tree in. Only [`Served`] makes
/// one. The reads are those of [`super::Reads`] that take a checkout's folder; a diff between
/// commits is not read here (see [`RepositoryFolder`]), so that the two cannot be mixed up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checkout {
    folder: PathBuf,
}

/// The registered folder of a repository, which [`Served`] found by its id, to read commits and
/// the diffs between them in. Only [`Served`] makes one. A diff of a working tree is not read
/// here: that needs a [`Checkout`], named by its key, even for the main checkout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryFolder {
    folder: PathBuf,
}

/// Refuses a diff of the other kind than a folder reads.
fn diff_of(target: &DiffTarget, work_tree: bool) -> Result<(), String> {
    let of_work_tree = matches!(
        target,
        DiffTarget::Unstaged | DiffTarget::Staged | DiffTarget::Uncommitted
    );
    match (of_work_tree, work_tree) {
        (true, true) | (false, false) => Ok(()),
        (true, false) => Err("a diff of the working tree is read in a checkout".to_owned()),
        (false, true) => {
            Err("a diff between commits is read in the repository's folder".to_owned())
        }
    }
}

/// The four diff reads, on a folder that reads diffs of one kind.
macro_rules! diff_reads {
    ($work_tree:literal) => {
        /// See [`super::Reads::changed_files`].
        ///
        /// # Errors
        /// As there, and a target of the other kind.
        pub fn changed_files(&self, target: &DiffTarget) -> Result<Vec<ChangedFile>, String> {
            diff_of(target, $work_tree)?;
            diff::list_changes(&self.folder, target).map_err(|error| error.to_string())
        }

        /// See [`super::Reads::patch`].
        ///
        /// # Errors
        /// As there, and a target of the other kind.
        pub fn patch(
            &self,
            target: &DiffTarget,
            path: Option<&str>,
            previous_path: Option<&str>,
        ) -> Result<Vec<u8>, String> {
            diff_of(target, $work_tree)?;
            diff::patch(&self.folder, target, path, previous_path)
                .map_err(|error| error.to_string())
        }

        /// See [`super::Reads::stream_patch`].
        ///
        /// # Errors
        /// As there, and a target of the other kind.
        pub fn stream_patch(
            &self,
            target: &DiffTarget,
            options: PatchStreamOptions,
            on_batch: impl FnMut(&[u8]) -> bool,
        ) -> Result<PatchStreamSummary, String> {
            diff_of(target, $work_tree)?;
            diff::stream_patch(&self.folder, target, options, on_batch)
                .map_err(|error| error.to_string())
        }

        /// See [`super::Reads::diff_fingerprint`].
        ///
        /// # Errors
        /// As there, and a target of the other kind.
        pub fn diff_fingerprint(&self, target: &DiffTarget) -> Result<String, String> {
            diff_of(target, $work_tree)?;
            diff::fingerprint(&self.folder, target).map_err(|error| error.to_string())
        }
    };
}

impl Checkout {
    /// The folder read in.
    #[must_use]
    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// See [`super::Reads::location_status`].
    ///
    /// # Errors
    /// As there.
    pub fn location_status(&self) -> Result<LocationStatus, String> {
        status::location_status(&self.folder).map_err(|error| error.to_string())
    }

    /// See [`super::Reads::uncommitted`].
    ///
    /// # Errors
    /// As there.
    pub fn uncommitted(&self) -> Result<Uncommitted, String> {
        staging::uncommitted(&self.folder).map_err(|error| error.to_string())
    }

    /// See [`super::Reads::staged_lines`].
    ///
    /// # Errors
    /// As there.
    pub fn staged_lines(&self, path: &str) -> Result<Vec<u8>, String> {
        staging::staged_lines(&self.folder, path)
            .map(|lines| lines.to_bytes())
            .map_err(|error| error.to_string())
    }

    diff_reads!(true);
}

impl RepositoryFolder {
    /// The folder read in.
    #[must_use]
    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// See [`super::Reads::commit_page`].
    ///
    /// # Errors
    /// As there.
    pub fn commit_page(
        &self,
        range: &CommitRange,
        skip: u32,
        count: u32,
    ) -> Result<CommitPage, String> {
        commits::page(&self.folder, range, skip, count).map_err(|error| error.to_string())
    }

    /// See [`super::Reads::commit_list_key`].
    ///
    /// # Errors
    /// As there.
    pub fn commit_list_key(&self, branch: &str, base: Option<&str>) -> Result<String, String> {
        commits::list_key(&self.folder, branch, base).map_err(|error| error.to_string())
    }

    /// See [`super::Reads::commit_details`].
    ///
    /// # Errors
    /// As there.
    pub fn commit_details(&self, id: &str, branch: Option<&str>) -> Result<CommitDetails, String> {
        commits::details(&self.folder, id, branch).map_err(|error| error.to_string())
    }

    diff_reads!(false);
}
