//! Running an operation: check that the repository is what the preview saw, run the plan's
//! steps, and say how it ended.

use std::path::Path;

use super::index::Payload;
use super::inspect::{ScratchDir, inspect_with_payload};
use super::keep;
use super::plan::{IndexInput, fast_forward_step, folder_name, index_steps};
use super::{
    BranchState, Cancel, Context, CreatedPullRequest, FolderState, IndexAction, Operation, Outcome,
    Program, RunEvent, RunResult, Running, SignIn, Snapshot, Step, StepResult, plan, prompt_free,
    shell_quote,
};
use crate::git;
use crate::github::{self, PullRequest};
use crate::guard;
use crate::process::{self, Ended, Finished, Invocation};

pub(super) fn run(
    context: &Context,
    repository: &Path,
    operation: &Operation,
    expected: &Snapshot,
    pull_requests: Option<&[PullRequest]>,
    cancel: &Cancel,
    on_event: &mut dyn FnMut(RunEvent),
) -> RunResult {
    let mut runner = Runner {
        context,
        cancel,
        on_event,
        result: RunResult {
            operation: operation.clone(),
            outcome: Outcome::Done,
            message: String::new(),
            details: String::new(),
            steps: Vec::new(),
            pull_request: None,
            sign_in: None,
            commit: None,
        },
    };
    // Before git runs at all: a folder outside the temporary folder is not even read in
    // offline mode.
    if let Err(reason) = guard::check_repository(repository) {
        return runner.refuse(vec![reason], false);
    }
    // The main checkout, whichever checkout was named: one repository is one claim, and the
    // offline guard looks at the repository itself.
    let main = match git::output_in(
        context.environment(),
        repository,
        &["worktree", "list", "--porcelain", "-z"],
    )
    .and_then(|raw| crate::worktree::parse_worktree_list(&raw))
    {
        Ok(list) => list
            .first()
            .map_or_else(|| repository.to_path_buf(), |main| main.path.clone().into()),
        Err(error) => return runner.refuse(vec![error.to_string()], true),
    };
    if let Err(reason) = guard::check_repository(&main) {
        return runner.refuse(vec![reason], false);
    }
    let Some(_running) = Running::claim(&main) else {
        return runner.refuse(
            vec!["another operation is running in this repository; wait for it to end".to_owned()],
            false,
        );
    };
    let (fresh, payload) = match inspect_with_payload(context, repository, operation, pull_requests)
    {
        Ok(fresh) => fresh,
        Err(error) => return runner.refuse(vec![error.to_string()], true),
    };
    if &fresh != expected {
        return runner.refuse(differences(expected, &fresh), true);
    }
    let preview = plan(operation, fresh);
    if !preview.blockers.is_empty() {
        return runner.refuse(preview.blockers, false);
    }
    let snapshot = &preview.expected;
    match operation {
        Operation::Fetch => runner.fetch(&preview.steps),
        Operation::Pull { keep_changes, .. } => {
            runner.pull(repository, snapshot, &preview.steps, *keep_changes);
        }
        Operation::Push { .. } => runner.push(snapshot, &preview.steps),
        Operation::Merge { .. } => runner.merge(snapshot, &preview.steps),
        Operation::OpenPullRequest { form, .. } => {
            let body = form
                .as_ref()
                .or(preview.form.as_ref())
                .map(|form| form.body.clone())
                .unwrap_or_default();
            runner.pull_request(&preview.steps, body);
        }
        Operation::Stage { .. } | Operation::Unstage { .. } => {
            runner.index(snapshot, &payload, &preview.steps);
        }
        Operation::Commit { message } => match message.as_deref() {
            Some(message) => runner.commit(snapshot, &preview.steps, message),
            None => {
                return runner.refuse(vec!["the commit needs a message".to_owned()], false);
            }
        },
    }
    runner.result
}

struct Runner<'a> {
    context: &'a Context,
    cancel: &'a Cancel,
    on_event: &'a mut dyn FnMut(RunEvent),
    result: RunResult,
}

/// How a step went, for deciding what comes next.
enum StepEnd {
    Succeeded(Finished),
    /// It ran and failed, timed out or could not be started; the result is already set.
    Stopped(Option<Finished>),
}

fn index(step: usize) -> u32 {
    u32::try_from(step).unwrap_or(u32::MAX)
}

