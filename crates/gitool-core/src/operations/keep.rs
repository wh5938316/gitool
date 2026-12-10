//! Pulling when uncommitted changes stand in the fast-forward's way, keeping them.
//!
//! A fast-forward that would overwrite uncommitted changes is refused by git, which then
//! changes nothing. `git merge --ff-only --autostash` instead sets the changes aside (`git
//! stash create`, then a hard reset), fast-forwards, and puts them back with `git stash apply`.
//! As read in git's source and tried on git 2.54.0 (`operations/tests.rs` pins these):
//! - They are put back without `--index`, as the folder had them: everything comes back
//!   unstaged (a file new in the index stays added). Staged content that is all in the
//!   folder only loses its staging, which the preview warns of; staged content that is not
//!   (staged, then changed again or undone) would be lost, so it rules this out, and so does
//!   a file staged as deleted but still in the folder (the autostash stops on it). See
//!   [`staged_elsewhere`].
//!   `git stash apply` also merges with `diff.algorithm`, which `git merge-tree` does not
//!   read: the prediction passes it on.
//! - git refuses to fast-forward over a path the fast-forward changes when what is staged for
//!   it is not the new version, or when it is changed in the folder; a file deleted in the
//!   folder is no obstacle (git puts the new version there), nor is a submodule out of step.
//!   See [`verdict`] for the cases tried.
//! - Putting them back is a merge (base: the old tip, ours: the new tip, theirs: the changes).
//!   When it conflicts git still exits 0: the conflicts are left in the files and the index,
//!   and the changes are kept in the stash list as well, named "autostash".
//! - A fast-forward that fails after setting them aside (a file git does not track is in the
//!   way) puts them back on the same commit; one that cannot start (not a fast-forward, a `git
//!   add -N` entry) sets nothing aside.
//! - A post-merge hook runs between the fast-forward and putting them back, while the
//!   changes are only in `MERGE_AUTOSTASH`; stopped there, they stay in it, and git sets no
//!   more aside until it is gone. A repository that runs one is never offered this.
//!
//! The plain pull is stopped beforehand only when git certainly refuses ([`FastForwardState::
//! stops_pull`]): a case outside those tried, a prediction that cannot be made or a read that
//! fails leave it to git, as before, and offer nothing.
//!
//! So the preview works out first, read-only, whether they would go back cleanly: the
//! folder's versions of the files changed on both sides, as git would store them, make a
//! tree and a commit on the old tip in a throwaway object directory, and `git merge-tree`
//! merges that with the upstream, as `git stash apply` would. Whatever it cannot be sure of
//! rules the pull out rather than being guessed at; a run that meets conflicts all the same
//! says where the changes are.

use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::process::{Output, Stdio};

use super::inspect::ScratchDir;
use super::plan::{folder_name, no_merge_options, plural};
use super::{
    BranchState, FastForwardState, KeepPrediction, MergedFile, Preview, Program, Snapshot, Step,
    UnmergeableFile,
};
use crate::git::{self, GitError, Pathspecs};
use crate::staging;
use crate::tools::ToolEnvironment;

/// How many files a sentence names before it counts the rest.
const NAMED: usize = 3;

impl FastForwardState {
    /// Whether git certainly refuses the fast-forward because of uncommitted changes, so that
    /// the plain pull is stopped beforehand and the pull keeping them offered: something is
    /// overwritten, every path both sides changed is a case tried, and putting the changes
    /// back could be worked out (or was ruled out on other grounds).
    #[must_use]
    pub fn stops_pull(&self) -> bool {
        !self.overwritten.is_empty()
            && self.unsure.is_empty()
            && !matches!(self.prediction, KeepPrediction::Unknown { .. })
    }

    /// A fast-forward nothing is in the way of.
    fn clear(target: String) -> Self {
        Self {
            target,
            overwritten: Vec::new(),
            unsure: Vec::new(),
            status_key: String::new(),
            post_merge_hooks: Vec::new(),
            staged: Vec::new(),
            staged_not_in_folder: Vec::new(),
            removed_but_present: Vec::new(),
            intent_to_add: Vec::new(),
            unmerged: Vec::new(),
            submodules: Vec::new(),
            pending_autostash: None,
            untracked: Vec::new(),
            unmergeable: Vec::new(),
            merged: Vec::new(),
            prediction: KeepPrediction::NotTried,
        }
    }
}

/// One path the fast-forward changes, as `git diff-tree --raw` lists it (no renames).
struct TreeChange {
    path: Vec<u8>,
    old_mode: String,
    new_mode: String,
    new_oid: String,
    status: u8,
}

/// One tracked path `git status --porcelain=v2` lists.
#[derive(Clone)]
struct StatusEntry {
    path: Vec<u8>,
    /// Staged, then in the folder: `b'.'` for unchanged.
    x: u8,
    y: u8,
    unmerged: bool,
    submodule: bool,
    head_mode: String,
    index_mode: String,
    worktree_mode: String,
    index_oid: String,
}

fn text(path: &[u8]) -> String {
    String::from_utf8_lossy(path).into_owned()
}

fn parse_tree_changes(raw: &[u8]) -> Result<Vec<TreeChange>, GitError> {
    let mut changes = Vec::new();
    let mut fields = raw
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty());
    while let Some(meta) = fields.next() {
        let meta = String::from_utf8_lossy(meta);
        let unparsed = || GitError::Unparsed(format!("diff-tree entry {meta:?}"));
        let parts: Vec<&str> = meta.trim_start_matches(':').split(' ').collect();
        let [old_mode, new_mode, _old_oid, new_oid, status] = parts[..] else {
            return Err(unparsed());
        };
        let path = fields.next().ok_or_else(unparsed)?.to_vec();
        changes.push(TreeChange {
            path,
            old_mode: old_mode.to_owned(),
            new_mode: new_mode.to_owned(),
            new_oid: new_oid.to_owned(),
            status: status.bytes().next().unwrap_or(b'X'),
        });
    }
    Ok(changes)
}

