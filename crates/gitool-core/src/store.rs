//! The local database: only what git does not know. For now that is the list of
//! registered repositories, per task (repository and branch name) a free-text
//! description and a status, and a few settings. Git state is never stored here; it is
//! read live.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::tools::{IMPORTED_VARIABLES, ManualPaths, Remembered, Tool};

/// Overrides the directory the database lives in. Self-tests set it so that they never
/// touch a real database.
pub const DATA_DIR_ENV: &str = "GITOOL_DATA_DIR";
/// The database file inside the data directory.
pub const DATABASE_FILE: &str = "gitool.sqlite3";

/// The directory to keep the database in: `GITOOL_DATA_DIR` when set, else `default`
/// (the app's data directory, which the shell knows).
#[must_use]
pub fn data_dir(default: PathBuf) -> PathBuf {
    std::env::var_os(DATA_DIR_ENV)
        .filter(|value| !value.is_empty())
        .map_or(default, PathBuf::from)
}

/// Why the database could not do what was asked.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("could not create the data directory {path}: {source}")]
    CreateDir {
        path: String,
        #[source]
        source: std::io::Error,
    },
    #[error("database error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    /// The file was written by a newer gitool. Opening it anyway could corrupt it.
    #[error(
        "the database at {path} has schema version {found}, but this gitool only knows versions up to {known}; it was written by a newer gitool"
    )]
    TooNew {
        path: String,
        found: i64,
        known: i64,
    },
    #[error("no registered repository has id {0}")]
    UnknownRepository(i64),
    /// Permanent deletion is only for archived repositories: archiving is the undoable
    /// step, deleting the final one.
    #[error("{0} is not archived; archive it before deleting it permanently")]
    NotArchived(String),
}

/// Schema changes, oldest first. Version N of the schema is the first N applied; the
/// database records its version in `PRAGMA user_version`. Never edit an entry that has
/// shipped: add a new one.
const MIGRATIONS: &[&str] = &[
    // 1: registered repositories and per-task notes.
    "CREATE TABLE repositories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        position INTEGER NOT NULL
    );
    CREATE TABLE task_notes (
        repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
        branch TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT CHECK (status IN ('todo', 'inProgress', 'inReview', 'blocked', 'done')),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (repository_id, branch)
    ) WITHOUT ROWID;",
    // 2: archiving. An archived repository leaves the list and is never read from git,
    // keeps its notes, and can be restored or deleted for good.
    "ALTER TABLE repositories ADD COLUMN archived_at INTEGER;",
    // 3: settings, as text by key. For now the paths of git and gh chosen by hand.
    "CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    ) WITHOUT ROWID;",
    // 4: the agent session index (see `sessions`). Only links: which session ran in which
    // directory on which branch and when, and its title. Which repository and task a
    // session belongs to is worked out when asked, against the live worktree list; only a
    // binding made by hand is stored. Nothing here is deleted when the agents' own files
    // are cleaned up: that is what the index is for.
    "CREATE TABLE sessions (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('claude', 'codex')),
        session_id TEXT NOT NULL,
        config_root TEXT,
        entrypoint TEXT,
        resume_cwd TEXT,
        started_at INTEGER,
        last_active_at INTEGER,
        custom_title TEXT,
        ai_title TEXT,
        summary TEXT,
        child INTEGER NOT NULL DEFAULT 0,
        thread_source TEXT,
        parent_id TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        desktop_uuid TEXT,
        desktop_title TEXT,
        desktop_cwd TEXT,
        desktop_archived INTEGER NOT NULL DEFAULT 0,
        desktop_deleted_at INTEGER,
        first_seen_at INTEGER NOT NULL,
        UNIQUE (kind, session_id)
    );
    CREATE INDEX sessions_by_desktop_uuid ON sessions (desktop_uuid);
    CREATE TABLE session_places (
        cwd TEXT NOT NULL,
        branch TEXT NOT NULL,
        session INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        origin TEXT NOT NULL CHECK (origin IN ('record', 'index')),
        first_at INTEGER,
        last_at INTEGER,
        PRIMARY KEY (cwd, branch, session, origin)
    ) WITHOUT ROWID;
    CREATE INDEX session_places_by_session ON session_places (session, origin);
    CREATE TABLE session_files (
        path TEXT PRIMARY KEY,
        root TEXT NOT NULL,
        kind TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        offset INTEGER NOT NULL,
        head INTEGER NOT NULL,
        session INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
        state TEXT NOT NULL,
        missing_since INTEGER
    ) WITHOUT ROWID;
    CREATE INDEX session_files_by_session ON session_files (session);
    CREATE INDEX session_files_by_root ON session_files (root);
    CREATE TABLE codex_thread_names (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        updated_at INTEGER
    ) WITHOUT ROWID;
    CREATE TABLE session_bindings (
        session INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
        branch TEXT NOT NULL,
        bound_at INTEGER NOT NULL
    );
    CREATE INDEX session_bindings_by_repository ON session_bindings (repository_id);",
];

