//! Which sessions belong to a repository, and to which of its branches and locations. Worked
//! out on every query against the worktree and branch lists git gives just before, never
//! stored: a repository added later, a worktree removed, a branch renamed all show as they
//! are now. Only a binding made by hand is stored, and it wins.
//!
//! The rules (`docs/requirements.md`):
//! - A place (directory) belongs to the location whose path is its longest prefix. Claude
//!   Code puts worktrees inside the main checkout's directory, so the longest wins. A place
//!   inside another registered repository nested in this one belongs to that one.
//! - A place inside the main checkout's directory that no longer exists is not the main
//!   checkout: it was a worktree, since removed, or a folder since deleted. The session
//!   still belongs to the repository and, by the branch it recorded, to that branch.
//! - Its branch is the one the session recorded there. GitButler's workspace branch, a
//!   detached `HEAD` or no branch at all give it none: such a session is placed by directory
//!   only, except that in a linked worktree a detached `HEAD` or no branch takes the
//!   worktree's branch (GitButler's never does).
//! - A session bound by hand appears under its bound branch (and the locations of that
//!   repository it ran in) and nowhere else.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::Instant;

use crate::git::{self, GitError};
use crate::store::{Store, StoreError};
use crate::worktree;

use super::db::{self, Kind, Origin, PlaceRow, SessionRow, Span};
use super::parse::{GITBUTLER_WORKSPACE, usable_branch};
use super::paths::{
    Normalizer, Resumer, SessionLink, is_uuid, is_within, normalize, resume_command,
};
use super::roots::default_config_dir;
use super::{
    OpenWith, RepositorySessions, SessionBinding, SessionEntry, SessionGroup, SessionInfo,
    SessionSource,
};

/// A checkout, as the matcher needs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapeLocation {
    /// As git lists it: the key of its group, the same as `Location.path`.
    pub path: String,
    /// Comparable with the directories sessions recorded.
    pub normalized: String,
    pub is_main: bool,
    pub branch: Option<String>,
}

/// What the matcher needs to know about a repository, read from git just before.
#[derive(Debug, Clone, PartialEq)]
pub struct RepositoryShape {
    pub repository_id: i64,
    /// Main checkout first, then linked worktrees.
    pub locations: Vec<ShapeLocation>,
    /// Local branch names.
    pub branches: HashSet<String>,
    /// The main checkouts of the other registered repositories, normalized.
    pub others: Vec<String>,
    pub git_ms: f64,
}

