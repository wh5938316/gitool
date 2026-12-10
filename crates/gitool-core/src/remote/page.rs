//! What the app's page may ask a machine on another computer, and how its answers and events
//! reach the page: the client's side, a list of its own.
//!
//! [`MachineAsk`] is that list. It is not the protocol's (that is [`super::requests::Ask`]):
//! it leaves out what only the app's own code sends (`ping` and `focused`, which the links
//! send; `subscribe`, which they hold; `shutdown`, which no page may reach) and what the page
//! has no use for yet (`stagedLines`, read only by staging, which another computer may not do).
//! Every request names the machine and the helper the page saw there ([`MachineAt`]): ids of
//! repositories and sessions are each machine's own, so an answer from another helper than the
//! one the page read them from is refused rather than mixed in.
//!
//! An answer is read back into the core's types (the check of its shape, and the pictures'
//! addresses checked again), then handed on as JSON, as the app's own commands give them.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::client::{Client, ClientError};
use super::limits;
use super::links::{LinkState, MachineStatus};
use super::requests::{self, Topic};
use crate::avatars::CommitAvatarAsk;
use crate::commits::CommitRange;
use crate::diff::{DiffTarget, PatchStreamOptions, PatchStreamSummary};
use crate::github::RefreshReason;
use crate::machine::RecordKind;
use crate::sessions::{ScanStatus, SessionRoot};
use crate::watch::ChangeBatch;

/// The kinds of the protocol a page can never cause, whatever it sends.
pub const NOT_FOR_THE_PAGE: [&str; 5] = ["ping", "focused", "subscribe", "shutdown", "stagedLines"];

/// Which machine, and which helper there, a request is for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MachineAt {
    /// The machine's id in the list.
    pub machine: String,
    /// The helper's identity as the page read it from the machine's state
    /// ([`super::links::HelperFacts::identity`]).
    pub helper: String,
}

/// A request of the page to another machine, answered with JSON. Each is the protocol's
/// request of the same kind, with the same parameters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum MachineAsk {
    Repositories,
    ArchivedRepositories,
    BranchNotes {
        #[ts(type = "number")]
        repository: i64,
    },
    Overview {
        #[ts(type = "number")]
        repository: i64,
    },
    LastFetched {
        #[ts(type = "number")]
        repository: i64,
    },
    PullRequests {
        #[ts(type = "number")]
        repository: i64,
        reason: RefreshReason,
    },
    CommitAvatars {
        #[ts(type = "number")]
        repository: i64,
        asks: Vec<CommitAvatarAsk>,
    },
    WatchStatus,
    ScanSessions,
    ScanStatus,
    SessionCounts {
        #[ts(type = "number")]
        repository: i64,
    },
    SessionList {
        #[ts(type = "number")]
        repository: i64,
    },
    SessionRoots,
    ToolsReport,
    CommitPage {
        #[ts(type = "number")]
        repository: i64,
        range: CommitRange,
        skip: u32,
        count: u32,
    },
    CommitListKey {
        #[ts(type = "number")]
        repository: i64,
        branch: String,
        base: Option<String>,
    },
    CommitDetails {
        #[ts(type = "number")]
        repository: i64,
        commit: String,
        branch: Option<String>,
    },
    LocationStatus {
        #[ts(type = "number")]
        repository: i64,
        checkout: String,
    },
    Uncommitted {
        #[ts(type = "number")]
        repository: i64,
        checkout: String,
    },
    ChangedFiles {
        #[ts(type = "number")]
        repository: i64,
        checkout: Option<String>,
        target: DiffTarget,
    },
    DiffFingerprint {
        #[ts(type = "number")]
        repository: i64,
        checkout: Option<String>,
        target: DiffTarget,
    },
    /// Only another machine's: this Mac's folders are chosen in the system's picker.
    Folders {
        path: Option<String>,
    },
    AddRepository {
        path: String,
    },
    ArchiveRepository {
        #[ts(type = "number")]
        repository: i64,
    },
    RestoreRepository {
        #[ts(type = "number")]
        repository: i64,
    },
    DeleteRepository {
        #[ts(type = "number")]
        repository: i64,
    },
    SetBranchNote {
        #[ts(type = "number")]
        repository: i64,
        branch: String,
        description: String,
    },
    BindSession {
        #[ts(type = "number")]
        session: i64,
        #[ts(type = "number")]
        repository: i64,
        branch: String,
    },
    UnbindSession {
        #[ts(type = "number")]
        session: i64,
    },
    SetSessionRoots {
        roots: Option<Vec<SessionRoot>>,
    },
}

