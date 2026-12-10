//! Changes as patches: which files changed, and their patch, for one of five targets
//! (see [`DiffTarget`]): the unstaged changes of a checkout (untracked files included),
//! its staged changes, everything uncommitted (HEAD against the working tree, untracked files
//! included), a branch against the base branch, or one commit.
//!
//! A diff can be enormous, so nothing here assumes it fits comfortably in one message:
//! the list of changed files is a separate, cheap call, and the patch can be streamed
//! in batches of whole files with an optional per-file size limit.

use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::commits;
use crate::git::{self, GitError};
use crate::untracked::{self, UntrackedPatch};

/// Arguments every patch-producing `git diff` shares: plain text, no user-configured
/// external diff program, and the `a/` and `b/` prefixes whatever `diff.noprefix` or
/// `diff.mnemonicPrefix` say, because the page reads paths from the headers.
const PATCH_ARGS: [&str; 5] = [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--src-prefix=a/",
    "--dst-prefix=b/",
];

/// `-c` settings that go before `diff` for the uncommitted target: an empty context line is
/// printed as a space and a line end whatever `diff.suppressBlankEmpty` says, so that every
/// line of a hunk starts with its marker.
pub(crate) const UNCOMMITTED_CONFIG: [&str; 2] = ["-c", "diff.suppressBlankEmpty=false"];

/// Options of every `git diff` that the uncommitted target and staging (`staging`) read,
/// pinned so that neither the user's nor the repository's configuration can change which
/// lines count as changed, which files are listed, in which order, or how a patch is printed:
/// the page draws one diff and staging works from another, and the two must agree line for
/// line. No renames (a moved file is a deletion and an addition); git's default algorithm with
/// the indent heuristic, whatever `diff.algorithm` and `diff.indentHeuristic` say; hunks that
/// never merge across unchanged lines; no text conversion or external diff; a submodule as the
/// commit it points at (`-dirty` changes inside one cannot be staged from here); paths from the
/// top of the checkout, in git's own order.
pub(crate) const UNCOMMITTED_PINNED: [&str; 13] = [
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--diff-algorithm=myers",
    "--indent-heuristic",
    "--inter-hunk-context=0",
    "--submodule=short",
    "--ignore-submodules=dirty",
    "--no-relative",
    "-O/dev/null",
    "--src-prefix=a/",
    "--dst-prefix=b/",
];

/// The id of the commit checked out in `repo`, or of the empty tree when nothing is committed
/// yet: what the uncommitted target and staging compare with.
pub(crate) fn head_or_empty_tree(
    environment: Option<&crate::tools::ToolEnvironment>,
    repo: &Path,
) -> Result<String, GitError> {
    let output = git::status_in(
        environment,
        repo,
        &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    )?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned());
    }
    let format = git::output_in(environment, repo, &["rev-parse", "--show-object-format"])?;
    Ok(empty_tree_of(String::from_utf8_lossy(&format).trim()).to_owned())
}

/// The empty tree's id for an object format (`sha1`, `sha256`).
pub(crate) fn empty_tree_of(format: &str) -> &'static str {
    if format == "sha256" {
        "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"
    } else {
        "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
    }
}

/// Which changes a diff shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum DiffTarget {
    /// The working tree against the index, in the checkout the diff is asked about.
    /// Untracked files that are not ignored are included, as added files.
    #[default]
    Unstaged,
    /// The index against HEAD, in the checkout the diff is asked about.
    Staged,
    /// Everything not committed: HEAD against the working tree (`git diff HEAD`), staged or
    /// not, with untracked files that are not ignored as added files; against the empty tree
    /// before the first commit. Which of it is staged is `staging`'s business, so this diff
    /// stays the same when lines are staged. Its options are pinned (see
    /// `UNCOMMITTED_PINNED`), it has three lines of context and full object ids on its
    /// `index` lines, which name the HEAD and working-tree versions staging read.
    Uncommitted,
    /// What `branch` changed since it left `base`: `git diff base...branch`, from their
    /// merge base. Both are revisions, best given as full ref names
    /// (`refs/remotes/origin/main`, `refs/heads/feat/x`).
    Branch { base: String, branch: String },
    /// What one commit changed: against its first parent (for a merge, what it brought into
    /// the branch it was made on), and a root commit against the empty tree. `id` must name a
    /// commit; it never changes, so neither does this diff.
    Commit { id: String },
}

impl DiffTarget {
    /// What follows `git diff` to select this target. A commit is looked up in `repo` (its
    /// first parent), and refused when `id` names no commit.
    fn revision_args(&self, repo: &Path) -> Result<Vec<String>, GitError> {
        Ok(match self {
            Self::Unstaged => Vec::new(),
            Self::Staged => vec!["--cached".to_owned()],
            Self::Uncommitted => vec![head_or_empty_tree(
                crate::tools::current().as_deref(),
                repo,
            )?],
            Self::Branch { base, branch } => vec![format!(
                "{}...{}",
                git::checked_revision(base)?,
                git::checked_revision(branch)?
            )],
            Self::Commit { id } => {
                let (id, parents) = commits::resolve(repo, id)?;
                let from = match parents.into_iter().next() {
                    Some(parent) => parent,
                    None => commits::empty_tree(repo)?,
                };
                vec![from, id]
            }
        })
    }

    fn includes_untracked(&self) -> bool {
        matches!(self, Self::Unstaged | Self::Uncommitted)
    }

    /// What comes before the revisions in a `git diff` that prints this target's patch.
    fn patch_args(&self) -> Vec<&'static str> {
        match self {
            Self::Uncommitted => {
                let mut args = UNCOMMITTED_CONFIG.to_vec();
                args.push("diff");
                args.extend(UNCOMMITTED_PINNED);
                args.extend(["-U3", "--full-index"]);
                args
            }
            _ => PATCH_ARGS.to_vec(),
        }
    }

    /// What comes before the revisions in a `git diff` that lists this target's files.
    fn list_args(&self) -> Vec<&'static str> {
        match self {
            Self::Uncommitted => {
                let mut args = vec!["diff"];
                args.extend(UNCOMMITTED_PINNED);
                args
            }
            _ => vec!["diff"],
        }
    }
}

/// How a file differs from the index.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ChangeStatus {
    /// Newly added.
    Added,
    /// Removed.
    Deleted,
    /// Content changed.
    Modified,
    /// Moved; `previous_path` says from where.
    Renamed,
    /// Copied; `previous_path` says from where.
    Copied,
    /// Changed kind (file, symlink, submodule).
    TypeChanged,
    /// Has merge conflicts.
    Unmerged,
    /// A status letter this version does not know.
    Unknown,
}

