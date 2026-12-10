//! What of a checkout's uncommitted changes is staged, line by line, and what staging or
//! unstaging a file, some of its lines or its permission change would put in the index.
//!
//! The page shows one list of changes: HEAD against the working tree, untracked files
//! included (`DiffTarget::Uncommitted`). For each file this module says whether nothing, part
//! or all of it is staged, and for a file whose lines can be staged one by one, which of its
//! changed lines are: a removed line counts by its line number in HEAD's version, an added
//! line by its number in the working tree's version. That is only said when HEAD's version
//! with exactly those lines changed is, byte for byte, what the index holds; otherwise the
//! file can only be staged or unstaged whole, and the reason is given.
//!
//! Every version is compared as git stores it: the working tree's after the repository's
//! filters (`core.autocrlf`, `eol`, clean filters), as `git diff HEAD` and `git add` see it.
//! Staging all of a file's lines therefore gives the very blob `git add` gives.
//!
//! What is staged but no longer shows in the list (a change staged, then undone in the file)
//! is listed apart ([`Uncommitted::hidden`]), so nothing staged is out of sight.
//!
//! Everything here reads; changing the index goes through `operations` (`Stage`,
//! `Unstage`), which uses [`resolve`] to work out each file's new entry.

pub(crate) mod lines;
pub(crate) mod read;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::diff::ChangeStatus;
use crate::git::GitError;
use crate::index_stamp;
use crate::tools::{self, ToolEnvironment};
use crate::untracked::UntrackedEntry;
use lines::{Block, Detected, LineSide, Selection};
use read::{Checkout, Located, RawEntry, Reader, Section};

/// A file's staged lines are given in [`UncommittedFile::staged_lines`] up to this many runs;
/// a file with more has them on request ([`staged_lines`]), so that the list stays small
/// whatever the files hold.
pub const INLINE_RANGES: usize = 64;

/// Which version a line number counts in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Side {
    /// HEAD's version: a removed line.
    Old,
    /// The working tree's version: an added line.
    New,
}

/// Changed lines `first..=last` (counting from 1) of one side. Every line in it must be one
/// the diff changed on that side; a span that takes in an unchanged line is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LineSpan {
    pub side: Side,
    pub first: u32,
    pub last: u32,
}

/// What of a file to stage or unstage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum Pick {
    /// The whole file: staging takes it as it is in the folder (new, deleted, binary, a link,
    /// whatever it is), unstaging puts back HEAD's version (or no entry, for a file HEAD does
    /// not have).
    File,
    /// Some changed lines, and the permission change when `mode` is set. Only for a file
    /// whose lines can be staged one by one ([`UncommittedFile::whole`] is `None`).
    Lines { spans: Vec<LineSpan>, mode: bool },
}

/// One file of a stage or unstage, with the fingerprint the page read it with
/// ([`UncommittedFile::fingerprint`]): when the file is no longer what that says, nothing is
/// done and the page reads it again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FilePick {
    pub path: String,
    pub fingerprint: String,
    pub pick: Pick,
}

/// Why a file can only be staged or unstaged whole.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum WholeReason {
    /// Not tracked yet.
    Untracked,
    /// New: HEAD does not have it.
    Added,
    /// Gone from the working tree, or from the index.
    Deleted,
    Binary,
    /// Only its permissions changed.
    ModeOnly,
    Symlink,
    Submodule,
    /// It changed kind (a file became a link, say).
    TypeChanged,
    /// What the index holds is not HEAD's version with some of the changed lines: it was
    /// staged and the file changed again since, in a way that took back something staged.
    Unreproducible,
    /// Telling which lines are staged would take too long (very many equal lines).
    TooComplex,
    /// It has unresolved conflicts.
    Conflicted,
}

/// A file only staged or unstaged whole: why, as a reason and in words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WholeFile {
    pub reason: WholeReason,
    pub words: String,
}

/// How much of a file is staged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Staged {
    None,
    Partly,
    All,
}

/// A text file's changed lines, and how many of them are staged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LineCounts {
    pub removed: u32,
    pub added: u32,
    /// `None` when that cannot be told line by line (see [`UncommittedFile::whole`]).
    pub staged_removed: Option<u32>,
    pub staged_added: Option<u32>,
}

/// A permission change (`100644` to `100755`, say), and whether it is staged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ModeChange {
    pub old: String,
    pub new: String,
    pub staged: bool,
}

/// Line numbers `first..=last`, counting from 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LineRange {
    pub first: u32,
    pub last: u32,
}

/// The staged lines of a file: removed lines by their number in HEAD's version, added lines
/// by theirs in the working tree's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StagedRanges {
    pub removed: Vec<LineRange>,
    pub added: Vec<LineRange>,
}