impl MachineAsk {
    /// The protocol's kind it is asked as.
    #[must_use]
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Repositories => "repositories",
            Self::ArchivedRepositories => "archivedRepositories",
            Self::BranchNotes { .. } => "branchNotes",
            Self::Overview { .. } => "overview",
            Self::LastFetched { .. } => "lastFetched",
            Self::PullRequests { .. } => "pullRequests",
            Self::CommitAvatars { .. } => "commitAvatars",
            Self::WatchStatus => "watchStatus",
            Self::ScanSessions => "scanSessions",
            Self::ScanStatus => "scanStatus",
            Self::SessionCounts { .. } => "sessionCounts",
            Self::SessionList { .. } => "sessionList",
            Self::SessionRoots => "sessionRoots",
            Self::ToolsReport => "toolsReport",
            Self::CommitPage { .. } => "commitPage",
            Self::CommitListKey { .. } => "commitListKey",
            Self::CommitDetails { .. } => "commitDetails",
            Self::LocationStatus { .. } => "locationStatus",
            Self::Uncommitted { .. } => "uncommitted",
            Self::ChangedFiles { .. } => "changedFiles",
            Self::DiffFingerprint { .. } => "diffFingerprint",
            Self::Folders { .. } => "folders",
            Self::AddRepository { .. } => "addRepository",
            Self::ArchiveRepository { .. } => "archiveRepository",
            Self::RestoreRepository { .. } => "restoreRepository",
            Self::DeleteRepository { .. } => "deleteRepository",
            Self::SetBranchNote { .. } => "setBranchNote",
            Self::BindSession { .. } => "bindSession",
            Self::UnbindSession { .. } => "unbindSession",
            Self::SetSessionRoots { .. } => "setSessionRoots",
        }
    }
}

/// The page's request for one file's patch (or the whole patch), answered with raw bytes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MachinePatchAsk {
    #[ts(type = "number")]
    pub repository: i64,
    pub checkout: Option<String>,
    pub target: DiffTarget,
    pub path: Option<String>,
    pub previous_path: Option<String>,
}

/// The page's request for a patch in batches of whole files, as the app's own stream gives
/// them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MachinePatchStreamAsk {
    #[ts(type = "number")]
    pub repository: i64,
    pub checkout: Option<String>,
    pub target: DiffTarget,
    #[ts(type = "number | null")]
    pub max_file_bytes: Option<u64>,
    pub fingerprint: bool,
}

/// Why a request to another machine was not answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MachineFailureCode {
    /// Not connected now, or the connection ended while asking.
    Down,
    /// Connected to another helper than the one the page named.
    HelperChanged,
    /// No machine with that id.
    UnknownMachine,
    /// The helper answered with a failure: `message` says what (the core's words, or a fixed
    /// sentence of the helper's).
    Failed,
    /// The helper did not take the request (too many at once, too large).
    Refused,
    Cancelled,
    /// The answer was not what the request answers.
    Protocol,
}

/// A request to another machine that was not answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
#[error("{code:?}")]
pub struct MachineFailure {
    pub code: MachineFailureCode,
    /// For [`MachineFailureCode::Failed`], what the helper said (untrusted text, shown as
    /// such).
    pub message: Option<String>,
}

impl MachineFailure {
    #[must_use]
    pub fn of(code: MachineFailureCode) -> Self {
        Self {
            code,
            message: None,
        }
    }
}