impl ChangeStatus {
    pub(crate) fn from_letter(letter: u8) -> Self {
        match letter {
            b'A' => Self::Added,
            b'D' => Self::Deleted,
            b'M' => Self::Modified,
            b'R' => Self::Renamed,
            b'C' => Self::Copied,
            b'T' => Self::TypeChanged,
            b'U' => Self::Unmerged,
            _ => Self::Unknown,
        }
    }

    /// Renames and copies are followed by two paths in git's output.
    pub(crate) fn has_previous_path(self) -> bool {
        matches!(self, Self::Renamed | Self::Copied)
    }
}

/// One changed file, without its content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ChangedFile {
    /// Path relative to the checkout root, with `/` separators.
    pub path: String,
    /// Where the file was before a rename or copy.
    pub previous_path: Option<String>,
    /// What happened to it.
    pub status: ChangeStatus,
}

/// Lists the files with unstaged changes, untracked files included. See [`list_changes`].
///
/// # Errors
/// Fails when git cannot be run, reports an error, or prints a list this code cannot read.
pub fn changed_files(repo: &Path) -> Result<Vec<ChangedFile>, GitError> {
    list_changes(repo, &DiffTarget::Unstaged)
}

/// Lists the files `target` changes, in the order the patch has them. Cheap: git
/// compares file metadata and does not diff contents, so this returns in milliseconds
/// even when the patch is huge. Untracked files come last, as added files.
///
/// # Errors
/// Fails when git cannot be run, reports an error, or prints a list this code cannot read.
pub fn list_changes(repo: &Path, target: &DiffTarget) -> Result<Vec<ChangedFile>, GitError> {
    let revisions = target.revision_args(repo)?;
    let mut args = target.list_args();
    args.extend(["--name-status", "-z"]);
    args.extend(revisions.iter().map(String::as_str));
    let mut files = parse_name_status(&git::output(repo, &args)?)?;
    if target.includes_untracked() {
        let root = untracked::checkout_root(repo)?;
        files.extend(
            untracked::untracked_paths(&root, None)?
                .into_iter()
                .map(|path| ChangedFile {
                    path,
                    previous_path: None,
                    status: ChangeStatus::Added,
                }),
        );
    }
    Ok(files)
}

fn parse_name_status(raw: &[u8]) -> Result<Vec<ChangedFile>, GitError> {
    let mut fields = raw
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty());
    let mut files = Vec::new();
    while let Some(status_field) = fields.next() {
        let status = ChangeStatus::from_letter(status_field[0]);
        let mut next_path = || {
            fields
                .next()
                .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
                .ok_or_else(|| {
                    GitError::Unparsed(format!(
                        "status {:?} with no path after it",
                        String::from_utf8_lossy(status_field)
                    ))
                })
        };
        let (previous_path, path) = if status.has_previous_path() {
            (Some(next_path()?), next_path()?)
        } else {
            (None, next_path()?)
        };
        files.push(ChangedFile {
            path,
            previous_path,
            status,
        });
    }
    Ok(files)
}

/// The patch of the unstaged changes, for the whole checkout or for one path. See [`patch`].
///
/// # Errors
/// Fails when git cannot be run or reports an error.
pub fn worktree_patch(repo: &Path, path: Option<&str>) -> Result<Vec<u8>, GitError> {
    patch(repo, &DiffTarget::Unstaged, path, None)
}

/// The patch of `target`, for everything or for one path, whatever its size. Bytes
/// rather than text because file contents need not be valid UTF-8.
///
/// For a renamed or copied file, pass where it came from as `previous_path`: git can
/// only pair the two sides of a rename when both paths are asked for, and asked for the
/// new path alone it describes an added file. The result then holds the rename, or
/// (when git no longer sees one) a section for each path.
///
/// # Errors
/// Fails when git cannot be run or reports an error.
pub fn patch(
    repo: &Path,
    target: &DiffTarget,
    path: Option<&str>,
    previous_path: Option<&str>,
) -> Result<Vec<u8>, GitError> {
    let revisions = target.revision_args(repo)?;
    let mut args: Vec<&str> = target.patch_args();
    args.extend(revisions.iter().map(String::as_str));
    if let Some(path) = path {
        args.push("--");
        args.extend(previous_path);
        args.push(path);
    }
    let mut bytes = git::output(repo, &args)?;
    if !target.includes_untracked() || (path.is_some() && !bytes.is_empty()) {
        return Ok(bytes);
    }
    let root = untracked::checkout_root(repo)?;
    let paths = untracked::untracked_paths(&root, path)?;
    let full_index = matches!(target, DiffTarget::Uncommitted);
    untracked::untracked_patches(&root, &paths, None, full_index, |file| {
        bytes.extend_from_slice(&file.bytes);
        true
    })?;
    Ok(bytes)
}

/// A short text that changes whenever the patch of `target` may have changed, and stays
/// the same while it cannot have. Cheap (no contents are compared), so that a diff on screen
/// can be asked about after every change on disk and reloaded only when this moved.
///
/// - A branch against the base: the two commits.
/// - A commit: the commit (it never changes).
/// - Staged: `git diff --cached --raw`, which names the blobs on both sides.
/// - Unstaged: `git diff --raw` (the index side's blobs and modes, and which files differ),
///   the untracked files, and for every one of those files its size, modification time,
///   mode and inode on disk: a file edited again keeps its status letter but not its time.
/// - Uncommitted: the same against HEAD (or the empty tree), with HEAD's id, and without the
///   working-tree side's id in `--raw`, which staging changes while the patch stays the same.
///   An untracked file counts as the entry git gives a file added to the index with its mode,
///   and every entry is taken in path order: a new file ticked whole (or unticked again) reads
///   the same, as its section of the patch does (HEAD against the files, whatever the index
///   holds); only the place of that section in the patch moves.
///
/// # Errors
/// Fails when git cannot be run or reports an error.
pub fn fingerprint(repo: &Path, target: &DiffTarget) -> Result<String, GitError> {
    use std::hash::{Hash, Hasher};

    let mut hasher = std::hash::DefaultHasher::new();
    match target {
        DiffTarget::Branch { base, branch } => {
            let tips = git::output(
                repo,
                &[
                    "rev-parse",
                    git::checked_revision(base)?,
                    git::checked_revision(branch)?,
                ],
            )?;
            tips.hash(&mut hasher);
        }
        DiffTarget::Staged => {
            git::output(repo, &["diff", "--cached", "--raw", "-z", "--no-ext-diff"])?
                .hash(&mut hasher);
        }
        DiffTarget::Commit { id } => {
            commits::resolve(repo, id)?.0.hash(&mut hasher);
        }
        DiffTarget::Unstaged => {
            let raw = git::output(repo, &["diff", "--raw", "-z", "--no-ext-diff"])?;
            raw.hash(&mut hasher);
            hash_files_on_disk(repo, &raw_paths(&raw), &mut hasher)?;
        }
        DiffTarget::Uncommitted => {
            let base = head_or_empty_tree(crate::tools::current().as_deref(), repo)?;
            base.hash(&mut hasher);
            let mut args = vec!["diff"];
            args.extend(UNCOMMITTED_PINNED);
            args.extend(["--raw", "-z", "--no-abbrev", base.as_str()]);
            let raw = git::output(repo, &args)?;
            // The working-tree side's id is all zeros or the index's, depending on whether the
            // index entry still matches the file on disk: staging moves it, the patch does not.
            hash_uncommitted(repo, &raw, base.len(), &mut hasher)?;
        }
    }
    Ok(format!("{:016x}", hasher.finish()))
}

