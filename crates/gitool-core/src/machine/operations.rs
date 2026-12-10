//! What changes repositories: fetch, pull, push, merge, opening a pull request, staging,
//! unstaging and committing, with their previews (which read only, but stand for the run that
//! follows) and a way to stop a run at its network step. Every run passes through the machine's
//! gate (see `gate`), so that a restart never cuts one off.

use std::path::Path;

use crate::operations::{
    self, Cancel, Context, Operation, Preview, PreviewAnswer, RunEvent, RunResult, Snapshot,
};
use crate::update::RunningOperation;

use super::{Inner, locked};

/// See the module comment. Holds no way to the machine's other methods.
#[derive(Clone, Copy)]
pub struct Operations<'a> {
    inner: &'a Inner,
}

impl<'a> Operations<'a> {
    pub(super) fn new(inner: &'a Inner) -> Self {
        Self { inner }
    }

    /// Where an operation runs: the repository's main checkout, or for one asked in a checkout
    /// (stage, unstage, commit) the checkout `folder` names, which must be one of the
    /// repository's own (see `operations::checkout_folder`).
    fn target(self, id: i64, folder: Option<&Path>) -> Result<String, String> {
        let path = self.inner.repository_path(id)?;
        let Some(folder) = folder else {
            return Ok(path);
        };
        operations::checkout_folder(&Context::current(), Path::new(&path), folder)
            .map(|found| found.display().to_string())
    }

    /// What each operation would do in a repository, side by side (the actions of a branch's
    /// menu, asked when it opens). Reads only.
    ///
    /// # Errors
    /// Fails when the repository is not registered, is archived or its folder is gone.
    pub fn previews(self, id: i64, operations: &[Operation]) -> Result<Vec<PreviewAnswer>, String> {
        let path = self.inner.repository_path(id)?;
        let pulls = self.inner.pull_requests.pulls(&path);
        Ok(operations::previews(
            &Context::current(),
            Path::new(&path),
            operations,
            pulls.as_deref(),
        ))
    }

    /// What one operation would do, to confirm (and, for a pull request, with its form).
    /// `folder` names the checkout of an operation asked in one (a commit). Reads only.
    ///
    /// # Errors
    /// Fails when the repository or the checkout cannot be asked about, or the preview cannot
    /// be made.
    pub fn preview(
        self,
        id: i64,
        operation: &Operation,
        folder: Option<&Path>,
    ) -> Result<Preview, String> {
        let path = self.target(id, folder)?;
        let pulls = self.inner.pull_requests.pulls(&path);
        operations::preview(
            &Context::current(),
            Path::new(&path),
            operation,
            pulls.as_deref(),
        )
        .map_err(|error| error.to_string())
    }

    /// Runs an operation after its preview: `expected` is the preview's snapshot, and the run
    /// refuses when the repository no longer matches it. What the commands print goes to
    /// `on_event` as it comes. `run` is the caller's own number for this run, for
    /// [`Operations::cancel`]; `folder` names the checkout of an operation asked in one, as for
    /// the preview. Until it ends, a restart waits (and says for what).
    ///
    /// # Errors
    /// Fails, running nothing, when the repository or the checkout cannot be asked about.
    pub fn run(
        self,
        id: i64,
        run: u32,
        operation: &Operation,
        expected: &Snapshot,
        folder: Option<&Path>,
        on_event: &mut dyn FnMut(RunEvent),
    ) -> Result<RunResult, String> {
        let path = self.target(id, folder)?;
        let _running = self.inner.gate.enter(RunningOperation::of(operation));
        let cancel = Cancel::new();
        let _stoppable = Stoppable::register(self.inner, run, &cancel);
        let pulls = self.inner.pull_requests.pulls(&path);
        let result = operations::run(
            &Context::current(),
            Path::new(&path),
            operation,
            expected,
            pulls.as_deref(),
            &cancel,
            on_event,
        );
        Ok(result)
    }

    /// Stages or unstages in the checkout `folder` of a repository without a confirmation: the
    /// preview and the run happen at once with that preview's snapshot (`operations::run_now`),
    /// refused when a file is no longer what the caller read (its fingerprint). Anything but a
    /// stage or an unstage is refused. Until it ends, a restart waits.
    ///
    /// # Errors
    /// Fails, running nothing, when the repository or the checkout cannot be asked about.
    pub fn run_now(
        self,
        id: i64,
        folder: &Path,
        operation: &Operation,
    ) -> Result<RunResult, String> {
        let path = self.target(id, Some(folder))?;
        let _running = self.inner.gate.enter(RunningOperation::of(operation));
        Ok(operations::run_now(
            &Context::current(),
            Path::new(&path),
            operation,
            &mut |_| {},
        ))
    }

    /// Stops a running operation at its network step (fetching, pushing); other steps run to
    /// their end. Nothing happens when the run is over.
    pub fn cancel(self, run: u32) {
        if let Some(cancel) = locked(&self.inner.runs).get(&run) {
            cancel.cancel();
        }
    }
}

/// A run that [`Operations::cancel`] can stop, until dropped (also when the run panics, as the
/// app's command used to forget it whatever became of the run).
struct Stoppable<'a> {
    inner: &'a Inner,
    run: u32,
}

impl<'a> Stoppable<'a> {
    fn register(inner: &'a Inner, run: u32, cancel: &Cancel) -> Self {
        locked(&inner.runs).insert(run, cancel.clone());
        Self { inner, run }
    }
}

impl Drop for Stoppable<'_> {
    fn drop(&mut self) {
        locked(&self.inner.runs).remove(&self.run);
    }
}