/// Where a person thinks a task stands. Git cannot know this, so it is stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TaskStatus {
    Todo,
    InProgress,
    InReview,
    Blocked,
    Done,
}

impl TaskStatus {
    /// The text stored in the database: the same as the JSON form.
    fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::InProgress => "inProgress",
            Self::InReview => "inReview",
            Self::Blocked => "blocked",
            Self::Done => "done",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        [
            Self::Todo,
            Self::InProgress,
            Self::InReview,
            Self::Blocked,
            Self::Done,
        ]
        .into_iter()
        .find(|status| status.as_str() == text)
    }
}

/// A registered repository as stored. Whether its directory still exists is checked
/// when it is listed (see `repository::Repository`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryRecord {
    /// Assigned when the repository is added and never reused.
    pub id: i64,
    /// The main checkout, canonical.
    pub path: String,
    pub name: String,
    /// Milliseconds since 1970.
    pub added_at: i64,
    /// Sidebar order, ascending.
    pub position: i64,
    /// When it was archived, in milliseconds since 1970; `None` while in the list.
    pub archived_at: Option<i64>,
}

/// What registering a path did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Registration {
    Added,
    /// It was in the list already.
    AlreadyRegistered,
    /// It was archived and is back in the list, notes and all.
    Restored,
}

const RECORD_COLUMNS: &str = "id, path, name, added_at, position, archived_at";

/// What a person wrote about a task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TaskNote {
    #[ts(type = "number")]
    pub repository_id: i64,
    /// Branch name without `refs/heads/`. A renamed branch loses its note.
    pub branch: String,
    pub description: String,
    pub status: Option<TaskStatus>,
    /// Milliseconds since 1970.
    #[ts(type = "number")]
    pub updated_at: i64,
}

pub struct Store {
    connection: Connection,
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

impl Store {
    /// Opens (creating if needed) the database in `dir` and brings its schema up to date.
    ///
    /// # Errors
    /// Fails when the directory or file cannot be created or opened, a migration fails,
    /// or the database was written by a newer gitool.
    pub fn open(dir: &Path) -> Result<Self, StoreError> {
        std::fs::create_dir_all(dir).map_err(|source| StoreError::CreateDir {
            path: dir.display().to_string(),
            source,
        })?;
        let path = dir.join(DATABASE_FILE);
        let connection = Connection::open(&path)?;
        // WAL lets a reader and the writer work at the same time; the busy timeout covers
        // a second gitool process (or connection) opening the same file, and must be set
        // before switching to WAL, which another connection may be doing at the same moment.
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        Self::prepare(connection, &path.display().to_string(), MIGRATIONS)
    }

    /// A database that lives only as long as the value. For tests.
    ///
    /// # Errors
    /// Fails when SQLite cannot create it.
    pub fn open_in_memory() -> Result<Self, StoreError> {
        Self::prepare(Connection::open_in_memory()?, ":memory:", MIGRATIONS)
    }

    fn prepare(
        mut connection: Connection,
        path: &str,
        migrations: &[&str],
    ) -> Result<Self, StoreError> {
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        connection.pragma_update(None, "foreign_keys", true)?;
        migrate(&mut connection, path, migrations)?;
        Ok(Self { connection })
    }

    /// For the modules that keep tables of their own here (`sessions`).
    pub(crate) fn connection(&self) -> &Connection {
        &self.connection
    }

    pub(crate) fn connection_mut(&mut self) -> &mut Connection {
        &mut self.connection
    }

    /// The schema version the database is at.
    ///
    /// # Errors
    /// Fails when SQLite cannot be read.
    pub fn schema_version(&self) -> Result<i64, StoreError> {
        Ok(self
            .connection
            .pragma_query_value(None, "user_version", |row| row.get(0))?)
    }

