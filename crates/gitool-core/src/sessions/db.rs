//! The session index's tables (schema in `store.rs`, version 4): what a scan writes, what a
//! query reads, and bindings made by hand.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};

use crate::store::{Store, StoreError, now_ms};

use super::SessionBinding;

/// Which program's ids a session's id is: the two never share one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Claude,
    Codex,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

/// Where a place was read from: the session's own record (a transcript, a rollout), or the
/// Desktop index, which only says where it was started and is used when there is no record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Origin {
    Record,
    Index,
}

impl Origin {
    fn as_str(self) -> &'static str {
        match self {
            Self::Record => "record",
            Self::Index => "index",
        }
    }
}

/// What a file found under a root is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileKind {
    ClaudeTranscript,
    DesktopRecord,
    DesktopDeletion,
    CodexRollout,
    CodexIndex,
}

impl FileKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeTranscript => "claudeTranscript",
            Self::DesktopRecord => "desktopRecord",
            Self::DesktopDeletion => "desktopDeletion",
            Self::CodexRollout => "codexRollout",
            Self::CodexIndex => "codexIndex",
        }
    }
}

/// What reading a file came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileState {
    Indexed,
    Unrecognized,
    Unreadable,
}

impl FileState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Indexed => "indexed",
            Self::Unrecognized => "unrecognized",
            Self::Unreadable => "unreadable",
        }
    }
}

/// A file as the last scan left it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FileRow {
    pub size: u64,
    pub mtime_ms: i64,
    /// Bytes read so far: up to the end of the last complete line.
    pub offset: u64,
    /// Hash of the first bytes read (at most 64), to tell a grown file from a replaced one.
    pub head: i64,
    pub session: Option<i64>,
    pub state: String,
    pub missing_since: Option<i64>,
}

/// Earliest and latest time something was seen, in milliseconds since 1970.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Span {
    pub first: Option<i64>,
    pub last: Option<i64>,
}

impl Span {
    pub fn at(time: Option<i64>) -> Self {
        Self {
            first: time,
            last: time,
        }
    }

    pub fn extend(&mut self, time: Option<i64>) {
        if let Some(time) = time {
            self.first = Some(self.first.map_or(time, |first| first.min(time)));
            self.last = Some(self.last.map_or(time, |last| last.max(time)));
        }
    }

    pub fn merge(&mut self, other: Self) {
        self.extend(other.first);
        self.extend(other.last);
    }

    /// With `fallback` where nothing was seen.
    pub fn or(self, fallback: i64) -> Self {
        Self {
            first: self.first.or(Some(fallback)),
            last: self.last.or(Some(fallback)),
        }
    }
}

/// What a Desktop index file says, beyond places and times.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DesktopPart {
    pub uuid: String,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub archived: bool,
}

/// What a Codex rollout says, beyond places and times.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodexPart {
    pub child: bool,
    pub thread_source: Option<String>,
    pub parent_id: Option<String>,
    pub archived: bool,
}

/// What one read of one file adds to a session. Merged into what is stored, never
/// replacing it wholesale: times widen, titles are replaced only by newer ones.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionDelta {
    pub kind: Kind,
    pub session_id: String,
    pub config_root: Option<String>,
    pub entrypoint: Option<String>,
    /// Where to resume it. Replaces the stored directory when `resume_preferred` (it is
    /// known to be right), otherwise only fills it in.
    pub resume_cwd: Option<String>,
    pub resume_preferred: bool,
    pub span: Span,
    pub custom_title: Option<String>,
    pub ai_title: Option<String>,
    pub summary: Option<String>,
    pub codex: Option<CodexPart>,
    pub desktop: Option<DesktopPart>,
    pub origin: Origin,
    /// Normalized directory, branch as recorded (empty when none), and when.
    pub places: Vec<(String, String, Span)>,
}

impl SessionDelta {
    pub fn new(kind: Kind, session_id: String, origin: Origin) -> Self {
        Self {
            kind,
            session_id,
            config_root: None,
            entrypoint: None,
            resume_cwd: None,
            resume_preferred: false,
            span: Span::default(),
            custom_title: None,
            ai_title: None,
            summary: None,
            codex: None,
            desktop: None,
            origin,
            places: Vec::new(),
        }
    }
}