fn parse_status(raw: &[u8]) -> Result<Vec<StatusEntry>, GitError> {
    let mut entries = Vec::new();
    let mut records = raw
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    while let Some(record) = records.next() {
        let unparsed = || GitError::Unparsed(format!("status entry {:?}", text(record)));
        // Fields before the path, by kind: ordinary, renamed (followed by the original path
        // as a record of its own), unmerged.
        let count = match record.first() {
            Some(b'1') => 8,
            Some(b'2') => 9,
            Some(b'u') => 10,
            _ => continue,
        };
        let parts: Vec<&[u8]> = record.splitn(count + 1, |byte| *byte == b' ').collect();
        if parts.len() != count + 1 {
            return Err(unparsed());
        }
        let field = |at: usize| String::from_utf8_lossy(parts[at]).into_owned();
        let xy = parts[1];
        if xy.len() != 2 {
            return Err(unparsed());
        }
        let unmerged = record[0] == b'u';
        // Unmerged: stage 1, 2 and 3 modes, then the folder's; no single index entry.
        let (head_mode, index_mode, worktree_mode, index_oid) = if unmerged {
            (field(3), field(4), field(6), String::new())
        } else {
            (field(3), field(4), field(5), field(7))
        };
        entries.push(StatusEntry {
            path: parts[count].to_vec(),
            x: xy[0],
            y: xy[1],
            unmerged,
            submodule: parts[2].first() == Some(&b'S'),
            head_mode,
            index_mode,
            worktree_mode,
            index_oid,
        });
        if record[0] == b'2' {
            records.next();
        }
    }
    Ok(entries)
}

/// What git does about an uncommitted change when the fast-forward changes its path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    /// It refuses the fast-forward ("would be overwritten") and changes nothing.
    Refuses,
    /// It goes ahead.
    Fine,
    /// A case not tried: git is left to decide.
    Unsure,
}

/// What git does about `entry` when the fast-forward changes its path (`change`), as
/// `twoway_merge` in git's unpack-trees.c decides, for the cases tried on git 2.54.0 (each
/// pinned in `operations/tests.rs` or tried by hand: staged, `X`; in the folder, `Y`; the
/// fast-forward's change, its status letter). A staged change is refused unless the index
/// holds the new version already; a change in the folder is refused, but a file deleted
/// there is not (git puts the new version back) and neither is a submodule out of step (git
/// moves only its recorded commit). Anything else is [`Verdict::Unsure`]; unresolved
/// conflicts are too, since git then refuses any merge, for another reason.
fn verdict(change: &TreeChange, entry: &StatusEntry) -> Verdict {
    let gitlink = |mode: &str| mode == "160000";
    if entry.unmerged {
        return Verdict::Unsure;
    }
    if entry.submodule || gitlink(&change.old_mode) || gitlink(&change.new_mode) {
        let out_of_step = entry.submodule
            && entry.x == b'.'
            && change.status == b'M'
            && gitlink(&change.old_mode)
            && gitlink(&change.new_mode);
        return if out_of_step {
            Verdict::Fine
        } else {
            Verdict::Unsure
        };
    }
    let staged_as_new = (entry.index_mode.as_str(), entry.index_oid.as_str())
        == (change.new_mode.as_str(), change.new_oid.as_str());
    match (entry.x, entry.y, change.status) {
        (b'.', _, _) => {}
        (b'M', b'.' | b'M', b'M') | (b'A', b'.', b'A') if staged_as_new => return Verdict::Fine,
        (b'M' | b'D', _, b'M') | (b'A', _, b'A') if !staged_as_new => return Verdict::Refuses,
        _ => return Verdict::Unsure,
    }
    match (entry.y, change.status) {
        (b'M', b'M' | b'D' | b'T') | (b'T', b'M') | (b'A', b'A') => Verdict::Refuses,
        (b'D', b'M' | b'D') => Verdict::Fine,
        _ => Verdict::Unsure,
    }
}

fn regular(mode: &str) -> bool {
    mode == "100644" || mode == "100755"
}

/// Why git cannot merge the changes to a file by content when the fast-forward changes it
/// too; `None` for a text file both sides only edited.
fn unmergeable(change: &TreeChange, entry: &StatusEntry) -> Option<&'static str> {
    let kind = |mode: &str| match mode {
        "120000" => "a symbolic link",
        "160000" => "a submodule",
        _ => "not a regular file",
    };
    Some(match change.status {
        b'D' => "deleted upstream",
        b'A' => "added upstream",
        b'T' => "it changed kind upstream",
        _ if !regular(&change.old_mode) => kind(&change.old_mode),
        _ if !regular(&change.new_mode) => kind(&change.new_mode),
        _ if change.old_mode != change.new_mode => "its permissions changed upstream",
        // As the folder has it: that is what goes back (a staged deletion leaves no file).
        _ if entry.y == b'D' || entry.worktree_mode == "000000" => "deleted here",
        _ if entry.y == b'T' || entry.x == b'T' => "it changed kind here",
        _ if !regular(&entry.worktree_mode) => kind(&entry.worktree_mode),
        _ if entry.worktree_mode != entry.head_mode => "its permissions changed here",
        _ if change.path.contains(&b'\n') => "its name has a line break in it",
        _ => return None,
    })
}

/// Whether something git does not track (or ignores) is where the fast-forward puts the new
/// file `path`: the path itself, or a leading folder that is a file or a link. A leading path
/// the fast-forward deletes (a tracked file making way for a folder) does not count.
fn in_the_way(root: &Path, path: &[u8], deleted: &HashSet<&[u8]>) -> bool {
    if std::fs::symlink_metadata(root.join(OsStr::from_bytes(path))).is_ok() {
        return true;
    }
    path.iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'/')
        .map(|(at, _)| &path[..at])
        .filter(|leading| !deleted.contains(leading))
        .any(|leading| {
            std::fs::symlink_metadata(root.join(OsStr::from_bytes(leading)))
                .is_ok_and(|meta| !meta.is_dir())
        })
}