impl Runner<'_> {
    fn refuse(mut self, reasons: Vec<String>, changed: bool) -> RunResult {
        self.result.message = if changed {
            "The repository changed since the preview; nothing was run. Look at the preview again."
                .to_owned()
        } else {
            format!("Nothing was run: {}.", reasons.join("; "))
        };
        self.result.outcome = Outcome::Refused { reasons, changed };
        self.result
    }

    fn done(&mut self, message: String, details: String) {
        self.result.outcome = Outcome::Done;
        self.result.message = message;
        self.result.details = details;
    }

    fn failed(&mut self, message: String, details: String, restored: Option<bool>) {
        self.result.outcome = Outcome::Failed { restored };
        self.result.message = message;
        self.result.details = details;
    }

    fn skip(&mut self, at: usize, step: &Step, reason: &str) {
        (self.on_event)(RunEvent::Skipped {
            index: index(at),
            reason: reason.to_owned(),
        });
        self.result.steps.push(StepResult {
            display: step.display.clone(),
            folder: step.folder.clone(),
            code: None,
            skipped: true,
            timed_out: false,
            cancelled: false,
        });
    }

    /// Runs one step, streaming its output. A step that does not succeed sets the result
    /// (failed or cancelled, with the program's words) before this returns.
    fn step(&mut self, at: usize, step: &Step, input: Option<Vec<u8>>) -> StepEnd {
        (self.on_event)(RunEvent::Started {
            index: index(at),
            display: step.display.clone(),
        });
        let folder = Path::new(&step.folder);
        let command = match step.program {
            Program::Git => git::step_command(self.context.environment(), folder)
                .map(|mut command| {
                    prompt_free(&mut command);
                    command.args(&step.args);
                    command
                })
                .map_err(|error| error.to_string()),
            Program::Gh => github::gh_command(self.context, folder).map(|mut command| {
                command.args(&step.args);
                command
            }),
        };
        let limit = if step.network {
            self.context.limits.network
        } else {
            self.context.limits.local
        };
        let finished = command.and_then(|command| {
            let on_event = &mut *self.on_event;
            process::run(
                Invocation {
                    command,
                    input,
                    timeout: limit,
                    cancel: step.network.then_some(self.cancel),
                },
                &mut |line| {
                    on_event(RunEvent::Output {
                        index: index(at),
                        line,
                    });
                },
            )
            .map_err(|error| format!("could not start {}: {error}", step.display))
        });
        let finished = match finished {
            Ok(finished) => finished,
            Err(reason) => {
                (self.on_event)(RunEvent::Ended {
                    index: index(at),
                    code: None,
                });
                self.result.steps.push(StepResult {
                    display: step.display.clone(),
                    folder: step.folder.clone(),
                    code: None,
                    skipped: false,
                    timed_out: false,
                    cancelled: false,
                });
                self.failed(
                    format!("{} could not run.", command_name(step)),
                    reason,
                    None,
                );
                return StepEnd::Stopped(None);
            }
        };
        (self.on_event)(RunEvent::Ended {
            index: index(at),
            code: finished.code(),
        });
        self.result.steps.push(StepResult {
            display: step.display.clone(),
            folder: step.folder.clone(),
            code: finished.code(),
            skipped: false,
            timed_out: finished.ended == Ended::TimedOut,
            cancelled: finished.ended == Ended::Cancelled,
        });
        if finished.succeeded() {
            return StepEnd::Succeeded(finished);
        }
        let words = finished.words();
        match finished.ended {
            Ended::Cancelled => {
                self.result.outcome = Outcome::Cancelled;
                self.result.message = format!("{} stopped at your request.", command_name(step));
                self.result.details = words;
            }
            Ended::TimedOut => self.failed(
                format!(
                    "{} did not finish within {} s and was stopped.",
                    command_name(step),
                    limit.as_secs()
                ),
                words,
                None,
            ),
            Ended::Exited(_)
                if step.network && step.program == Program::Git && needs_sign_in(&words) =>
            {
                self.failed(
                    "git could not sign in to the remote. It asks for a password, a passphrase or whether to trust a new host only at a terminal, and there is none here. Run the command below once in a terminal, then try again.".to_owned(),
                    words,
                    None,
                );
                self.result.sign_in = Some(sign_in(&step.display, &step.folder));
            }
            Ended::Exited(_) => self.failed(format!("{} failed.", command_name(step)), words, None),
        }
        StepEnd::Stopped(Some(finished))
    }

    fn fetch(&mut self, steps: &[Step]) {
        let Some(step) = steps.first() else { return };
        if let StepEnd::Succeeded(finished) = self.step(0, step, None) {
            self.done("Fetched every remote.".to_owned(), finished.words());
        }
    }

    fn is_ancestor(&self, repository: &Path, ancestor: &str, descendant: &str) -> Option<bool> {
        let (Ok(ancestor), Ok(descendant)) = (
            git::checked_revision(ancestor),
            git::checked_revision(descendant),
        ) else {
            return None;
        };
        let output = git::status_in(
            self.context.environment(),
            repository,
            &["merge-base", "--is-ancestor", ancestor, descendant],
        )
        .ok()?;
        match output.status.code() {
            Some(0) => Some(true),
            Some(1) => Some(false),
            _ => None,
        }
    }

    fn pull(&mut self, repository: &Path, snapshot: &Snapshot, steps: &[Step], keep: bool) {
        let Some(branch) = &snapshot.branch else {
            return;
        };
        let Some(upstream) = &branch.upstream else {
            return;
        };
        let name = &branch.name;
        let mut at = 0;
        if upstream.remote != "." {
            let Some(fetch) = steps.first() else { return };
            if let StepEnd::Stopped(_) = self.step(0, fetch, None) {
                return;
            }
            at = 1;
        }
        let Some(fast_forward) = steps.get(at) else {
            return;
        };
        // What the fetch brought decides whether there is anything to do.
        let reader = Reader::new(self.context, repository);
        let now_tip = reader.tip(&format!("refs/heads/{name}"));
        let upstream_tip = reader.tip(&upstream.tracking_ref);
        if now_tip.as_deref() != Some(branch.tip.as_str()) {
            self.skip(at, fast_forward, "the branch moved while fetching");
            self.result.outcome = Outcome::Refused {
                reasons: vec![format!("{name} moved while fetching")],
                changed: true,
            };
            self.result.message =
                format!("{name} moved while its upstream was fetched; nothing else was done.");
            return;
        }
        let Some(upstream_tip) = upstream_tip else {
            self.skip(at, fast_forward, "the upstream is gone");
            self.failed(
                format!(
                    "{} is gone after the fetch; nothing was pulled.",
                    upstream.name
                ),
                String::new(),
                None,
            );
            return;
        };
        if upstream_tip == branch.tip {
            self.skip(at, fast_forward, "already up to date");
            self.done(
                format!("{name} is already up to date with {}.", upstream.name),
                String::new(),
            );
            return;
        }
        match (
            self.is_ancestor(repository, &branch.tip, &upstream_tip),
            self.is_ancestor(repository, &upstream_tip, &branch.tip),
        ) {
            (Some(true), _) => {}
            (_, Some(true)) => {
                self.skip(at, fast_forward, "the branch is ahead");
                self.done(
                    format!(
                        "Nothing to pull: {name} has everything {} has, and more.",
                        upstream.name
                    ),
                    String::new(),
                );
                return;
            }
            _ => {
                self.skip(at, fast_forward, "diverged");
                self.result.outcome = Outcome::Refused {
                    reasons: vec![format!(
                        "{name} and {} have diverged: each has commits the other does not",
                        upstream.name
                    )],
                    changed: false,
                };
                self.result.message = format!(
                    "{name} and {} have diverged, so there is no fast-forward; nothing was merged or rebased. {} now shows what the remote has.",
                    upstream.name, upstream.name
                );
                return;
            }
        }
        if keep {
            self.pull_keeping(snapshot, branch, at, fast_forward, &upstream_tip);
            return;
        }
        // The planned step, for the tip the run checked.
        let step = fast_forward_step(snapshot, branch, &upstream.tracking_ref);
        debug_assert_eq!(&step, fast_forward);
        if let StepEnd::Succeeded(finished) = self.step(at, fast_forward, None) {
            let place = branch.folder.as_ref().map_or_else(String::new, |folder| {
                format!(" in {}", folder_name(&folder.path))
            });
            self.done(
                format!("{name} moved forward to {}{place}.", upstream.name),
                finished.words(),
            );
        } else if branch.folder.is_some() {
            self.result.message.push_str(
                " git stops before changing anything when a fast-forward would overwrite uncommitted changes.",
            );
        }
    }

    /// The fast-forward that keeps the uncommitted changes (see `keep`), at step `at`: only to
    /// the commit the preview worked them out against, and then a look at where the changes
    /// ended up, since git exits 0 when putting them back conflicts.
    fn pull_keeping(
        &mut self,
        snapshot: &Snapshot,
        branch: &BranchState,
        at: usize,
        step: &Step,
        upstream_tip: &str,
    ) {
        let (Some(folder), Some(upstream), Some(state)) =
            (&branch.folder, &branch.upstream, &snapshot.fast_forward)
        else {
            return;
        };
        let name = &branch.name;
        let shown = folder_name(&folder.path);
        if upstream_tip != state.target {
            self.skip(at, step, "the upstream moved on since the preview");
            self.result.outcome = Outcome::Refused {
                reasons: vec![format!(
                    "{} has commits the preview did not see",
                    upstream.name
                )],
                changed: true,
            };
            self.result.message = format!(
                "{} had moved on since the last fetch, so whether your changes would go back cleanly is not known; nothing in {shown} was changed. Look at the preview again.",
                upstream.name
            );
            return;
        }
        debug_assert_eq!(&keep::step(name, &folder.path, &state.target), step);
        let reader = Reader::new(self.context, Path::new(&folder.path));
        let stash_before = reader.stash_top();
        let ended = self.step(at, step, None);
        let succeeded = matches!(ended, StepEnd::Succeeded(_));
        if let StepEnd::Succeeded(finished) = &ended {
            self.result.details = finished.words();
        }
        // Where the changes ended up: git's exit code does not say. (Moved: the fast-forward
        // happened; a hook may have moved the branch further.)
        let moved = reader
            .tip(&format!("refs/heads/{name}"))
            .is_some_and(|now| now != branch.tip);
        let pending = reader.output(&[
            "rev-parse",
            "--quiet",
            "--verify",
            "MERGE_AUTOSTASH^{commit}",
        ]);
        // A stash entry this run made: the autostash, whose first parent is the old tip.
        let stashed = reader
            .stash_top()
            .filter(|now| Some(now) != stash_before.as_ref())
            .filter(|now| {
                reader
                    .parents(now)
                    .is_some_and(|parents| parents.first() == Some(&branch.tip))
            });
        let unmerged = reader.unmerged();
        let short = |id: &str| id[..id.len().min(12)].to_owned();
        let forward = format!("{name} moved forward to {} in {shown}", upstream.name);
        let before = if succeeded {
            String::new()
        } else {
            format!("{} ", self.result.message)
        };
        if let Some(pending) = pending {
            let what = if moved {
                format!("{forward}, but your uncommitted changes were not put back")
            } else {
                "Your uncommitted changes were set aside and not put back".to_owned()
            };
            self.failed(
                format!(
                    "{before}{what}: git keeps them in MERGE_AUTOSTASH (commit {}), not in the files. In a terminal in {shown}, git merge --quit moves them to the stash list, and git stash pop puts them back.",
                    short(&pending)
                ),
                self.result.details.clone(),
                Some(false),
            );
        } else if !unmerged.is_empty() || stashed.is_some() {
            let kept = stashed.as_deref().map_or_else(String::new, |id| {
                format!(" (commit {}, named autostash)", short(id))
            });
            let what = if unmerged.is_empty() {
                format!(
                    "your changes were not put back: git kept them in the stash{kept}; git stash pop in a terminal in {shown} puts them back."
                )
            } else {
                format!(
                    "putting your changes back conflicted in {}. git marked the conflicts in those files and kept your changes in the stash as well{kept}: resolve the conflicts in an editor and mark them resolved (git add), then drop that stash entry once nothing in it is needed.",
                    keep::files_in_words(&unmerged)
                )
            };
            let message = if moved {
                format!("{before}{forward}, but {what}")
            } else {
                format!("{before}{name} did not move, and {what}")
            };
            self.failed(message, self.result.details.clone(), Some(false));
        } else if succeeded {
            let mut message = format!("{forward}; your uncommitted changes were put back.");
            if !state.staged.is_empty() {
                message.push_str(&format!(
                    " What was staged in {} is no longer staged; stage it again.",
                    keep::files_in_words(&state.staged)
                ));
            }
            self.done(message, self.result.details.clone());
        } else if moved {
            self.done(
                format!(
                    "{forward}, and your uncommitted changes were put back, but git was stopped or failed afterwards (in a post-merge hook, perhaps)."
                ),
                self.result.details.clone(),
            );
        } else {
            // Set aside and put back on the same commit, or never set aside: as before.
            self.result.outcome = Outcome::Failed {
                restored: Some(true),
            };
        }
    }

    fn push(&mut self, snapshot: &Snapshot, steps: &[Step]) {
        let (Some(branch), Some(target)) = (&snapshot.branch, &snapshot.push) else {
            return;
        };
        let Some(step) = steps.first() else { return };
        let remote = target.remote.as_deref().unwrap_or_default();
        let shown = format!(
            "{remote}/{}",
            target
                .remote_ref
                .strip_prefix("refs/heads/")
                .unwrap_or(&target.remote_ref)
        );
        match self.step(0, step, None) {
            StepEnd::Succeeded(finished) => {
                let upstream = if target.set_upstream {
                    format!("; {shown} is now its upstream")
                } else {
                    String::new()
                };
                self.done(
                    format!("Pushed {} to {shown}{upstream}.", branch.name),
                    finished.words(),
                );
            }
            StepEnd::Stopped(Some(finished)) if finished.code().is_some() => {
                if let Some(reason) = push_rejection(&finished, &branch.name, &shown) {
                    self.result.message = reason;
                }
            }
            StepEnd::Stopped(_) => {}
        }
    }

    fn merge(&mut self, snapshot: &Snapshot, steps: &[Step]) {
        let (Some(branch), Some(receiving)) = (&snapshot.branch, &snapshot.receiving) else {
            return;
        };
        let Some(folder) = &receiving.folder else {
            return;
        };
        let Some(step) = steps.first() else { return };
        let shown = folder_name(&folder.path);
        let finished = match self.step(0, step, None) {
            StepEnd::Succeeded(finished) => {
                self.done(
                    format!("Merged {} into {} in {shown}.", branch.name, receiving.name),
                    finished.words(),
                );
                return;
            }
            StepEnd::Stopped(finished) => finished,
        };
        let words = self.result.details.clone();
        let reader = Reader::new(self.context, Path::new(&folder.path));
        // Stopped after the merge commit was made (a post-merge hook past the time limit):
        // the merge is done, and undoing it is not this run's business.
        let now_tip = reader.tip(&format!("refs/heads/{}", receiving.name));
        if now_tip.as_deref() != Some(receiving.tip.as_str())
            && let Some(now_tip) = &now_tip
            && reader.parents(now_tip).as_deref()
                == Some(&[receiving.tip.clone(), branch.tip.clone()][..])
        {
            self.done(
                format!(
                    "Merged {} into {} in {shown}, but git was stopped afterwards (a hook ran past the time limit).",
                    branch.name, receiving.name
                ),
                words,
            );
            return;
        }
        let restored = self.restore_merge(folder, receiving);
        let stopped = finished
            .as_ref()
            .is_some_and(|finished| finished.ended == Ended::TimedOut);
        let what = if stopped {
            "The merge did not finish in time and was stopped"
        } else {
            "The merge failed"
        };
        let message = match &restored {
            Ok(()) => format!("{what}; {shown} was put back exactly as it was."),
            Err(left) => format!("{what}, and {shown} could not be put back: {left}."),
        };
        self.failed(message, words, Some(restored.is_ok()));
    }

    /// After a failed merge: aborts it if git left one under way, then checks that the folder
    /// is as the run found it (the receiving branch checked out at its old tip, no merge under
    /// way, no change to any tracked file). Says what is left when it is not.
    fn restore_merge(
        &mut self,
        folder: &FolderState,
        receiving: &BranchState,
    ) -> Result<(), String> {
        let path = Path::new(&folder.path);
        let reader = Reader::new(self.context, path);
        if reader.merge_in_progress() {
            let abort = Step::new(
                Program::Git,
                &folder.path,
                vec!["merge".into(), "--abort".into()],
                false,
            );
            let at = self.result.steps.len();
            let details = self.result.details.clone();
            let message = self.result.message.clone();
            let outcome = self.result.outcome.clone();
            let ended = self.step(at, &abort, None);
            // The abort's own result must not replace the merge's.
            self.result.details = details;
            self.result.message = message;
            self.result.outcome = outcome;
            if let StepEnd::Stopped(finished) = ended {
                return Err(format!(
                    "git merge --abort failed: {}",
                    finished
                        .map(|finished| finished.words())
                        .unwrap_or_default()
                ));
            }
        }
        let mut left = Vec::new();
        if reader.merge_in_progress() {
            left.push("a merge is still under way".to_owned());
        }
        if reader.head_branch().as_deref() != Some(receiving.name.as_str()) {
            left.push(format!("{} is no longer checked out there", receiving.name));
        }
        if reader
            .tip(&format!("refs/heads/{}", receiving.name))
            .as_deref()
            != Some(receiving.tip.as_str())
        {
            left.push(format!("{} moved", receiving.name));
        }
        match reader.tracked_changes() {
            Some(false) => {}
            Some(true) => left.push("tracked files differ from before".to_owned()),
            None => left.push("its status could not be read".to_owned()),
        }
        if left.is_empty() {
            Ok(())
        } else {
            Err(left.join(", "))
        }
    }

    fn pull_request(&mut self, steps: &[Step], body: String) {
        let mut pushed = false;
        for (at, step) in steps.iter().enumerate() {
            let input = (step.program == Program::Gh).then(|| body.clone().into_bytes());
            match self.step(at, step, input) {
                StepEnd::Succeeded(finished) => {
                    if step.program == Program::Git {
                        pushed = true;
                        continue;
                    }
                    let stdout = String::from_utf8_lossy(&finished.stdout);
                    let created = created_pull_request(&stdout);
                    let message = match &created {
                        Some(created) => format!("Opened pull request #{}.", created.number),
                        None => "gh says the pull request was opened.".to_owned(),
                    };
                    self.result.pull_request = created;
                    self.done(message, finished.words());
                }
                StepEnd::Stopped(finished) => {
                    if step.program == Program::Gh {
                        let mut message = if finished.as_ref().and_then(Finished::code) == Some(4) {
                            self.result.sign_in = Some(sign_in("gh auth login", &step.folder));
                            "gh is not logged in to GitHub. Run the command below once in a terminal, then try again."
                                .to_owned()
                        } else {
                            "gh could not open the pull request.".to_owned()
                        };
                        if pushed {
                            message.push_str(" The branch was pushed.");
                        }
                        if !matches!(self.result.outcome, Outcome::Cancelled) {
                            self.result.message = message;
                        }
                    }
                    return;
                }
            }
        }
    }
}