/// The untracked files of the checkout `repo` is in, and the size, modification time, mode
/// and inode of each of them and of each of `changed`, into `hasher`: a file edited again
/// keeps its status letter but not its time.
fn hash_files_on_disk(
    repo: &Path,
    changed: &[String],
    hasher: &mut std::hash::DefaultHasher,
) -> Result<(), GitError> {
    use std::hash::Hash;
    use std::os::unix::fs::MetadataExt;

    let root = untracked::checkout_root(repo)?;
    let untracked = untracked::untracked_paths(&root, None)?;
    untracked.hash(hasher);
    for path in changed
        .iter()
        .map(String::as_str)
        .chain(untracked.iter().map(String::as_str))
    {
        match std::fs::symlink_metadata(root.join(path)) {
            Ok(metadata) => (
                metadata.len(),
                metadata.mtime(),
                metadata.mtime_nsec(),
                metadata.mode(),
                metadata.ino(),
            )
                .hash(hasher),
            Err(_) => "gone".hash(hasher),
        }
    }
    Ok(())
}

/// The Uncommitted fingerprint's part from `raw` (`git diff --raw -z` against HEAD) and the
/// untracked files: one entry per path, in path order, each `raw` entry with its second id left
/// out, each untracked file as the entry of a file added to the index with its mode (`id_len`
/// zeros for its ids, as HEAD's id is long), then every one's size, modification time, mode and
/// inode on disk.
fn hash_uncommitted(
    repo: &Path,
    raw: &[u8],
    id_len: usize,
    hasher: &mut std::hash::DefaultHasher,
) -> Result<(), GitError> {
    use std::hash::Hash;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let root = untracked::checkout_root(repo)?;
    let mut entries: Vec<(String, Vec<u8>)> = raw_entries(raw)
        .into_iter()
        .map(|(paths, entry)| (paths[0].clone(), masked_raw(&entry)))
        .collect();
    let zeros = "0".repeat(id_len);
    for path in untracked::untracked_paths(&root, None)? {
        let mode = match std::fs::symlink_metadata(root.join(&path)) {
            Ok(metadata) if metadata.file_type().is_symlink() => "120000",
            Ok(metadata) if metadata.permissions().mode() & 0o100 != 0 => "100755",
            Ok(_) => "100644",
            Err(_) => "gone",
        };
        let entry = format!(":000000 {mode} {zeros} {zeros} A\0{path}\0");
        entries.push((path, masked_raw(entry.as_bytes())));
    }
    entries.sort();
    for (_, entry) in &entries {
        entry.hash(hasher);
    }
    for (path, _) in &entries {
        match std::fs::symlink_metadata(root.join(path)) {
            Ok(metadata) => (
                metadata.len(),
                metadata.mtime(),
                metadata.mtime_nsec(),
                metadata.mode(),
                metadata.ino(),
            )
                .hash(hasher),
            Err(_) => "gone".hash(hasher),
        }
    }
    Ok(())
}

/// The entries of `git diff --raw -z` output, each with its path (two for a rename or copy) and
/// its bytes as git printed them (the `:<modes> <ids> <status>` field and its paths, each
/// ended by a NUL).
fn raw_entries(raw: &[u8]) -> Vec<(Vec<String>, Vec<u8>)> {
    let mut fields = raw
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty());
    let mut entries = Vec::new();
    while let Some(field) = fields.next() {
        if !field.starts_with(b":") {
            continue;
        }
        let letter = field
            .rsplit(|byte| *byte == b' ')
            .next()
            .and_then(|status| status.first().copied());
        let count = match letter.map(ChangeStatus::from_letter) {
            Some(status) if status.has_previous_path() => 2,
            _ => 1,
        };
        let mut bytes = field.to_vec();
        bytes.push(0);
        let mut paths = Vec::new();
        for path in fields.by_ref().take(count) {
            bytes.extend_from_slice(path);
            bytes.push(0);
            paths.push(String::from_utf8_lossy(path).into_owned());
        }
        if !paths.is_empty() {
            entries.push((paths, bytes));
        }
    }
    entries
}

/// `git diff --raw -z` output with each entry's second object id left out.
fn masked_raw(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    for field in raw.split(|byte| *byte == 0) {
        if field.starts_with(b":") {
            // `:<mode> <mode> <id> <id> <status>`
            let parts: Vec<&[u8]> = field.split(|byte| *byte == b' ').collect();
            for (at, part) in parts.iter().enumerate() {
                if at != 3 {
                    out.extend_from_slice(part);
                }
                out.push(b' ');
            }
        } else {
            out.extend_from_slice(field);
        }
        out.push(0);
    }
    out
}

/// The paths in `git diff --raw -z` output: after each `:<modes> <ids> <status>` field, one
/// path, or two for a rename or copy.
fn raw_paths(raw: &[u8]) -> Vec<String> {
    let mut fields = git::nul_fields(raw);
    let mut paths = Vec::new();
    while let Some(field) = fields.next() {
        if !field.starts_with(':') {
            continue;
        }
        let letter = field
            .rsplit(' ')
            .next()
            .and_then(|status| status.bytes().next());
        let count = match letter.map(ChangeStatus::from_letter) {
            Some(status) if status.has_previous_path() => 2,
            _ => 1,
        };
        paths.extend(fields.by_ref().take(count));
    }
    paths
}