/// Runs git in `root` with `args`, extra environment `vars` and `input` on stdin, whatever
/// its exit status.
fn run(
    environment: Option<&ToolEnvironment>,
    root: &Path,
    pathspecs: Pathspecs,
    args: &[OsString],
    vars: &[(&str, &OsStr)],
    input: Option<&[u8]>,
) -> Result<Output, GitError> {
    let mut command = git::command_in(environment, root, pathspecs)?;
    command.args(args);
    for (name, value) in vars {
        command.env(name, value);
    }
    let Some(input) = input else {
        return command.output().map_err(GitError::Spawn);
    };
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(GitError::Spawn)?;
    let mut stdin = child.stdin.take().expect("stdin was requested as a pipe");
    let input = input.to_vec();
    // Its own thread: git may fill its stdout before it has read all of its input.
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let output = child.wait_with_output().map_err(GitError::Read)?;
    let _ = writer.join();
    Ok(output)
}

fn os(args: &[&str]) -> Vec<OsString> {
    args.iter().map(OsString::from).collect()
}

/// What a fast-forward of `branch` to its upstream (as last fetched) would meet in the folder
/// where it is checked out; `None` when it would not touch a folder with changes to tracked
/// files (not checked out, not behind, diverged, nothing changed there), or when the folder
/// could not be read: then git decides, as it always did.
#[must_use]
pub(super) fn fast_forward_state(
    environment: Option<&ToolEnvironment>,
    branch: &BranchState,
) -> Option<FastForwardState> {
    read_fast_forward(environment, branch).ok().flatten()
}

fn read_fast_forward(
    environment: Option<&ToolEnvironment>,
    branch: &BranchState,
) -> Result<Option<FastForwardState>, GitError> {
    let (Some(folder), Some(upstream)) = (&branch.folder, &branch.upstream) else {
        return Ok(None);
    };
    let Some(target) = &upstream.tip else {
        return Ok(None);
    };
    if !folder.present || !folder.tracked_changes || upstream.ahead > 0 || upstream.behind == 0 {
        return Ok(None);
    }
    let root = Path::new(&folder.path);
    let tip = git::checked_revision(&branch.tip)?;
    let target = git::checked_revision(target)?;
    let (changes, status) = std::thread::scope(|scope| {
        let changes = scope.spawn(|| {
            git::output_in(
                environment,
                root,
                &[
                    "diff-tree",
                    "-r",
                    "-z",
                    "--no-renames",
                    "--no-abbrev",
                    "--raw",
                    tip,
                    target,
                ],
            )
        });
        let status = git::output_in(
            environment,
            root,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--untracked-files=no",
                "--no-renames",
                "--ignore-submodules=none",
            ],
        );
        (changes.join().expect("no panic"), status)
    });
    let (changes, status) = (parse_tree_changes(&changes?)?, status?);
    let entries = parse_status(&status)?;
    let by_path: HashMap<&[u8], &StatusEntry> = entries
        .iter()
        .map(|entry| (entry.path.as_slice(), entry))
        .collect();
    let mut state = FastForwardState::clear(target.to_owned());
    for change in &changes {
        let Some(entry) = by_path.get(change.path.as_slice()) else {
            continue;
        };
        match verdict(change, entry) {
            Verdict::Refuses => state.overwritten.push(text(&change.path)),
            Verdict::Unsure => state.unsure.push(text(&change.path)),
            Verdict::Fine => {}
        }
    }
    // Nothing in the way, or a case git is left to decide: nothing more to read.
    if state.overwritten.is_empty() || !state.unsure.is_empty() {
        return Ok(Some(state));
    }

    // Everything the pull that keeps the changes depends on.
    let mut hasher = std::hash::DefaultHasher::new();
    status.hash(&mut hasher);
    state.status_key = format!("{:016x}", hasher.finish());
    state.post_merge_hooks = super::index::hooks(environment, root, &["post-merge"]);
    let mut staged_paths: Vec<Vec<u8>> = Vec::new();
    for entry in &entries {
        let path = text(&entry.path);
        if entry.unmerged {
            state.unmerged.push(path.clone());
        } else if entry.x != b'.' {
            staged_paths.push(entry.path.clone());
            // A new file stays added; anything else staged comes back unstaged.
            if entry.x != b'A' {
                state.staged.push(path.clone());
            }
        } else if entry.y == b'A' {
            state.intent_to_add.push(path.clone());
        }
        if entry.submodule {
            state.submodules.push(path);
        }
    }
    (state.staged_not_in_folder, state.removed_but_present) =
        staged_elsewhere(environment, root, &staged_paths)?;
    let pending = git::status_in(
        environment,
        root,
        &[
            "rev-parse",
            "--quiet",
            "--verify",
            "MERGE_AUTOSTASH^{commit}",
        ],
    )?;
    if pending.status.success() {
        state.pending_autostash = Some(String::from_utf8_lossy(&pending.stdout).trim().to_owned());
    }
    let deleted: HashSet<&[u8]> = changes
        .iter()
        .filter(|change| change.status == b'D')
        .map(|change| change.path.as_slice())
        .collect();
    state.untracked = changes
        .iter()
        .filter(|change| change.status == b'A' && !by_path.contains_key(change.path.as_slice()))
        .filter(|change| in_the_way(root, &change.path, &deleted))
        .map(|change| text(&change.path))
        .collect();

    // The files changed on both sides, each either merged by content or ruled out.
    let mut candidates: Vec<(&TreeChange, &StatusEntry)> = Vec::new();
    for change in &changes {
        let Some(entry) = by_path.get(change.path.as_slice()) else {
            continue;
        };
        // Ruled out already, as a whole: added with -N, conflicted, a submodule. What is staged
        // is merged as the folder has it, as `git stash apply` (without `--index`) does.
        if entry.unmerged || (entry.x == b'.' && entry.y == b'A') || entry.submodule {
            continue;
        }
        match unmergeable(change, entry) {
            Some(why) => state.unmergeable.push(UnmergeableFile {
                path: text(&change.path),
                why: why.to_owned(),
            }),
            None => candidates.push((change, entry)),
        }
    }
    let attributes = attributes(environment, root, &candidates)?;
    candidates.retain(|(change, _)| match attributes.get(change.path.as_slice()) {
        Some(why) => {
            state.unmergeable.push(UnmergeableFile {
                path: text(&change.path),
                why: (*why).to_owned(),
            });
            false
        }
        None => true,
    });
    state.unmergeable.sort_by(|a, b| a.path.cmp(&b.path));

    let ruled_out = !state.staged_not_in_folder.is_empty()
        || !state.removed_but_present.is_empty()
        || !state.intent_to_add.is_empty()
        || !state.unmerged.is_empty()
        || !state.submodules.is_empty()
        || state.pending_autostash.is_some()
        || !state.untracked.is_empty()
        || !state.unmergeable.is_empty()
        || !state.post_merge_hooks.is_empty();
    if !ruled_out {
        let (merged, prediction) = predict(environment, root, tip, target, &candidates);
        state.merged = merged;
        state.prediction = prediction;
    }
    Ok(Some(state))
}