impl Runner<'_> {
    /// A stage or unstage: the planned steps, each with its input from the run's own read.
    fn index(&mut self, snapshot: &Snapshot, payload: &Payload, steps: &[Step]) {
        let planned = index_steps(snapshot);
        debug_assert_eq!(
            planned.iter().map(|(step, _)| step).collect::<Vec<_>>(),
            steps.iter().collect::<Vec<_>>()
        );
        let summaries: Vec<&str> = snapshot
            .index_changes
            .iter()
            .filter(|change| change.action != IndexAction::Nothing)
            .map(|change| change.summary.as_str())
            .collect();
        if planned.is_empty() {
            self.done("Nothing to change.".to_owned(), String::new());
            return;
        }
        let blobs: Vec<&[u8]> = snapshot
            .index_changes
            .iter()
            .zip(&payload.blobs)
            .filter(|(change, _)| matches!(change.action, IndexAction::Write { .. }))
            .map(|(_, blob)| blob.as_deref().unwrap_or_default())
            .collect();
        // The ids of the new versions, as the write printed them, in the snapshot's order.
        let mut written: Vec<String> = Vec::new();
        let mut last_words = String::new();
        for (at, (step, input)) in planned.iter().enumerate() {
            // Several new versions go to git as files of their own; the folder goes when the
            // run ends.
            let scratch;
            let bytes = match input {
                IndexInput::Blobs if blobs.len() == 1 => blobs[0].to_vec(),
                IndexInput::Blobs => {
                    scratch = match blob_files(&blobs) {
                        Ok(scratch) => scratch,
                        Err(error) => {
                            self.failed(
                                "The new versions could not be put in the temporary folder."
                                    .to_owned(),
                                error.to_string(),
                                None,
                            );
                            return;
                        }
                    };
                    scratch.1.clone()
                }
                IndexInput::IndexInfo => index_info(snapshot, payload, &written),
                IndexInput::FolderPaths => folder_paths(snapshot, payload),
            };
            match self.step(at, step, Some(bytes)) {
                StepEnd::Succeeded(finished) => {
                    if *input == IndexInput::Blobs {
                        written = String::from_utf8_lossy(&finished.stdout)
                            .lines()
                            .map(str::to_owned)
                            .collect();
                        if written.len() != blobs.len() {
                            self.failed(
                                "git hash-object did not name every new version.".to_owned(),
                                finished.words(),
                                None,
                            );
                            return;
                        }
                    }
                    last_words = finished.words();
                }
                StepEnd::Stopped(_) => {
                    if at > 0 {
                        self.result.message.push_str(
                            " The steps before it were done; read the file again to see where it stands.",
                        );
                    }
                    return;
                }
            }
        }
        self.done(format!("{}.", summaries.join("; ")), last_words);
    }

    /// A commit, with the message on stdin.
    fn commit(&mut self, snapshot: &Snapshot, steps: &[Step], message: &str) {
        let (Some(checkout), Some(step)) = (&snapshot.checkout, steps.first()) else {
            return;
        };
        let Some(folder) = &checkout.folder else {
            return;
        };
        let branch = checkout.branch.clone().unwrap_or_default();
        let reader = Reader::new(self.context, Path::new(folder));
        let ended = self.step(0, step, Some(message.as_bytes().to_vec()));
        let now = reader.output(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
        let moved = now.is_some() && now != checkout.head;
        match ended {
            StepEnd::Succeeded(finished) => {
                let Some(id) = now.filter(|_| moved) else {
                    self.failed(
                        "git commit ended without making a commit.".to_owned(),
                        finished.words(),
                        None,
                    );
                    return;
                };
                self.done(
                    format!("Committed {} to {branch}.", &id[..id.len().min(7)]),
                    finished.words(),
                );
                self.result.commit = Some(id);
            }
            StepEnd::Stopped(_) if moved => {
                // The commit was made and something after it (a post-commit hook) failed or
                // ran past the time limit.
                let id = now.unwrap_or_default();
                let words = self.result.details.clone();
                self.done(
                    format!(
                        "Committed {} to {branch}, but git was stopped or failed afterwards (in a post-commit hook, perhaps).",
                        &id[..id.len().min(7)]
                    ),
                    words,
                );
                self.result.commit = Some(id);
            }
            StepEnd::Stopped(_) => {
                if matches!(self.result.outcome, Outcome::Failed { .. }) {
                    self.result.message = format!(
                        "{} No commit was made; a hook may have changed files or what is staged.",
                        self.result.message
                    );
                }
            }
        }
    }
}

