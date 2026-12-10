//! What changes what a person chose or wrote on a machine, never a repository: which
//! repositories are in the list, and which git and gh to run.

use std::path::Path;

use crate::repository::{self, Added, Repository};
use crate::tools::{self, Tool, ToolsReport};

use super::{Inner, locked};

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
}