/// Of the staged paths `staged`, those whose staged content `git stash apply` (without
/// `--index`) would not bring back, read as the uncommitted list reads them (`staging`):
/// - staged content that is not all in the folder: a change staged, then undone (a hidden
///   change), or staged and then changed again so that what is staged is not HEAD's version
///   with some of the folder's changes (or that cannot be told); a whole file whose staged
///   version is not the folder's. Put back, only the folder's version comes back, and the
///   staged one is left in a commit nothing points to.
/// - a file staged as deleted that is still in the folder (`git rm --cached`): git's hard
///   reset refuses to overwrite it, and the autostash stops with the changes in
///   `MERGE_AUTOSTASH`.
///
/// A file staged whole, or some of whose lines are staged, is in neither: its content is all
/// in the folder, and only the staging is lost.
fn staged_elsewhere(
    environment: Option<&ToolEnvironment>,
    root: &Path,
    staged: &[Vec<u8>],
) -> Result<(Vec<String>, Vec<String>), GitError> {
    let mut not_in_folder = Vec::new();
    let mut removed_but_present = Vec::new();
    if staged.is_empty() {
        return Ok((not_in_folder, removed_but_present));
    }
    let checkout = match staging::read::checkout(environment, root)? {
        staging::read::Located::Checkout(checkout) => checkout,
        staging::read::Located::NoWorkTree => {
            return Err(GitError::Invalid(staging::NO_WORK_TREE.to_owned()));
        }
    };
    let read = staging::read_paths(environment, &checkout, Some(staged))?;
    for state in &read.states {
        if state.staged.is_none() {
            continue;
        }
        let shown = state.shown();
        if state.index() == staging::IndexSide::Removed && state.untracked.is_some() {
            removed_but_present.push(shown);
            continue;
        }
        // Not in the uncommitted diff at all: staged, then undone in the folder.
        if state.change.is_none() {
            not_in_folder.push(shown);
            continue;
        }
        match staging::standing(state, &read.contents) {
            Ok(staging::Standing::Lines(_) | staging::Standing::Whole(_, staging::Staged::All)) => {
            }
            Ok(staging::Standing::Whole(..)) | Err(_) => not_in_folder.push(shown),
        }
    }
    not_in_folder.sort();
    removed_but_present.sort();
    Ok((not_in_folder, removed_but_present))
}

/// The files among `candidates` whose content git would not merge as plain text, by why: a
/// `filter` (a clean filter, Git LFS: what is merged is not what is in the folder) or a
/// `merge` setting in `.gitattributes` (a driver of its own, `union`, binary). Read first, so
/// that the prediction never hands such a file to `git hash-object -w`, whose filter would
/// run once more (Git LFS's stores what it cleans in the repository).
fn attributes(
    environment: Option<&ToolEnvironment>,
    root: &Path,
    candidates: &[(&TreeChange, &StatusEntry)],
) -> Result<HashMap<Vec<u8>, &'static str>, GitError> {
    let mut found = HashMap::new();
    if candidates.is_empty() {
        return Ok(found);
    }
    let mut input = Vec::new();
    for (change, _) in candidates {
        input.extend_from_slice(&change.path);
        input.push(0);
    }
    let args = os(&["check-attr", "-z", "--stdin", "filter", "merge"]);
    let output = run(
        environment,
        root,
        Pathspecs::NotTaken,
        &args,
        &[],
        Some(&input),
    )?;
    if !output.status.success() {
        return Err(git::failed(
            &["check-attr", "-z", "--stdin", "filter", "merge"],
            &output.status,
            &output.stderr,
        ));
    }
    let fields: Vec<&[u8]> = output.stdout.split(|byte| *byte == 0).collect();
    for triple in fields.chunks(3) {
        let [path, attribute, value] = triple else {
            continue;
        };
        if *value == b"unspecified" {
            continue;
        }
        let why = if *attribute == b"filter" {
            "a filter is set for it in .gitattributes"
        } else {
            "a merge setting is given for it in .gitattributes"
        };
        found.entry(path.to_vec()).or_insert(why);
    }
    Ok(found)
}

/// Works out, without touching the folder, its index or the repository's objects, whether
/// putting the changes to `candidates` back after the fast-forward to `target` would conflict:
/// see the module comment. Also says each file's version as git would store it.
fn predict(
    environment: Option<&ToolEnvironment>,
    root: &Path,
    tip: &str,
    target: &str,
    candidates: &[(&TreeChange, &StatusEntry)],
) -> (Vec<MergedFile>, KeepPrediction) {
    let unknown = |reason: String| (Vec::new(), KeepPrediction::Unknown { reason });
    let scratch = match ScratchDir::new() {
        Ok(scratch) => scratch,
        Err(error) => return unknown(format!("no temporary folder to work in: {error}")),
    };
    match predict_in(environment, root, tip, target, candidates, &scratch.0) {
        Ok(answer) => answer,
        Err(reason) => unknown(reason),
    }
}