/// One file of the uncommitted changes, in the order of the uncommitted diff (git's files,
/// then the untracked ones).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UncommittedFile {
    pub path: String,
    /// Against HEAD; an untracked file is `added`.
    pub status: ChangeStatus,
    pub untracked: bool,
    /// Set when only the whole file can be staged or unstaged.
    pub whole: Option<WholeFile>,
    pub staged: Staged,
    /// For a text file whose content changed.
    pub lines: Option<LineCounts>,
    pub mode: Option<ModeChange>,
    /// Which lines are staged, when some but not all are and there are at most
    /// [`INLINE_RANGES`] runs of them.
    pub staged_lines: Option<StagedRanges>,
    /// Some but not all lines are staged, in more runs than fit here: ask [`staged_lines`].
    pub staged_lines_on_request: bool,
    /// The blob of HEAD's version and of the working tree's (as git would store it), as the
    /// uncommitted diff's `index` line names them: the page's diff is the one read here when
    /// they agree.
    pub head_blob: Option<String>,
    pub worktree_blob: Option<String>,
    /// Hand back with a stage or unstage of this file ([`FilePick`]).
    pub fingerprint: String,
}

/// A change staged that the uncommitted diff does not show, because the file no longer has it
/// (staged, then changed back; added to the index, then deleted from the folder). A commit
/// would include it as staged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HiddenChange {
    pub path: String,
    /// The index against HEAD.
    pub status: ChangeStatus,
    pub words: String,
    pub fingerprint: String,
}

/// A checkout's uncommitted changes and what of them is staged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Uncommitted {
    /// The top of the working tree.
    pub folder: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub files: Vec<UncommittedFile>,
    pub hidden: Vec<HiddenChange>,
    /// Why nothing can be staged or unstaged here now, in words; empty when it can.
    pub blockers: Vec<String>,
    /// What the index held while this was read (`index_stamp`): the same before the first read
    /// of it and after the last. Absent when it changed meanwhile or cannot be told. The page
    /// compares it with the watcher's (`watch::IndexOnly`) to skip reading again what it has.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub index_stamp: Option<String>,
}

/// The staged lines of one file, whole (see [`staged_lines`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileLines {
    pub path: String,
    pub fingerprint: String,
    pub staged: StagedRanges,
}

impl FileLines {
    /// A compact form for passing as raw bytes: a version byte (1), the fingerprint's 16
    /// characters, then for removed and then added lines the number of runs and each run as
    /// two LEB128 numbers: how far its first line is past the previous run's last (from 0),
    /// and how many lines it has beyond its first. A run of one line right after the previous
    /// one takes two bytes.
    #[must_use]
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = vec![1_u8];
        let mut fingerprint = self.fingerprint.as_bytes().to_vec();
        fingerprint.resize(16, b'0');
        out.extend_from_slice(&fingerprint);
        for runs in [&self.staged.removed, &self.staged.added] {
            leb128(&mut out, runs.len() as u64);
            let mut previous = 0_u32;
            for run in runs.iter() {
                leb128(&mut out, u64::from(run.first - previous));
                leb128(&mut out, u64::from(run.last - run.first));
                previous = run.last;
            }
        }
        out
    }
}

fn leb128(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let byte = (value & 0x7f) as u8;
        value >>= 7;
        if value == 0 {
            out.push(byte);
            return;
        }
        out.push(byte | 0x80);
    }
}

/// Why nothing can be staged in a checkout, in words a person can read as they are.
pub(crate) fn stage_blockers(checkout: &Checkout) -> Vec<String> {
    let mut blockers = Vec::new();
    if let Some(what) = &checkout.in_progress
        && what != "a bisect"
    {
        blockers.push(format!(
            "{what} is under way in this folder; finish or abort it in a terminal first"
        ));
    }
    if !checkout.conflicts.is_empty() {
        blockers.push(format!(
            "{} {} unresolved conflicts; resolve them in a terminal or an editor first",
            plural(checkout.conflicts.len(), "file"),
            if checkout.conflicts.len() == 1 {
                "has"
            } else {
                "have"
            }
        ));
    }
    blockers
}

/// Words for a folder without a working tree.
pub(crate) const NO_WORK_TREE: &str =
    "this folder has no working tree (a bare repository, or a folder inside .git)";

pub(crate) fn plural(count: usize, one: &str) -> String {
    if count == 1 {
        format!("1 {one}")
    } else {
        format!("{count} {one}s")
    }
}

