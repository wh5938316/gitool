//! Registered repositories and the live overview of one: its locations with their
//! uncommitted-change counts, its branches, and its base branch.

use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::branch::{self, BaseBranch, Branch};
use crate::git::{self, GitError};
use crate::status::{self, StatusCounts};
use crate::store::{Registration, RepositoryRecord, Store, StoreError};
use crate::worktree::{self, Location};

/// A registered repository, as the page sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Repository {
    /// Assigned when it was added; never reused.
    #[ts(type = "number")]
    pub id: i64,
    /// The main checkout (or the bare repository), canonical.
    pub path: String,
    /// Shown in the sidebar: the main checkout's directory name.
    pub name: String,
    /// Milliseconds since 1970.
    #[ts(type = "number")]
    pub added_at: i64,
    /// Sidebar order, ascending.
    #[ts(type = "number")]
    pub position: i64,
    /// The directory no longer exists. The repository stays listed so that it can be
    /// archived, or found again if the disk comes back.
    pub missing: bool,
    /// When it was archived, in milliseconds since 1970; `null` while in the list. An
    /// archived repository is never read from git.
    #[ts(type = "number | null")]
    pub archived_at: Option<i64>,
}

impl From<RepositoryRecord> for Repository {
    fn from(record: RepositoryRecord) -> Self {
        let missing = !Path::new(&record.path).is_dir();
        Self {
            id: record.id,
            path: record.path,
            name: record.name,
            added_at: record.added_at,
            position: record.position,
            missing,
            archived_at: record.archived_at,
        }
    }
}

/// Why a folder could not be added.
#[derive(Debug, thiserror::Error)]
pub enum AddError {
    #[error("{0} does not exist.")]
    NotFound(String),
    #[error("{0} is not a folder.")]
    NotAFolder(String),
    #[error(
        "{0} is not inside a git repository. Choose the folder of a git checkout (the one that contains .git) or any folder inside it."
    )]
    NotARepository(String),
    #[error("could not read the repository at {path}: {source}")]
    Git {
        path: String,
        #[source]
        source: GitError,
    },
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// What adding a folder did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum AddOutcome {
    Added,
    /// It was in the list already (perhaps through another of its checkouts).
    AlreadyRegistered,
    /// It was archived; it is back in the list with its notes.
    Restored,
}

/// The result of adding a folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Added {
    pub repository: Repository,
    pub outcome: AddOutcome,
}

/// The main checkout of the repository that `path` belongs to: the first entry of
/// `git worktree list`, asked from `path`. Works for the main checkout itself, a
/// linked worktree, a directory inside either, and a bare repository.
///
/// # Errors
/// Fails when `path` does not exist, is not a folder, or is not inside a repository.
pub fn main_checkout(path: &Path) -> Result<PathBuf, AddError> {
    let shown = path.display().to_string();
    let metadata = std::fs::metadata(path).map_err(|_| AddError::NotFound(shown.clone()))?;
    if !metadata.is_dir() {
        return Err(AddError::NotAFolder(shown));
    }
    let locations = worktree::locations(path).map_err(|source| {
        if source
            .stderr()
            .is_some_and(|text| text.contains("not a git repository"))
        {
            AddError::NotARepository(shown.clone())
        } else {
            AddError::Git {
                path: shown.clone(),
                source,
            }
        }
    })?;
    let main = locations.first().ok_or_else(|| AddError::Git {
        path: shown.clone(),
        source: GitError::Unparsed("git listed no worktrees".into()),
    })?;
    let main = PathBuf::from(&main.path);
    // Canonical, so that one repository reached through two spellings of its path
    // (a symbolic link, /tmp and /private/tmp) is registered once.
    Ok(main.canonicalize().unwrap_or(main))
}

fn display_name(path: &Path) -> String {
    let name = path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    name.strip_suffix(".git")
        .filter(|stem| !stem.is_empty())
        .map_or(name.clone(), str::to_owned)
}