fn predict_in(
    environment: Option<&ToolEnvironment>,
    root: &Path,
    tip: &str,
    target: &str,
    candidates: &[(&TreeChange, &StatusEntry)],
    scratch: &Path,
) -> Result<(Vec<MergedFile>, KeepPrediction), String> {
    let step =
        |args: &[&str], vars: &[(&str, &OsStr)], input: Option<&[u8]>| -> Result<Vec<u8>, String> {
            let output = run(
                environment,
                root,
                Pathspecs::Literal,
                &os(args),
                vars,
                input,
            )
            .map_err(|error| error.to_string())?;
            if output.status.success() {
                Ok(output.stdout)
            } else {
                Err(git::failed(args, &output.status, &output.stderr).to_string())
            }
        };
    let objects = step(
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects",
        ],
        &[],
        None,
    )?;
    let objects = OsString::from(String::from_utf8_lossy(&objects).trim().to_owned());
    let own_objects = scratch.join("objects");
    std::fs::create_dir(&own_objects).map_err(|error| error.to_string())?;
    let index = scratch.join("index");
    // Every object goes to the throwaway directory; the repository's are read through it.
    let store: [(&str, &OsStr); 2] = [
        ("GIT_OBJECT_DIRECTORY", own_objects.as_os_str()),
        ("GIT_ALTERNATE_OBJECT_DIRECTORIES", &objects),
    ];
    let with_index: [(&str, &OsStr); 3] =
        [store[0], store[1], ("GIT_INDEX_FILE", index.as_os_str())];

    // The folder's versions, filtered as `git stash` stores them (`core.autocrlf`, `eol`).
    let mut paths = Vec::new();
    for (change, _) in candidates {
        paths.extend_from_slice(&change.path);
        paths.push(b'\n');
    }
    let ids = step(
        &["hash-object", "-w", "--stdin-paths"],
        &store,
        Some(&paths),
    )?;
    let ids: Vec<String> = String::from_utf8_lossy(&ids)
        .lines()
        .map(str::to_owned)
        .collect();
    if ids.len() != candidates.len() {
        return Err("git hash-object did not name every file".to_owned());
    }
    // The old tip's tree with those versions: the changes as the stash would hold them.
    // No shared index file or file-system monitor: either would write beside the
    // repository's own index.
    fn scratch_index<'a>(command: &[&'a str]) -> Vec<&'a str> {
        let mut args = vec![
            "-c",
            "core.splitIndex=false",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
        ];
        args.extend_from_slice(command);
        args
    }
    let with = scratch_index;
    step(&with(&["read-tree", tip]), &with_index, None)?;
    let mut entries = Vec::new();
    for ((change, entry), id) in candidates.iter().zip(&ids) {
        entries.extend_from_slice(format!("{} {id}\t", entry.head_mode).as_bytes());
        entries.extend_from_slice(&change.path);
        entries.push(0);
    }
    step(
        &with(&["update-index", "-z", "--index-info"]),
        &with_index,
        Some(&entries),
    )?;
    let tree = step(&with(&["write-tree"]), &with_index, None)?;
    let tree = String::from_utf8_lossy(&tree).trim().to_owned();
    let identity: [(&str, &OsStr); 8] = [
        store[0],
        store[1],
        ("GIT_AUTHOR_NAME", OsStr::new("gitool")),
        ("GIT_AUTHOR_EMAIL", OsStr::new("gitool@localhost.invalid")),
        ("GIT_AUTHOR_DATE", OsStr::new("@946684800 +0000")),
        ("GIT_COMMITTER_NAME", OsStr::new("gitool")),
        (
            "GIT_COMMITTER_EMAIL",
            OsStr::new("gitool@localhost.invalid"),
        ),
        ("GIT_COMMITTER_DATE", OsStr::new("@946684800 +0000")),
    ];
    let changes_commit = step(
        &[
            "commit-tree",
            "--no-gpg-sign",
            "-p",
            tip,
            "-m",
            "uncommitted changes",
            git::checked_revision(&tree).map_err(|error| error.to_string())?,
        ],
        &identity,
        None,
    )?;
    let changes_commit = String::from_utf8_lossy(&changes_commit).trim().to_owned();

    // `git stash apply` merges with the diff algorithm configured for people
    // (`diff.algorithm`); `git merge-tree` does not read it, so it is passed on.
    let algorithm = run(
        environment,
        root,
        Pathspecs::Literal,
        &os(&["config", "--get", "diff.algorithm"]),
        &[],
        None,
    )
    .ok()
    .filter(|output| output.status.success())
    .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    .filter(|value| !value.is_empty());
    let strategy = algorithm.map(|value| format!("-Xdiff-algorithm={value}"));
    // The merge base is the old tip, the commit's parent: no `--merge-base` needed, which
    // keeps this working from git 2.38.
    let mut args = vec![
        "merge-tree",
        "--write-tree",
        "-z",
        "--name-only",
        "--no-messages",
    ];
    if let Some(strategy) = &strategy {
        args.push(strategy);
    }
    args.extend([target, changes_commit.as_str()]);
    let output = run(
        environment,
        root,
        Pathspecs::Literal,
        &os(&args),
        &store,
        None,
    )
    .map_err(|error| error.to_string())?;
    let merged = candidates
        .iter()
        .zip(ids)
        .map(|((change, _), version)| MergedFile {
            path: text(&change.path),
            version,
        })
        .collect();
    let prediction = match output.status.code() {
        Some(0) => KeepPrediction::Clean,
        Some(1) => {
            let mut files: Vec<String> = git::nul_fields(&output.stdout).skip(1).collect();
            files.dedup();
            KeepPrediction::Conflicts { files }
        }
        _ => {
            let words = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            KeepPrediction::Unknown {
                reason: if !(words.contains("--write-tree") || words.contains("usage:")) {
                    format!("git merge-tree failed: {words}")
                } else if strategy.is_some()
                    && let Some(reason) = no_strategy_options(environment)
                {
                    reason
                } else {
                    "this git cannot work it out without touching the folder (git 2.38 or later can)".to_owned()
                },
            }
        }
    };
    Ok((merged, prediction))
}

/// The first git whose `merge-tree` takes strategy options (`-X`), which a repository that sets
/// `diff.algorithm` needs (see `predict_in`); `merge-tree --write-tree` itself is from 2.38.
const STRATEGY_OPTIONS_FROM: (u32, u32) = (2, 43);

/// Why `merge-tree` refused its arguments (a usage error) when it was given the repository's
/// `diff.algorithm` (`-X`): a git from 2.38 to 2.42 has `--write-tree` but not `-X`, and a
/// git whose version is not known may be that. `None` for an older git, which the reason for
/// any usage error already explains, and for 2.43 or later, where `-X` was not the cause. The
/// version is the one `tools` read from the same program.
fn no_strategy_options(environment: Option<&ToolEnvironment>) -> Option<String> {
    let version = environment.and_then(|environment| environment.report().git.version);
    strategy_options_reason(version.as_deref())
}