/// Everything read about one path that has a change, staged or not.
#[derive(Debug, Clone)]
pub(crate) struct PathState {
    pub path: Vec<u8>,
    /// HEAD against the working tree (as `git diff HEAD` sees it).
    pub change: Option<RawEntry>,
    /// Its sections of the zero-context patch (two when it changed kind).
    pub sections: Vec<Section>,
    /// HEAD against the index.
    pub staged: Option<RawEntry>,
    /// The folder has it as an untracked file.
    pub untracked: Option<UntrackedEntry>,
}

/// The index's entry for a path, against HEAD's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum IndexSide {
    /// Nothing staged: the index has what HEAD has (or neither has it, or the index marks it
    /// as only intended to be added).
    AsHead,
    Entry {
        mode: String,
        oid: String,
    },
    /// HEAD has it, the index does not.
    Removed,
}

/// A mode and a blob (or commit, for a submodule).
pub(crate) type Version = (String, String);

fn is_zero(oid: &str) -> bool {
    oid.bytes().all(|byte| byte == b'0')
}

impl PathState {
    pub fn shown(&self) -> String {
        String::from_utf8_lossy(&self.path).into_owned()
    }

    pub fn head(&self) -> Option<Version> {
        let from = |entry: &RawEntry| {
            (entry.status != ChangeStatus::Added && !is_zero(&entry.old_oid))
                .then(|| (entry.old_mode.clone(), entry.old_oid.clone()))
        };
        match (&self.change, &self.staged) {
            (Some(change), _) => from(change),
            (None, Some(staged)) => from(staged),
            (None, None) => None,
        }
    }

    pub fn index(&self) -> IndexSide {
        match &self.staged {
            None => IndexSide::AsHead,
            Some(staged) if staged.status == ChangeStatus::Deleted => IndexSide::Removed,
            Some(staged) => IndexSide::Entry {
                mode: staged.new_mode.clone(),
                oid: staged.new_oid.clone(),
            },
        }
    }

    /// The working tree's version as the uncommitted diff has it; `None` when it shows the
    /// file deleted.
    pub fn worktree(&self) -> Option<Version> {
        let change = self.change.as_ref()?;
        if change.status == ChangeStatus::Deleted {
            return None;
        }
        // The section that has a new side: the second when the file changed kind.
        let oid = self
            .sections
            .iter()
            .rev()
            .find_map(|section| section.new_oid.clone().filter(|oid| !is_zero(oid)))
            .or_else(|| {
                // No `index` line: only the mode changed, the content is HEAD's.
                (self.sections.len() == 1 && self.sections[0].new_oid.is_none())
                    .then(|| change.old_oid.clone())
            })
            .unwrap_or_else(|| change.new_oid.clone());
        Some((change.new_mode.clone(), oid))
    }

    /// Changes whenever anything that decides what staging this path would do changes: HEAD's
    /// version, the index's, the working tree's (its content as git would store it), and
    /// whether it is untracked.
    pub fn fingerprint(&self) -> String {
        let mut hasher = std::hash::DefaultHasher::new();
        self.path.hash(&mut hasher);
        self.head().hash(&mut hasher);
        self.change
            .as_ref()
            .map(|change| (change.status as u8, &change.new_mode))
            .hash(&mut hasher);
        self.worktree().hash(&mut hasher);
        format!("{:?}", self.index()).hash(&mut hasher);
        self.untracked
            .as_ref()
            .map(|entry| (entry.mode, &entry.oid))
            .hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    }

    /// The section to read lines from, when the content of a regular text file changed.
    fn text_section(&self) -> Option<&Section> {
        let change = self.change.as_ref()?;
        let regular = |mode: &str| mode == "100644" || mode == "100755";
        (change.status == ChangeStatus::Modified
            && regular(&change.old_mode)
            && regular(&change.new_mode)
            && self.sections.len() == 1
            && !self.sections[0].binary
            && self.sections[0].new_oid.is_some())
        .then(|| &self.sections[0])
    }

    /// Why only the whole file can be staged, judging by the change alone (not by what the
    /// index holds); `None` for a text file whose content changed.
    fn whole_by_change(&self) -> Option<WholeReason> {
        let change = self.change.as_ref()?;
        if self
            .staged
            .as_ref()
            .is_some_and(|staged| staged.status == ChangeStatus::Unmerged)
        {
            return Some(WholeReason::Conflicted);
        }
        let is = |mode: &str, kind: &str| change.old_mode == kind || mode == kind;
        Some(match change.status {
            ChangeStatus::Added => WholeReason::Added,
            ChangeStatus::Deleted => WholeReason::Deleted,
            ChangeStatus::TypeChanged => WholeReason::TypeChanged,
            ChangeStatus::Unmerged => WholeReason::Conflicted,
            _ if self.sections.len() > 1 => WholeReason::TypeChanged,
            _ if is(&change.new_mode, "160000") => WholeReason::Submodule,
            _ if is(&change.new_mode, "120000") => WholeReason::Symlink,
            _ if self.sections.first().is_some_and(|section| section.binary) => WholeReason::Binary,
            _ if self.text_section().is_none() => WholeReason::ModeOnly,
            _ => return None,
        })
    }

