//! Agent sessions: which Claude Code, Claude Code Desktop and Codex sessions worked in which
//! checkout of a repository, and on which branch. A session is only a link: its source, id,
//! directories, branches, times and title. What a session said or did is never stored and
//! never shown.
//!
//! - [`scan`] reads the agents' own records (see `docs/requirements.md` for where they are)
//!   into the database. It is incremental: a file already read is read again only from
//!   where it grew, and only the head of a Codex rollout is ever decoded. What it found
//!   stays when the agents clean their files up.
//! - [`for_repository`] assigns sessions to a repository's branches and locations
//!   (checkouts) when asked, against the worktree and branch lists read from git just
//!   before. Nothing of that assignment is stored, so repositories added later, worktrees
//!   removed and branches renamed are reflected as they are; only a binding made by hand is.
//! - [`SessionIndexer`] runs scans in the background.

mod db;
mod indexer;
mod matching;
mod parse;
mod paths;
mod roots;
mod scan;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub use db::{BindError, bind, unbind};
pub use indexer::{Schedule, SessionIndexer, open_for_scan};
pub use matching::{
    FolderError, Opening, OpeningError, RepositoryShape, ShapeLocation, for_repository, opening,
    read_shape, session_folder,
};
pub use parse::usable_branch;
pub use paths::{Resumer, SessionLink, is_within, normalize, resume_command, shell_quote};
pub use roots::{ROOTS_SETTING, RootsError, default_roots, describe, roots, set_roots};
pub use scan::{ScanLimits, scan};

/// The home folder the default roots are looked for in (`$HOME`).
#[must_use]
pub fn home() -> std::path::PathBuf {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map_or_else(|| std::path::PathBuf::from("/"), std::path::PathBuf::from)
}

/// Which agent a session belongs to, or which agent's records a root holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SessionSource {
    /// Claude Code on the command line. Root: its configuration directory (`~/.claude`, or
    /// what `CLAUDE_CONFIG_DIR` names), whose `projects` folder holds the transcripts.
    ClaudeCode,
    /// Claude Code Desktop. Root: its session index. Its transcripts are Claude Code's, in a
    /// Claude Code root.
    ClaudeDesktop,
    /// Codex. Root: its home (`~/.codex`, or what `CODEX_HOME` names).
    Codex,
}

/// Where "Open session" opens a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum OpenWith {
    /// A session started in Claude Code Desktop: its `claude://` link.
    ClaudeDesktop,
    /// A Codex session: its `codex://` link, which the Codex app (or the ChatGPT desktop app,
    /// which keeps the scheme) opens.
    CodexApp,
    /// A Claude Code session started in a terminal: the terminal chosen in Settings, running
    /// its resume command (`terminal.rs`).
    Terminal,
}

/// What "Open session" did: where the session went, and, in a self-test (which opens
/// nothing), what would have been handed over.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionOpened {
    pub opens_with: OpenWith,
    /// The terminal it was handed to, for a session resumed in a terminal.
    pub terminal: Option<crate::terminal::TerminalApp>,
    /// That terminal's name ("Warp"), for the status pill.
    pub terminal_name: Option<String>,
    /// Only in a self-test: the link, or the command the terminal would have run. Never set
    /// otherwise, so the session's id and folder do not travel for nothing.
    pub unopened: Option<String>,
}

/// A directory to scan, and which agent's records it holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionRoot {
    pub source: SessionSource,
    /// Absolute.
    pub path: String,
}

/// A root as the settings page shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionRootStatus {
    pub source: SessionSource,
    pub path: String,
    pub exists: bool,
}

/// The roots in use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionRoots {
    pub roots: Vec<SessionRootStatus>,
    /// A list was chosen; false: the defaults, worked out from the home folder.
    pub custom: bool,
}

/// What one scan skipped or could not use, by kind. Counts only: never a path or anything a
/// record said.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkipCounts {
    /// Lines that are not a JSON object.
    pub bad_lines: u32,
    /// A last line still being written (no line end yet) that does not parse yet. It is read
    /// again once it is complete.
    pub partial_lines: u32,
    /// Lines over the size limit, passed over unread.
    pub oversized_lines: u32,
    /// Claude Code lines that belong to another session (history carried over when a
    /// session was resumed or forked).
    pub foreign_lines: u32,
    /// Claude Code lines of a subagent kept in the main transcript (`isSidechain`).
    pub sidechain_lines: u32,
    /// Files in which no session could be recognized.
    pub unrecognized_files: u32,
    /// Files that could not be opened or decoded.
    pub unreadable_files: u32,
    /// Empty files, and Codex rollouts whose first line is not complete yet.
    pub empty_files: u32,
    /// Codex threads started by another thread (subagents, reviews). Indexed, not shown.
    pub child_threads: u32,
    /// Desktop records without a Claude Code session id: nothing to resume or link.
    pub records_without_session_id: u32,
    /// Desktop deletion markers for sessions never indexed.
    pub unknown_deletions: u32,
}

/// What a scan did with one source's roots.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SourceScan {
    pub source: SessionSource,
    pub roots: u32,
    /// Roots whose directory does not exist (or cannot be listed).
    pub roots_missing: u32,
    /// Files found.
    pub files: u32,
    /// New or changed files, read.
    pub files_read: u32,
    /// Files unchanged since the last scan, not opened.
    pub files_unchanged: u32,
    /// Files indexed earlier and gone now (their sessions stay, marked).
    pub files_gone: u32,
    /// Bytes read to index: new files whole, grown files from where they grew, the head of a
    /// Codex rollout.
    #[ts(type = "number")]
    pub bytes_read: u64,
    /// Bytes read to check that a grown file is the one read before (its first bytes).
    #[ts(type = "number")]
    pub bytes_verified: u64,
    /// Sessions this scan added or changed.
    pub sessions_touched: u32,
    pub skipped: SkipCounts,
}