/// Limits for [`stream_worktree_patch`].
#[derive(Debug, Clone, Copy)]
pub struct PatchStreamOptions {
    /// A batch is handed over once it holds at least this many bytes. Batches always
    /// end on a file boundary, so a single large file can exceed it.
    pub batch_bytes: usize,
    /// A file whose patch is larger than this is replaced by its header alone, to be
    /// fetched on its own when someone actually opens it. `None` sends every file whole.
    pub max_file_bytes: Option<usize>,
    /// Take the target's [`fingerprint`] before git starts reading, and return it in the
    /// summary: a change after that moment is then certain to show as a different
    /// fingerprint later, whatever the stream read of it.
    pub fingerprint: bool,
}

impl Default for PatchStreamOptions {
    fn default() -> Self {
        Self {
            batch_bytes: 256 * 1024,
            max_file_bytes: None,
            fingerprint: false,
        }
    }
}

/// A file that was sent as its header only because it was over the size limit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TruncatedFile {
    /// Its position among the files of the patch, counting from 0: the n-th section
    /// that starts with `diff --git` (or `diff --cc`) in the bytes handed over.
    pub index: u32,
    /// How large its patch is, in bytes. For an untracked file, the size of the file,
    /// which its patch exceeds by about one byte per line.
    #[ts(type = "number")]
    pub bytes: u64,
}

/// What a finished patch stream amounted to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatchStreamSummary {
    /// Files in the patch.
    pub files: u32,
    /// Files sent as a header only because they were over the size limit.
    pub truncated_files: u32,
    /// Which files those are, and how large each one's patch is.
    pub truncated: Vec<TruncatedFile>,
    /// Bytes handed over, after truncation.
    #[ts(type = "number")]
    pub bytes: u64,
    /// Batches handed over.
    pub batches: u32,
    /// Wall-clock time from starting git to its last byte, in milliseconds.
    pub git_ms: f64,
    /// False when the receiver asked to stop before the patch ended.
    pub complete: bool,
    /// The fingerprint taken before git started, when asked for and it could be taken.
    pub fingerprint: Option<String>,
}

/// Streams the patch of the unstaged changes, untracked files included. See [`stream_patch`].
///
/// # Errors
/// Fails when git cannot be run, its output cannot be read, or it reports an error.
pub fn stream_worktree_patch(
    repo: &Path,
    options: PatchStreamOptions,
    on_batch: impl FnMut(&[u8]) -> bool,
) -> Result<PatchStreamSummary, GitError> {
    stream_patch(repo, &DiffTarget::Unstaged, options, on_batch)
}

/// Streams the patch of `target` in batches of whole files, in git's order; for the
/// unstaged target, untracked files follow.
///
/// One git process produces the whole patch, which is far cheaper than one process per
/// file, while the receiver can start showing the first files before the last are read.
/// `on_batch` returns `false` to stop early (the view was closed).
///
/// # Errors
/// Fails when git cannot be run, its output cannot be read, or it reports an error.
pub fn stream_patch(
    repo: &Path,
    target: &DiffTarget,
    options: PatchStreamOptions,
    mut on_batch: impl FnMut(&[u8]) -> bool,
) -> Result<PatchStreamSummary, GitError> {
    let started = Instant::now();
    let revisions = target.revision_args(repo)?;
    // Strictly before git reads anything (not beside it): taken afterwards, it could
    // already count a change the patch missed, and the change would never show.
    let fingerprint = if options.fingerprint {
        fingerprint(repo, target).ok()
    } else {
        None
    };
    let patch_args = target.patch_args();
    let mut child = git::command(repo)?
        .args(&patch_args)
        .args(&revisions)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(GitError::Spawn)?;
    let mut stdout = child.stdout.take().expect("stdout was requested as a pipe");
    let mut stderr = child.stderr.take().expect("stderr was requested as a pipe");
    // Drained on its own thread: a git that fills the stderr pipe would otherwise block
    // while this thread is blocked reading stdout.
    let stderr_reader = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stderr.read_to_end(&mut text);
        text
    });

    let mut batcher = Batcher::new(options);
    let mut splitter = FileSplitter::default();
    let mut chunk = vec![0_u8; 64 * 1024];
    let mut complete = true;
    'read: loop {
        let read = stdout.read(&mut chunk).map_err(GitError::Read)?;
        if read == 0 {
            break;
        }
        splitter.push(&chunk[..read]);
        while let Some(file) = splitter.next_file() {
            if !batcher.add(&file, &mut on_batch) {
                complete = false;
                break 'read;
            }
        }
    }
    if complete && let Some(file) = splitter.finish() {
        complete = batcher.add(&file, &mut on_batch);
    }

    if !complete {
        // Nobody is listening: stop git instead of letting it finish a diff no one reads.
        let _ = child.kill();
    }
    drop(stdout);
    let status = child.wait().map_err(GitError::Read)?;
    let stderr_text = stderr_reader.join().unwrap_or_default();
    if complete && !status.success() {
        let mut args = patch_args;
        args.extend(revisions.iter().map(String::as_str));
        return Err(git::failed(&args, &status, &stderr_text));
    }

    // git's part goes out before untracked files are read and hashed, so a small diff
    // shows as soon as git is done.
    if complete {
        complete = batcher.flush(&mut on_batch);
    }
    if complete && target.includes_untracked() {
        let root = untracked::checkout_root(repo)?;
        let paths = untracked::untracked_paths(&root, None)?;
        let full_index = matches!(target, DiffTarget::Uncommitted);
        complete = untracked::untracked_patches(
            &root,
            &paths,
            options.max_file_bytes,
            full_index,
            |file| batcher.add_untracked(file, &mut on_batch),
        )?;
    }
    if complete {
        complete = batcher.flush(&mut on_batch);
    }

    Ok(PatchStreamSummary {
        files: batcher.files,
        truncated_files: u32::try_from(batcher.truncated.len()).unwrap_or(u32::MAX),
        truncated: batcher.truncated,
        bytes: batcher.bytes,
        batches: batcher.batches,
        git_ms: started.elapsed().as_secs_f64() * 1000.0,
        complete,
        fingerprint,
    })
}

/// The lines that start a file's section in a patch: `diff --git` for an ordinary file,
/// `diff --cc` (or `--combined`) for a file with merge conflicts. Content lines begin
/// with a space, `+`, `-` or a backslash, so this text at the start of a line can only be a
/// section header.
const SECTION_STARTS: [&[u8]; 3] = [b"diff --git ", b"diff --cc ", b"diff --combined "];
const SECTION_PREFIX: &[u8] = b"diff --";
/// The longest of `SECTION_STARTS`.
const LONGEST_SECTION_START: usize = 16;

/// Cuts git's byte stream into one piece per file, whatever the chunk boundaries are.
#[derive(Default)]
struct FileSplitter {
    pending: Vec<u8>,
    /// Bytes of `pending` already searched for the next file header.
    scanned: usize,
}