    /// Whether the line-by-line answer needs HEAD's and the index's contents: some but not all
    /// of a text file's content is staged.
    fn needs_contents(&self) -> Option<(String, String)> {
        let section = self.text_section()?;
        let head = self.head()?;
        let IndexSide::Entry { oid, .. } = self.index() else {
            return None;
        };
        let worktree = section.new_oid.as_deref()?;
        (oid != head.1 && oid != worktree && !is_zero(&oid)).then_some((head.1, oid))
    }
}

/// How a text file's lines stand in the index.
#[derive(Debug, Clone)]
pub(crate) struct LinesState {
    pub blocks: Vec<Block>,
    pub head_content: Option<Vec<u8>>,
    /// Which changed lines are staged.
    pub selection: Selection,
    /// The permission change is staged (false when there is none).
    pub mode_staged: bool,
}

/// What can be said about a tracked path's change.
#[derive(Debug, Clone)]
pub(crate) enum Standing {
    /// Its lines can be staged one by one.
    Lines(LinesState),
    Whole(WholeReason, Staged),
}

fn whole_words(reason: WholeReason, detail: Option<&str>) -> String {
    let words = match reason {
        WholeReason::Untracked => "a new file, not tracked yet",
        WholeReason::Added => "a new file",
        WholeReason::Deleted => "deleted",
        WholeReason::Binary => "a binary file",
        WholeReason::ModeOnly => "only its permissions changed",
        WholeReason::Symlink => "a symbolic link",
        WholeReason::Submodule => "a submodule",
        WholeReason::TypeChanged => "it changed kind",
        WholeReason::Unreproducible => {
            "what is staged is no longer part of the file's changes (it was staged, then the file changed again)"
        }
        WholeReason::TooComplex => "telling which lines are staged would take too long",
        WholeReason::Conflicted => "it has unresolved conflicts",
    };
    match detail {
        Some(detail) => format!("{words}: {detail}"),
        None => words.to_owned(),
    }
}

/// How much of a whole-file change is staged, from the versions alone.
fn whole_staged(state: &PathState) -> Staged {
    match (state.index(), state.worktree()) {
        (IndexSide::AsHead, _) => Staged::None,
        (IndexSide::Removed, None) => Staged::All,
        (IndexSide::Entry { mode, oid }, Some(worktree))
            if (mode.clone(), oid.clone()) == worktree =>
        {
            Staged::All
        }
        _ => Staged::Partly,
    }
}

/// Where a tracked path's change stands; `contents` has HEAD's and the index's blobs for the
/// paths [`PathState::needs_contents`] named.
pub(crate) fn standing(
    state: &PathState,
    contents: &HashMap<String, Vec<u8>>,
) -> Result<Standing, (WholeReason, Staged, Option<String>)> {
    if let Some(reason) = state.whole_by_change() {
        return Ok(Standing::Whole(reason, whole_staged(state)));
    }
    let section = state.text_section().expect("a text change");
    let change = state.change.as_ref().expect("a text change");
    let head = state.head().expect("a modified file has a HEAD version");
    let worktree = state
        .worktree()
        .expect("a modified file has a working-tree version");
    let blocks = lines::parse_blocks(&section.bytes)
        .map_err(|error| (WholeReason::Unreproducible, Staged::Partly, Some(error)))?;
    let mode_changed = change.old_mode != change.new_mode;
    let (index_mode, index_oid) = match state.index() {
        IndexSide::AsHead => {
            return Ok(Standing::Lines(LinesState {
                selection: Selection::none(&blocks),
                blocks,
                head_content: None,
                mode_staged: false,
            }));
        }
        IndexSide::Removed => return Ok(Standing::Whole(WholeReason::Deleted, Staged::Partly)),
        IndexSide::Entry { mode, oid } => (mode, oid),
    };
    let unreproducible = |detail: &str| {
        Err((
            WholeReason::Unreproducible,
            Staged::Partly,
            Some(detail.to_owned()),
        ))
    };
    let mode_staged = if index_mode == worktree.0 {
        mode_changed
    } else if index_mode == head.0 {
        false
    } else {
        return unreproducible("the staged version has other permissions than the file");
    };
    let selection = if index_oid == head.1 {
        Selection::none(&blocks)
    } else if index_oid == worktree.1 {
        Selection::all(&blocks)
    } else {
        let (Some(old), Some(wanted)) = (contents.get(&head.1), contents.get(&index_oid)) else {
            return Err((
                WholeReason::Unreproducible,
                Staged::Partly,
                Some("the versions could not be read".to_owned()),
            ));
        };
        let old_lines = lines::split_lines(old);
        if !lines::blocks_match(&old_lines, &blocks) {
            return unreproducible("the diff does not match HEAD's version");
        }
        match lines::detect(&old_lines, &lines::split_lines(wanted), &blocks) {
            Detected::Choice(selection) => {
                // Only an answer that puts the index's version together exactly is given.
                if lines::build(&old_lines, &blocks, &selection).as_deref() != Ok(wanted) {
                    return unreproducible("the staged version does not follow from the changes");
                }
                return Ok(Standing::Lines(LinesState {
                    blocks,
                    head_content: Some(old.clone()),
                    selection,
                    mode_staged,
                }));
            }
            Detected::NoChoice => return Err((WholeReason::Unreproducible, Staged::Partly, None)),
            Detected::TooComplex => return Err((WholeReason::TooComplex, Staged::Partly, None)),
        }
    };
    Ok(Standing::Lines(LinesState {
        blocks,
        head_content: None,
        selection,
        mode_staged,
    }))
}