/// Reads a repository's checkouts and branch names from git (two quick calls, read only).
///
/// # Errors
/// Fails when git cannot list the worktrees or branches.
pub fn read_shape(
    repository_id: i64,
    path: &Path,
    others: &[String],
) -> Result<RepositoryShape, GitError> {
    let started = Instant::now();
    let locations = worktree::locations(path)?;
    let raw = git::output(
        path,
        &["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"],
    )?;
    // A branch checked out but without a commit yet (a new repository) has no ref, but it
    // is not gone.
    let branches = String::from_utf8_lossy(&raw)
        .lines()
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .chain(
            locations
                .iter()
                .filter_map(|location| location.branch.clone()),
        )
        .collect();
    Ok(RepositoryShape {
        repository_id,
        locations: locations
            .into_iter()
            .map(|location| ShapeLocation {
                normalized: normalize(&location.path),
                path: location.path,
                is_main: location.is_main,
                branch: location.branch,
            })
            .collect(),
        branches,
        others: others.iter().map(|other| normalize(other)).collect(),
        git_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

impl RepositorySessions {
    /// Nothing: for a repository that is archived or whose folder is gone, which is not
    /// read from git.
    #[must_use]
    pub fn empty(repository_id: i64) -> Self {
        Self {
            repository_id,
            sessions: Vec::new(),
            branches: Vec::new(),
            gone_branches: Vec::new(),
            locations: Vec::new(),
            without_branch: group(String::new()),
            total: 0,
            git_ms: 0.0,
            query_ms: 0.0,
        }
    }
}

fn group(key: String) -> SessionGroup {
    SessionGroup {
        key,
        count: 0,
        last_active_at: None,
        entries: Vec::new(),
    }
}

/// Where one session landed in this repository.
#[derive(Default)]
struct Landing {
    branches: BTreeMap<String, Span>,
    locations: BTreeMap<usize, Span>,
    overall: Span,
    in_repository: bool,
}

/// The sessions of the repository `shape` describes, by branch and location. With
/// `detailed` false only the counts are filled (for a branch list); with it, every session
/// and every group's entries.
///
/// # Errors
/// Fails when the index cannot be read.
pub fn for_repository(
    store: &Store,
    shape: &RepositoryShape,
    home: &Path,
    detailed: bool,
) -> Result<RepositorySessions, StoreError> {
    let started = Instant::now();
    let connection = store.connection();
    let bindings = db::bindings(connection)?;

    // Places at or under a location; a location inside another is covered by the outer one.
    let mut roots: Vec<&str> = shape
        .locations
        .iter()
        .map(|location| location.normalized.as_str())
        .collect();
    roots.sort_unstable();
    roots.dedup();
    let outer: Vec<&str> = roots
        .iter()
        .filter(|root| {
            !roots
                .iter()
                .any(|other| other != *root && is_within(root, other))
        })
        .copied()
        .collect();
    let mut by_session: BTreeMap<i64, Vec<PlaceRow>> = BTreeMap::new();
    for root in outer {
        for place in db::places_within(connection, root)? {
            by_session.entry(place.session).or_default().push(place);
        }
    }
    // Sessions bound here count wherever they ran.
    for (session, binding) in &bindings {
        if binding.repository_id == shape.repository_id {
            by_session.insert(*session, db::places_of(connection, *session)?);
        }
    }

    let mut exists: HashMap<String, bool> = HashMap::new();
    let mut landings: Vec<(i64, Landing)> = Vec::new();
    for (session, places) in by_session {
        let binding = bindings.get(&session);
        if binding.is_some_and(|binding| binding.repository_id != shape.repository_id) {
            continue;
        }
        let landing = land(shape, &places, binding, &mut exists);
        if landing.in_repository {
            landings.push((session, landing));
        }
    }
    // Most recently active first.
    landings.sort_by_key(|(session, landing)| (std::cmp::Reverse(landing.overall.last), *session));

    let mut sessions = Vec::new();
    if detailed {
        let keys: Vec<i64> = landings.iter().map(|(session, _)| *session).collect();
        let mut rows = db::session_rows(connection, &keys)?;
        let mut context = InfoContext {
            home,
            normalizer: Normalizer::default(),
            directories: HashMap::new(),
        };
        for session in keys {
            // Every landed session has a row: places reference it.
            let Some(row) = rows.remove(&session) else {
                continue;
            };
            let fallback = match (&row.resume_cwd, &row.desktop_cwd) {
                (None, None) => db::first_cwd(connection, session)?,
                _ => None,
            };
            sessions.push(info(
                session,
                row,
                fallback,
                bindings.get(&session).cloned(),
                &mut context,
            ));
        }
    }

    let mut branches: BTreeMap<&str, Vec<(u32, Span)>> = BTreeMap::new();
    let mut locations: BTreeMap<usize, Vec<(u32, Span)>> = BTreeMap::new();
    let mut without_branch: Vec<(u32, Span)> = Vec::new();
    for (index, (_, landing)) in (0_u32..).zip(&landings) {
        for (branch, span) in &landing.branches {
            branches.entry(branch).or_default().push((index, *span));
        }
        for (location, span) in &landing.locations {
            locations.entry(*location).or_default().push((index, *span));
        }
        if landing.branches.is_empty() {
            without_branch.push((index, landing.overall));
        }
    }
    let build = |key: String, members: Vec<(u32, Span)>| {
        let mut members = members;
        members.sort_by_key(|(index, span)| (std::cmp::Reverse(span.last), *index));
        SessionGroup {
            key,
            count: u32::try_from(members.len()).unwrap_or(u32::MAX),
            last_active_at: members.iter().filter_map(|(_, span)| span.last).max(),
            entries: if detailed {
                members
                    .into_iter()
                    .map(|(session, span)| SessionEntry {
                        session,
                        first_at: span.first,
                        last_at: span.last,
                    })
                    .collect()
            } else {
                Vec::new()
            },
        }
    };
    let mut existing = Vec::new();
    let mut gone = Vec::new();
    for (branch, members) in branches {
        let built = build(branch.to_owned(), members);
        if shape.branches.contains(branch) {
            existing.push(built);
        } else {
            gone.push(built);
        }
    }
    let by_recency = |groups: &mut Vec<SessionGroup>| {
        groups.sort_by(|a, b| {
            b.last_active_at
                .cmp(&a.last_active_at)
                .then_with(|| a.key.cmp(&b.key))
        });
    };
    by_recency(&mut existing);
    by_recency(&mut gone);
    let locations = locations
        .into_iter()
        .map(|(index, members)| build(shape.locations[index].path.clone(), members))
        .collect();
    Ok(RepositorySessions {
        repository_id: shape.repository_id,
        sessions,
        branches: existing,
        gone_branches: gone,
        locations,
        without_branch: build(String::new(), without_branch),
        total: u32::try_from(landings.len()).unwrap_or(u32::MAX),
        git_ms: shape.git_ms,
        query_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Where one session's places put it in this repository.
fn land(
    shape: &RepositoryShape,
    places: &[PlaceRow],
    binding: Option<&SessionBinding>,
    exists: &mut HashMap<String, bool>,
) -> Landing {
    let mut landing = Landing::default();
    // Where Desktop says a session started is only used when its transcript is not known.
    let has_record = places.iter().any(|place| place.has_record);
    for place in places {
        if place.origin == Origin::Index && has_record {
            continue;
        }
        let Some((index, location)) = shape
            .locations
            .iter()
            .enumerate()
            .filter(|(_, location)| is_within(&place.cwd, &location.normalized))
            .max_by_key(|(_, location)| location.normalized.len())
        else {
            continue;
        };
        let nested = shape
            .others
            .iter()
            .any(|other| other.len() > location.normalized.len() && is_within(&place.cwd, other));
        if nested {
            continue;
        }
        landing.in_repository = true;
        landing.overall.merge(place.span);
        let still_there = !location.is_main
            || place.cwd == location.normalized
            || *exists
                .entry(place.cwd.clone())
                .or_insert_with(|| Path::new(&place.cwd).is_dir());
        if still_there {
            landing
                .locations
                .entry(index)
                .or_default()
                .merge(place.span);
        }
        if binding.is_some() {
            continue;
        }
        // No branch recorded (or a detached HEAD) in a linked worktree: the worktree's
        // branch. GitButler's workspace branch puts it under none at all, wherever it is.
        let branch = usable_branch(&place.branch).map(str::to_owned).or_else(|| {
            (still_there && !location.is_main && place.branch.trim() != GITBUTLER_WORKSPACE)
                .then(|| location.branch.clone())
                .flatten()
        });
        if let Some(branch) = branch {
            landing
                .branches
                .entry(branch)
                .or_default()
                .merge(place.span);
        }
    }
    if let Some(binding) = binding {
        // Bound here: in the repository whatever its directories say, under its branch only.
        landing.in_repository = true;
        let mut span = Span::default();
        for place in places {
            if place.origin == Origin::Record || !has_record {
                span.merge(place.span);
            }
        }
        landing.overall.merge(span);
        landing.branches.insert(binding.branch.clone(), span);
    }
    landing
}

/// Where a session is resumed, and so what "open folder" opens: the directory its record
/// resumes in, else where Desktop says it ran, else the first directory it was seen in.
fn directory_of(
    resume_cwd: Option<String>,
    desktop_cwd: Option<String>,
    first_cwd: Option<String>,
) -> String {
    resume_cwd.or(desktop_cwd).or(first_cwd).unwrap_or_default()
}

/// Why a session's folder cannot be opened.
#[derive(Debug, thiserror::Error)]
pub enum FolderError {
    #[error("no indexed session has key {0}")]
    UnknownSession(i64),
    #[error("the session recorded no folder")]
    NoFolder,
    #[error("{0} is not there any more")]
    Gone(String),
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<rusqlite::Error> for FolderError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(StoreError::Sqlite(error))
    }
}

/// The folder "open folder" opens for the session with `key`: the directory a list of
/// sessions shows for it (`SessionInfo.directory`). The page names the session, never a
/// path, so it cannot have an arbitrary folder opened. Refused when the folder is not a
/// directory now (its resume command still names it; opening it would show nothing).
///
/// # Errors
/// Fails when the key is unknown, the session has no folder or it is gone, or the index
/// cannot be read.
pub fn session_folder(store: &Store, key: i64) -> Result<String, FolderError> {
    let connection = store.connection();
    let mut rows = db::session_rows(connection, &[key])?;
    let row = rows.remove(&key).ok_or(FolderError::UnknownSession(key))?;
    let first = match (&row.resume_cwd, &row.desktop_cwd) {
        (None, None) => db::first_cwd(connection, key)?,
        _ => None,
    };
    let directory = directory_of(row.resume_cwd, row.desktop_cwd, first);
    if directory.is_empty() {
        return Err(FolderError::NoFolder);
    }
    if !Path::new(&directory).is_dir() {
        return Err(FolderError::Gone(directory));
    }
    Ok(directory)
}

/// Why "Open session" is refused for a session.
#[derive(Debug, thiserror::Error)]
pub enum OpeningError {
    #[error("no indexed session has key {0}")]
    UnknownSession(i64),
    #[error("the session is kept in another configuration folder than the default one")]
    OtherConfigFolder,
    #[error("the session id is not a UUID")]
    NotAUuid,
    #[error("the agent has deleted its record of the session")]
    RecordGone,
    /// No folder is known for it: nowhere to resume it.
    #[error("no folder is known for the session")]
    NoFolder,
    /// Its folder is gone. Without the folder: the page puts the words in the status pill.
    #[error("the session's folder is gone")]
    FolderGone,
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<rusqlite::Error> for OpeningError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(StoreError::Sqlite(error))
    }
}

/// What "Open session" does for a session, decided by where it was started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Opening {
    /// Hand its link to the app that registered the link's scheme: Claude Desktop for a session
    /// started there, the Codex app for a Codex session.
    App(SessionLink),
    /// Have the terminal chosen in Settings run its resume command (`terminal::plan`): a
    /// Claude Code session started in a terminal. The command is the one the row shows,
    /// `CLAUDE_CONFIG_DIR` included for another configuration folder.
    Terminal { command: String },
}

impl Opening {
    /// Where it opens, as `SessionInfo.opens_with` says.
    #[must_use]
    pub fn opens_with(&self) -> OpenWith {
        match self {
            Self::App(link) => link.app(),
            Self::Terminal { .. } => OpenWith::Terminal,
        }
    }
}

/// What "Open session" does for the session with `key`; the page names the session, never a
/// link, an id or a command. A session started in Claude Code Desktop opens there, a Codex
/// session in the Codex app, each through its link (see [`SessionLink`]); a Claude Code
/// session started in a terminal resumes in a terminal, through its resume command.
///
/// Refused when the id is not a UUID, and when the agent has deleted the session's record
/// (`SessionInfo.record_missing`). A link is refused for a session kept in another
/// configuration folder than the agent's default (`~/.claude`, `~/.codex`; its resume command
/// names `CLAUDE_CONFIG_DIR` or `CODEX_HOME`): it goes to whichever app registered the scheme,
/// which would not know it. A terminal is not refused for that (the command names the folder),
/// but is when no folder is known for the session or its folder is gone. A Desktop session
/// whose transcript was never found is taken to be in `~/.claude`, as for its resume command.
/// `home` is where the default folders are looked for, as for [`for_repository`].
///
/// # Errors
/// Fails as above, when the key is unknown, or when the index cannot be read.
pub fn opening(store: &Store, key: i64, home: &Path) -> Result<Opening, OpeningError> {
    let connection = store.connection();
    let mut rows = db::session_rows(connection, &[key])?;
    let row = rows.remove(&key).ok_or(OpeningError::UnknownSession(key))?;
    let target = resume_target(&row, home, &mut Normalizer::default());
    let opens_with = opens_with(&row, &target)?;
    if !row.record_present {
        return Err(OpeningError::RecordGone);
    }
    let link = match opens_with {
        OpenWith::ClaudeDesktop => SessionLink::claude_desktop(&row.session_id),
        OpenWith::CodexApp => SessionLink::codex_app(&row.session_id),
        OpenWith::Terminal => {
            let first = match (&row.resume_cwd, &row.desktop_cwd) {
                (None, None) => db::first_cwd(connection, key)?,
                _ => None,
            };
            let directory = directory_of(row.resume_cwd, row.desktop_cwd, first);
            if directory.is_empty() {
                return Err(OpeningError::NoFolder);
            }
            if !Path::new(&directory).is_dir() {
                return Err(OpeningError::FolderGone);
            }
            let command = resume_command(
                target.resumer,
                &row.session_id,
                &directory,
                target.config_root.as_deref(),
            );
            return Ok(Opening::Terminal { command });
        }
    };
    link.map(Opening::App).ok_or(OpeningError::NotAUuid)
}

/// How a stored session is resumed: which agent it is and which program resumes it, and the
/// configuration folder it was found in when that is not the program's default.
struct ResumeTarget {
    source: SessionSource,
    resumer: Resumer,
    config_root: Option<String>,
}

fn resume_target(row: &SessionRow, home: &Path, normalizer: &mut Normalizer) -> ResumeTarget {
    let (source, resumer, default_root) = match row.kind {
        Kind::Codex => (
            SessionSource::Codex,
            Resumer::Codex,
            default_config_dir(home, SessionSource::Codex),
        ),
        Kind::Claude => {
            let desktop =
                row.desktop_uuid.is_some() || row.entrypoint.as_deref() == Some("claude-desktop");
            (
                if desktop {
                    SessionSource::ClaudeDesktop
                } else {
                    SessionSource::ClaudeCode
                },
                Resumer::Claude,
                default_config_dir(home, SessionSource::ClaudeCode),
            )
        }
    };
    let default_root = default_root.map(|dir| normalizer.get(&dir.to_string_lossy()));
    let config_root = row
        .config_root
        .clone()
        .filter(|root| Some(normalizer.get(root)) != default_root);
    ResumeTarget {
        source,
        resumer,
        config_root,
    }
}

/// Where "Open session" opens the session, from its row alone: whether its record is still
/// there, its folder, and the terminal chosen are for [`opening`] to check, so that the page
/// can grey the item out instead of leaving it out.
fn opens_with(row: &SessionRow, target: &ResumeTarget) -> Result<OpenWith, OpeningError> {
    if !is_uuid(&row.session_id) {
        return Err(OpeningError::NotAUuid);
    }
    match target.source {
        SessionSource::ClaudeCode => Ok(OpenWith::Terminal),
        _ if target.config_root.is_some() => Err(OpeningError::OtherConfigFolder),
        SessionSource::ClaudeDesktop => Ok(OpenWith::ClaudeDesktop),
        SessionSource::Codex => Ok(OpenWith::CodexApp),
    }
}

/// What describing many sessions shares: answers about directories, asked once each.
struct InfoContext<'a> {
    home: &'a Path,
    normalizer: Normalizer,
    directories: HashMap<String, bool>,
}

/// A session as the page shows it.
fn info(
    key: i64,
    row: SessionRow,
    fallback_cwd: Option<String>,
    binding: Option<SessionBinding>,
    context: &mut InfoContext<'_>,
) -> SessionInfo {
    let target = resume_target(&row, context.home, &mut context.normalizer);
    let opens_with = opens_with(&row, &target).ok();
    let ResumeTarget {
        source,
        resumer,
        config_root,
    } = target;
    let directory = directory_of(row.resume_cwd, row.desktop_cwd, fallback_cwd);
    SessionInfo {
        key,
        source,
        opens_with,
        resume_command: resume_command(
            resumer,
            &row.session_id,
            &directory,
            config_root.as_deref(),
        ),
        directory_exists: !directory.is_empty()
            && *context
                .directories
                .entry(directory.clone())
                .or_insert_with(|| Path::new(&directory).is_dir()),
        directory,
        session_id: row.session_id,
        title: row
            .desktop_title
            .or(row.custom_title)
            .or(row.ai_title)
            .or(row.summary)
            .or(row.thread_name),
        started_at: row.started_at,
        last_active_at: row.last_active_at,
        record_missing: !row.record_present,
        deleted_in_app: row.desktop_deleted_at.is_some(),
        archived: row.archived || row.desktop_archived,
        binding,
    }
}