impl From<ClientError> for MachineFailure {
    fn from(error: ClientError) -> Self {
        match error {
            ClientError::Failed(failure) => {
                let refused = matches!(
                    failure.code.as_str(),
                    super::message::codes::BUSY | super::message::codes::TOO_LARGE
                );
                Self {
                    code: if refused {
                        MachineFailureCode::Refused
                    } else {
                        MachineFailureCode::Failed
                    },
                    message: Some(failure.message),
                }
            }
            ClientError::Gone(_) | ClientError::Refused(_) => Self::of(MachineFailureCode::Down),
            ClientError::Protocol(_) => Self::of(MachineFailureCode::Protocol),
            ClientError::Cancelled => Self::of(MachineFailureCode::Cancelled),
            ClientError::Unsent(_) => Self::of(MachineFailureCode::Refused),
        }
    }
}

fn json<T: Serialize>(answer: Result<T, ClientError>) -> Result<serde_json::Value, MachineFailure> {
    let answer = answer?;
    serde_json::to_value(answer).map_err(|_| MachineFailure::of(MachineFailureCode::Protocol))
}

/// Asks `ask` on `client` and answers as the app's own command of that kind would.
///
/// # Errors
/// Why it was not answered.
#[allow(clippy::too_many_lines)] // One arm per kind, nothing to share between them.
pub fn answer(client: &Client, ask: MachineAsk) -> Result<serde_json::Value, MachineFailure> {
    use requests as r;
    match ask {
        MachineAsk::Repositories => json(client.ask(&r::Repositories {})),
        MachineAsk::ArchivedRepositories => json(client.ask(&r::ArchivedRepositories {})),
        MachineAsk::BranchNotes { repository } => json(client.ask(&r::BranchNotes { repository })),
        MachineAsk::Overview { repository } => json(client.ask(&r::Overview { repository })),
        MachineAsk::LastFetched { repository } => json(client.ask(&r::LastFetched { repository })),
        MachineAsk::PullRequests { repository, reason } => {
            json(client.ask(&r::PullRequests { repository, reason }))
        }
        MachineAsk::CommitAvatars { repository, asks } => {
            json(client.ask(&r::CommitAvatars { repository, asks }))
        }
        MachineAsk::WatchStatus => json(client.ask(&r::WatchStatus {})),
        MachineAsk::ScanSessions => json(client.ask(&r::ScanSessions {})),
        MachineAsk::ScanStatus => json(client.ask(&r::ScanStatus {})),
        MachineAsk::SessionCounts { repository } => {
            json(client.ask(&r::SessionCounts { repository }))
        }
        MachineAsk::SessionList { repository } => json(client.ask(&r::SessionList { repository })),
        MachineAsk::SessionRoots => json(client.ask(&r::SessionRoots {})),
        MachineAsk::ToolsReport => json(client.ask(&r::ToolsReport {})),
        MachineAsk::CommitPage {
            repository,
            range,
            skip,
            count,
        } => json(client.ask(&r::CommitPage {
            repository,
            range,
            skip,
            count,
        })),
        MachineAsk::CommitListKey {
            repository,
            branch,
            base,
        } => json(client.ask(&r::CommitListKey {
            repository,
            branch,
            base,
        })),
        MachineAsk::CommitDetails {
            repository,
            commit,
            branch,
        } => json(client.ask(&r::CommitDetails {
            repository,
            commit,
            branch,
        })),
        MachineAsk::LocationStatus {
            repository,
            checkout,
        } => json(client.ask(&r::LocationStatus {
            repository,
            checkout,
        })),
        MachineAsk::Uncommitted {
            repository,
            checkout,
        } => json(client.ask(&r::Uncommitted {
            repository,
            checkout,
        })),
        MachineAsk::ChangedFiles {
            repository,
            checkout,
            target,
        } => json(client.ask(&r::ChangedFiles {
            repository,
            checkout,
            target,
        })),
        MachineAsk::DiffFingerprint {
            repository,
            checkout,
            target,
        } => json(client.ask(&r::DiffFingerprint {
            repository,
            checkout,
            target,
        })),
        MachineAsk::Folders { path } => json(client.ask(&r::Folders { path })),
        MachineAsk::AddRepository { path } => json(client.ask(&r::AddRepository { path })),
        MachineAsk::ArchiveRepository { repository } => {
            json(client.ask(&r::ArchiveRepository { repository }))
        }
        MachineAsk::RestoreRepository { repository } => {
            json(client.ask(&r::RestoreRepository { repository }))
        }
        MachineAsk::DeleteRepository { repository } => {
            json(client.ask(&r::DeleteRepository { repository }))
        }
        MachineAsk::SetBranchNote {
            repository,
            branch,
            description,
        } => json(client.ask(&r::SetBranchNote {
            repository,
            branch,
            description,
        })),
        MachineAsk::BindSession {
            session,
            repository,
            branch,
        } => json(client.ask(&r::BindSession {
            session,
            repository,
            branch,
        })),
        MachineAsk::UnbindSession { session } => json(client.ask(&r::UnbindSession { session })),
        MachineAsk::SetSessionRoots { roots } => json(client.ask(&r::SetSessionRoots { roots })),
    }
}