/// What to do with the index after reading a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Outcome {
    Nothing,
    Session(Box<SessionDelta>),
    /// A Codex rollout grew: the thread was active until `at`.
    Touch {
        session: i64,
        at: i64,
    },
    /// A Desktop session was deleted in the app.
    Deleted {
        uuid: String,
        at: i64,
    },
    /// Codex thread names: id, name, when it was named.
    ThreadNames(Vec<(String, String, Option<i64>)>),
}

/// A file read in a scan, and what it added.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FileUpdate {
    pub path: String,
    pub root: String,
    pub kind: FileKind,
    pub size: u64,
    pub mtime_ms: i64,
    pub offset: u64,
    pub head: i64,
    pub state: FileState,
    pub outcome: Outcome,
}

/// What applying one update did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Applied {
    pub session: Option<i64>,
    pub new_session: bool,
    pub unknown_deletion: bool,
}

fn to_i64(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn to_u64(value: i64) -> u64 {
    u64::try_from(value).unwrap_or(0)
}

/// The files indexed under `root`, by path.
pub(crate) fn file_rows(
    connection: &Connection,
    root: &str,
) -> rusqlite::Result<HashMap<String, FileRow>> {
    let mut statement = connection.prepare_cached(
        "SELECT path, size, mtime_ms, offset, head, session, state, missing_since
         FROM session_files WHERE root = ?1",
    )?;
    let rows = statement.query_map([root], |row| {
        Ok((
            row.get::<_, String>(0)?,
            FileRow {
                size: to_u64(row.get(1)?),
                mtime_ms: row.get(2)?,
                offset: to_u64(row.get(3)?),
                head: row.get(4)?,
                session: row.get(5)?,
                state: row.get(6)?,
                missing_since: row.get(7)?,
            },
        ))
    })?;
    rows.collect()
}

/// Writes a batch of updates in one short transaction. Files are read and parsed before
/// this, outside it, so the database's write lock is never held while the disk is read.
pub(crate) fn apply(
    connection: &mut Connection,
    updates: &[FileUpdate],
    gone: &[String],
    returned: &[String],
) -> rusqlite::Result<Vec<Applied>> {
    let now = now_ms();
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut applied = Vec::with_capacity(updates.len());
    for update in updates {
        let mut result = Applied::default();
        match &update.outcome {
            Outcome::Nothing => {}
            Outcome::Session(delta) => {
                let (id, new) = upsert_session(&transaction, delta, now)?;
                result.session = Some(id);
                // Counted as `sessions_total` counts: a thread another thread started is
                // indexed but is not a session anyone sees.
                result.new_session = new && !delta.codex.as_ref().is_some_and(|codex| codex.child);
            }
            Outcome::Touch { session, at } => {
                touch(&transaction, *session, *at)?;
                result.session = Some(*session);
            }
            Outcome::Deleted { uuid, at } => {
                let changed = transaction
                    .prepare_cached(
                        "UPDATE sessions SET desktop_deleted_at = COALESCE(desktop_deleted_at, ?2)
                         WHERE desktop_uuid = ?1",
                    )?
                    .execute(params![uuid, at])?;
                result.unknown_deletion = changed == 0;
            }
            Outcome::ThreadNames(names) => {
                let mut statement = transaction.prepare_cached(
                    "INSERT INTO codex_thread_names (id, name, updated_at) VALUES (?1, ?2, ?3)
                     ON CONFLICT (id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
                )?;
                for (id, name, updated_at) in names {
                    statement.execute(params![id, name, updated_at])?;
                }
            }
        }
        transaction
            .prepare_cached(
                "INSERT INTO session_files
                    (path, root, kind, size, mtime_ms, offset, head, session, state, missing_since)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)
                 ON CONFLICT (path) DO UPDATE SET
                    root = excluded.root,
                    kind = excluded.kind,
                    size = excluded.size,
                    mtime_ms = excluded.mtime_ms,
                    offset = excluded.offset,
                    head = excluded.head,
                    session = COALESCE(excluded.session, session_files.session),
                    state = excluded.state,
                    missing_since = NULL",
            )?
            .execute(params![
                update.path,
                update.root,
                update.kind.as_str(),
                to_i64(update.size),
                update.mtime_ms,
                to_i64(update.offset),
                update.head,
                result.session,
                update.state.as_str(),
            ])?;
        applied.push(result);
    }
    {
        let mut statement = transaction.prepare_cached(
            "UPDATE session_files SET missing_since = ?2 WHERE path = ?1 AND missing_since IS NULL",
        )?;
        for path in gone {
            statement.execute(params![path, now])?;
        }
        let mut statement = transaction
            .prepare_cached("UPDATE session_files SET missing_since = NULL WHERE path = ?1")?;
        for path in returned {
            statement.execute([path])?;
        }
    }
    transaction.commit()?;
    Ok(applied)
}

/// Adds what `delta` says to its session, creating it when new. Returns its key and
/// whether it is new.
fn upsert_session(
    transaction: &Transaction<'_>,
    delta: &SessionDelta,
    now: i64,
) -> rusqlite::Result<(i64, bool)> {
    let existing: Option<i64> = transaction
        .prepare_cached("SELECT id FROM sessions WHERE kind = ?1 AND session_id = ?2")?
        .query_row(params![delta.kind.as_str(), delta.session_id], |row| {
            row.get(0)
        })
        .optional()?;
    let (id, new) = match existing {
        Some(id) => (id, false),
        None => {
            transaction
                .prepare_cached(
                    "INSERT INTO sessions (kind, session_id, first_seen_at) VALUES (?1, ?2, ?3)",
                )?
                .execute(params![delta.kind.as_str(), delta.session_id, now])?;
            (transaction.last_insert_rowid(), true)
        }
    };
    transaction
        .prepare_cached(
            "UPDATE sessions SET
                config_root = COALESCE(?2, config_root),
                entrypoint = COALESCE(entrypoint, ?3),
                started_at = CASE WHEN ?4 IS NOT NULL AND (started_at IS NULL OR ?4 < started_at)
                    THEN ?4 ELSE started_at END,
                last_active_at = CASE WHEN ?5 IS NOT NULL AND (last_active_at IS NULL OR ?5 > last_active_at)
                    THEN ?5 ELSE last_active_at END,
                custom_title = COALESCE(?6, custom_title),
                ai_title = COALESCE(?7, ai_title),
                summary = COALESCE(?8, summary),
                resume_cwd = CASE WHEN ?9 IS NOT NULL AND (?10 OR resume_cwd IS NULL)
                    THEN ?9 ELSE resume_cwd END
             WHERE id = ?1",
        )?
        .execute(params![
            id,
            delta.config_root,
            delta.entrypoint,
            delta.span.first,
            delta.span.last,
            delta.custom_title,
            delta.ai_title,
            delta.summary,
            delta.resume_cwd,
            delta.resume_preferred,
        ])?;
    if let Some(codex) = &delta.codex {
        transaction
            .prepare_cached(
                "UPDATE sessions SET child = ?2, thread_source = ?3, parent_id = ?4, archived = ?5
                 WHERE id = ?1",
            )?
            .execute(params![
                id,
                codex.child,
                codex.thread_source,
                codex.parent_id,
                codex.archived
            ])?;
    }
    if let Some(desktop) = &delta.desktop {
        transaction
            .prepare_cached(
                "UPDATE sessions SET desktop_uuid = ?2, desktop_title = ?3, desktop_cwd = ?4,
                    desktop_archived = ?5
                 WHERE id = ?1",
            )?
            .execute(params![
                id,
                desktop.uuid,
                desktop.title,
                desktop.cwd,
                desktop.archived
            ])?;
    }
    let mut statement = transaction.prepare_cached(
        "INSERT INTO session_places (cwd, branch, session, origin, first_at, last_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (cwd, branch, session, origin) DO UPDATE SET
            first_at = CASE WHEN excluded.first_at IS NOT NULL
                AND (first_at IS NULL OR excluded.first_at < first_at)
                THEN excluded.first_at ELSE first_at END,
            last_at = CASE WHEN excluded.last_at IS NOT NULL
                AND (last_at IS NULL OR excluded.last_at > last_at)
                THEN excluded.last_at ELSE last_at END",
    )?;
    for (cwd, branch, span) in &delta.places {
        statement.execute(params![
            cwd,
            branch,
            id,
            delta.origin.as_str(),
            span.first,
            span.last
        ])?;
    }
    Ok((id, new))
}

/// A Codex thread was active until `at`: its rollout grew, and only its head is ever read.
fn touch(transaction: &Transaction<'_>, session: i64, at: i64) -> rusqlite::Result<()> {
    transaction
        .prepare_cached(
            "UPDATE sessions SET last_active_at = CASE WHEN last_active_at IS NULL OR ?2 > last_active_at
                THEN ?2 ELSE last_active_at END
             WHERE id = ?1",
        )?
        .execute(params![session, at])?;
    transaction
        .prepare_cached(
            "UPDATE session_places SET last_at = CASE WHEN last_at IS NULL OR ?2 > last_at
                THEN ?2 ELSE last_at END
             WHERE session = ?1 AND origin = 'record'",
        )?
        .execute(params![session, at])?;
    Ok(())
}

/// Sessions in the index, child threads not counted.
pub(crate) fn session_count(connection: &Connection) -> rusqlite::Result<u32> {
    connection.query_row("SELECT COUNT(*) FROM sessions WHERE child = 0", [], |row| {
        row.get(0)
    })
}

/// One place a session was in, as a query reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlaceRow {
    pub session: i64,
    pub cwd: String,
    pub branch: String,
    pub origin: Origin,
    pub span: Span,
    /// The session has places read from its own record, somewhere. Places from the Desktop
    /// index are only used when it has none.
    pub has_record: bool,
}