    /// Every registered repository, archived ones included, in sidebar order.
    ///
    /// # Errors
    /// Fails when SQLite cannot be read.
    pub fn repositories(&self) -> Result<Vec<RepositoryRecord>, StoreError> {
        let mut statement = self.connection.prepare(&format!(
            "SELECT {RECORD_COLUMNS} FROM repositories ORDER BY position, id"
        ))?;
        let rows = statement.query_map([], record_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// One registered repository, archived or not.
    ///
    /// # Errors
    /// Fails when SQLite cannot be read or no repository has this id.
    pub fn repository(&self, id: i64) -> Result<RepositoryRecord, StoreError> {
        self.connection
            .query_row(
                &format!("SELECT {RECORD_COLUMNS} FROM repositories WHERE id = ?1"),
                [id],
                record_from_row,
            )
            .optional()?
            .ok_or(StoreError::UnknownRepository(id))
    }

    /// Registers the repository whose main checkout is `path`, at the end of the list. A
    /// path registered already is not added again: it is returned as it is, or restored
    /// to the end of the list when it was archived.
    ///
    /// # Errors
    /// Fails when SQLite cannot be written.
    pub fn insert_repository(
        &mut self,
        path: &str,
        name: &str,
    ) -> Result<(RepositoryRecord, Registration), StoreError> {
        let transaction = self.connection.transaction()?;
        let existing = transaction
            .query_row(
                &format!("SELECT {RECORD_COLUMNS} FROM repositories WHERE path = ?1"),
                [path],
                record_from_row,
            )
            .optional()?;
        match existing {
            Some(record) if record.archived_at.is_none() => {
                return Ok((record, Registration::AlreadyRegistered));
            }
            Some(record) => {
                let position = next_position(&transaction)?;
                transaction.execute(
                    "UPDATE repositories SET archived_at = NULL, position = ?2 WHERE id = ?1",
                    params![record.id, position],
                )?;
                transaction.commit()?;
                let restored = RepositoryRecord {
                    position,
                    archived_at: None,
                    ..record
                };
                return Ok((restored, Registration::Restored));
            }
            None => {}
        }
        let position = next_position(&transaction)?;
        let added_at = now_ms();
        transaction.execute(
            "INSERT INTO repositories (path, name, added_at, position) VALUES (?1, ?2, ?3, ?4)",
            params![path, name, added_at, position],
        )?;
        let id = transaction.last_insert_rowid();
        transaction.commit()?;
        Ok((
            RepositoryRecord {
                id,
                path: path.to_owned(),
                name: name.to_owned(),
                added_at,
                position,
                archived_at: None,
            },
            Registration::Added,
        ))
    }

    /// Takes a repository out of the list. Its notes stay; nothing on disk is touched.
    /// Archiving one that is archived already changes nothing.
    ///
    /// # Errors
    /// Fails when no repository has this id or SQLite cannot be written.
    pub fn archive_repository(&self, id: i64) -> Result<RepositoryRecord, StoreError> {
        self.repository(id)?;
        self.connection.execute(
            "UPDATE repositories SET archived_at = ?2 WHERE id = ?1 AND archived_at IS NULL",
            params![id, now_ms()],
        )?;
        self.repository(id)
    }

    /// Puts an archived repository back, at the end of the list, with its notes.
    /// Restoring one that is in the list changes nothing.
    ///
    /// # Errors
    /// Fails when no repository has this id or SQLite cannot be written.
    pub fn restore_repository(&mut self, id: i64) -> Result<RepositoryRecord, StoreError> {
        let transaction = self.connection.transaction()?;
        let position = next_position(&transaction)?;
        // Changes no row when it is in the list already, or unknown (which `repository`
        // then reports).
        transaction.execute(
            "UPDATE repositories SET archived_at = NULL, position = ?2
             WHERE id = ?1 AND archived_at IS NOT NULL",
            params![id, position],
        )?;
        transaction.commit()?;
        self.repository(id)
    }

    /// Deletes an archived repository for good, with every note about its tasks. Refuses
    /// one that is not archived. Nothing on disk is touched.
    ///
    /// # Errors
    /// Fails when no repository has this id, it is not archived, or SQLite cannot be
    /// written.
    pub fn delete_repository(&self, id: i64) -> Result<(), StoreError> {
        let record = self.repository(id)?;
        if record.archived_at.is_none() {
            return Err(StoreError::NotArchived(record.name));
        }
        self.connection.execute(
            "DELETE FROM repositories WHERE id = ?1 AND archived_at IS NOT NULL",
            [id],
        )?;
        Ok(())
    }

    /// Every note about the tasks of one repository.
    ///
    /// # Errors
    /// Fails when SQLite cannot be read.
    pub fn task_notes(&self, repository_id: i64) -> Result<Vec<TaskNote>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT repository_id, branch, description, status, updated_at
             FROM task_notes WHERE repository_id = ?1 ORDER BY branch",
        )?;
        let rows = statement.query_map([repository_id], note_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Saves what a person wrote about a task. An empty description with no status
    /// deletes the note, so the table only holds tasks someone wrote about. Returns the
    /// note as stored, or `None` when it was deleted.
    ///
    /// # Errors
    /// Fails when the repository is not registered or SQLite cannot be written.
    pub fn set_task_note(
        &self,
        repository_id: i64,
        branch: &str,
        description: &str,
        status: Option<TaskStatus>,
    ) -> Result<Option<TaskNote>, StoreError> {
        self.repository(repository_id)?;
        if description.trim().is_empty() && status.is_none() {
            self.connection.execute(
                "DELETE FROM task_notes WHERE repository_id = ?1 AND branch = ?2",
                params![repository_id, branch],
            )?;
            return Ok(None);
        }
        let updated_at = now_ms();
        self.connection.execute(
            "INSERT INTO task_notes (repository_id, branch, description, status, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (repository_id, branch) DO UPDATE SET
                description = excluded.description,
                status = excluded.status,
                updated_at = excluded.updated_at",
            params![
                repository_id,
                branch,
                description,
                status.map(TaskStatus::as_str),
                updated_at
            ],
        )?;
        Ok(Some(TaskNote {
            repository_id,
            branch: branch.to_owned(),
            description: description.to_owned(),
            status,
            updated_at,
        }))
    }

    /// The value of a setting, or `None` when it was never set (or was cleared).
    ///
    /// # Errors
    /// Fails when SQLite cannot be read.
    pub fn setting(&self, key: &str) -> Result<Option<String>, StoreError> {
        Ok(self
            .connection
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?)
    }

    /// Sets a setting; `None` clears it, so that the default applies again.
    ///
    /// # Errors
    /// Fails when SQLite cannot be written.
    pub fn set_setting(&self, key: &str, value: Option<&str>) -> Result<(), StoreError> {
        put_setting(&self.connection, key, value)
    }

    /// The paths of git and gh chosen by hand in Settings.
    ///
    /// # Errors
    /// Fails when SQLite cannot be read.
    pub fn manual_tool_paths(&self) -> Result<ManualPaths, StoreError> {
        Ok(ManualPaths {
            git: self.setting(Tool::Git.setting_key())?,
            gh: self.setting(Tool::Gh.setting_key())?,
        })
    }

    /// The login shell's answer remembered from an earlier launch; `None` when there is none
    /// with a PATH.
    ///
    /// # Errors
    /// Fails when SQLite cannot be read.
    pub fn remembered_environment(&self) -> Result<Option<Remembered>, StoreError> {
        let Some(shell) = self.setting(REMEMBERED_SHELL)? else {
            return Ok(None);
        };
        let mut variables = Vec::new();
        for name in IMPORTED_VARIABLES {
            if let Some(value) = self.setting(&remembered_variable(name))? {
                variables.push(((*name).to_owned(), value));
            }
        }
        Ok(variables
            .iter()
            .any(|(name, _)| name == "PATH")
            .then_some(Remembered { shell, variables }))
    }

    /// Keeps a login shell's answer for the next launch, in place of the one kept before.
    ///
    /// # Errors
    /// Fails when SQLite cannot be written.
    pub fn remember_environment(&mut self, remembered: &Remembered) -> Result<(), StoreError> {
        let transaction = self.connection.transaction()?;
        put_setting(&transaction, REMEMBERED_SHELL, Some(&remembered.shell))?;
        for name in IMPORTED_VARIABLES {
            let value = remembered
                .variables
                .iter()
                .find(|(candidate, _)| candidate == name)
                .map(|(_, value)| value.as_str());
            put_setting(&transaction, &remembered_variable(name), value)?;
        }
        transaction.commit()?;
        Ok(())
    }
}

/// Settings keys of the remembered environment: the shell, and each imported variable.
const REMEMBERED_SHELL: &str = "environment.shell";

fn remembered_variable(name: &str) -> String {
    format!("environment.variable.{name}")
}

fn put_setting(connection: &Connection, key: &str, value: Option<&str>) -> Result<(), StoreError> {
    match value {
        Some(value) => connection.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?,
        None => connection.execute("DELETE FROM settings WHERE key = ?1", [key])?,
    };
    Ok(())
}

fn record_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RepositoryRecord> {
    Ok(RepositoryRecord {
        id: row.get(0)?,
        path: row.get(1)?,
        name: row.get(2)?,
        added_at: row.get(3)?,
        position: row.get(4)?,
        archived_at: row.get(5)?,
    })
}

/// The position after every repository's, archived ones included, so that a restored
/// repository always lands at the end of the list.
fn next_position(connection: &Connection) -> rusqlite::Result<i64> {
    connection.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM repositories",
        [],
        |row| row.get(0),
    )
}

fn note_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskNote> {
    let status: Option<String> = row.get(3)?;
    Ok(TaskNote {
        repository_id: row.get(0)?,
        branch: row.get(1)?,
        description: row.get(2)?,
        status: status.as_deref().and_then(TaskStatus::parse),
        updated_at: row.get(4)?,
    })
}

/// Applies the migrations the database has not had yet, each in its own transaction
/// together with the version bump, so a failure leaves the previous version intact.
fn migrate(connection: &mut Connection, path: &str, migrations: &[&str]) -> Result<(), StoreError> {
    let known = i64::try_from(migrations.len()).unwrap_or(i64::MAX);
    let version_of = |connection: &Connection| -> rusqlite::Result<i64> {
        connection.pragma_query_value(None, "user_version", |row| row.get(0))
    };
    let found = version_of(connection)?;
    if found > known {
        return Err(StoreError::TooNew {
            path: path.to_owned(),
            found,
            known,
        });
    }
    for (version, sql) in (1_i64..)
        .zip(migrations)
        .skip(usize::try_from(found).unwrap_or(0))
    {
        // Takes the write lock first and reads the version again under it: another
        // connection (a second gitool, or this one's own background work) may have applied
        // the step meanwhile, and applying it twice fails.
        let transaction =
            connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if version_of(&transaction)? >= version {
            continue;
        }
        transaction.execute_batch(sql)?;
        transaction.pragma_update(None, "user_version", version)?;
        transaction.commit()?;
    }
    Ok(())
}

/// What the environment is built from at startup.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StartupSettings {
    /// The paths of git and gh chosen by hand.
    pub manual: ManualPaths,
    /// The login shell's answer from an earlier launch.
    pub remembered: Option<Remembered>,
}

/// The startup settings, read from the database in `dir` without writing to it or upgrading
/// it: for startup work running beside the app's own connection. A database that does not
/// exist yet, cannot be read, or predates settings has none.
#[must_use]
pub fn startup_settings_in(dir: &Path) -> StartupSettings {
    let path = dir.join(DATABASE_FILE);
    if !path.exists() {
        return StartupSettings::default();
    }
    let read = || -> Result<StartupSettings, StoreError> {
        let connection =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        let store = Store { connection };
        Ok(StartupSettings {
            manual: store.manual_tool_paths()?,
            remembered: store.remembered_environment()?,
        })
    };
    read().unwrap_or_default()
}

/// One setting, read from the database in `dir` like [`startup_settings_in`]: without writing
/// or upgrading it, and without the app's shared connection (startup work must not wait for
/// it). A database that does not exist yet or cannot be read has none.
#[must_use]
pub fn setting_in(dir: &Path, key: &str) -> Option<String> {
    let path = dir.join(DATABASE_FILE);
    if !path.exists() {
        return None;
    }
    let read = || -> Result<Option<String>, StoreError> {
        let connection =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        Store { connection }.setting(key)
    };
    read().ok().flatten()
}

/// Keeps a login shell's answer in the database in `dir` (created if needed), through a
/// connection of its own: the app's shared one may be held by a command waiting for git.
///
/// # Errors
/// Fails when the database cannot be opened or written.
pub fn remember_environment_in(dir: &Path, remembered: &Remembered) -> Result<(), StoreError> {
    Store::open(dir)?.remember_environment(remembered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::scratch;

    #[test]
    fn a_new_database_gets_the_whole_schema_and_reopening_changes_nothing() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        let mut store = Store::open(&dir).unwrap();
        assert_eq!(store.schema_version().unwrap(), MIGRATIONS.len() as i64);
        store.insert_repository("/r/one", "one").unwrap();
        drop(store);
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.repositories().unwrap().len(), 1);
    }