/// Several new versions as files in a folder of their own under the temporary folder, and
/// their paths one per line, for `git hash-object --stdin-paths`.
fn blob_files(blobs: &[&[u8]]) -> std::io::Result<(ScratchDir, Vec<u8>)> {
    let scratch = ScratchDir::new()?;
    let mut paths = Vec::new();
    for (at, blob) in blobs.iter().enumerate() {
        let path = scratch.0.join(format!("version-{at}"));
        std::fs::write(&path, blob)?;
        paths.extend_from_slice(path.as_os_str().as_encoded_bytes());
        paths.push(b'\n');
    }
    Ok((scratch, paths))
}

/// The paths of the files a stage takes from the folder, NUL-terminated.
fn folder_paths(snapshot: &Snapshot, payload: &Payload) -> Vec<u8> {
    let mut bytes = Vec::new();
    for (at, change) in snapshot.index_changes.iter().enumerate() {
        if change.action == IndexAction::FromFolder {
            bytes.extend_from_slice(&payload.paths[at]);
            bytes.push(0);
        }
    }
    bytes
}

/// The `--index-info -z` entries of a stage or unstage: `<mode> <id>\t<path>`, a mode of 0 to
/// remove; new versions with the ids `written` holds, in order.
fn index_info(snapshot: &Snapshot, payload: &Payload, written: &[String]) -> Vec<u8> {
    let mut bytes = Vec::new();
    // As long as the repository's object ids: 40 for SHA-1, 64 for SHA-256.
    let zeros = snapshot
        .checkout
        .as_ref()
        .map_or(40, |checkout| checkout.base.len());
    let mut new_ids = written.iter();
    for (at, change) in snapshot.index_changes.iter().enumerate() {
        let entry = match &change.action {
            IndexAction::Set { mode, blob } => format!("{mode} {blob}\t"),
            IndexAction::Write { mode, .. } => {
                format!("{mode} {}\t", new_ids.next().map_or("", String::as_str))
            }
            IndexAction::Remove => format!("0 {}\t", "0".repeat(zeros)),
            IndexAction::Nothing | IndexAction::FromFolder => continue,
        };
        bytes.extend_from_slice(entry.as_bytes());
        bytes.extend_from_slice(&payload.paths[at]);
        bytes.push(0);
    }
    bytes
}