/// Everything read about the changed paths of a checkout (or of `only` among them).
pub(crate) struct ReadPaths {
    pub states: Vec<PathState>,
    /// Indices into `states` of the paths with a change, in git's order.
    pub changed: Vec<usize>,
    /// Of the untracked files, in `git ls-files` order.
    pub untracked: Vec<usize>,
    /// Of the staged changes the uncommitted diff does not show.
    pub hidden: Vec<usize>,
    /// HEAD's and the index's blobs of partly staged text files.
    pub contents: HashMap<String, Vec<u8>>,
}

pub(crate) fn read_paths(
    environment: Option<&ToolEnvironment>,
    checkout: &Checkout,
    only: Option<&[Vec<u8>]>,
) -> Result<ReadPaths, GitError> {
    let reader = Reader {
        environment,
        root: &checkout.root,
    };
    let base = checkout.base.as_str();
    // Four independent reads, side by side.
    let (staged, changed, sections, untracked) = std::thread::scope(|scope| {
        let staged = scope.spawn(|| reader.staged(base, only));
        let changed = scope.spawn(|| reader.changed(base, only));
        let sections = scope.spawn(|| reader.sections(base, only));
        let untracked = reader.untracked(only);
        (
            staged.join().expect("no panic"),
            changed.join().expect("no panic"),
            sections.join().expect("no panic"),
            untracked,
        )
    });
    let (staged, changed, mut sections, untracked) = (staged?, changed?, sections?, untracked?);
    let mut states: Vec<PathState> = Vec::new();
    let mut by_path: HashMap<Vec<u8>, usize> = HashMap::new();
    let mut read = ReadPaths {
        states: Vec::new(),
        changed: Vec::new(),
        untracked: Vec::new(),
        hidden: Vec::new(),
        contents: HashMap::new(),
    };
    for change in changed {
        let index = states.len();
        by_path.insert(change.path.clone(), index);
        read.changed.push(index);
        states.push(PathState {
            sections: sections.remove(&change.path).unwrap_or_default(),
            path: change.path.clone(),
            change: Some(change),
            staged: None,
            untracked: None,
        });
    }
    for entry in untracked {
        let path = entry.path.as_bytes().to_vec();
        let index = *by_path.entry(path.clone()).or_insert_with(|| {
            states.push(PathState {
                path,
                change: None,
                sections: Vec::new(),
                staged: None,
                untracked: None,
            });
            states.len() - 1
        });
        states[index].untracked = Some(entry);
        read.untracked.push(index);
    }
    for entry in staged {
        match by_path.get(&entry.path) {
            Some(&index) => states[index].staged = Some(entry),
            None => {
                read.hidden.push(states.len());
                states.push(PathState {
                    path: entry.path.clone(),
                    change: None,
                    sections: Vec::new(),
                    staged: Some(entry),
                    untracked: None,
                });
            }
        }
    }
    let wanted: Vec<String> = states
        .iter()
        .filter_map(PathState::needs_contents)
        .flat_map(|(head, index)| [head, index])
        .collect();
    let ids: Vec<&str> = wanted.iter().map(String::as_str).collect();
    read.contents = reader.blobs(&ids)?;
    read.states = states;
    Ok(read)
}