const PLACE_COLUMNS: &str = "p.session, p.cwd, p.branch, p.origin, p.first_at, p.last_at,
    EXISTS (SELECT 1 FROM session_places r WHERE r.session = p.session AND r.origin = 'record')";

fn place_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PlaceRow> {
    let origin: String = row.get(3)?;
    Ok(PlaceRow {
        session: row.get(0)?,
        cwd: row.get(1)?,
        branch: row.get(2)?,
        origin: if origin == "index" {
            Origin::Index
        } else {
            Origin::Record
        },
        span: Span {
            first: row.get(4)?,
            last: row.get(5)?,
        },
        has_record: row.get(6)?,
    })
}

/// Places at `root` or inside it, of sessions that are not child threads. A range on the
/// indexed column rather than `LIKE`, which would read `_` and `%` in paths as patterns and
/// could not use the index.
pub(crate) fn places_within(
    connection: &Connection,
    root: &str,
) -> rusqlite::Result<Vec<PlaceRow>> {
    let (low, high) = if root == "/" {
        ("/".to_owned(), "0".to_owned())
    } else {
        // `0` is the character after `/`.
        (format!("{root}/"), format!("{root}0"))
    };
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {PLACE_COLUMNS} FROM session_places p JOIN sessions s ON s.id = p.session
         WHERE (p.cwd = ?1 OR (p.cwd >= ?2 AND p.cwd < ?3)) AND s.child = 0"
    ))?;
    let rows = statement.query_map(params![root, low, high], place_from_row)?;
    rows.collect()
}