/// A step's command in two or three words, for messages: `git push`, `gh pr create` (the
/// whole line is in the commands and the output).
fn command_name(step: &Step) -> String {
    let program = match step.program {
        Program::Git => "git",
        Program::Gh => "gh",
    };
    let mut words = vec![program];
    let mut args = step.args.iter();
    while let Some(arg) = args.next() {
        if arg == "-c" {
            args.next();
        } else if !arg.starts_with('-') {
            words.push(arg);
            if step.program == Program::Git || words.len() == 3 {
                break;
            }
        }
    }
    words.join(" ")
}

/// Whether git's words say it failed for want of a terminal to sign in at: a password or
/// user name it could not ask for, an SSH key or host it could not confirm. Running the
/// command once in a terminal answers these and lets a credential helper or the SSH agent
/// remember the answer.
fn needs_sign_in(words: &str) -> bool {
    const SIGNS: [&str; 9] = [
        "terminal prompts disabled",
        "could not read username",
        "could not read password",
        "authentication failed",
        "invalid username or password",
        "permission denied (publickey",
        "host key verification failed",
        "agent refused operation",
        "askpass",
    ];
    let words = words.to_lowercase();
    SIGNS.iter().any(|sign| words.contains(sign))
}

fn sign_in(display: &str, folder: &str) -> SignIn {
    SignIn {
        display: display.to_owned(),
        folder: folder.to_owned(),
        command: format!("cd {} && {display}", shell_quote(folder)),
    }
}