/// Registers the repository that `path` belongs to. Adding one that is in the list
/// already is not an error and does not duplicate it; adding one that is archived
/// restores it.
///
/// # Errors
/// Fails when `path` is not inside a git repository or the database cannot be written.
pub fn add(store: &mut Store, path: &Path) -> Result<Added, AddError> {
    let main = main_checkout(path)?;
    let text = main.to_string_lossy().into_owned();
    let (record, registration) = store.insert_repository(&text, &display_name(&main))?;
    let outcome = match registration {
        Registration::Added => AddOutcome::Added,
        Registration::AlreadyRegistered => AddOutcome::AlreadyRegistered,
        Registration::Restored => AddOutcome::Restored,
    };
    Ok(Added {
        repository: record.into(),
        outcome,
    })
}

/// The repositories in the list, in sidebar order, each marked when its directory is gone.
///
/// # Errors
/// Fails when the database cannot be read.
pub fn list(store: &Store) -> Result<Vec<Repository>, StoreError> {
    Ok(store
        .repositories()?
        .into_iter()
        .filter(|record| record.archived_at.is_none())
        .map(Repository::from)
        .collect())
}

/// The archived repositories, most recently archived first.
///
/// # Errors
/// Fails when the database cannot be read.
pub fn list_archived(store: &Store) -> Result<Vec<Repository>, StoreError> {
    let mut archived: Vec<Repository> = store
        .repositories()?
        .into_iter()
        .filter(|record| record.archived_at.is_some())
        .map(Repository::from)
        .collect();
    archived.sort_by_key(|repository| std::cmp::Reverse(repository.archived_at));
    Ok(archived)
}

/// One location and its uncommitted-change counts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LocationOverview {
    pub location: Location,
    /// `None` when there is no working tree (bare, or the directory is gone) or
    /// `git status` failed.
    pub counts: Option<StatusCounts>,
    /// Why `git status` failed for this location; the others are still shown.
    pub status_error: Option<String>,
}

/// What the branch list shows for one repository, read live from git.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositoryOverview {
    pub repository: Repository,
    pub base: Option<BaseBranch>,
    /// Main checkout first, then linked worktrees.
    pub locations: Vec<LocationOverview>,
    /// Most recently committed first.
    pub branches: Vec<Branch>,
    /// Wall-clock time spent reading git, in milliseconds.
    pub git_ms: f64,
}

/// How many `git status` processes run at once.
const STATUS_THREADS: usize = 8;

/// Reads the overview of a registered repository: one `git worktree list`, one small
/// `for-each-ref` for the base, one `for-each-ref` for all branches, and one
/// `git status` per location, the last two running at the same time.
///
/// A repository that is archived, or whose directory is gone, gives an overview with
/// nothing in it and starts no git process; a location whose status cannot be read
/// reports that on its own.
///
/// # Errors
/// Fails when git cannot list the repository's worktrees or branches.
pub fn overview(repository: Repository) -> Result<RepositoryOverview, GitError> {
    overview_with(repository, None)
}