impl FileSplitter {
    fn push(&mut self, bytes: &[u8]) {
        self.pending.extend_from_slice(bytes);
    }

    /// The next complete file, if the bytes so far contain the start of the one after it.
    fn next_file(&mut self) -> Option<Vec<u8>> {
        // A header split across two chunks is found by starting a little before the
        // end of what was already searched. Offset 0 is the current file's own header.
        let from = self.scanned.saturating_sub(LONGEST_SECTION_START).max(1);
        let boundary = find_section_start(&self.pending, from);
        match boundary {
            Some(at) => {
                let rest = self.pending.split_off(at);
                let file = std::mem::replace(&mut self.pending, rest);
                self.scanned = 0;
                Some(file)
            }
            None => {
                self.scanned = self.pending.len();
                None
            }
        }
    }

    /// The last file, once git has finished.
    fn finish(&mut self) -> Option<Vec<u8>> {
        if self.pending.is_empty() {
            None
        } else {
            self.scanned = 0;
            Some(std::mem::take(&mut self.pending))
        }
    }
}

/// A whole patch cut into one piece per file (see [`SECTION_STARTS`]).
pub(crate) fn sections(patch: &[u8]) -> Vec<&[u8]> {
    let mut pieces = Vec::new();
    let mut start = 0;
    while start < patch.len() {
        let end = find_section_start(patch, start + 1).unwrap_or(patch.len());
        pieces.push(&patch[start..end]);
        start = end;
    }
    pieces
}

/// Index of the first section header at the start of a line, at or after `from`. `None`
/// also when the bytes end in what may be the start of a header: more bytes decide.
fn find_section_start(haystack: &[u8], from: usize) -> Option<usize> {
    let mut at = from;
    loop {
        let found = find_line_start(haystack, SECTION_PREFIX, at)?;
        let rest = &haystack[found..];
        if SECTION_STARTS.iter().any(|start| rest.starts_with(start)) {
            return Some(found);
        }
        if SECTION_STARTS.iter().any(|start| start.starts_with(rest)) {
            return None;
        }
        at = found + 1;
    }
}

/// Index of the first occurrence of `needle` at the start of a line, at or after `from`.
fn find_line_start(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    let mut at = from;
    while at + needle.len() <= haystack.len() {
        let relative = haystack[at..]
            .windows(needle.len())
            .position(|window| window == needle)?;
        let found = at + relative;
        if found == 0 || haystack[found - 1] == b'\n' {
            return Some(found);
        }
        at = found + 1;
    }
    None
}

/// Collects whole files into batches and hands them over.
struct Batcher {
    options: PatchStreamOptions,
    batch: Vec<u8>,
    files: u32,
    truncated: Vec<TruncatedFile>,
    bytes: u64,
    batches: u32,
}

impl Batcher {
    fn new(options: PatchStreamOptions) -> Self {
        Self {
            options,
            batch: Vec::new(),
            files: 0,
            truncated: Vec::new(),
            bytes: 0,
            batches: 0,
        }
    }

    /// Adds one file. Returns false once the receiver asked to stop.
    fn add(&mut self, file: &[u8], on_batch: &mut impl FnMut(&[u8]) -> bool) -> bool {
        let over_limit = self
            .options
            .max_file_bytes
            .is_some_and(|limit| file.len() > limit);
        if over_limit {
            self.truncated.push(TruncatedFile {
                index: self.files,
                bytes: file.len() as u64,
            });
            self.batch.extend_from_slice(header_of(file));
        } else {
            self.batch.extend_from_slice(file);
        }
        self.files += 1;
        self.flush_if_full(on_batch)
    }

    /// Adds an untracked file's section, which arrives cut to its header already when
    /// the file is over the limit. Returns false once the receiver asked to stop.
    fn add_untracked(
        &mut self,
        file: UntrackedPatch,
        on_batch: &mut impl FnMut(&[u8]) -> bool,
    ) -> bool {
        match file.truncated_size {
            Some(bytes) => {
                self.truncated.push(TruncatedFile {
                    index: self.files,
                    bytes,
                });
                self.batch.extend_from_slice(&file.bytes);
                self.files += 1;
                self.flush_if_full(on_batch)
            }
            None => self.add(&file.bytes, on_batch),
        }
    }

    fn flush_if_full(&mut self, on_batch: &mut impl FnMut(&[u8]) -> bool) -> bool {
        if self.batch.len() >= self.options.batch_bytes {
            return self.flush(on_batch);
        }
        true
    }

    /// Hands over what has been collected. Returns false once the receiver asked to stop.
    fn flush(&mut self, on_batch: &mut impl FnMut(&[u8]) -> bool) -> bool {
        if self.batch.is_empty() {
            return true;
        }
        self.bytes += self.batch.len() as u64;
        self.batches += 1;
        let keep_going = on_batch(&self.batch);
        self.batch.clear();
        keep_going
    }
}