/// Every place of one session.
pub(crate) fn places_of(connection: &Connection, session: i64) -> rusqlite::Result<Vec<PlaceRow>> {
    let mut statement = connection.prepare_cached(&format!(
        "SELECT {PLACE_COLUMNS} FROM session_places p WHERE p.session = ?1"
    ))?;
    let rows = statement.query_map([session], place_from_row)?;
    rows.collect()
}

/// Every binding made by hand, by session.
pub(crate) fn bindings(connection: &Connection) -> rusqlite::Result<HashMap<i64, SessionBinding>> {
    let mut statement =
        connection.prepare_cached("SELECT session, repository_id, branch FROM session_bindings")?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            SessionBinding {
                repository_id: row.get(1)?,
                branch: row.get(2)?,
            },
        ))
    })?;
    rows.collect()
}

/// A session as stored, for showing it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionRow {
    pub kind: Kind,
    pub session_id: String,
    pub config_root: Option<String>,
    pub entrypoint: Option<String>,
    pub resume_cwd: Option<String>,
    pub started_at: Option<i64>,
    pub last_active_at: Option<i64>,
    pub custom_title: Option<String>,
    pub ai_title: Option<String>,
    pub summary: Option<String>,
    pub archived: bool,
    pub desktop_uuid: Option<String>,
    pub desktop_title: Option<String>,
    pub desktop_cwd: Option<String>,
    pub desktop_archived: bool,
    pub desktop_deleted_at: Option<i64>,
    pub thread_name: Option<String>,
    pub record_present: bool,
}