/// `no_strategy_options` for the git `version` as `tools` read it (`None`: not read).
fn strategy_options_reason(version: Option<&str>) -> Option<String> {
    let (major, minor) = STRATEGY_OPTIONS_FROM;
    let Some(version) = version else {
        return Some(format!(
            "this git cannot work it out without touching the folder (git 2.38 or later can, and git {major}.{minor} or later when diff.algorithm is set, as it is in this repository; this git's version could not be read)"
        ));
    };
    match major_minor(version) {
        Some(found) if found >= (2, 38) && found < STRATEGY_OPTIONS_FROM => Some(format!(
            "this repository sets diff.algorithm, and working it out with that takes git {major}.{minor} or later (this is git {version})"
        )),
        Some(_) => None,
        None => Some(format!(
            "this git cannot work it out without touching the folder (git 2.38 or later can, and git {major}.{minor} or later when diff.algorithm is set, as it is in this repository; this git's version {version:?} could not be read)"
        )),
    }
}

/// The first two numbers of a version as `tools` reads it from `git --version`: `2.39.5`,
/// `2.43.0.rc1`, `2.45.2.windows.1`.
fn major_minor(version: &str) -> Option<(u32, u32)> {
    let mut numbers = version
        .split(|c: char| !c.is_ascii_digit())
        .map(|part| part.parse::<u32>().ok());
    Some((numbers.next()??, numbers.next()??))
}

// ---------------------------------------------------------------------------------------
// Planning

/// `files` in a sentence: "a.txt", "a.txt and b.txt", "a.txt, b.txt, c.txt and 2 more files".
pub(super) fn files_in_words(files: &[String]) -> String {
    let count = files.len();
    match files {
        [] => String::new(),
        [one] => one.clone(),
        _ if count <= NAMED => {
            format!("{} and {}", files[..count - 1].join(", "), files[count - 1])
        }
        _ => format!(
            "{} and {}",
            files[..NAMED].join(", "),
            plural(
                u32::try_from(count - NAMED).unwrap_or(u32::MAX),
                "more file"
            )
        ),
    }
}

/// "has" or "have", for `files`.
fn has(files: &[String]) -> &'static str {
    if files.len() == 1 { "has" } else { "have" }
}

/// Why a pull cannot fast-forward over the uncommitted changes in `shown`, for the plain pull.
pub(super) fn overwrite_blocker(state: &FastForwardState, shown: &str) -> String {
    format!(
        "the pull would overwrite uncommitted changes to {} in {shown}; git would stop without changing anything",
        files_in_words(&state.overwritten)
    )
}

/// The fast-forward that sets the uncommitted changes aside and puts them back: `git merge
/// --ff-only --autostash`, pinned like the plain one (no squash, ignored files never
/// overwritten, no options added for the branch), to the very commit the preview worked the
/// changes out against (`target`), so that the upstream moving on cannot change it.
pub(super) fn step(name: &str, folder: &str, target: &str) -> Step {
    Step::new(
        Program::Git,
        folder,
        vec![
            "-c".to_owned(),
            no_merge_options(name),
            "merge".to_owned(),
            "--ff-only".to_owned(),
            "--no-squash".to_owned(),
            "--autostash".to_owned(),
            "--no-overwrite-ignore".to_owned(),
            target.to_owned(),
        ],
        false,
    )
}

/// Why the pull that keeps the changes cannot run, beyond what stands in the way of any pull.
fn blockers(state: &FastForwardState, upstream: &str, shown: &str) -> Vec<String> {
    let mut said = Vec::new();
    if !state.staged_not_in_folder.is_empty() {
        said.push(format!(
            "what is staged in {} was changed again or undone in the folder afterwards, and git puts back only what is in the folder, so staged content could be lost; commit or unstage it first",
            files_in_words(&state.staged_not_in_folder)
        ));
    }
    if !state.removed_but_present.is_empty() {
        said.push(format!(
            "{} {} staged as deleted but still in the folder (git rm --cached), which git cannot set aside; commit or unstage {} first",
            files_in_words(&state.removed_but_present),
            if state.removed_but_present.len() == 1 {
                "is"
            } else {
                "are"
            },
            if state.removed_but_present.len() == 1 {
                "it"
            } else {
                "them"
            }
        ));
    }
    if !state.intent_to_add.is_empty() {
        said.push(format!(
            "{} {} added with git add -N, which git cannot set aside",
            files_in_words(&state.intent_to_add),
            if state.intent_to_add.len() == 1 {
                "was"
            } else {
                "were"
            }
        ));
    }
    if !state.unmerged.is_empty() {
        said.push(format!(
            "{} {} unresolved conflicts; resolve them first",
            files_in_words(&state.unmerged),
            has(&state.unmerged)
        ));
    }
    if !state.submodules.is_empty() {
        said.push(format!(
            "the {} {} {} changes, which gitool does not set aside",
            if state.submodules.len() == 1 {
                "submodule"
            } else {
                "submodules"
            },
            files_in_words(&state.submodules),
            has(&state.submodules)
        ));
    }
    if state.pending_autostash.is_some() {
        said.push(format!(
            "changes an earlier pull or merge set aside are still kept in MERGE_AUTOSTASH in {shown}, and git sets no more aside while they are; in a terminal there, git merge --quit moves them to the stash list"
        ));
    }
    if !state.post_merge_hooks.is_empty() {
        said.push(format!(
            "{shown} runs a post-merge hook ({}), which git runs while your changes are set aside; gitool keeps no changes around a hook that could change or commit files then",
            state.post_merge_hooks.join(", ")
        ));
    }
    if !state.untracked.is_empty() {
        said.push(format!(
            "{} {} in the way of the pull and not tracked by git (or ignored); git does not set such files aside, so move or remove {} first",
            files_in_words(&state.untracked),
            if state.untracked.len() == 1 { "is" } else { "are" },
            if state.untracked.len() == 1 { "it" } else { "them" }
        ));
    }
    if !state.unmergeable.is_empty() {
        let named: Vec<String> = state
            .unmergeable
            .iter()
            .map(|file| format!("{} ({})", file.path, file.why))
            .collect();
        said.push(format!(
            "your changes cannot be merged by content with what the pull brings in {}",
            files_in_words(&named)
        ));
    }
    match &state.prediction {
        KeepPrediction::Clean => {}
        KeepPrediction::Conflicts { files } => said.push(format!(
            "putting your changes back after the pull would conflict with {upstream} in {}; commit them and merge instead",
            files_in_words(files)
        )),
        KeepPrediction::Unknown { reason } => said.push(format!(
            "whether your changes would go back cleanly cannot be told: {reason}"
        )),
        KeepPrediction::NotTried if said.is_empty() => {
            said.push("whether your changes would go back cleanly was not worked out".to_owned());
        }
        KeepPrediction::NotTried => {}
    }
    said
}

