//! Everything another computer may ask, in one list ([`Ask`]): a kind that is not in it is not
//! answered, and there is no way to call a method by name. Each kind's parameters are a struct
//! of their own, which the client sends through a typed interface ([`Request`],
//! [`BytesRequest`], [`StreamRequest`]); the values in them and in the answers are the core's
//! types, as the app's own commands take and give them.
//!
//! What is not here, on purpose: everything that changes a repository (and its previews),
//! choosing the paths of git and gh (it runs the program named at once), opening a session or
//! its folder, the address of a pull request (later, checked on the app's side), and the
//! settings of the computer in front of the person.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use super::limits;
use crate::avatars::CommitAvatarAsk;
use crate::commits::CommitRange;
use crate::diff::{DiffTarget, PatchStreamOptions};
use crate::github::RefreshReason;
use crate::sessions::SessionRoot;

/// A request answered with one JSON value.
pub trait Request: Serialize {
    const KIND: &'static str;
    type Answer: DeserializeOwned + 'static;
}

/// A request answered with one block of raw bytes.
pub trait BytesRequest: Serialize {
    const KIND: &'static str;
}

/// A request answered with blocks of raw bytes as they are read, then a summary.
pub trait StreamRequest: Serialize {
    const KIND: &'static str;
    type Summary: DeserializeOwned + 'static;
}

/// How a kind is answered, which decides where the server runs it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    /// One JSON value, on a worker.
    Json,
    /// One block of raw bytes, on a worker.
    Bytes,
    /// Blocks as they come, on a thread of its own.
    Stream,
    /// Events until cancelled.
    Subscribe,
}

/// What can be subscribed to. (`TS` only for the shape test: never exported.)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum Topic {
    /// What the file watcher reports ([`crate::watch::ChangeBatch`]).
    Changes,
    /// The session indexer's state whenever it changes ([`crate::sessions::ScanStatus`]).
    ScanStatus,
    /// Which kind of record a change through any connection touched
    /// ([`crate::machine::RecordsChanged`]): read that kind again.
    Records,
}

impl Topic {
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Changes => "changes",
            Self::ScanStatus => "scanStatus",
            Self::Records => "records",
        }
    }
}

/// Every topic, as the welcome lists them.
pub const TOPICS: [Topic; 3] = [Topic::Changes, Topic::ScanStatus, Topic::Records];

/// Hands the type of each topic's events to `visitor`, for the shape test.
#[cfg(test)]
pub(super) fn visit_event_shapes(visitor: &mut impl ts_rs::TypeVisitor) {
    visitor.visit::<Topic>();
    visitor.visit::<crate::watch::ChangeBatch>();
    visitor.visit::<crate::sessions::ScanStatus>();
    visitor.visit::<crate::machine::RecordsChanged>();
}

macro_rules! class_of {
    (json) => {
        Class::Json
    };
    (bytes) => {
        Class::Bytes
    };
    (stream) => {
        Class::Stream
    };
    (subscribe) => {
        Class::Subscribe
    };
}

macro_rules! typed {
    (json, $variant:ident, $kind:literal, $answer:ty) => {
        impl Request for $variant {
            const KIND: &'static str = $kind;
            type Answer = $answer;
        }
    };
    (bytes, $variant:ident, $kind:literal, $answer:ty) => {
        impl BytesRequest for $variant {
            const KIND: &'static str = $kind;
        }
    };
    (stream, $variant:ident, $kind:literal, $answer:ty) => {
        impl StreamRequest for $variant {
            const KIND: &'static str = $kind;
            type Summary = $answer;
        }
    };
    (subscribe, $variant:ident, $kind:literal, $answer:ty) => {};
}

