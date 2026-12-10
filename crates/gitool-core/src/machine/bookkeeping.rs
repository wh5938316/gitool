//! What changes what a person chose or wrote on a machine, never a repository: which
//! repositories are in the list, the notes on branches, which session belongs to which branch
//! when placed by hand, where session records are looked for, and which git and gh to run.

use std::path::Path;

use crate::repository::{self, Added, Repository};
use crate::sessions::{self, SessionRoot, SessionRoots};
use crate::store::BranchNote;
use crate::tools::{self, Tool, ToolsReport};

use super::reads::describe_roots;
use super::{Inner, RecordKind, locked};

/// See the module comment. Holds no way to the machine's other methods.
#[derive(Clone, Copy)]
pub struct Bookkeeping<'a> {
    inner: &'a Inner,
}

impl<'a> Bookkeeping<'a> {
    pub(super) fn new(inner: &'a Inner) -> Self {
        Self { inner }
    }

    /// Registers the repository that `path` (any of its checkouts, or a folder inside one)
    /// belongs to; restores it when it is archived. The watcher follows.
    ///
    /// # Errors
    /// Fails when `path` is not in a git repository or the database cannot be written.
    pub fn add_repository(self, path: &Path) -> Result<Added, String> {
        let added = self
            .inner
            .with_store(|store| repository::add(store, path).map_err(|error| error.to_string()))?;
        self.inner.sync_watcher();
        self.inner.records_changed(RecordKind::Repositories);
        Ok(added)
    }

    /// Takes a repository out of the list, keeping its notes. Nothing on disk changes.
    ///
    /// # Errors
    /// Fails when the database cannot be written.
    pub fn archive_repository(self, id: i64) -> Result<Repository, String> {
        let archived = self.inner.with_store(|store| {
            store
                .archive_repository(id)
                .map(Repository::from)
                .map_err(|error| error.to_string())
        })?;
        self.inner.sync_watcher();
        self.inner.records_changed(RecordKind::Repositories);
        Ok(archived)
    }

    /// Puts an archived repository back in the list, with its notes.
    ///
    /// # Errors
    /// Fails when the database cannot be written.
    pub fn restore_repository(self, id: i64) -> Result<Repository, String> {
        let restored = self.inner.with_store(|store| {
            store
                .restore_repository(id)
                .map(Repository::from)
                .map_err(|error| error.to_string())
        })?;
        self.inner.sync_watcher();
        self.inner.records_changed(RecordKind::Repositories);
        Ok(restored)
    }

    /// Deletes an archived repository and its notes for good; refuses one that is not
    /// archived. Nothing on disk changes.
    ///
    /// # Errors
    /// Fails for a repository in the list, or when the database cannot be written.
    pub fn delete_repository(self, id: i64) -> Result<(), String> {
        self.inner.with_store(|store| {
            store
                .delete_repository(id)
                .map_err(|error| error.to_string())
        })?;
        self.inner.sync_watcher();
        self.inner.records_changed(RecordKind::Repositories);
        Ok(())
    }

    /// Uses `path` for `tool` from now on, after checking that it is that tool; `None` looks the
    /// tool up on PATH again. Stored, so it applies to later starts too. Repositories git could
    /// not read are tried again.
    ///
    /// # Errors
    /// Fails, changing nothing, when `path` is not that tool or the setting cannot be stored.
    pub fn set_tool_path(self, tool: Tool, path: Option<&str>) -> Result<ToolsReport, String> {
        // Checked, stored and installed as one step: the startup resolution may be installing
        // the login shell's answer at the same moment (see `tools::update`).
        let report = tools::update(|base| {
            let (environment, stored) =
                tools::choose_tool_path(base, tool, path).map_err(|error| error.to_string())?;
            let store = self.inner.store()?;
            locked(&store)
                .set_setting(tool.setting_key(), stored.as_deref())
                .map_err(|error| error.to_string())?;
            Ok::<_, String>(environment)
        })?;
        // Repositories the old git could not read may be readable now.
        self.inner.retry_unreadable();
        Ok(report)
    }

    /// Saves the note on a branch; an empty one clears it.
    ///
    /// # Errors
    /// Fails when the database cannot be written.
    pub fn set_branch_note(
        self,
        repository_id: i64,
        branch: &str,
        description: &str,
    ) -> Result<Option<BranchNote>, String> {
        let note = self.inner.with_store(|store| {
            store
                .set_branch_note(repository_id, branch, description)
                .map_err(|error| error.to_string())
        })?;
        self.inner.records_changed(RecordKind::Notes);
        Ok(note)
    }

    /// Assigns a session to a branch by hand; it then appears there and nowhere else.
    ///
    /// # Errors
    /// Fails for an unknown session or repository, an empty branch name, or when the database
    /// cannot be written.
    pub fn bind_session(
        self,
        session: i64,
        repository_id: i64,
        branch: &str,
    ) -> Result<(), String> {
        self.inner.with_store(|store| {
            sessions::bind(store, session, repository_id, branch).map_err(|error| error.to_string())
        })?;
        self.inner.records_changed(RecordKind::Bindings);
        Ok(())
    }

    /// Lets a session be placed by its directories and branches again.
    ///
    /// # Errors
    /// Fails when the database cannot be written.
    pub fn unbind_session(self, session: i64) -> Result<(), String> {
        self.inner.with_store(|store| {
            sessions::unbind(store, session).map_err(|error| error.to_string())
        })?;
        self.inner.records_changed(RecordKind::Bindings);
        Ok(())
    }

    /// Chooses the folders scanned for session records; `None` goes back to the defaults.
    /// Takes effect at the next scan. Answers the roots now in use, as
    /// [`super::Reads::session_roots`] does.
    ///
    /// # Errors
    /// Fails, changing nothing, for a folder that is not an absolute path, or when the database
    /// cannot be written.
    pub fn set_session_roots(
        self,
        roots: Option<Vec<SessionRoot>>,
    ) -> Result<SessionRoots, String> {
        let described = self.inner.with_store(|store| {
            sessions::set_roots(store, roots).map_err(|error| error.to_string())?;
            describe_roots(store, &self.inner.home)
        })?;
        self.inner.records_changed(RecordKind::SessionRoots);
        Ok(described)
    }
}