/// The lines of a file's patch before its first hunk, ending with a newline. A hunk
/// starts with `@@ ` (`@@@ ` in a combined diff).
fn header_of(file: &[u8]) -> &[u8] {
    file.windows(4)
        .position(|window| window.starts_with(b"\n@@") && matches!(window[3], b' ' | b'@'))
        .map_or(file, |at| &file[..=at])
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::process::Command;

    use super::*;

    fn split_all(input: &[u8], chunk_size: usize) -> Vec<Vec<u8>> {
        let mut splitter = FileSplitter::default();
        let mut files = Vec::new();
        for chunk in input.chunks(chunk_size) {
            splitter.push(chunk);
            while let Some(file) = splitter.next_file() {
                files.push(file);
            }
        }
        files.extend(splitter.finish());
        files
    }

    const TWO_FILES: &[u8] = b"diff --git a/one b/one\n--- a/one\n+++ b/one\n@@ -1 +1 @@\n-old\n+new\n\
diff --git a/two b/two\n--- a/two\n+++ b/two\n@@ -1 +1 @@\n-diff --git is only a header at line start\n+x\n";

    #[test]
    fn the_fingerprint_moves_with_content_and_not_otherwise() {
        // The shared helper keeps git's output out of the test log.
        use crate::testing::{commit_all, git, repo_with_commit, scratch, write};
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let unstaged = |repo: &Path| fingerprint(repo, &DiffTarget::Unstaged).unwrap();
        let staged = |repo: &Path| fingerprint(repo, &DiffTarget::Staged).unwrap();
        let clean = unstaged(&repo);
        assert_eq!(unstaged(&repo), clean, "asking again changes nothing");

        write(&repo, "a.txt", "one\nchanged\n");
        let edited = unstaged(&repo);
        assert_ne!(edited, clean);
        // Edited again: still "modified", but not the same patch.
        std::thread::sleep(std::time::Duration::from_millis(5));
        write(&repo, "a.txt", "one\nchanged again\n");
        let again = unstaged(&repo);
        assert_ne!(again, edited);

        // An untracked file appearing, and a git status that refreshes the index on its own
        // (no content change) leaving it as it was.
        write(&repo, "new.txt", "n\n");
        let with_new = unstaged(&repo);
        assert_ne!(with_new, again);
        git(&repo, &["status", "--porcelain"]);
        assert_eq!(unstaged(&repo), with_new);

        let staged_before = staged(&repo);
        git(&repo, &["add", "new.txt"]);
        assert_ne!(staged(&repo), staged_before);
        assert_ne!(unstaged(&repo), with_new, "the file left the unstaged side");

        let branch = DiffTarget::Branch {
            base: "main".into(),
            branch: "main".into(),
        };
        let tips = fingerprint(&repo, &branch).unwrap();
        commit_all(&repo, "more");
        assert_ne!(fingerprint(&repo, &branch).unwrap(), tips);
        assert!(
            fingerprint(
                &repo,
                &DiffTarget::Branch {
                    base: "-x".into(),
                    branch: "main".into()
                }
            )
            .is_err()
        );
    }

    #[test]
    fn a_new_file_ticked_whole_leaves_the_uncommitted_fingerprint_as_it_was() {
        use crate::testing::{git, repo_with_commit, scratch, write};
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let uncommitted = |repo: &Path| fingerprint(repo, &DiffTarget::Uncommitted).unwrap();
        write(&repo, "a.txt", "one\nchanged\n");
        write(&repo, "m/new.txt", "fresh\nlines\n");
        write(&repo, "z.txt", "last\n");
        let untracked = uncommitted(&repo);
        // Added to the index whole, and back: the patch is the same (HEAD against the files),
        // only the new file's place in it moves.
        git(&repo, &["add", "m/new.txt"]);
        assert_eq!(uncommitted(&repo), untracked, "staged whole");
        git(&repo, &["rm", "--cached", "--quiet", "m/new.txt"]);
        assert_eq!(uncommitted(&repo), untracked, "unstaged again");
        // Staged, then changed in the folder: the patch changes, and so does the fingerprint.
        git(&repo, &["add", "m/new.txt"]);
        std::thread::sleep(std::time::Duration::from_millis(5));
        write(&repo, "m/new.txt", "fresh\nlines\nmore\n");
        let edited = uncommitted(&repo);
        assert_ne!(edited, untracked);
        // Made executable: a new mode in the patch.
        let file = repo.join("m/new.txt");
        let mut permissions = std::fs::metadata(&file).unwrap().permissions();
        std::os::unix::fs::PermissionsExt::set_mode(&mut permissions, 0o755);
        std::fs::set_permissions(&file, permissions).unwrap();
        assert_ne!(uncommitted(&repo), edited);
        // An untracked file ignored: it leaves the patch.
        let with_z = uncommitted(&repo);
        write(&repo, ".git/info/exclude", "z.txt\n");
        assert_ne!(
            uncommitted(&repo),
            with_z,
            "an ignored file leaves the diff"
        );
    }

    /// The index's size and modification time, to the nanosecond.
    fn index_stamp(repo: &Path) -> (u64, std::time::SystemTime) {
        let meta = std::fs::metadata(repo.join(".git/index")).unwrap();
        (meta.len(), meta.modified().unwrap())
    }

    /// A known issue, found by the staging self-test (2026-12-08) and not fixed yet: a porcelain
    /// `git diff` against the working tree refreshes the index when a file's stat changed while
    /// its content did not (a touched file; a staged change undone in the folder), and writes it
    /// out, `--no-optional-locks` or not (git 2.54.0; only `git status` heeds it). Every read of
    /// the Unstaged and Uncommitted diffs and of staging is such a `git diff`. Ignored until it is
    /// decided how to fix it: `cargo test -p gitool-core -- --ignored reads_never_write` shows it.
    #[test]
    #[ignore = "known issue: git diff writes the index on a stat-only change; see the doc comment"]
    fn reads_never_write_the_index() {
        use crate::testing::{commit_all, git, repo_with_commit, scratch, write};
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, "b.txt", "bee\n");
        commit_all(&repo, "second");
        // A change staged and then undone in the folder, and a file touched without a change.
        write(&repo, "b.txt", "staged then undone\n");
        git(&repo, &["add", "b.txt"]);
        write(&repo, "b.txt", "bee\n");
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        std::fs::File::options()
            .write(true)
            .open(repo.join("a.txt"))
            .unwrap()
            .set_modified(later)
            .unwrap();
        let before = index_stamp(&repo);
        for target in [DiffTarget::Uncommitted, DiffTarget::Unstaged] {
            fingerprint(&repo, &target).unwrap();
            list_changes(&repo, &target).unwrap();
            patch(&repo, &target, None, None).unwrap();
        }
        crate::staging::uncommitted(&repo).unwrap();
        assert_eq!(index_stamp(&repo), before, "a read wrote the index");
    }

    #[test]
    fn the_stream_returns_the_fingerprint_it_started_from_when_asked() {
        use crate::testing::{repo_with_commit, scratch, write};
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, "a.txt", "one\nchanged\n");
        let stream = |fingerprint: bool| {
            let options = PatchStreamOptions {
                fingerprint,
                ..PatchStreamOptions::default()
            };
            stream_patch(&repo, &DiffTarget::Unstaged, options, |_| true).unwrap()
        };
        assert_eq!(stream(false).fingerprint, None, "not asked for");
        let summary = stream(true);
        assert_eq!(
            summary.fingerprint,
            Some(fingerprint(&repo, &DiffTarget::Unstaged).unwrap())
        );
        assert!(summary.files > 0);
    }

    #[test]
    fn raw_output_paths_include_both_sides_of_a_rename() {
        let raw = b":100644 100644 aaa bbb M\0a.txt\0:100644 100644 ccc ccc R100\0old.txt\0new.txt\0:000000 100644 000 ddd A\0added.txt\0";
        assert_eq!(
            raw_paths(raw),
            vec!["a.txt", "old.txt", "new.txt", "added.txt"]
        );
    }

    #[test]
    fn splitter_cuts_at_file_headers_for_any_chunk_size() {
        for chunk_size in [1, 2, 7, 11, 12, 64, TWO_FILES.len()] {
            let files = split_all(TWO_FILES, chunk_size);
            assert_eq!(files.len(), 2, "chunk size {chunk_size}");
            assert!(files[0].starts_with(b"diff --git a/one"));
            assert!(files[1].starts_with(b"diff --git a/two"));
            assert_eq!(files.concat(), TWO_FILES, "chunk size {chunk_size}");
        }
    }

    #[test]
    fn header_of_stops_before_the_first_hunk() {
        let files = split_all(TWO_FILES, 64);
        assert_eq!(
            header_of(&files[0]),
            b"diff --git a/one b/one\n--- a/one\n+++ b/one\n"
        );
        assert_eq!(
            header_of(b"diff --git a/b b/b\nBinary files differ\n"),
            b"diff --git a/b b/b\nBinary files differ\n"
        );
    }

    #[test]
    fn name_status_reads_plain_and_renamed_entries() {
        let raw = b"M\0src/a.rs\0R087\0old name.txt\0new name.txt\0D\0gone\0";
        let files = parse_name_status(raw).unwrap();
        assert_eq!(
            files,
            vec![
                ChangedFile {
                    path: "src/a.rs".into(),
                    previous_path: None,
                    status: ChangeStatus::Modified
                },
                ChangedFile {
                    path: "new name.txt".into(),
                    previous_path: Some("old name.txt".into()),
                    status: ChangeStatus::Renamed
                },
                ChangedFile {
                    path: "gone".into(),
                    previous_path: None,
                    status: ChangeStatus::Deleted
                },
            ]
        );
        assert!(parse_name_status(b"M\0").is_err());
    }

    fn git(repo: &Path, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(repo)
            .args([
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .status()
            .expect("git is needed to run these tests");
        assert!(status.success(), "git {args:?}");
    }

    /// A repository with three committed files and uncommitted edits to each.
    fn repo_with_changes() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        git(repo, &["init", "--quiet", "--initial-branch=main"]);
        let big: String = (0..400).map(|n| format!("line {n}\n")).collect();
        std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(repo.join("big.txt"), &big).unwrap();
        std::fs::write(repo.join("\u{6587}\u{4ef6}.txt"), "x\n").unwrap();
        git(repo, &["add", "--all"]);
        git(repo, &["commit", "--quiet", "--message", "base"]);
        std::fs::write(repo.join("a.txt"), "one\nTWO\n").unwrap();
        std::fs::write(repo.join("big.txt"), big.replace("line", "LINE")).unwrap();
        std::fs::write(repo.join("\u{6587}\u{4ef6}.txt"), "y\n").unwrap();
        dir
    }

    #[test]
    fn changed_files_lists_what_git_reports() {
        let dir = repo_with_changes();
        let mut paths: Vec<String> = changed_files(dir.path())
            .unwrap()
            .into_iter()
            .map(|file| file.path)
            .collect();
        paths.sort();
        assert_eq!(paths, vec!["a.txt", "big.txt", "\u{6587}\u{4ef6}.txt"]);
    }

    #[test]
    fn stream_hands_over_the_same_bytes_as_the_whole_patch() {
        let dir = repo_with_changes();
        let whole = worktree_patch(dir.path(), None).unwrap();
        let mut streamed = Vec::new();
        let options = PatchStreamOptions {
            batch_bytes: 64,
            max_file_bytes: None,
            ..PatchStreamOptions::default()
        };
        let summary = stream_worktree_patch(dir.path(), options, |batch| {
            streamed.extend_from_slice(batch);
            true
        })
        .unwrap();
        assert_eq!(streamed, whole);
        assert_eq!(summary.files, 3);
        assert_eq!(
            summary.batches, 3,
            "every file is over the 64 byte batch size"
        );
        assert_eq!(summary.bytes, whole.len() as u64);
        assert!(summary.complete);
    }

    #[test]
    fn stream_sends_only_the_header_of_a_file_over_the_limit() {
        let dir = repo_with_changes();
        let mut streamed = Vec::new();
        let options = PatchStreamOptions {
            batch_bytes: 1 << 20,
            max_file_bytes: Some(1000),
            ..PatchStreamOptions::default()
        };
        let summary = stream_worktree_patch(dir.path(), options, |batch| {
            streamed.extend_from_slice(batch);
            true
        })
        .unwrap();
        let text = String::from_utf8(streamed).unwrap();
        assert_eq!(summary.truncated_files, 1);
        assert!(
            text.contains("+++ b/big.txt"),
            "the header of the big file is kept"
        );
        assert!(!text.contains("LINE 5"), "its hunks are not");
        assert!(text.contains("+TWO"), "small files are whole");
    }

    #[test]
    fn stream_stops_when_the_receiver_says_so() {
        let dir = repo_with_changes();
        let options = PatchStreamOptions {
            batch_bytes: 1,
            max_file_bytes: None,
            ..PatchStreamOptions::default()
        };
        let mut batches = 0;
        let summary = stream_worktree_patch(dir.path(), options, |_| {
            batches += 1;
            false
        })
        .unwrap();
        assert_eq!(batches, 1);
        assert!(!summary.complete);
    }

    #[test]
    fn splitter_also_cuts_at_combined_diffs() {
        let input = b"diff --git a/one b/one\n--- a/one\n+++ b/one\n@@ -1 +1 @@\n-a\n+b\n\
diff --cc conflict.txt\nindex 1,2..3\n@@@ -1,1 -1,1 +1,5 @@@\n++<<<<<<< HEAD\n";
        for chunk_size in [1, 3, 9, 64] {
            let files = split_all(input, chunk_size);
            assert_eq!(files.len(), 2, "chunk size {chunk_size}");
            assert!(files[1].starts_with(b"diff --cc conflict.txt"));
        }
        assert_eq!(
            header_of(&split_all(input, 64)[1]),
            b"diff --cc conflict.txt\nindex 1,2..3\n"
        );
    }

    #[test]
    fn revisions_that_look_like_options_are_refused() {
        let target = DiffTarget::Branch {
            base: "--output=/tmp/x".into(),
            branch: "refs/heads/x".into(),
        };
        assert!(matches!(
            target.revision_args(Path::new(".")),
            Err(GitError::Invalid(_))
        ));
    }

    fn texts(files: &[ChangedFile]) -> Vec<String> {
        files
            .iter()
            .map(|file| match &file.previous_path {
                Some(previous) => format!("{:?} {previous} -> {}", file.status, file.path),
                None => format!("{:?} {}", file.status, file.path),
            })
            .collect()
    }

    fn stream_all(
        repo: &Path,
        target: &DiffTarget,
        limit: Option<usize>,
    ) -> (String, PatchStreamSummary) {
        let mut bytes = Vec::new();
        let options = PatchStreamOptions {
            batch_bytes: 64,
            max_file_bytes: limit,
            ..PatchStreamOptions::default()
        };
        let summary = stream_patch(repo, target, options, |batch| {
            bytes.extend_from_slice(batch);
            true
        })
        .unwrap();
        (String::from_utf8(bytes).unwrap(), summary)
    }

    #[test]
    fn unstaged_includes_untracked_files_everywhere() {
        let dir = repo_with_changes();
        let repo = dir.path();
        std::fs::create_dir_all(repo.join("new dir")).unwrap();
        std::fs::write(repo.join("new dir/\u{65b0}.txt"), "fresh\n").unwrap();
        std::fs::write(repo.join(".gitignore"), "ignored.log\n").unwrap();
        std::fs::write(repo.join("ignored.log"), "noise\n").unwrap();

        let listed = texts(&changed_files(repo).unwrap());
        assert_eq!(
            &listed[3..],
            ["Added .gitignore", "Added new dir/\u{65b0}.txt"],
            "untracked files follow, ignored ones do not"
        );
        let whole = String::from_utf8(worktree_patch(repo, None).unwrap()).unwrap();
        assert!(whole.contains("+++ b/new dir/\u{65b0}.txt\t\n@@ -0,0 +1 @@\n+fresh\n"));
        assert!(!whole.contains("noise"));
        let (streamed, summary) = stream_all(repo, &DiffTarget::Unstaged, None);
        assert_eq!(streamed, whole);
        assert_eq!(summary.files, 5);
        let one =
            String::from_utf8(worktree_patch(repo, Some("new dir/\u{65b0}.txt")).unwrap()).unwrap();
        assert!(one.starts_with(
            "diff --git a/new dir/\u{65b0}.txt b/new dir/\u{65b0}.txt\nnew file mode"
        ));
        assert_eq!(one.matches("diff --git").count(), 1);
        // Nothing was added to the index.
        assert!(git_out(repo, &["diff", "--cached", "--name-only"]).is_empty());
    }

    #[test]
    fn the_summary_says_which_files_were_cut_and_how_large_they_are() {
        let dir = repo_with_changes();
        let repo = dir.path();
        let big: String = (0..300).map(|n| format!("new line {n}\n")).collect();
        std::fs::write(repo.join("zz-untracked.txt"), &big).unwrap();
        let (text, summary) = stream_all(repo, &DiffTarget::Unstaged, Some(1000));
        let sections: Vec<&str> = text.split("diff --git ").skip(1).collect();
        assert_eq!(summary.truncated.len(), 2);
        let full = String::from_utf8(worktree_patch(repo, Some("big.txt")).unwrap()).unwrap();
        for cut in &summary.truncated {
            let section = sections[cut.index as usize];
            assert!(
                section.ends_with("+++ b/big.txt\n")
                    || section.ends_with("+++ b/zz-untracked.txt\n"),
                "{section}"
            );
            if section.contains("big.txt") {
                assert_eq!(cut.bytes, full.len() as u64);
            } else {
                assert_eq!(cut.bytes, big.len() as u64);
            }
        }
    }

    fn git_out(repo: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout).unwrap()
    }

    #[test]
    fn staged_shows_the_index_against_head() {
        let dir = repo_with_changes();
        let repo = dir.path();
        git(
            repo,
            &["mv", "\u{6587}\u{4ef6}.txt", "renamed \u{6587}\u{4ef6}.txt"],
        );
        git(repo, &["add", "a.txt"]);
        std::fs::write(repo.join("untracked.txt"), "u\n").unwrap();
        let staged = DiffTarget::Staged;
        assert_eq!(
            texts(&list_changes(repo, &staged).unwrap()),
            [
                "Modified a.txt",
                "Renamed \u{6587}\u{4ef6}.txt -> renamed \u{6587}\u{4ef6}.txt"
            ]
        );
        let (text, summary) = stream_all(repo, &staged, None);
        assert_eq!(summary.files, 2);
        assert!(text.contains("rename from"));
        assert!(
            !text.contains("untracked.txt"),
            "untracked files are not staged"
        );
        assert!(
            !text.contains("LINE"),
            "the unstaged edit to big.txt is not staged"
        );
    }

    #[test]
    fn a_renamed_file_fetched_with_its_previous_path_comes_back_as_a_rename() {
        let dir = repo_with_changes();
        let repo = dir.path();
        git(repo, &["mv", "big.txt", "moved.txt"]);
        let staged = DiffTarget::Staged;
        let alone =
            String::from_utf8(patch(repo, &staged, Some("moved.txt"), None).unwrap()).unwrap();
        assert!(
            alone.contains("new file mode"),
            "asked alone, git sees an added file"
        );
        let paired =
            String::from_utf8(patch(repo, &staged, Some("moved.txt"), Some("big.txt")).unwrap())
                .unwrap();
        assert!(
            paired.contains("rename from big.txt\nrename to moved.txt"),
            "{paired}"
        );
        assert_eq!(paired.matches("diff --git").count(), 1);
    }

    #[test]
    fn a_branch_shows_what_it_changed_since_it_left_the_base() {
        let dir = repo_with_changes();
        let repo = dir.path();
        git(repo, &["stash", "--quiet"]);
        git(repo, &["switch", "--quiet", "-c", "feat/x"]);
        std::fs::write(repo.join("feature.txt"), "feature\n").unwrap();
        git(repo, &["add", "feature.txt"]);
        git(repo, &["commit", "--quiet", "--message", "feature"]);
        git(repo, &["switch", "--quiet", "main"]);
        std::fs::write(repo.join("a.txt"), "moved on\n").unwrap();
        git(
            repo,
            &["commit", "--quiet", "--all", "--message", "main moved on"],
        );
        let target = DiffTarget::Branch {
            base: "refs/heads/main".into(),
            branch: "refs/heads/feat/x".into(),
        };
        assert_eq!(
            texts(&list_changes(repo, &target).unwrap()),
            ["Added feature.txt"]
        );
        let (text, _) = stream_all(repo, &target, None);
        assert!(text.contains("+feature") && !text.contains("moved on"));
        let one =
            String::from_utf8(patch(repo, &target, Some("feature.txt"), None).unwrap()).unwrap();
        assert!(one.contains("+feature"));
    }

    #[test]
    fn a_directory_that_is_not_a_repository_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert!(matches!(
            changed_files(dir.path()),
            Err(GitError::Failed { .. })
        ));
    }
}