/// The pull that keeps the uncommitted changes: what it does and what stands in its way, on
/// top of what `plan::pull` said for any pull of the branch. `source` names where the branch
/// moves to, as the plain pull says it.
pub(super) fn plan_keeping(
    snapshot: &Snapshot,
    branch: &BranchState,
    source: &str,
    preview: &mut Preview,
) {
    let name = &branch.name;
    let Some(folder) = &branch.folder else {
        preview.blockers.push(format!(
            "{name} is not checked out in any folder, so there are no uncommitted changes to keep"
        ));
        return;
    };
    let shown = folder_name(&folder.path);
    let upstream = branch
        .upstream
        .as_ref()
        .map_or_else(String::new, |upstream| upstream.name.clone());
    preview.summary.push(format!(
        "Set the uncommitted changes in {shown} aside, move {name} forward to {source}, then put the changes back."
    ));
    if let Some(state) = &snapshot.fast_forward
        && !state.unsure.is_empty()
    {
        preview.blockers.push(format!(
            "whether git would let the pull go ahead over your changes to {} cannot be told for sure; pull without keeping changes and let git decide",
            files_in_words(&state.unsure)
        ));
        return;
    }
    let Some(state) = snapshot
        .fast_forward
        .as_ref()
        .filter(|state| !state.overwritten.is_empty())
    else {
        if preview.blockers.is_empty() {
            preview.blockers.push(format!(
                "as last fetched, the pull would not overwrite any uncommitted change in {shown}; pull without keeping changes"
            ));
        }
        return;
    };
    preview.blockers.extend(blockers(state, &upstream, &shown));
    if let KeepPrediction::Conflicts { files } = &state.prediction {
        preview.conflicts.clone_from(files);
    }
    if state.prediction == KeepPrediction::Clean {
        let files: Vec<String> = state.merged.iter().map(|file| file.path.clone()).collect();
        preview.summary.push(format!(
            "{} changed both here and on {upstream}: your changes are merged into the new {} without conflicts, as far as the last fetch tells.",
            files_in_words(&files),
            if files.len() == 1 { "version" } else { "versions" }
        ));
    }
    if preview.blockers.is_empty() {
        preview.summary.push(
            "Your changes come back as they are now, not staged; files git does not track stay where they are."
                .to_owned(),
        );
        if let Some(warning) = staged_warning(state) {
            preview.warnings.push(warning);
        }
    }
}