/// Why git refused a push, in plain words, from `--porcelain` output: a line starting with
/// `!` whose summary names the reason.
fn push_rejection(finished: &Finished, name: &str, shown: &str) -> Option<String> {
    let stdout = String::from_utf8_lossy(&finished.stdout);
    let line = stdout.lines().find(|line| line.starts_with('!'))?;
    let summary = line.split('\t').nth(2).unwrap_or_default();
    if summary.contains("fetch first") || summary.contains("non-fast-forward") {
        return Some(format!(
            "{shown} has commits {name} does not have (pushed since the last fetch), so the remote refused the push and nothing changed. Fetch, then pull {name} if it fast-forwards; gitool never forces a push."
        ));
    }
    Some(format!(
        "The remote refused the push of {name} to {shown}: {}.",
        summary.trim()
    ))
}

/// The pull request `gh pr create` printed: its URL on a line of its own, `/pull/<n>` at the
/// end.
fn created_pull_request(stdout: &str) -> Option<CreatedPullRequest> {
    stdout.lines().rev().find_map(|line| {
        let url = github::checked_url(line.trim()).ok()?;
        let number = url.trim_end_matches('/').rsplit('/').next()?.parse().ok()?;
        url.contains("/pull/").then(|| CreatedPullRequest {
            number,
            url: url.to_owned(),
        })
    })
}