impl SourceScan {
    pub(crate) fn new(source: SessionSource) -> Self {
        Self {
            source,
            roots: 0,
            roots_missing: 0,
            files: 0,
            files_read: 0,
            files_unchanged: 0,
            files_gone: 0,
            bytes_read: 0,
            bytes_verified: 0,
            sessions_touched: 0,
            skipped: SkipCounts::default(),
        }
    }
}

/// What one scan did.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScanSummary {
    /// Milliseconds since 1970.
    #[ts(type = "number")]
    pub started_at: i64,
    pub duration_ms: f64,
    /// One entry per source, in a fixed order: Claude Code, Claude Code Desktop, Codex.
    pub sources: Vec<SourceScan>,
    /// Sessions new to the index, child threads not counted (as in `sessions_total`).
    pub sessions_new: u32,
    /// Sessions in the index after the scan, child threads not counted.
    pub sessions_total: u32,
    /// Why the scan stopped early (the database failed). Files that could not be read are
    /// counted in `skipped`, not reported here.
    pub error: Option<String>,
}

/// Where a running scan is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScanProgress {
    /// Files looked at so far (found and compared with what was read before).
    pub files_seen: u32,
    /// Of those, read.
    pub files_read: u32,
    #[ts(type = "number")]
    pub bytes_read: u64,
}

/// The background indexer's state, for the page.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScanStatus {
    pub running: bool,
    /// A scan was asked for and has not started yet.
    pub pending: bool,
    /// Scans finished since the app started.
    pub completed: u32,
    /// While running.
    pub progress: Option<ScanProgress>,
    /// The last scan that finished.
    pub last: Option<ScanSummary>,
}

/// A branch a session was assigned to by hand.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionBinding {
    #[ts(type = "number")]
    pub repository_id: i64,
    pub branch: String,
}

/// One session, as a list of sessions shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionInfo {
    /// The index's own key for the session: what binding by hand takes.
    #[ts(type = "number")]
    pub key: i64,
    pub source: SessionSource,
    /// The agent's id, which its resume command takes.
    pub session_id: String,
    /// The title the agent (or a person, in the agent) gave it. `null` when there is none:
    /// the page names it from its source, directory and time instead. Nothing a session
    /// said is ever used as its title.
    pub title: Option<String>,
    /// Milliseconds since 1970.
    #[ts(type = "number | null")]
    pub started_at: Option<i64>,
    #[ts(type = "number | null")]
    pub last_active_at: Option<i64>,
    /// Where to resume it, and what "open folder" opens.
    pub directory: String,
    pub directory_exists: bool,
    /// `cd <directory> && claude --resume <id>` (or `codex resume <id>`), quoted for the
    /// shell, with the configuration directory when it is not the agent's default. Given
    /// even when the directory is gone: it says so on its own, and works again if the
    /// directory comes back.
    pub resume_command: String,
    /// Where "Open session" opens it (`opening`), decided by where it was started; `null` when
    /// it cannot be opened: an id that is not a UUID, or a link for a session from another
    /// configuration folder than the default (its resume command names one; a terminal is
    /// still offered). Says nothing of whether its record is still there (`record_missing`) or,
    /// for a terminal, whether its folder is (`directory_exists`): opening is refused when
    /// either is gone.
    pub opens_with: Option<OpenWith>,
    /// None of the files it was read from exists any more (the agent cleaned it up); the
    /// index keeps it.
    pub record_missing: bool,
    /// Deleted in Claude Code Desktop.
    pub deleted_in_app: bool,
    /// Archived in Claude Code Desktop, or in Codex.
    pub archived: bool,
    /// Assigned to a branch by hand; it then appears there and nowhere else.
    pub binding: Option<SessionBinding>,
}

/// One session in a group, with when it was there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionEntry {
    /// Index into `RepositorySessions.sessions`.
    pub session: u32,
    /// Milliseconds since 1970: the first and last time the session was seen there.
    #[ts(type = "number | null")]
    pub first_at: Option<i64>,
    #[ts(type = "number | null")]
    pub last_at: Option<i64>,
}

/// The sessions of one branch or one location.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionGroup {
    /// The branch name (branches) or the location's path (locations); empty for
    /// `withoutBranch`.
    pub key: String,
    pub count: u32,
    /// The latest `lastAt` in the group.
    #[ts(type = "number | null")]
    pub last_active_at: Option<i64>,
    /// Most recent first. Empty when only counts were asked for.
    pub entries: Vec<SessionEntry>,
}

/// A repository's sessions, by branch and by location.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositorySessions {
    #[ts(type = "number")]
    pub repository_id: i64,
    /// Every session listed below, once, most recently active first. Empty when only counts
    /// were asked for.
    pub sessions: Vec<SessionInfo>,
    /// Branches that exist, with the sessions that worked on them.
    pub branches: Vec<SessionGroup>,
    /// Branches the sessions recorded (or were bound to) that no longer exist.
    pub gone_branches: Vec<SessionGroup>,
    /// Checkouts git lists, with the sessions that ran in them.
    pub locations: Vec<SessionGroup>,
    /// Sessions of this repository that name no usable branch (none recorded, a detached
    /// checkout, or GitButler's workspace branch): only placed by directory.
    pub without_branch: SessionGroup,
    /// Sessions of this repository, each counted once.
    pub total: u32,
    /// Time spent reading git (worktrees and branches) and the index, in milliseconds.
    pub git_ms: f64,
    pub query_ms: f64,
}