/// [`overview`], with each branch's pull request from `pulls` (what was last read from
/// GitHub, see `github::PullRequestCache`) and "merged" decided with them too.
///
/// # Errors
/// Fails when git cannot list the repository's worktrees or branches.
pub fn overview_with(
    repository: Repository,
    pulls: Option<&[crate::github::PullRequest]>,
) -> Result<RepositoryOverview, GitError> {
    let started = Instant::now();
    if repository.missing || repository.archived_at.is_some() {
        return Ok(RepositoryOverview {
            repository,
            base: None,
            locations: Vec::new(),
            branches: Vec::new(),
            git_ms: 0.0,
        });
    }
    let path = PathBuf::from(&repository.path);
    let locations = worktree::locations(&path)?;
    let main_branch = locations.first().and_then(|main| main.branch.as_deref());
    let base = branch::base_branch(&path, main_branch)?;

    let (branches, statuses) = std::thread::scope(|scope| {
        let branches = scope.spawn(|| branch::branches(&path, base.as_ref(), &locations));
        let statuses = git::parallel_map(&locations, STATUS_THREADS, |location| {
            if !location.has_working_tree() {
                return (None, None);
            }
            match status::location_status(Path::new(&location.path)) {
                Ok(status) => (Some(status.counts()), None),
                Err(error) => (None, Some(error.to_string())),
            }
        });
        (
            branches.join().expect("listing branches does not panic"),
            statuses,
        )
    });
    let locations = locations
        .into_iter()
        .zip(statuses)
        .map(|(location, (counts, status_error))| LocationOverview {
            location,
            counts,
            status_error,
        })
        .collect();
    let mut branches = branches?;
    if let Some(pulls) = pulls {
        branch::apply_pull_requests(&mut branches, pulls);
    }
    Ok(RepositoryOverview {
        repository,
        base,
        locations,
        branches,
        git_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{git, path_text, repo_with_commit, scratch, write};

    #[test]
    fn a_worktree_or_a_subdirectory_resolves_to_the_main_checkout() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let linked = scratch.path.join("linked");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feat",
                &path_text(&linked),
            ],
        );
        std::fs::create_dir_all(repo.join("deep/er")).unwrap();
        let mut store = Store::open_in_memory().unwrap();

        let first = add(&mut store, &repo.join("deep/er")).unwrap();
        assert_eq!(first.outcome, AddOutcome::Added);
        assert_eq!(first.repository.path, path_text(&repo));
        assert_eq!(first.repository.name, "main");
        let second = add(&mut store, &linked).unwrap();
        assert_eq!(second.outcome, AddOutcome::AlreadyRegistered);
        assert_eq!(second.repository.id, first.repository.id);
        assert_eq!(list(&store).unwrap().len(), 1);
    }

    #[test]
    fn a_path_through_a_symbolic_link_is_the_same_repository() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let link = scratch.path.join("alias");
        std::os::unix::fs::symlink(&repo, &link).unwrap();
        let mut store = Store::open_in_memory().unwrap();
        add(&mut store, &repo).unwrap();
        assert_eq!(
            add(&mut store, &link).unwrap().outcome,
            AddOutcome::AlreadyRegistered
        );
    }

    #[test]
    fn folders_that_are_not_repositories_are_refused_with_a_reason() {
        let scratch = scratch();
        let mut store = Store::open_in_memory().unwrap();
        let plain = scratch.path.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let error = add(&mut store, &plain).unwrap_err();
        assert!(matches!(error, AddError::NotARepository(_)), "{error}");
        assert!(error.to_string().contains("not inside a git repository"));
        assert!(matches!(
            add(&mut store, &scratch.path.join("nowhere")).unwrap_err(),
            AddError::NotFound(_)
        ));
        write(&scratch.path, "file.txt", "x");
        assert!(matches!(
            add(&mut store, &scratch.path.join("file.txt")).unwrap_err(),
            AddError::NotAFolder(_)
        ));
        assert!(list(&store).unwrap().is_empty());
    }

    #[test]
    fn a_bare_repository_is_its_own_main_checkout() {
        let scratch = scratch();
        let bare = scratch.path.join("shared.git");
        git(
            &scratch.path,
            &["init", "--quiet", "--bare", &path_text(&bare)],
        );
        assert_eq!(main_checkout(&bare).unwrap(), bare);
        assert_eq!(display_name(&bare), "shared");
    }

    #[test]
    fn a_repository_whose_directory_is_gone_is_listed_as_missing_and_removable() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let mut store = Store::open_in_memory().unwrap();
        let added = add(&mut store, &repo).unwrap().repository;
        std::fs::remove_dir_all(&repo).unwrap();
        let listed = list(&store).unwrap();
        assert!(listed[0].missing);
        let overview = overview(listed[0].clone()).unwrap();
        assert!(overview.repository.missing && overview.branches.is_empty());
        // Archived, restored and deleted like any other.
        store.archive_repository(added.id).unwrap();
        assert!(list(&store).unwrap().is_empty());
        assert!(list_archived(&store).unwrap()[0].missing);
        store.restore_repository(added.id).unwrap();
        assert_eq!(list(&store).unwrap().len(), 1);
        store.archive_repository(added.id).unwrap();
        store.delete_repository(added.id).unwrap();
        assert!(list(&store).unwrap().is_empty() && list_archived(&store).unwrap().is_empty());
    }

    #[test]
    fn an_archived_repository_is_not_read_from_git() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let mut store = Store::open_in_memory().unwrap();
        let added = add(&mut store, &repo).unwrap().repository;
        store.archive_repository(added.id).unwrap();
        // With .git gone, any git call here would fail; an archived repository makes none.
        std::fs::remove_dir_all(repo.join(".git")).unwrap();
        let archived = list_archived(&store).unwrap().remove(0);
        assert!(!archived.missing);
        let overview = overview(archived).unwrap();
        assert!(overview.repository.archived_at.is_some());
        assert!(overview.locations.is_empty() && overview.branches.is_empty());
        assert!(overview.git_ms.abs() < f64::EPSILON);
        assert!(list(&store).unwrap().is_empty());
    }

    #[test]
    fn adding_an_archived_repository_restores_it() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let mut store = Store::open_in_memory().unwrap();
        let added = add(&mut store, &repo).unwrap().repository;
        store.set_branch_note(added.id, "main", "kept").unwrap();
        store.archive_repository(added.id).unwrap();
        let again = add(&mut store, &repo).unwrap();
        assert_eq!(again.outcome, AddOutcome::Restored);
        assert_eq!(again.repository.id, added.id);
        assert_eq!(list(&store).unwrap().len(), 1);
        assert_eq!(store.branch_notes(added.id).unwrap()[0].description, "kept");
    }

    #[test]
    fn overview_reports_every_location_even_when_one_cannot_be_read() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let linked = scratch.path.join("linked");
        let detached = scratch.path.join("detached");
        let gone = scratch.path.join("gone");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feat/x",
                &path_text(&linked),
            ],
        );
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "--detach",
                &path_text(&detached),
                "HEAD",
            ],
        );
        git(
            &repo,
            &["worktree", "add", "--quiet", "-b", "old", &path_text(&gone)],
        );
        std::fs::remove_dir_all(&gone).unwrap();
        git(&repo, &["branch", "nowhere"]);
        write(&linked, "new/\u{65b0}.txt", "n\n");
        write(&linked, "a.txt", "edited\n");
        write(&detached, "scratch.txt", "s\n");
        git(&detached, &["add", "scratch.txt"]);

        let mut store = Store::open_in_memory().unwrap();
        let repository = add(&mut store, &repo).unwrap().repository;
        let overview = overview(repository).unwrap();
        assert_eq!(
            overview.base.as_ref().map(|b| b.name.as_str()),
            Some("main")
        );
        assert_eq!(overview.locations.len(), 4);
        let at = |path: &Path| {
            overview
                .locations
                .iter()
                .find(|l| l.location.path == path_text(path))
                .unwrap()
        };
        assert_eq!(at(&repo).counts, Some(StatusCounts::default()));
        assert_eq!(
            at(&linked).counts,
            Some(StatusCounts {
                staged: 0,
                unstaged: 1,
                untracked: 1,
                conflicted: 0
            })
        );
        assert_eq!(at(&detached).counts.unwrap().staged, 1);
        assert!(at(&detached).location.detached);
        assert_eq!(at(&gone).counts, None, "no working tree to ask");
        let names: Vec<&str> = overview.branches.iter().map(|b| b.name.as_str()).collect();
        for name in ["main", "feat/x", "old", "nowhere"] {
            assert!(names.contains(&name), "{name} in {names:?}");
        }
        let nowhere = overview
            .branches
            .iter()
            .find(|b| b.name == "nowhere")
            .unwrap();
        assert_eq!(nowhere.location, None);
        assert!(overview.git_ms > 0.0);
    }
}