/// What changed between the preview and the run, in plain words.
fn differences(before: &Snapshot, now: &Snapshot) -> Vec<String> {
    let mut said = Vec::new();
    if before.repository != now.repository {
        said.push("the repository is another one".to_owned());
    }
    if before.remotes != now.remotes {
        said.push("the remotes changed".to_owned());
    }
    for (role, was, is) in [
        ("", &before.branch, &now.branch),
        ("receiving ", &before.receiving, &now.receiving),
    ] {
        match (was, is) {
            (Some(was), Some(is)) => said.extend(branch_differences(role, was, is)),
            (None, None) => {}
            _ => said.push(format!("the {role}branch changed")),
        }
    }
    if before.base != now.base {
        said.push("the branch tasks are compared with changed".to_owned());
    }
    if before.merge != now.merge && said.is_empty() {
        said.push("what the merge would do changed".to_owned());
    }
    if before.push != now.push && said.is_empty() {
        said.push("where the push would go changed".to_owned());
    }
    if before.fast_forward != now.fast_forward && said.is_empty() {
        let in_the_way = |snapshot: &Snapshot| {
            snapshot
                .fast_forward
                .as_ref()
                .map(|state| state.overwritten.clone())
                .unwrap_or_default()
        };
        said.push(if in_the_way(before) == in_the_way(now) {
            "the uncommitted changes the pull would keep changed".to_owned()
        } else {
            "which uncommitted changes stand in the pull's way changed".to_owned()
        });
    }
    if before.open_pull_request != now.open_pull_request {
        said.push("the branch's pull request on GitHub changed".to_owned());
    }
    said.extend(checkout_differences(before, now));
    if said.is_empty() {
        said.push("the repository changed since the preview".to_owned());
    }
    said
}