/// A file of the list from a path with a change in the uncommitted diff.
fn tracked_file(state: &PathState, contents: &HashMap<String, Vec<u8>>) -> UncommittedFile {
    let change = state.change.as_ref().expect("a changed path");
    let section = state.sections.first();
    let mut file = UncommittedFile {
        path: state.shown(),
        status: change.status,
        untracked: false,
        whole: None,
        staged: Staged::None,
        lines: state.text_section().map(|section| LineCounts {
            removed: section.removed,
            added: section.added,
            staged_removed: None,
            staged_added: None,
        }),
        mode: None,
        staged_lines: None,
        staged_lines_on_request: false,
        head_blob: state.head().map(|(_, oid)| oid),
        worktree_blob: state.worktree().map(|(_, oid)| oid),
        fingerprint: state.fingerprint(),
    };
    let regular = |mode: &str| mode == "100644" || mode == "100755";
    let mode_changed = change.status == ChangeStatus::Modified
        && change.old_mode != change.new_mode
        && regular(&change.old_mode)
        && regular(&change.new_mode);
    if file.lines.is_none() && section.is_some_and(|section| !section.binary) {
        // A whole-file change with text: still say how many lines it has.
        let (removed, added) = state.sections.iter().fold((0, 0), |(r, a), section| {
            (r + section.removed, a + section.added)
        });
        if removed + added > 0 {
            file.lines = Some(LineCounts {
                removed,
                added,
                staged_removed: None,
                staged_added: None,
            });
        }
    }
    match standing(state, contents) {
        Ok(Standing::Lines(lines_state)) => {
            let (staged_removed, staged_added) = lines_state.selection.counts();
            if let Some(counts) = &mut file.lines {
                counts.staged_removed = Some(u32::try_from(staged_removed).unwrap_or(u32::MAX));
                counts.staged_added = Some(u32::try_from(staged_added).unwrap_or(u32::MAX));
            }
            let content = if lines_state.selection.is_none() {
                Staged::None
            } else if lines_state.selection.is_all() {
                Staged::All
            } else {
                Staged::Partly
            };
            file.staged = if mode_changed {
                match (content, lines_state.mode_staged) {
                    (Staged::None, false) => Staged::None,
                    (Staged::All, true) => Staged::All,
                    _ => Staged::Partly,
                }
            } else {
                content
            };
            if content == Staged::Partly {
                let (removed, added) = lines_state.selection.ranges(&lines_state.blocks);
                if removed.len() + added.len() <= INLINE_RANGES {
                    file.staged_lines = Some(ranges(removed, added));
                } else {
                    file.staged_lines_on_request = true;
                }
            }
            if mode_changed {
                file.mode = Some(ModeChange {
                    old: change.old_mode.clone(),
                    new: change.new_mode.clone(),
                    staged: lines_state.mode_staged,
                });
            }
        }
        Ok(Standing::Whole(reason, staged)) => {
            file.whole = Some(WholeFile {
                reason,
                words: whole_words(reason, None),
            });
            file.staged = staged;
            if reason == WholeReason::ModeOnly {
                file.mode = Some(ModeChange {
                    old: change.old_mode.clone(),
                    new: change.new_mode.clone(),
                    staged: staged == Staged::All,
                });
            }
        }
        Err((reason, staged, detail)) => {
            file.whole = Some(WholeFile {
                reason,
                words: whole_words(reason, detail.as_deref()),
            });
            file.staged = staged;
        }
    }
    file
}

fn ranges(removed: Vec<lines::Run>, added: Vec<lines::Run>) -> StagedRanges {
    let convert = |runs: Vec<lines::Run>| {
        runs.into_iter()
            .map(|(first, last)| LineRange { first, last })
            .collect()
    };
    StagedRanges {
        removed: convert(removed),
        added: convert(added),
    }
}

fn untracked_file(state: &PathState) -> UncommittedFile {
    let entry = state.untracked.as_ref().expect("an untracked path");
    UncommittedFile {
        path: entry.path.clone(),
        status: ChangeStatus::Added,
        untracked: true,
        whole: Some(WholeFile {
            reason: WholeReason::Untracked,
            words: whole_words(WholeReason::Untracked, None),
        }),
        staged: Staged::None,
        // Every line of it is added, as its patch in the diff says (none for a binary or an
        // empty file, or one over the diff's size limit, whose patch is its header alone).
        lines: entry.lines.map(|added| LineCounts {
            removed: 0,
            added,
            staged_removed: None,
            staged_added: None,
        }),
        mode: None,
        staged_lines: None,
        staged_lines_on_request: false,
        head_blob: None,
        worktree_blob: Some(entry.oid.clone()),
        fingerprint: state.fingerprint(),
    }
}

fn hidden_change(state: &PathState) -> HiddenChange {
    let staged = state.staged.as_ref().expect("a staged path");
    let words = match staged.status {
        ChangeStatus::Added => "added to the index, but the file is no longer in the folder",
        ChangeStatus::Modified => {
            "a change is staged that the file no longer has (it was changed back after staging)"
        }
        ChangeStatus::TypeChanged => "staged as another kind of file than the folder has",
        _ => "staged, but the folder no longer shows this change",
    };
    HiddenChange {
        path: state.shown(),
        status: staged.status,
        words: words.to_owned(),
        fingerprint: state.fingerprint(),
    }
}

