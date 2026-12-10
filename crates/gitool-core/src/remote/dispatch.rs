//! From a request to the machine: each kind of [`Ask`] to its method of [`Served`], the only
//! face of the machine this module is handed. The working tree is read only in a [`Checkout`]
//! found by its key ([`Served::checkout`]); commits and the diffs between them only in the
//! repository's registered folder ([`Served::repository_folder`]). Each of the two refuses a
//! diff of the other kind, beyond the request's own check.
//!
//! [`Checkout`]: crate::machine::Checkout

use serde::Serialize;
use serde_json::Value;

use super::limits;
use super::message::{Failure, codes};
use super::requests::Ask;
use crate::machine::Served;

/// Where the raw bytes of an answer go: one block per call, waiting for the client's credit.
pub(super) trait Out {
    /// Sends `bytes` as one block; `false` when the request was stopped meanwhile.
    fn block(&mut self, bytes: &[u8]) -> bool;
}

fn json<T: Serialize>(result: Result<T, String>) -> Result<Value, Failure> {
    let value = result.map_err(Failure::core)?;
    serde_json::to_value(value)
        .map_err(|error| Failure::new(codes::INTERNAL, format!("the answer: {error}")))
}

fn one_block(out: &mut dyn Out, result: Result<Vec<u8>, String>) -> Result<Value, Failure> {
    let bytes = result.map_err(Failure::core)?;
    if bytes.len() > limits::BLOCK {
        return Err(Failure::new(
            codes::TOO_LARGE,
            format!("the answer is longer than {} bytes", limits::BLOCK),
        ));
    }
    out.block(&bytes);
    Ok(Value::Null)
}

/// Answers `ask` (any kind but a subscription, which the server keeps itself).
pub(super) fn run(served: &Served, ask: Ask, out: &mut dyn Out) -> Result<Value, Failure> {
    match ask {
        Ask::Ping(ask) => json(Ok(served.ping(&ask.message))),
        Ask::Repositories(_) => json(served.repositories()),
        Ask::ArchivedRepositories(_) => json(served.archived_repositories()),
        Ask::BranchNotes(ask) => json(served.branch_notes(ask.repository)),
        Ask::Overview(ask) => json(served.overview(ask.repository)),
        Ask::LastFetched(ask) => json(served.last_fetched(ask.repository)),
        Ask::PullRequests(ask) => json(served.refresh_pull_requests(ask.repository, ask.reason)),
        Ask::CommitAvatars(ask) => json(served.commit_avatars(ask.repository, &ask.asks)),
        Ask::WatchStatus(_) => json(Ok(served.watch_status())),
        Ask::ScanSessions(_) => json(Ok(served.scan_sessions())),
        Ask::ScanStatus(_) => json(Ok(served.scan_status())),
        Ask::SessionCounts(ask) => json(served.session_counts(ask.repository)),
        Ask::SessionList(ask) => json(served.session_list(ask.repository)),
        Ask::SessionRoots(_) => json(served.session_roots()),
        Ask::ToolsReport(_) => json(Ok(served.tools_report())),
        Ask::Focused(_) => {
            served.focused();
            json(Ok(()))
        }

        Ask::CommitPage(ask) => json(
            served
                .repository_folder(ask.repository)
                .and_then(|folder| folder.commit_page(&ask.range, ask.skip, ask.count)),
        ),
        Ask::CommitListKey(ask) => json(
            served
                .repository_folder(ask.repository)
                .and_then(|folder| folder.commit_list_key(&ask.branch, ask.base.as_deref())),
        ),
        Ask::CommitDetails(ask) => json(
            served
                .repository_folder(ask.repository)
                .and_then(|folder| folder.commit_details(&ask.commit, ask.branch.as_deref())),
        ),

        Ask::LocationStatus(ask) => json(
            served
                .checkout(ask.repository, &ask.checkout)
                .and_then(|checkout| checkout.location_status()),
        ),
        Ask::Uncommitted(ask) => json(
            served
                .checkout(ask.repository, &ask.checkout)
                .and_then(|checkout| checkout.uncommitted()),
        ),
        Ask::StagedLines(ask) => one_block(
            out,
            served
                .checkout(ask.repository, &ask.checkout)
                .and_then(|checkout| checkout.staged_lines(&ask.path)),
        ),

        Ask::ChangedFiles(ask) => json(match &ask.checkout {
            Some(key) => served
                .checkout(ask.repository, key)
                .and_then(|checkout| checkout.changed_files(&ask.target)),
            None => served
                .repository_folder(ask.repository)
                .and_then(|folder| folder.changed_files(&ask.target)),
        }),
        Ask::Patch(ask) => {
            let (path, previous) = (ask.path.as_deref(), ask.previous_path.as_deref());
            let bytes = match &ask.checkout {
                Some(key) => served
                    .checkout(ask.repository, key)
                    .and_then(|checkout| checkout.patch(&ask.target, path, previous)),
                None => served
                    .repository_folder(ask.repository)
                    .and_then(|folder| folder.patch(&ask.target, path, previous)),
            };
            one_block(out, bytes)
        }
        Ask::PatchStream(ask) => {
            let options = ask.options();
            let on_batch = |batch: &[u8]| out.block(batch);
            json(match &ask.checkout {
                Some(key) => served
                    .checkout(ask.repository, key)
                    .and_then(|checkout| checkout.stream_patch(&ask.target, options, on_batch)),
                None => served
                    .repository_folder(ask.repository)
                    .and_then(|folder| folder.stream_patch(&ask.target, options, on_batch)),
            })
        }
        Ask::DiffFingerprint(ask) => json(match &ask.checkout {
            Some(key) => served
                .checkout(ask.repository, key)
                .and_then(|checkout| checkout.diff_fingerprint(&ask.target)),
            None => served
                .repository_folder(ask.repository)
                .and_then(|folder| folder.diff_fingerprint(&ask.target)),
        }),

        Ask::Subscribe(_) | Ask::Shutdown(_) => Err(Failure::new(
            codes::INTERNAL,
            "a subscription or a shutdown is not answered here",
        )),

        Ask::Folders(ask) => json(served.folders(ask.path.as_deref())),
        Ask::AddRepository(ask) => json(served.add_repository(std::path::Path::new(&ask.path))),
        Ask::ArchiveRepository(ask) => json(served.archive_repository(ask.repository)),
        Ask::RestoreRepository(ask) => json(served.restore_repository(ask.repository)),
        Ask::DeleteRepository(ask) => json(served.delete_repository(ask.repository)),
        Ask::SetBranchNote(ask) => {
            json(served.set_branch_note(ask.repository, &ask.branch, &ask.description))
        }
        Ask::BindSession(ask) => {
            json(served.bind_session(ask.session, ask.repository, &ask.branch))
        }
        Ask::UnbindSession(ask) => json(served.unbind_session(ask.session)),
        Ask::SetSessionRoots(ask) => json(served.set_session_roots(ask.roots)),
    }
}