/// What changed in the checkout a stage, unstage or commit works in.
fn checkout_differences(before: &Snapshot, now: &Snapshot) -> Vec<String> {
    let mut said = Vec::new();
    match (&before.checkout, &now.checkout) {
        (Some(was), Some(is)) => {
            if was.folder != is.folder {
                said.push("the folder is another one".to_owned());
            }
            if was.head != is.head {
                said.push("HEAD moved (a commit was made, or another one checked out)".to_owned());
            }
            if was.branch != is.branch {
                said.push("another branch is checked out".to_owned());
            }
            if was.in_progress != is.in_progress {
                said.push(match &is.in_progress {
                    Some(what) => format!("{what} started"),
                    None => "what was under way ended".to_owned(),
                });
            }
            if was.conflict_count != is.conflict_count || was.conflicts != is.conflicts {
                said.push("the unresolved conflicts changed".to_owned());
            }
        }
        (None, None) => {}
        _ => said.push("the checkout changed".to_owned()),
    }
    for (was, is) in before.index_changes.iter().zip(&now.index_changes) {
        if was != is {
            said.push(format!("{} changed since it was read", was.path));
        }
    }
    if before.index_changes.len() != now.index_changes.len() {
        said.push("the files asked for changed".to_owned());
    }
    match (&before.commit, &now.commit) {
        (Some(was), Some(is)) => {
            if was.index_key != is.index_key || was.files != is.files {
                said.push("what is staged changed".to_owned());
            }
            if (&was.author, &was.committer, &was.identity_problem)
                != (&is.author, &is.committer, &is.identity_problem)
            {
                said.push("the identity a commit is recorded with changed".to_owned());
            }
            if was.signing != is.signing {
                said.push("whether commits are signed changed".to_owned());
            }
            if was.hooks != is.hooks {
                said.push("the hooks that run changed".to_owned());
            }
        }
        (None, None) => {}
        _ => said.push("what a commit would do changed".to_owned()),
    }
    said
}

fn branch_differences(role: &str, was: &BranchState, is: &BranchState) -> Vec<String> {
    let mut said = Vec::new();
    let name = &was.name;
    if was.tip != is.tip {
        said.push(format!("{role}{name} moved"));
    }
    // How far apart the two are follows from the tips; only the upstream's own tip and
    // where it points count here.
    match (&was.upstream, &is.upstream) {
        (Some(a), Some(b)) => {
            if (&a.name, &a.remote, &a.merge_ref, &a.tracking_ref)
                != (&b.name, &b.remote, &b.merge_ref, &b.tracking_ref)
            {
                said.push(format!("{name}'s upstream changed"));
            } else if a.tip != b.tip {
                said.push(format!("{} moved", a.name));
            }
        }
        (None, None) => {}
        _ => said.push(format!("{name}'s upstream changed")),
    }
    match (&was.folder, &is.folder) {
        (Some(a), Some(b)) if a.path == b.path => {
            let shown = folder_name(&a.path);
            if a.in_progress != b.in_progress {
                said.push(match &b.in_progress {
                    Some(what) => format!("{what} started in {shown}"),
                    None => format!("what was under way in {shown} ended"),
                });
            }
            if a.tracked_changes != b.tracked_changes {
                said.push(if b.tracked_changes {
                    format!("{shown} now has uncommitted changes")
                } else {
                    format!("{shown} no longer has uncommitted changes")
                });
            }
            if a.present != b.present {
                said.push(format!("{shown} appeared or went missing"));
            }
        }
        (None, None) => {}
        (_, Some(b)) => said.push(format!(
            "{name} is now checked out in {}",
            folder_name(&b.path)
        )),
        (Some(_), None) => said.push(format!("{name} is no longer checked out")),
    }
    said
}

/// Small reads during a run, after a step changed something.
struct Reader<'a> {
    context: &'a Context,
    folder: &'a Path,
}

impl<'a> Reader<'a> {
    fn new(context: &'a Context, folder: &'a Path) -> Self {
        Self { context, folder }
    }

    fn output(&self, args: &[&str]) -> Option<String> {
        git::output_in(self.context.environment(), self.folder, args)
            .ok()
            .map(|raw| String::from_utf8_lossy(&raw).trim().to_owned())
    }

    fn tip(&self, reference: &str) -> Option<String> {
        let text = self.output(&[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)",
            reference,
        ])?;
        text.lines().find_map(|line| {
            let (name, tip) = line.split_once('\t')?;
            (name == reference).then(|| tip.to_owned())
        })
    }

    fn parents(&self, commit: &str) -> Option<Vec<String>> {
        let text = self.output(&[
            "rev-list",
            "--parents",
            "-n",
            "1",
            git::checked_revision(commit).ok()?,
        ])?;
        Some(text.split_whitespace().skip(1).map(str::to_owned).collect())
    }

    fn head_branch(&self) -> Option<String> {
        self.output(&["symbolic-ref", "--quiet", "--short", "HEAD"])
    }

    /// The newest stash entry's commit, if there is one.
    fn stash_top(&self) -> Option<String> {
        self.output(&["rev-parse", "--quiet", "--verify", "refs/stash^{commit}"])
    }

    /// Paths with unresolved conflicts in the index.
    fn unmerged(&self) -> Vec<String> {
        let Ok(raw) = git::output_in(
            self.context.environment(),
            self.folder,
            &["ls-files", "--unmerged", "-z"],
        ) else {
            return Vec::new();
        };
        let mut paths: Vec<String> = git::nul_fields(&raw)
            .filter_map(|entry| entry.split_once('\t').map(|(_, path)| path.to_owned()))
            .collect();
        paths.dedup();
        paths
    }

    fn merge_in_progress(&self) -> bool {
        self.output(&[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "MERGE_HEAD",
        ])
        .is_some_and(|path| Path::new(&path).exists())
    }

    fn tracked_changes(&self) -> Option<bool> {
        let text = self.output(&["status", "--porcelain=v2", "--untracked-files=no"])?;
        Some(
            text.lines()
                .any(|line| !line.starts_with('#') && !line.is_empty()),
        )
    }
}