/// The uncommitted changes of the checkout at `repo` (any folder inside it), each with what of
/// it is staged; see the module comment.
///
/// # Errors
/// Fails when git cannot be run or `repo` is not in a repository.
pub fn uncommitted(repo: &Path) -> Result<Uncommitted, GitError> {
    uncommitted_in(tools::current().as_deref(), repo)
}

pub(crate) fn uncommitted_in(
    environment: Option<&ToolEnvironment>,
    repo: &Path,
) -> Result<Uncommitted, GitError> {
    let checkout = match read::checkout(environment, repo)? {
        Located::Checkout(checkout) => checkout,
        Located::NoWorkTree => {
            return Ok(Uncommitted {
                folder: repo.display().to_string(),
                head: None,
                branch: None,
                files: Vec::new(),
                hidden: Vec::new(),
                blockers: vec![NO_WORK_TREE.to_owned()],
                index_stamp: None,
            });
        }
    };
    let read = read_paths(environment, &checkout, None)?;
    let mut files: Vec<UncommittedFile> = read
        .changed
        .iter()
        .map(|&index| tracked_file(&read.states[index], &read.contents))
        .collect();
    files.extend(
        read.untracked
            .iter()
            .map(|&index| untracked_file(&read.states[index])),
    );
    let hidden = read
        .hidden
        .iter()
        .map(|&index| hidden_change(&read.states[index]))
        .collect();
    // The same before the first read and after the last: everything read saw that index
    // (a read that refreshed the files' times on the way changed none of what it holds).
    let after = index_stamp::of(&checkout.index.path, &checkout.index.object_format);
    let index_stamp = checkout
        .index
        .stamp
        .clone()
        .filter(|before| after.as_ref() == Some(before));
    Ok(Uncommitted {
        folder: checkout.root.display().to_string(),
        head: checkout.head.clone(),
        branch: checkout.branch.clone(),
        files,
        hidden,
        blockers: stage_blockers(&checkout),
        index_stamp,
    })
}

/// The raw path of `shown` among `states` (paths that are not UTF-8 reach the page with
/// replacement characters); `None` when no path or more than one shows like that.
pub(crate) fn find_path<'a>(states: &'a [PathState], shown: &str) -> Option<&'a PathState> {
    let mut found = states.iter().filter(|state| state.shown() == shown);
    let first = found.next()?;
    found.next().is_none().then_some(first)
}

/// Paths to restrict a read to: the picked ones as bytes, or `None` (read everything) when one
/// of them may stand for a path that is not UTF-8.
pub(crate) fn restriction(shown: &[&str]) -> Option<Vec<Vec<u8>>> {
    shown
        .iter()
        .all(|path| !path.contains('\u{fffd}'))
        .then(|| shown.iter().map(|path| path.as_bytes().to_vec()).collect())
}

/// Every staged line of the file `path` in the checkout at `repo`, for a file with more runs
/// of them than [`Uncommitted`] carries (see [`INLINE_RANGES`]). Nothing is staged line by line
/// (empty runs) when the file cannot be read line by line.
///
/// # Errors
/// Fails when git cannot be run, there is no such changed file, or it is not in a working
/// tree.
pub fn staged_lines(repo: &Path, path: &str) -> Result<FileLines, GitError> {
    let environment = tools::current();
    let environment = environment.as_deref();
    let Located::Checkout(checkout) = read::checkout(environment, repo)? else {
        return Err(GitError::Invalid(NO_WORK_TREE.to_owned()));
    };
    let only = restriction(&[path]);
    let read = read_paths(environment, &checkout, only.as_deref())?;
    let state = find_path(&read.states, path)
        .ok_or_else(|| GitError::Invalid(format!("{path} has no uncommitted change")))?;
    let staged = match state
        .change
        .as_ref()
        .map(|_| standing(state, &read.contents))
    {
        Some(Ok(Standing::Lines(lines_state))) => {
            let (removed, added) = lines_state.selection.ranges(&lines_state.blocks);
            ranges(removed, added)
        }
        _ => StagedRanges {
            removed: Vec::new(),
            added: Vec::new(),
        },
    };
    Ok(FileLines {
        path: state.shown(),
        fingerprint: state.fingerprint(),
        staged,
    })
}