    #[test]
    fn migrations_run_in_order_and_keep_data() {
        let first = ["CREATE TABLE t (a INTEGER);", "INSERT INTO t VALUES (1);"];
        let mut connection = Connection::open_in_memory().unwrap();
        migrate(&mut connection, "test", &first[..1]).unwrap();
        connection.execute("INSERT INTO t VALUES (7)", []).unwrap();
        migrate(&mut connection, "test", &first).unwrap();
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 2);
        let sum: i64 = connection
            .query_row("SELECT SUM(a) FROM t", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            sum, 8,
            "the row added at version 1 survived the second migration"
        );
    }

    #[test]
    fn a_failing_migration_leaves_the_previous_version() {
        let mut connection = Connection::open_in_memory().unwrap();
        let steps = ["CREATE TABLE t (a INTEGER);", "CREATE TABLE t (a INTEGER);"];
        assert!(migrate(&mut connection, "test", &steps).is_err());
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 1);
    }

    #[test]
    fn a_database_from_a_newer_gitool_is_refused() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        drop(Store::open(&dir).unwrap());
        let connection = Connection::open(dir.join(DATABASE_FILE)).unwrap();
        connection.pragma_update(None, "user_version", 99).unwrap();
        drop(connection);
        assert!(matches!(
            Store::open(&dir),
            Err(StoreError::TooNew { found: 99, .. })
        ));
    }

    #[test]
    fn repositories_are_unique_by_path_and_keep_their_order() {
        let mut store = Store::open_in_memory().unwrap();
        let (one, registration) = store.insert_repository("/r/one", "one").unwrap();
        assert_eq!(registration, Registration::Added);
        let (two, _) = store.insert_repository("/r/two", "two").unwrap();
        let (again, registration) = store.insert_repository("/r/one", "other name").unwrap();
        assert_eq!(registration, Registration::AlreadyRegistered);
        assert_eq!(again, one);
        let ids = |store: &Store| {
            store
                .repositories()
                .unwrap()
                .iter()
                .map(|r| r.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(&store), vec![one.id, two.id]);
        store.archive_repository(one.id).unwrap();
        store.delete_repository(one.id).unwrap();
        let (three, _) = store.insert_repository("/r/three", "three").unwrap();
        assert!(three.id > two.id, "ids are not reused");
        assert!(three.position > two.position);
    }

    /// A version 1 database with a repository and a note in it, as the first release
    /// left it.
    fn version_one_database(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        let mut connection = Connection::open(dir.join(DATABASE_FILE)).unwrap();
        migrate(&mut connection, "test", &MIGRATIONS[..1]).unwrap();
        connection
            .execute(
                "INSERT INTO repositories (path, name, added_at, position)
                 VALUES ('/r/old', 'old', 1700000000000, 0)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO task_notes (repository_id, branch, description, status, updated_at)
                 VALUES (1, 'feat/x', 'written before archiving existed', 'blocked', 1)",
                [],
            )
            .unwrap();
    }

    #[test]
    fn upgrading_a_version_one_database_keeps_its_rows_in_the_list() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        version_one_database(&dir);
        let mut store = Store::open(&dir).unwrap();
        assert_eq!(store.schema_version().unwrap(), MIGRATIONS.len() as i64);
        let records = store.repositories().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(
            (records[0].path.as_str(), records[0].archived_at),
            ("/r/old", None)
        );
        let notes = store.task_notes(records[0].id).unwrap();
        assert_eq!(notes[0].description, "written before archiving existed");
        assert_eq!(notes[0].status, Some(TaskStatus::Blocked));
        // And the new column works on the old row.
        store.archive_repository(records[0].id).unwrap();
        assert!(store.repositories().unwrap()[0].archived_at.is_some());
        store.restore_repository(records[0].id).unwrap();
        assert!(store.repositories().unwrap()[0].archived_at.is_none());
    }

    /// A version 2 database, as the archiving release left it: in WAL mode (every database
    /// gitool opens is), with an archived repository and one in the list, each with a note.
    fn version_two_database(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        let mut connection = Connection::open(dir.join(DATABASE_FILE)).unwrap();
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .unwrap();
        migrate(&mut connection, "test", &MIGRATIONS[..2]).unwrap();
        connection
            .execute_batch(
                "INSERT INTO repositories (path, name, added_at, position, archived_at)
                 VALUES ('/r/kept', 'kept', 1700000000000, 0, NULL),
                        ('/r/shelved', 'shelved', 1700000000001, 1, 1700000005000);
                 INSERT INTO task_notes (repository_id, branch, description, status, updated_at)
                 VALUES (1, 'main', 'in the list', 'inProgress', 1),
                        (2, 'feat/y', 'archived with it', NULL, 2);",
            )
            .unwrap();
    }

    #[test]
    fn upgrading_a_version_two_database_keeps_its_rows_and_adds_settings() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        version_two_database(&dir);
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.schema_version().unwrap(), MIGRATIONS.len() as i64);
        let records = store.repositories().unwrap();
        assert_eq!(
            records
                .iter()
                .map(|r| (r.path.as_str(), r.archived_at))
                .collect::<Vec<_>>(),
            vec![("/r/kept", None), ("/r/shelved", Some(1_700_000_005_000))]
        );
        assert_eq!(
            store.task_notes(1).unwrap()[0].status,
            Some(TaskStatus::InProgress)
        );
        assert_eq!(
            store.task_notes(2).unwrap()[0].description,
            "archived with it"
        );
        assert_eq!(store.manual_tool_paths().unwrap(), ManualPaths::default());
        store
            .set_setting(Tool::Git.setting_key(), Some("/opt/git/bin/git"))
            .unwrap();
        drop(store);
        let store = Store::open(&dir).unwrap();
        assert_eq!(
            store.manual_tool_paths().unwrap().git.as_deref(),
            Some("/opt/git/bin/git")
        );
    }

    /// A version 3 database, as the release with settings left it: WAL, an archived
    /// repository and one in the list, notes, a manual git path and a remembered PATH.
    fn version_three_database(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        let mut connection = Connection::open(dir.join(DATABASE_FILE)).unwrap();
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .unwrap();
        migrate(&mut connection, "test", &MIGRATIONS[..3]).unwrap();
        connection
            .execute_batch(
                "INSERT INTO repositories (path, name, added_at, position, archived_at)
                 VALUES ('/r/kept', 'kept', 1700000000000, 0, NULL),
                        ('/r/shelved', 'shelved', 1700000000001, 1, 1700000005000);
                 INSERT INTO task_notes (repository_id, branch, description, status, updated_at)
                 VALUES (1, 'feat/a', 'before sessions', 'inReview', 3),
                        (2, 'feat/b', 'archived', NULL, 4);
                 INSERT INTO settings (key, value)
                 VALUES ('tools.git.path', '/opt/git/bin/git'),
                        ('environment.shell', '/bin/zsh'),
                        ('environment.variable.PATH', '/usr/bin:/bin');",
            )
            .unwrap();
    }

    #[test]
    fn upgrading_a_version_three_database_keeps_its_rows_and_adds_the_session_index() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        version_three_database(&dir);
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.schema_version().unwrap(), MIGRATIONS.len() as i64);
        assert_eq!(MIGRATIONS.len(), 4);
        let records = store.repositories().unwrap();
        assert_eq!(
            records
                .iter()
                .map(|r| (r.path.as_str(), r.archived_at))
                .collect::<Vec<_>>(),
            vec![("/r/kept", None), ("/r/shelved", Some(1_700_000_005_000))]
        );
        assert_eq!(
            store.task_notes(1).unwrap()[0].status,
            Some(TaskStatus::InReview)
        );
        assert_eq!(store.task_notes(2).unwrap()[0].description, "archived");
        assert_eq!(
            store.manual_tool_paths().unwrap().git.as_deref(),
            Some("/opt/git/bin/git")
        );
        assert!(store.remembered_environment().unwrap().is_some());

        // The new tables work next to the old rows: a session bound to a task of the
        // archived repository goes when that repository is deleted for good, the session
        // itself stays.
        store
            .connection
            .execute_batch(
                "INSERT INTO sessions (kind, session_id, first_seen_at) VALUES ('claude', 's1', 1);
                 INSERT INTO session_places (cwd, branch, session, origin, first_at, last_at)
                 VALUES ('/r/shelved', 'feat/b', 1, 'record', 1, 2);
                 INSERT INTO session_bindings (session, repository_id, branch, bound_at)
                 VALUES (1, 2, 'feat/b', 5);",
            )
            .unwrap();
        store.delete_repository(2).unwrap();
        let count = |sql: &str| -> i64 {
            store
                .connection
                .query_row(sql, [], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(count("SELECT COUNT(*) FROM session_bindings"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM sessions"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM session_places"), 1);
        drop(store);
        // Reopening changes nothing.
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.repositories().unwrap().len(), 1);
    }

    #[test]
    fn startup_settings_are_read_without_creating_or_upgrading_the_database() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        assert_eq!(startup_settings_in(&dir), StartupSettings::default());
        assert!(!dir.exists(), "nothing was created");
        version_two_database(&dir);
        assert_eq!(startup_settings_in(&dir), StartupSettings::default());
        let connection = Connection::open(dir.join(DATABASE_FILE)).unwrap();
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 2, "not upgraded");
        drop(connection);
        let store = Store::open(&dir).unwrap();
        store
            .set_setting(Tool::Gh.setting_key(), Some("/x/bin/gh"))
            .unwrap();
        assert_eq!(
            startup_settings_in(&dir).manual.gh.as_deref(),
            Some("/x/bin/gh")
        );
    }

    #[test]
    fn one_setting_is_read_without_creating_the_database_or_waiting_for_its_connection() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        assert_eq!(setting_in(&dir, "update.autoCheck"), None);
        assert!(!dir.exists(), "nothing was created");
        // Read while the app's own connection is open, as at startup.
        let store = Store::open(&dir).unwrap();
        assert_eq!(setting_in(&dir, "update.autoCheck"), None);
        store.set_setting("update.autoCheck", Some("off")).unwrap();
        assert_eq!(setting_in(&dir, "update.autoCheck").as_deref(), Some("off"));
    }

    #[test]
    fn a_remembered_environment_is_kept_replaced_and_read_back() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        let first = Remembered {
            shell: "/bin/test-shell".into(),
            variables: vec![("PATH".into(), "/one/bin:/usr/bin".into())],
        };
        // Creates the database when there is none yet.
        remember_environment_in(&dir, &first).unwrap();
        assert_eq!(startup_settings_in(&dir).remembered, Some(first));
        let second = Remembered {
            shell: "/bin/other-shell".into(),
            variables: vec![("PATH".into(), "/two/bin".into())],
        };
        remember_environment_in(&dir, &second).unwrap();
        let settings = startup_settings_in(&dir);
        assert_eq!(settings.remembered, Some(second));
        assert_eq!(settings.manual, ManualPaths::default());
        // Without a PATH there is nothing worth starting with.
        let store = Store::open(&dir).unwrap();
        store
            .set_setting(&remembered_variable("PATH"), None)
            .unwrap();
        assert_eq!(store.remembered_environment().unwrap(), None);
    }

    #[test]
    fn two_connections_upgrading_at_once_both_succeed() {
        let scratch = scratch();
        let dir = scratch.path.join("data");
        version_two_database(&dir);
        let opened: Vec<_> = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..4).map(|_| scope.spawn(|| Store::open(&dir))).collect();
            handles
                .into_iter()
                .map(|handle| handle.join().unwrap())
                .collect()
        });
        for store in opened {
            assert_eq!(
                store.unwrap().schema_version().unwrap(),
                MIGRATIONS.len() as i64
            );
        }
    }

    #[test]
    fn settings_are_set_replaced_and_cleared() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.setting("a").unwrap(), None);
        store.set_setting("a", Some("one")).unwrap();
        store.set_setting("a", Some("two")).unwrap();
        store.set_setting("b", Some("other")).unwrap();
        assert_eq!(store.setting("a").unwrap().as_deref(), Some("two"));
        store.set_setting("a", None).unwrap();
        assert_eq!(store.setting("a").unwrap(), None);
        assert_eq!(store.setting("b").unwrap().as_deref(), Some("other"));
        store
            .set_setting(Tool::Gh.setting_key(), Some("/x/gh"))
            .unwrap();
        assert_eq!(
            store.manual_tool_paths().unwrap(),
            ManualPaths {
                git: None,
                gh: Some("/x/gh".into())
            }
        );
    }

    #[test]
    fn archiving_keeps_notes_and_restoring_puts_it_at_the_end() {
        let mut store = Store::open_in_memory().unwrap();
        let (one, _) = store.insert_repository("/r/one", "one").unwrap();
        let (two, _) = store.insert_repository("/r/two", "two").unwrap();
        store
            .set_task_note(one.id, "feat/x", "keep me", Some(TaskStatus::Todo))
            .unwrap();

        let archived = store.archive_repository(one.id).unwrap();
        assert!(archived.archived_at.is_some());
        let again = store.archive_repository(one.id).unwrap();
        assert_eq!(
            again.archived_at, archived.archived_at,
            "archiving twice changes nothing"
        );
        assert_eq!(store.task_notes(one.id).unwrap()[0].description, "keep me");

        let restored = store.restore_repository(one.id).unwrap();
        assert_eq!(restored.archived_at, None);
        assert!(
            restored.position > two.position,
            "back at the end of the list"
        );
        assert_eq!(
            store.task_notes(one.id).unwrap()[0].status,
            Some(TaskStatus::Todo)
        );
        assert_eq!(store.restore_repository(one.id).unwrap(), restored);
        assert!(matches!(
            store.archive_repository(999),
            Err(StoreError::UnknownRepository(999))
        ));
        assert!(matches!(
            store.restore_repository(999),
            Err(StoreError::UnknownRepository(999))
        ));
    }

    #[test]
    fn only_an_archived_repository_can_be_deleted_and_its_notes_go_with_it() {
        let mut store = Store::open_in_memory().unwrap();
        let (one, _) = store.insert_repository("/r/one", "one").unwrap();
        store.set_task_note(one.id, "feat/x", "note", None).unwrap();
        let refused = store.delete_repository(one.id).unwrap_err();
        assert!(matches!(refused, StoreError::NotArchived(_)));
        assert!(refused.to_string().contains("not archived"));
        assert_eq!(store.repositories().unwrap().len(), 1);

        store.archive_repository(one.id).unwrap();
        store.delete_repository(one.id).unwrap();
        assert!(store.repositories().unwrap().is_empty());
        let notes: i64 = store
            .connection
            .query_row("SELECT COUNT(*) FROM task_notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(notes, 0);
        assert!(matches!(
            store.delete_repository(one.id),
            Err(StoreError::UnknownRepository(_))
        ));
    }

    #[test]
    fn adding_an_archived_path_restores_that_row() {
        let mut store = Store::open_in_memory().unwrap();
        let (one, _) = store.insert_repository("/r/one", "one").unwrap();
        let (two, _) = store.insert_repository("/r/two", "two").unwrap();
        store
            .set_task_note(one.id, "main", "still here", None)
            .unwrap();
        store.archive_repository(one.id).unwrap();

        let (back, registration) = store.insert_repository("/r/one", "one").unwrap();
        assert_eq!(registration, Registration::Restored);
        assert_eq!(back.id, one.id, "the same row, not a second one");
        assert_eq!(back.archived_at, None);
        assert!(back.position > two.position);
        assert_eq!(store.repositories().unwrap().len(), 2);
        assert_eq!(
            store.task_notes(one.id).unwrap()[0].description,
            "still here"
        );
    }

    #[test]
    fn task_notes_are_saved_updated_and_cleared() {
        let mut store = Store::open_in_memory().unwrap();
        let (repo, _) = store.insert_repository("/r/one", "one").unwrap();
        let (other, _) = store.insert_repository("/r/two", "two").unwrap();
        let note = store
            .set_task_note(
                repo.id,
                "feat/\u{65e5}\u{672c}",
                "first try",
                Some(TaskStatus::InProgress),
            )
            .unwrap()
            .unwrap();
        assert_eq!(note.status, Some(TaskStatus::InProgress));
        store
            .set_task_note(other.id, "feat/\u{65e5}\u{672c}", "elsewhere", None)
            .unwrap();
        store
            .set_task_note(
                repo.id,
                "feat/\u{65e5}\u{672c}",
                "second try",
                Some(TaskStatus::InReview),
            )
            .unwrap();
        let notes = store.task_notes(repo.id).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].description, "second try");
        assert_eq!(notes[0].status, Some(TaskStatus::InReview));
        assert!(
            store
                .set_task_note(repo.id, "feat/\u{65e5}\u{672c}", "  ", None)
                .unwrap()
                .is_none()
        );
        assert!(store.task_notes(repo.id).unwrap().is_empty());
        assert!(matches!(
            store.set_task_note(999, "x", "y", None),
            Err(StoreError::UnknownRepository(999))
        ));
        // Deleting a repository for good deletes its notes.
        store.archive_repository(other.id).unwrap();
        store.delete_repository(other.id).unwrap();
        let orphans: i64 = store
            .connection
            .query_row("SELECT COUNT(*) FROM task_notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(orphans, 0);
    }

    #[test]
    fn every_status_round_trips() {
        let mut store = Store::open_in_memory().unwrap();
        let (repo, _) = store.insert_repository("/r", "r").unwrap();
        for status in [
            TaskStatus::Todo,
            TaskStatus::InProgress,
            TaskStatus::InReview,
            TaskStatus::Blocked,
            TaskStatus::Done,
        ] {
            store.set_task_note(repo.id, "b", "", Some(status)).unwrap();
            assert_eq!(store.task_notes(repo.id).unwrap()[0].status, Some(status));
            // The text in the database is the same as what the page sends and receives.
            assert_eq!(serde_json::to_value(status).unwrap(), status.as_str());
            assert_eq!(
                serde_json::from_value::<TaskStatus>(status.as_str().into()).unwrap(),
                status
            );
        }
    }
}