/// One file's patch (or the whole patch), as raw bytes.
///
/// # Errors
/// Why it was not answered.
pub fn patch(client: &Client, ask: MachinePatchAsk) -> Result<Vec<u8>, MachineFailure> {
    Ok(client.ask_bytes(&requests::Patch {
        repository: ask.repository,
        checkout: ask.checkout,
        target: ask.target,
        path: ask.path,
        previous_path: ask.previous_path,
    })?)
}

/// The patch in batches of whole files, handed to `on_batch` as the app's own stream hands
/// them (the same batch size); a batch `on_batch` cannot take (`false`) stops the stream.
///
/// # Errors
/// Why it was not answered. A stream stopped by `on_batch` ends as
/// [`MachineFailureCode::Cancelled`]; one whose batch would grow past [`limits::BLOCK`] is
/// stopped and ends as [`MachineFailureCode::Protocol`].
pub fn patch_batches(
    client: &Client,
    ask: MachinePatchStreamAsk,
    mut on_batch: impl FnMut(Vec<u8>) -> bool,
) -> Result<PatchStreamSummary, MachineFailure> {
    let batch_bytes = PatchStreamOptions::default().batch_bytes;
    let mut batch = Vec::new();
    let mut too_large = false;
    let summary = client.stream(
        &requests::PatchStream {
            repository: ask.repository,
            checkout: ask.checkout,
            target: ask.target,
            batch_bytes: u64::try_from(batch_bytes).unwrap_or(u64::MAX),
            max_file_bytes: ask.max_file_bytes,
            fingerprint: ask.fingerprint,
        },
        |slice, end| {
            // A batch is one block: no larger than a block may be, whatever the helper sends.
            if batch.len() + slice.len() > limits::BLOCK {
                too_large = true;
                return false;
            }
            batch.extend_from_slice(slice);
            !end || on_batch(std::mem::take(&mut batch))
        },
    )?;
    if too_large {
        return Err(MachineFailure::of(MachineFailureCode::Protocol));
    }
    summary.ok_or_else(|| MachineFailure::of(MachineFailureCode::Cancelled))
}

/// What a topic of another machine is, as the page names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MachineTopic {
    Changes,
    ScanStatus,
    Records,
}

impl From<Topic> for MachineTopic {
    fn from(topic: Topic) -> Self {
        match topic {
            Topic::Changes => Self::Changes,
            Topic::ScanStatus => Self::ScanStatus,
            Topic::Records => Self::Records,
        }
    }
}

/// Something that happened on or to another machine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum MachineHappening {
    /// The machine's link changed state (or its entry in the list changed).
    Status { status: MachineStatus },
    /// What its file watcher reports.
    Changes { batch: ChangeBatch },
    /// Its session indexer's state.
    ScanStatus { status: ScanStatus },
    /// A kind of its records changed; `None`: a kind this build does not know, read them all.
    Records { records: Option<RecordKind> },
    /// Events of a topic were dropped there: read what it reports again.
    Lost { topic: MachineTopic },
}