/// What a stage or unstage does to one path's index entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Target {
    /// Nothing changes.
    Unchanged,
    /// The file as it is in the folder, filters applied, as `git add` takes it (a deleted file
    /// leaves the index).
    FromFolder,
    /// HEAD's entry, or none when HEAD does not have the path.
    Head(Option<Version>),
    /// A new blob with this content and mode.
    Blob { mode: String, content: Vec<u8> },
}

/// Works out what staging (`stage`) or unstaging `pick` of the path `state` does to its index
/// entry, and says it in words; or why it cannot be done.
pub(crate) fn resolve(
    state: &PathState,
    contents: &HashMap<String, Vec<u8>>,
    pick: &Pick,
    stage: bool,
    head_contents: impl FnOnce(&str) -> Result<Vec<u8>, GitError>,
) -> Result<(Target, String), String> {
    let shown = state.shown();
    let verb = if stage { "Stage" } else { "Unstage" };
    match pick {
        Pick::File => {
            if stage {
                let staged_all = state.untracked.is_none()
                    && state.change.is_some()
                    && whole_staged(state) == Staged::All;
                if staged_all {
                    Ok((Target::Unchanged, format!("{shown} is staged already")))
                } else {
                    Ok((Target::FromFolder, format!("{verb} {shown}")))
                }
            } else if state.index() == IndexSide::AsHead {
                Ok((Target::Unchanged, format!("nothing of {shown} is staged")))
            } else {
                Ok((Target::Head(state.head()), format!("{verb} {shown}")))
            }
        }
        Pick::Lines { spans, mode } => {
            if state.change.is_none() {
                return Err(format!(
                    "{shown} shows no change in the folder, so it has no lines to {}",
                    verb.to_lowercase()
                ));
            }
            let lines_state = match standing(state, contents) {
                Ok(Standing::Lines(lines_state)) => lines_state,
                Ok(Standing::Whole(reason, _)) | Err((reason, _, _)) => {
                    return Err(format!(
                        "only the whole of {shown} can be {}d: {}",
                        verb.to_lowercase(),
                        whole_words(reason, None)
                    ));
                }
            };
            let change = state.change.as_ref().expect("checked above");
            let head = state.head().expect("a text change has a HEAD version");
            let worktree = state
                .worktree()
                .expect("a text change has a working tree version");
            let blocks = &lines_state.blocks;
            let mut selection = lines_state.selection.clone();
            let mut moved = 0_usize;
            for span in spans {
                if span.first == 0 || span.last < span.first {
                    return Err(format!(
                        "{}..{} is not a range of lines",
                        span.first, span.last
                    ));
                }
                let (side, words) = match span.side {
                    Side::Old => (LineSide::Old, "a removed line of HEAD's version"),
                    Side::New => (LineSide::New, "an added line of the file"),
                };
                for number in span.first..=span.last {
                    let Some((block, offset)) = lines::locate(blocks, side, number) else {
                        return Err(format!("line {number} of {shown} is not {words}"));
                    };
                    let chosen = match side {
                        LineSide::Old => &mut selection.removed[block][offset],
                        LineSide::New => &mut selection.added[block][offset],
                    };
                    if *chosen != stage {
                        *chosen = stage;
                        moved += 1;
                    }
                }
            }
            let mode_changed = change.old_mode != change.new_mode;
            let mode_staged = if *mode && mode_changed {
                stage
            } else {
                lines_state.mode_staged
            };
            let mode_moved = mode_staged != lines_state.mode_staged;
            let new_mode = if mode_staged {
                worktree.0.clone()
            } else {
                head.0.clone()
            };
            let mut words = vec![];
            if moved > 0 {
                words.push(format!("{} of {shown}", plural(moved, "line")));
            }
            if mode_moved {
                words.push(format!("the permission change of {shown}"));
            }
            if words.is_empty() {
                return Ok((Target::Unchanged, format!("{shown}: nothing to change")));
            }
            let words = format!("{verb} {}", words.join(" and "));
            if selection.is_none() && !mode_staged {
                return Ok((Target::Head(Some(head)), words));
            }
            let old = match (lines_state.head_content, contents.get(&head.1)) {
                (Some(content), _) => content,
                (None, Some(content)) => content.clone(),
                (None, None) => head_contents(&head.1).map_err(|error| error.to_string())?,
            };
            let old_lines = lines::split_lines(&old);
            if !lines::blocks_match(&old_lines, blocks) {
                return Err(format!("{shown} changed while it was read; read it again"));
            }
            let content = lines::build(&old_lines, blocks, &selection).map_err(|_| {
                format!(
                    "these lines of {shown} cannot be {}d on their own: the last line of one version has no line end and another line would follow it; take the change to that last line too",
                    verb.to_lowercase()
                )
            })?;
            Ok((
                Target::Blob {
                    mode: new_mode,
                    content,
                },
                words,
            ))
        }
    }
}