/// The sessions with these keys, by key: one statement for all of them (a list of
/// thousands is normal for a busy repository).
pub(crate) fn session_rows(
    connection: &Connection,
    ids: &[i64],
) -> rusqlite::Result<HashMap<i64, SessionRow>> {
    let list = serde_json::to_string(ids).expect("a list of numbers serializes");
    let mut statement = connection.prepare_cached(
        "SELECT s.id, s.kind, s.session_id, s.config_root, s.entrypoint, s.resume_cwd, s.started_at,
            s.last_active_at, s.custom_title, s.ai_title, s.summary, s.archived, s.desktop_uuid,
            s.desktop_title, s.desktop_cwd, s.desktop_archived, s.desktop_deleted_at, n.name,
            EXISTS (SELECT 1 FROM session_files f WHERE f.session = s.id AND f.missing_since IS NULL)
         FROM json_each(?1) j
         JOIN sessions s ON s.id = j.value
         LEFT JOIN codex_thread_names n ON s.kind = 'codex' AND n.id = s.session_id",
    )?;
    let rows = statement.query_map([list], |row| {
        let kind: String = row.get(1)?;
        Ok((
            row.get::<_, i64>(0)?,
            SessionRow {
                kind: if kind == "codex" {
                    Kind::Codex
                } else {
                    Kind::Claude
                },
                session_id: row.get(2)?,
                config_root: row.get(3)?,
                entrypoint: row.get(4)?,
                resume_cwd: row.get(5)?,
                started_at: row.get(6)?,
                last_active_at: row.get(7)?,
                custom_title: row.get(8)?,
                ai_title: row.get(9)?,
                summary: row.get(10)?,
                archived: row.get(11)?,
                desktop_uuid: row.get(12)?,
                desktop_title: row.get(13)?,
                desktop_cwd: row.get(14)?,
                desktop_archived: row.get(15)?,
                desktop_deleted_at: row.get(16)?,
                thread_name: row.get(17)?,
                record_present: row.get(18)?,
            },
        ))
    })?;
    rows.collect()
}

/// The directory a session was first seen in, for one that has no better directory to
/// resume in.
pub(crate) fn first_cwd(connection: &Connection, session: i64) -> rusqlite::Result<Option<String>> {
    connection
        .prepare_cached(
            "SELECT cwd FROM session_places WHERE session = ?1
             ORDER BY origin = 'index', first_at IS NULL, first_at LIMIT 1",
        )?
        .query_row([session], |row| row.get(0))
        .optional()
}

/// Why a binding was refused.
#[derive(Debug, thiserror::Error)]
pub enum BindError {
    #[error("no indexed session has key {0}")]
    UnknownSession(i64),
    #[error("a task is a branch name, and none was given")]
    NoBranch,
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl From<rusqlite::Error> for BindError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(StoreError::Sqlite(error))
    }
}

/// Assigns a session to a branch of a repository by hand. It then appears under that branch
/// and nowhere else, whatever its directories and branches say, until [`unbind`].
///
/// # Errors
/// Fails when the session or the repository is unknown, the branch is empty, or the
/// database cannot be written.
pub fn bind(
    store: &Store,
    session: i64,
    repository_id: i64,
    branch: &str,
) -> Result<(), BindError> {
    let branch = branch.trim();
    if branch.is_empty() {
        return Err(BindError::NoBranch);
    }
    store.repository(repository_id)?;
    let connection = store.connection();
    let exists: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ?1)",
        [session],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(BindError::UnknownSession(session));
    }
    connection.execute(
        "INSERT INTO session_bindings (session, repository_id, branch, bound_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (session) DO UPDATE SET repository_id = excluded.repository_id,
            branch = excluded.branch, bound_at = excluded.bound_at",
        params![session, repository_id, branch, now_ms()],
    )?;
    Ok(())
}

/// Lets a session be placed by its directories and branches again. Unbinding one that is
/// not bound changes nothing.
///
/// # Errors
/// Fails when the database cannot be written.
pub fn unbind(store: &Store, session: i64) -> Result<(), StoreError> {
    store
        .connection()
        .execute("DELETE FROM session_bindings WHERE session = ?1", [session])?;
    Ok(())
}