/// What a pull keeping the changes does to what is staged: it comes back not staged (a new
/// file stays added), with all of its content.
fn staged_warning(state: &FastForwardState) -> Option<String> {
    (!state.staged.is_empty()).then(|| {
        format!(
            "{} {} staged changes; they come back as the folder has them, but no longer staged, so stage them again after the pull",
            files_in_words(&state.staged),
            has(&state.staged)
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_two_numbers_of_a_git_version_are_read() {
        assert_eq!(major_minor("2.39.5"), Some((2, 39)));
        assert_eq!(major_minor("2.43.0.rc1"), Some((2, 43)));
        assert_eq!(major_minor("2.45.2.windows.1"), Some((2, 45)));
        assert_eq!(major_minor("2"), None);
        assert_eq!(major_minor("unknown"), None);
    }

    #[test]
    fn a_git_of_unknown_version_is_told_both_versions_it_would_take() {
        // No environment: the version cannot be known, and the reason says so.
        let unknown = no_strategy_options(None).unwrap();
        assert!(unknown.contains("could not be read"), "{unknown}");
        assert!(
            unknown.contains("git 2.43 or later when diff.algorithm is set"),
            "{unknown}"
        );
    }

    #[test]
    fn only_a_git_from_2_38_to_2_42_is_told_it_lacks_the_strategy_options() {
        let lacks = |version: &str| {
            format!(
                "this repository sets diff.algorithm, and working it out with that takes git 2.43 or later (this is git {version})"
            )
        };
        // Older than merge-tree's way: the reason for any usage error says it all.
        assert_eq!(strategy_options_reason(Some("2.37.7")), None);
        assert_eq!(
            strategy_options_reason(Some("2.38.0")),
            Some(lacks("2.38.0"))
        );
        assert_eq!(
            strategy_options_reason(Some("2.42.4")),
            Some(lacks("2.42.4"))
        );
        // From 2.43 `-X` is known: it was not the cause.
        assert_eq!(strategy_options_reason(Some("2.43.0")), None);
        assert_eq!(strategy_options_reason(Some("3.0.0")), None);
        // A version that does not read as one: the reason names both versions it would take.
        assert_eq!(
            strategy_options_reason(Some("unknown")),
            Some(
                "this git cannot work it out without touching the folder (git 2.38 or later can, and git 2.43 or later when diff.algorithm is set, as it is in this repository; this git's version \"unknown\" could not be read)".to_owned()
            )
        );
        assert_eq!(
            strategy_options_reason(None),
            Some(
                "this git cannot work it out without touching the folder (git 2.38 or later can, and git 2.43 or later when diff.algorithm is set, as it is in this repository; this git's version could not be read)".to_owned()
            )
        );
    }

    #[test]
    fn files_are_named_then_counted() {
        let files = |names: &[&str]| -> Vec<String> {
            names.iter().map(|name| (*name).to_owned()).collect()
        };
        assert_eq!(files_in_words(&files(&["a"])), "a");
        assert_eq!(files_in_words(&files(&["a", "b"])), "a and b");
        assert_eq!(files_in_words(&files(&["a", "b", "c"])), "a, b and c");
        assert_eq!(
            files_in_words(&files(&["a", "b", "c", "d", "e"])),
            "a, b, c and 2 more files"
        );
        assert_eq!(
            files_in_words(&files(&["a", "b", "c", "d"])),
            "a, b, c and 1 more file"
        );
    }

    /// Each case as tried by hand with a plain `git merge --ff-only` on git 2.54.0 (staged,
    /// in the folder, the fast-forward's change, and what git did); cases not tried are
    /// unsure.
    #[test]
    fn verdicts_follow_what_git_was_seen_to_do() {
        const OLD: &str = "1111111111111111111111111111111111111111";
        const NEW: &str = "2222222222222222222222222222222222222222";
        const NONE: &str = "0000000000000000000000000000000000000000";
        let change = |status: u8, old_mode: &str, new_mode: &str, new_oid: &str| TreeChange {
            path: b"a.txt".to_vec(),
            old_mode: old_mode.to_owned(),
            new_mode: new_mode.to_owned(),
            new_oid: new_oid.to_owned(),
            status,
        };
        let entry =
            |xy: &[u8; 2], index_mode: &str, index_oid: &str, worktree_mode: &str| StatusEntry {
                path: b"a.txt".to_vec(),
                x: xy[0],
                y: xy[1],
                unmerged: false,
                submodule: false,
                head_mode: "100644".to_owned(),
                index_mode: index_mode.to_owned(),
                worktree_mode: worktree_mode.to_owned(),
                index_oid: index_oid.to_owned(),
            };
        let modified = change(b'M', "100644", "100644", NEW);
        let deleted = change(b'D', "100644", "000000", NONE);
        let kind = change(b'T', "100644", "120000", NEW);
        let mode = change(b'M', "100644", "100755", OLD);
        let added = change(b'A', "000000", "100644", NEW);
        let in_folder = entry(b".M", "100644", OLD, "100644");
        let cases = [
            // Changed in the folder (content, permissions, kind), whatever the upstream did.
            (&modified, in_folder.clone(), Verdict::Refuses),
            (&deleted, in_folder.clone(), Verdict::Refuses),
            (&kind, in_folder.clone(), Verdict::Refuses),
            (&mode, in_folder.clone(), Verdict::Refuses),
            (
                &modified,
                entry(b".M", "100644", OLD, "100755"),
                Verdict::Refuses,
            ),
            (
                &modified,
                entry(b".T", "100644", OLD, "120000"),
                Verdict::Refuses,
            ),
            (
                &added,
                entry(b".A", "000000", NONE, "100644"),
                Verdict::Refuses,
            ),
            // Deleted in the folder: git puts the new version there, or deletes it too.
            (
                &modified,
                entry(b".D", "100644", OLD, "000000"),
                Verdict::Fine,
            ),
            (
                &deleted,
                entry(b".D", "100644", OLD, "000000"),
                Verdict::Fine,
            ),
            // Staged: refused unless the index has the new version already.
            (
                &modified,
                entry(b"M.", "100644", "33", "100644"),
                Verdict::Refuses,
            ),
            (
                &modified,
                entry(b"MM", "100644", "33", "100644"),
                Verdict::Refuses,
            ),
            (
                &modified,
                entry(b"D.", "000000", NONE, "000000"),
                Verdict::Refuses,
            ),
            (
                &added,
                entry(b"A.", "100644", "33", "100644"),
                Verdict::Refuses,
            ),
            (
                &modified,
                entry(b"M.", "100644", NEW, "100644"),
                Verdict::Fine,
            ),
            (
                &modified,
                entry(b"MM", "100644", NEW, "100644"),
                Verdict::Fine,
            ),
            (&added, entry(b"A.", "100644", NEW, "100644"), Verdict::Fine),
            // Not tried.
            (
                &deleted,
                entry(b"M.", "100644", "33", "100644"),
                Verdict::Unsure,
            ),
            (
                &kind,
                entry(b".T", "100644", OLD, "120000"),
                Verdict::Unsure,
            ),
            (
                &kind,
                entry(b".D", "100644", OLD, "000000"),
                Verdict::Unsure,
            ),
        ];
        for (at, (change, entry, expected)) in cases.into_iter().enumerate() {
            assert_eq!(verdict(change, &entry), expected, "case {at}");
        }
        // A submodule out of step: no obstacle; one with a staged change: not tried.
        let gitlink = change(b'M', "160000", "160000", NEW);
        let mut submodule = entry(b".M", "160000", OLD, "160000");
        submodule.submodule = true;
        assert_eq!(verdict(&gitlink, &submodule), Verdict::Fine);
        submodule.x = b'M';
        assert_eq!(verdict(&gitlink, &submodule), Verdict::Unsure);
        // Unresolved conflicts: git refuses any merge, for another reason.
        let mut conflicted = in_folder;
        conflicted.unmerged = true;
        assert_eq!(verdict(&modified, &conflicted), Verdict::Unsure);
    }

    #[test]
    fn status_records_of_every_kind_are_read() {
        let raw = b"1 .M N... 100644 100644 100644 aaa aaa a file.txt\0\
2 R. N... 100644 100644 100644 bbb bbb R100 new.txt\0old.txt\0\
u UU N... 100644 100644 100644 100644 c1 c2 c3 conflicted.txt\0\
1 .A N... 000000 000000 100644 0000 0000 added.txt\0\
1 .M S.M. 160000 160000 160000 ddd ddd sub\0";
        let entries = parse_status(raw).unwrap();
        let paths: Vec<String> = entries.iter().map(|entry| text(&entry.path)).collect();
        assert_eq!(
            paths,
            vec![
                "a file.txt",
                "new.txt",
                "conflicted.txt",
                "added.txt",
                "sub"
            ]
        );
        assert!(entries[2].unmerged);
        assert_eq!((entries[3].x, entries[3].y), (b'.', b'A'));
        assert!(entries[4].submodule && !entries[0].submodule);
        assert_eq!(entries[0].worktree_mode, "100644");
    }
}