/// An event for the page: which machine, which helper there (none while not connected), what.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MachineEvent {
    pub machine: String,
    pub helper: Option<String>,
    pub happening: MachineHappening,
}

impl MachineEvent {
    /// The status event of `status`.
    #[must_use]
    pub fn status(status: MachineStatus) -> Self {
        let helper = match &status.state {
            LinkState::Connected { helper, .. } => Some(helper.identity.clone()),
            _ => None,
        };
        Self {
            machine: status.entry.id.clone(),
            helper,
            happening: MachineHappening::Status { status },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every kind the page may ask is the protocol's, and none of those it may never cause.
    #[test]
    fn the_page_list_is_the_protocol_list_without_what_the_page_never_causes() {
        let asks: Vec<MachineAsk> = serde_json::from_value(serde_json::json!([
            {"kind": "repositories"},
            {"kind": "archivedRepositories"},
            {"kind": "branchNotes", "repository": 1},
            {"kind": "overview", "repository": 1},
            {"kind": "lastFetched", "repository": 1},
            {"kind": "pullRequests", "repository": 1, "reason": "opened"},
            {"kind": "commitAvatars", "repository": 1, "asks": []},
            {"kind": "watchStatus"},
            {"kind": "scanSessions"},
            {"kind": "scanStatus"},
            {"kind": "sessionCounts", "repository": 1},
            {"kind": "sessionList", "repository": 1},
            {"kind": "sessionRoots"},
            {"kind": "toolsReport"},
            {"kind": "commitPage", "repository": 1, "range": {"kind": "all", "branch": "main"}, "skip": 0, "count": 1},
            {"kind": "commitListKey", "repository": 1, "branch": "main", "base": null},
            {"kind": "commitDetails", "repository": 1, "commit": "abc", "branch": null},
            {"kind": "locationStatus", "repository": 1, "checkout": "/x"},
            {"kind": "uncommitted", "repository": 1, "checkout": "/x"},
            {"kind": "changedFiles", "repository": 1, "checkout": "/x", "target": {"kind": "unstaged"}},
            {"kind": "diffFingerprint", "repository": 1, "checkout": null, "target": {"kind": "unstaged"}},
            {"kind": "folders", "path": null},
            {"kind": "addRepository", "path": "/x"},
            {"kind": "archiveRepository", "repository": 1},
            {"kind": "restoreRepository", "repository": 1},
            {"kind": "deleteRepository", "repository": 1},
            {"kind": "setBranchNote", "repository": 1, "branch": "b", "description": ""},
            {"kind": "bindSession", "session": 1, "repository": 1, "branch": "b"},
            {"kind": "unbindSession", "session": 1},
            {"kind": "setSessionRoots", "roots": null},
        ]))
        .unwrap();
        let mut kinds: Vec<&str> = asks.iter().map(MachineAsk::kind).collect();
        kinds.extend(["patch", "patchStream"]);
        for ask in &asks {
            // The kind as the page writes it is the protocol's.
            assert_eq!(
                serde_json::to_value(ask).unwrap()["kind"],
                serde_json::json!(ask.kind())
            );
        }
        let mut expected: Vec<&str> = requests::KINDS
            .iter()
            .copied()
            .filter(|kind| !NOT_FOR_THE_PAGE.contains(kind))
            .collect();
        kinds.sort_unstable();
        expected.sort_unstable();
        assert_eq!(kinds, expected);
        assert_eq!(kinds.len(), 32);
        for kind in NOT_FOR_THE_PAGE {
            assert!(requests::KINDS.contains(&kind), "{kind}");
            assert!(
                serde_json::from_value::<MachineAsk>(serde_json::json!({"kind": kind})).is_err(),
                "{kind}"
            );
        }
    }
}