macro_rules! asks {
    ($(
        $(#[doc = $doc:literal])*
        $variant:ident = $kind:literal, since $since:literal, $class:ident
            { $($field:ident : $ty:ty),* $(,)? } -> $answer:ty;
    )*) => {
        $(
            $(#[doc = $doc])*
            #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
            #[serde(rename_all = "camelCase")]
            pub struct $variant { $(pub $field: $ty),* }
            typed!($class, $variant, $kind, $answer);
        )*

        /// A request as the helper reads it: `kind` names the variant, the other keys are its
        /// parameters.
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[serde(tag = "kind", rename_all = "camelCase")]
        pub enum Ask {
            $($variant($variant)),*
        }

        /// Every kind, in the list's order.
        pub const KINDS: &[&str] = &[$($kind),*];

        /// Each kind, its parameters and its answer as written in the list, for the shape test.
        pub const SHAPES_TEXT: &[&str] = &[
            $(concat!($kind, " since ", $since, " ", stringify!($class), " { ",
                stringify!($($field : $ty),*), " } -> ", stringify!($answer))),*
        ];

        /// Hands every parameter's and answer's type to `visitor`, for the shape test.
        #[cfg(test)]
        pub(super) fn visit_shapes(visitor: &mut impl ts_rs::TypeVisitor) {
            $( $( visitor.visit::<$ty>(); )* visitor.visit::<$answer>(); )*
        }

        impl Ask {
            #[must_use]
            pub fn kind(&self) -> &'static str {
                match self { $(Self::$variant(_) => $kind),* }
            }

            /// The protocol version that brought the kind in.
            #[must_use]
            pub fn since(&self) -> u32 {
                match self { $(Self::$variant(_) => $since),* }
            }

            #[must_use]
            pub fn class(&self) -> Class {
                match self { $(Self::$variant(_) => class_of!($class)),* }
            }
        }
    };
}

asks! {
    /// Echoes `message`: proves the core answers.
    Ping = "ping", since 1, json { message: String } -> String;
    Repositories = "repositories", since 1, json {} -> Vec<crate::repository::Repository>;
    ArchivedRepositories = "archivedRepositories", since 1, json {}
        -> Vec<crate::repository::Repository>;
    BranchNotes = "branchNotes", since 1, json { repository: i64 }
        -> Vec<crate::store::BranchNote>;
    Overview = "overview", since 1, json { repository: i64 }
        -> crate::repository::RepositoryOverview;
    LastFetched = "lastFetched", since 1, json { repository: i64 } -> Option<i64>;
    /// Quietly nothing on a machine without gh.
    PullRequests = "pullRequests", since 1, json { repository: i64, reason: RefreshReason }
        -> crate::github::RepositoryPullRequests;
    /// The client checks every picture's address again.
    CommitAvatars = "commitAvatars", since 1, json {
        repository: i64, asks: Vec<CommitAvatarAsk>
    } -> Vec<crate::avatars::CommitAvatarAnswer>;
    WatchStatus = "watchStatus", since 1, json {} -> crate::watch::WatchStatus;
    ScanSessions = "scanSessions", since 1, json {} -> crate::sessions::ScanStatus;
    ScanStatus = "scanStatus", since 1, json {} -> crate::sessions::ScanStatus;
    SessionCounts = "sessionCounts", since 1, json { repository: i64 }
        -> crate::sessions::RepositorySessions;
    SessionList = "sessionList", since 1, json { repository: i64 }
        -> crate::sessions::RepositorySessions;
    SessionRoots = "sessionRoots", since 1, json {} -> crate::sessions::SessionRoots;
    ToolsReport = "toolsReport", since 1, json {} -> crate::tools::ToolsReport;
    /// Someone looks: sessions are scanned when the schedule says so.
    Focused = "focused", since 1, json {} -> ();
    /// Stops the helper, after this answer: every connection is told why and closed. Any
    /// connection may ask (they are all the same user's); an app's page must never reach it.
    Shutdown = "shutdown", since 1, json {} -> ();

    /// Read in the repository's registered folder, never in a checkout.
    CommitPage = "commitPage", since 1, json {
        repository: i64, range: CommitRange, skip: u32, count: u32
    } -> crate::commits::CommitPage;
    CommitListKey = "commitListKey", since 1, json {
        repository: i64, branch: String, base: Option<String>
    } -> String;
    CommitDetails = "commitDetails", since 1, json {
        repository: i64, commit: String, branch: Option<String>
    } -> crate::commits::CommitDetails;

    /// In the checkout `checkout` names (its key: its path as the overview lists it).
    LocationStatus = "locationStatus", since 1, json { repository: i64, checkout: String }
        -> crate::status::LocationStatus;
    Uncommitted = "uncommitted", since 1, json { repository: i64, checkout: String }
        -> crate::staging::Uncommitted;
    StagedLines = "stagedLines", since 1, bytes {
        repository: i64, checkout: String, path: String
    } -> ();

    /// A diff of the working tree (unstaged, staged, uncommitted) needs `checkout`; one between
    /// commits (branch, commit) is read in the repository and must not have it.
    ChangedFiles = "changedFiles", since 1, json {
        repository: i64, checkout: Option<String>, target: DiffTarget
    } -> Vec<crate::diff::ChangedFile>;
    Patch = "patch", since 1, bytes {
        repository: i64, checkout: Option<String>, target: DiffTarget,
        path: Option<String>, previous_path: Option<String>
    } -> ();
    PatchStream = "patchStream", since 1, stream {
        repository: i64, checkout: Option<String>, target: DiffTarget,
        batch_bytes: u64, max_file_bytes: Option<u64>, fingerprint: bool
    } -> crate::diff::PatchStreamSummary;
    DiffFingerprint = "diffFingerprint", since 1, json {
        repository: i64, checkout: Option<String>, target: DiffTarget
    } -> String;

    Subscribe = "subscribe", since 1, subscribe { topic: Topic } -> ();

    /// The folders in a folder of the helper's computer (`path` absolute; none: its user's
    /// home folder), to choose a repository's folder from: read-only, nothing run, and not
    /// limited to the registered repositories. What stops the folder from being read is an
    /// answer with a reason, not a failure.
    Folders = "folders", since 1, json { path: Option<String> } -> crate::folders::FolderLook;
    /// `path` is absolute. Git's own refusal of a repository another user owns
    /// (`safe.directory`) stands: nothing sets that setting, in a file or with
    /// `-c safe.directory=…`, and nothing may.
    AddRepository = "addRepository", since 1, json { path: String }
        -> crate::repository::Added;
    ArchiveRepository = "archiveRepository", since 1, json { repository: i64 }
        -> crate::repository::Repository;
    RestoreRepository = "restoreRepository", since 1, json { repository: i64 }
        -> crate::repository::Repository;
    /// Only an archived one.
    DeleteRepository = "deleteRepository", since 1, json { repository: i64 } -> ();
    SetBranchNote = "setBranchNote", since 1, json {
        repository: i64, branch: String, description: String
    } -> Option<crate::store::BranchNote>;
    BindSession = "bindSession", since 1, json { session: i64, repository: i64, branch: String }
        -> ();
    UnbindSession = "unbindSession", since 1, json { session: i64 } -> ();
    SetSessionRoots = "setSessionRoots", since 1, json { roots: Option<Vec<SessionRoot>> }
        -> crate::sessions::SessionRoots;
}

/// Whether `target` is a diff of a working tree (read in a checkout) rather than one between
/// commits (read in the repository).
#[must_use]
pub fn of_work_tree(target: &DiffTarget) -> bool {
    match target {
        DiffTarget::Unstaged | DiffTarget::Staged | DiffTarget::Uncommitted => true,
        DiffTarget::Branch { .. } | DiffTarget::Commit { .. } => false,
    }
}

impl PatchStream {
    /// The core's options: batches kept between [`limits::BATCH_MIN`] and
    /// [`limits::BATCH_MAX`], files never larger than a block.
    #[must_use]
    pub fn options(&self) -> PatchStreamOptions {
        let block = limits::BLOCK as u64;
        PatchStreamOptions {
            batch_bytes: usize::try_from(
                self.batch_bytes.clamp(limits::BATCH_MIN, limits::BATCH_MAX),
            )
            .unwrap_or(usize::MAX),
            max_file_bytes: Some(
                usize::try_from(self.max_file_bytes.unwrap_or(block).min(block))
                    .unwrap_or(usize::MAX),
            ),
            fingerprint: self.fingerprint,
        }
    }
}

fn text(field: &str, value: &str) -> Result<(), String> {
    if value.len() > limits::TEXT {
        Err(format!("{field} is longer than {} bytes", limits::TEXT))
    } else if value.contains('\0') {
        Err(format!("{field} holds a NUL"))
    } else {
        Ok(())
    }
}

fn absolute(field: &str, value: &str) -> Result<(), String> {
    text(field, value)?;
    if value.starts_with('/') {
        Ok(())
    } else {
        Err(format!("{field} is not an absolute path"))
    }
}

/// A file's path inside a checkout: relative, and never git's magic pathspec (`:(…)`).
fn inside(field: &str, value: &str) -> Result<(), String> {
    text(field, value)?;
    if value.is_empty() || value.starts_with('/') || value.starts_with(':') {
        Err(format!("{field} is not a path inside the checkout"))
    } else {
        Ok(())
    }
}

fn optional(
    field: &str,
    value: Option<&str>,
    check: fn(&str, &str) -> Result<(), String>,
) -> Result<(), String> {
    value.map_or(Ok(()), |value| check(field, value))
}

fn target(target: &DiffTarget) -> Result<(), String> {
    match target {
        DiffTarget::Unstaged | DiffTarget::Staged | DiffTarget::Uncommitted => Ok(()),
        DiffTarget::Branch { base, branch } => {
            text("target.base", base)?;
            text("target.branch", branch)
        }
        DiffTarget::Commit { id } => text("target.id", id),
    }
}

/// A diff of the working tree names its checkout; one between commits names none.
fn where_read(of: &DiffTarget, checkout: Option<&str>) -> Result<(), String> {
    target(of)?;
    match (of_work_tree(of), checkout) {
        (true, Some(checkout)) => text("checkout", checkout),
        (true, None) => Err("a diff of the working tree needs checkout".to_owned()),
        (false, None) => Ok(()),
        (false, Some(_)) => {
            Err("a diff between commits is read in the repository, without checkout".to_owned())
        }
    }
}

fn range(range: &CommitRange) -> Result<(), String> {
    match range {
        CommitRange::Own { branch, base } | CommitRange::Shared { branch, base } => {
            text("range.branch", branch)?;
            text("range.base", base)
        }
        CommitRange::All { branch } => text("range.branch", branch),
    }
}

impl Ask {
    /// Checks the limits of the parameters (see [`limits`]); a fixed English sentence naming
    /// the field otherwise. The core checks the rest (a revision that starts with `-`, a
    /// repository that is not registered) as it does for the app.
    ///
    /// # Errors
    /// The first parameter over a limit.
    pub fn check(&self) -> Result<(), String> {
        match self {
            Self::Ping(ask) => text("message", &ask.message),
            Self::Repositories(_)
            | Self::ArchivedRepositories(_)
            | Self::BranchNotes(_)
            | Self::Overview(_)
            | Self::LastFetched(_)
            | Self::PullRequests(_)
            | Self::WatchStatus(_)
            | Self::ScanSessions(_)
            | Self::ScanStatus(_)
            | Self::SessionCounts(_)
            | Self::SessionList(_)
            | Self::SessionRoots(_)
            | Self::ToolsReport(_)
            | Self::Focused(_)
            | Self::Shutdown(_)
            | Self::Subscribe(_)
            | Self::ArchiveRepository(_)
            | Self::RestoreRepository(_)
            | Self::DeleteRepository(_)
            | Self::UnbindSession(_) => Ok(()),
            Self::CommitAvatars(ask) => {
                if ask.asks.len() > limits::ASKS {
                    return Err(format!("asks holds more than {} people", limits::ASKS));
                }
                for person in &ask.asks {
                    if person.email.len() > limits::EMAIL {
                        return Err(format!("asks.email is longer than {} bytes", limits::EMAIL));
                    }
                    text("asks.email", &person.email)?;
                    if person.commits.len() > limits::ASK_COMMITS {
                        return Err(format!(
                            "asks.commits holds more than {} commits",
                            limits::ASK_COMMITS
                        ));
                    }
                    for commit in &person.commits {
                        text("asks.commits", commit)?;
                    }
                }
                Ok(())
            }
            Self::CommitPage(ask) => {
                range(&ask.range)?;
                if ask.count > limits::COUNT {
                    Err(format!("count is more than {}", limits::COUNT))
                } else if ask.skip > limits::SKIP {
                    Err(format!("skip is more than {}", limits::SKIP))
                } else {
                    Ok(())
                }
            }
            Self::CommitListKey(ask) => {
                text("branch", &ask.branch)?;
                optional("base", ask.base.as_deref(), text)
            }
            Self::CommitDetails(ask) => {
                text("commit", &ask.commit)?;
                optional("branch", ask.branch.as_deref(), text)
            }
            Self::LocationStatus(ask) => text("checkout", &ask.checkout),
            Self::Uncommitted(ask) => text("checkout", &ask.checkout),
            Self::StagedLines(ask) => {
                text("checkout", &ask.checkout)?;
                inside("path", &ask.path)
            }
            Self::ChangedFiles(ask) => where_read(&ask.target, ask.checkout.as_deref()),
            Self::Patch(ask) => {
                where_read(&ask.target, ask.checkout.as_deref())?;
                optional("path", ask.path.as_deref(), inside)?;
                optional("previousPath", ask.previous_path.as_deref(), inside)
            }
            Self::PatchStream(ask) => where_read(&ask.target, ask.checkout.as_deref()),
            Self::DiffFingerprint(ask) => where_read(&ask.target, ask.checkout.as_deref()),
            Self::Folders(ask) => optional("path", ask.path.as_deref(), absolute),
            Self::AddRepository(ask) => absolute("path", &ask.path),
            Self::SetBranchNote(ask) => {
                text("branch", &ask.branch)?;
                if ask.description.len() > limits::NOTE {
                    Err(format!("description is longer than {} bytes", limits::NOTE))
                } else {
                    Ok(())
                }
            }
            Self::BindSession(ask) => text("branch", &ask.branch),
            Self::SetSessionRoots(ask) => {
                let Some(roots) = &ask.roots else {
                    return Ok(());
                };
                if roots.len() > limits::ROOTS {
                    return Err(format!("roots holds more than {}", limits::ROOTS));
                }
                roots
                    .iter()
                    .try_for_each(|root| absolute("roots.path", &root.path))
            }
        }
    }
}

/// Reads a request in two steps: its kind first (one not in the list fails as unknown), then
/// its parameters (wrong ones fail as bad), then their limits.
///
/// # Errors
/// The failure's code ([`super::message::codes`]) and sentence.
pub fn read(ask: serde_json::Value, protocol: u32) -> Result<Ask, (&'static str, String)> {
    use super::message::codes;
    let kind = ask
        .get("kind")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let Some(kind) = kind.filter(|kind| KINDS.contains(&kind.as_str())) else {
        return Err((
            codes::UNKNOWN_REQUEST,
            "not a kind of request this helper answers".to_owned(),
        ));
    };
    let ask: Ask = serde_json::from_value(ask)
        .map_err(|error| (codes::BAD_REQUEST, format!("{kind}: {error}")))?;
    if ask.since() > protocol {
        return Err((
            codes::UNKNOWN_REQUEST,
            "not a kind of request this helper answers".to_owned(),
        ));
    }
    ask.check()
        .map_err(|error| (codes::BAD_REQUEST, format!("{kind}: {error}")))?;
    Ok(ask)
}
