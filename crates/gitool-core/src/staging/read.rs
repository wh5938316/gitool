//! What staging works from, read without writing anything: the checkout's state, the three
//! versions of each changed path (HEAD, the index, the working tree as git would store it),
//! and the lines of each change. Every git call goes through `git.rs` (`--no-optional-locks`:
//! no index refresh, no lock an agent committing could trip over), and none of them writes:
//! `rev-parse`, `symbolic-ref`, `ls-files`, `diff`, `cat-file`, `hash-object` without `-w`.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Write;
use std::os::unix::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use crate::diff::{self, ChangeStatus, UNCOMMITTED_CONFIG, UNCOMMITTED_PINNED};
use crate::git::{self, GitError};
use crate::index_stamp;
use crate::tools::ToolEnvironment;
use crate::untracked::{self, UntrackedEntry};

/// Where staging happens and what is under way there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Checkout {
    /// The top of the working tree.
    pub root: PathBuf,
    /// The commit checked out; `None` before the first commit.
    pub head: Option<String>,
    /// The branch checked out (without `refs/heads/`); `None` when HEAD is detached.
    pub branch: Option<String>,
    /// A merge, rebase, cherry-pick, revert or bisect under way, in words ("a merge").
    pub in_progress: Option<String>,
    /// Paths with unresolved conflicts.
    pub conflicts: Vec<String>,
    /// What changes are measured against: `head`, or the empty tree.
    pub base: String,
    /// The checkout's index (boxed: `Located` would otherwise be too large to pass around).
    pub index: Box<IndexAt>,
}

/// Where a checkout's index is, and what it held before anything else was read from it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IndexAt {
    pub path: PathBuf,
    /// How objects are named (`sha1`, `sha256`): to read the index.
    pub object_format: String,
    /// `index_stamp::of` the index, taken before any other read of the checkout.
    pub stamp: Option<String>,
}

/// What [`checkout`] found at a folder.
pub(crate) enum Located {
    Checkout(Checkout),
    /// A bare repository, or a folder inside a git directory: no working tree to stage from.
    NoWorkTree,
}

/// git's markers of a command under way, and what each means in words. In the checkout's own
/// git directory (`worktrees/<name>` for a linked one). The watcher reports a change to any of
/// them as a change of the checkout (`watch`), since what is under way stops ticking.
pub(crate) const UNDER_WAY: [(&str, &str); 6] = [
    ("MERGE_HEAD", "a merge"),
    ("rebase-merge", "a rebase"),
    ("rebase-apply", "a rebase"),
    ("CHERRY_PICK_HEAD", "a cherry-pick"),
    ("REVERT_HEAD", "a revert"),
    ("BISECT_LOG", "a bisect"),
];

pub(crate) struct Reader<'a> {
    pub environment: Option<&'a ToolEnvironment>,
    pub root: &'a Path,
}

impl Reader<'_> {
    fn command(&self) -> Result<std::process::Command, GitError> {
        git::command_in(self.environment, self.root, git::Pathspecs::Literal)
    }

    /// Runs git with `args` (which may hold paths that are not UTF-8) and `input` on stdin.
    pub fn run(
        &self,
        args: &[OsString],
        input: Option<&[u8]>,
    ) -> Result<std::process::Output, GitError> {
        let mut command = self.command()?;
        command.args(args);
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

    /// [`Self::run`], insisting that git succeeds; returns its stdout.
    pub fn output(&self, args: &[OsString], input: Option<&[u8]>) -> Result<Vec<u8>, GitError> {
        let output = self.run(args, input)?;
        if !output.status.success() {
            let shown: Vec<String> = args
                .iter()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            let shown: Vec<&str> = shown.iter().map(String::as_str).collect();
            return Err(git::failed(&shown, &output.status, &output.stderr));
        }
        Ok(output.stdout)
    }
}

pub(crate) fn os(args: &[&str]) -> Vec<OsString> {
    args.iter().map(OsString::from).collect()
}

/// `--` and then each of `paths`, as git's arguments; nothing when there are none to name.
fn path_args(paths: Option<&[Vec<u8>]>) -> Vec<OsString> {
    match paths {
        Some(paths) => std::iter::once(OsString::from("--"))
            .chain(paths.iter().map(|path| OsString::from_vec(path.clone())))
            .collect(),
        None => Vec::new(),
    }
}

/// The checkout `folder` is in, and what is under way there.
pub(crate) fn checkout(
    environment: Option<&ToolEnvironment>,
    folder: &Path,
) -> Result<Located, GitError> {
    let mut args = vec![
        "rev-parse",
        "--show-object-format",
        "--show-toplevel",
        "--path-format=absolute",
        "--git-path",
        "index",
    ];
    for (marker, _) in UNDER_WAY {
        args.extend(["--git-path", marker]);
    }
    let output = git::status_in(environment, folder, &args)?;
    if !output.status.success() {
        let probe = git::output_in(
            environment,
            folder,
            &["rev-parse", "--is-bare-repository", "--is-inside-work-tree"],
        )?;
        let text = String::from_utf8_lossy(&probe);
        let mut answers = text.lines();
        if answers.next() == Some("true") || answers.next() == Some("false") {
            return Ok(Located::NoWorkTree);
        }
        return Err(git::failed(&args, &output.status, &output.stderr));
    }
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let mut lines = text.lines();
    let format = lines.next().unwrap_or("sha1").to_owned();
    let root = PathBuf::from(
        lines
            .next()
            .ok_or_else(|| GitError::Unparsed("rev-parse printed no top level".into()))?,
    );
    let index = PathBuf::from(
        lines
            .next()
            .ok_or_else(|| GitError::Unparsed("rev-parse printed no index".into()))?,
    );
    // Before the reads below: what they read of the index is at least as new as this.
    let index_stamp = index_stamp::of(&index, &format);
    let in_progress = lines
        .zip(UNDER_WAY)
        .find(|(path, _)| Path::new(path).exists())
        .map(|(_, (_, words))| words.to_owned());
    // Three independent reads, side by side.
    let (head, branch, unmerged) = std::thread::scope(|scope| {
        let head = scope.spawn(|| {
            git::status_in(
                environment,
                &root,
                &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
            )
        });
        let branch = scope
            .spawn(|| git::status_in(environment, &root, &["symbolic-ref", "--quiet", "HEAD"]));
        let unmerged = git::output_in(environment, &root, &["ls-files", "--unmerged", "-z"]);
        (
            head.join().expect("no panic"),
            branch.join().expect("no panic"),
            unmerged,
        )
    });
    let (head, branch, unmerged) = (head?, branch?, unmerged?);
    let head = head
        .status
        .success()
        .then(|| String::from_utf8_lossy(&head.stdout).trim().to_owned());
    let branch = branch
        .status
        .success()
        .then(|| {
            String::from_utf8_lossy(&branch.stdout)
                .trim()
                .strip_prefix("refs/heads/")
                .map(str::to_owned)
        })
        .flatten();
    let mut conflicts: Vec<String> = git::nul_fields(&unmerged)
        .filter_map(|entry| entry.split_once('\t').map(|(_, path)| path.to_owned()))
        .collect();
    conflicts.dedup();
    let base = head
        .clone()
        .unwrap_or_else(|| diff::empty_tree_of(&format).to_owned());
    Ok(Located::Checkout(Checkout {
        root,
        head,
        branch,
        in_progress,
        conflicts,
        base,
        index: Box::new(IndexAt {
            path: index,
            object_format: format,
            stamp: index_stamp,
        }),
    }))
}

/// One entry of `git diff --raw -z` (without renames: one path each).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawEntry {
    pub path: Vec<u8>,
    pub old_mode: String,
    pub new_mode: String,
    pub old_oid: String,
    pub new_oid: String,
    pub status: ChangeStatus,
}

fn parse_raw(raw: &[u8]) -> Result<Vec<RawEntry>, GitError> {
    let mut entries = Vec::new();
    let mut fields = raw
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty());
    while let Some(meta) = fields.next() {
        let text = String::from_utf8_lossy(meta);
        let unparsed = || GitError::Unparsed(format!("raw diff entry {text:?}"));
        let parts: Vec<&str> = text.trim_start_matches(':').split(' ').collect();
        let [old_mode, new_mode, old_oid, new_oid, status] = parts[..] else {
            return Err(unparsed());
        };
        let path = fields.next().ok_or_else(unparsed)?.to_vec();
        entries.push(RawEntry {
            path,
            old_mode: old_mode.to_owned(),
            new_mode: new_mode.to_owned(),
            old_oid: old_oid.to_owned(),
            new_oid: new_oid.to_owned(),
            status: ChangeStatus::from_letter(status.bytes().next().unwrap_or(b'X')),
        });
    }
    Ok(entries)
}

/// One file's section of the zero-context patch of HEAD against the working tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Section {
    pub path: Vec<u8>,
    /// The ids on its `index` line; `None` when it has none (only the mode changed).
    pub old_oid: Option<String>,
    pub new_oid: Option<String>,
    pub binary: bool,
    pub removed: u32,
    pub added: u32,
    pub bytes: Vec<u8>,
}

/// `git diff` of the checkout's working tree against its base, restricted to `paths` when
/// given, with `extra` options.
fn diff_args(base: &str, extra: &[&str], paths: Option<&[Vec<u8>]>) -> Vec<OsString> {
    let mut args = os(&UNCOMMITTED_CONFIG);
    args.push("diff".into());
    args.extend(os(&UNCOMMITTED_PINNED));
    args.extend(os(extra));
    args.push(base.into());
    args.extend(path_args(paths));
    args
}

impl Reader<'_> {
    /// HEAD (or the empty tree) against the index: what is staged.
    pub fn staged(&self, base: &str, paths: Option<&[Vec<u8>]>) -> Result<Vec<RawEntry>, GitError> {
        let args = diff_args(base, &["--cached", "--raw", "-z", "--no-abbrev"], paths);
        parse_raw(&self.output(&args, None)?)
    }

    /// HEAD (or the empty tree) against the working tree, as `git diff HEAD` sees it (a path
    /// is in the working tree when the index has it).
    pub fn changed(
        &self,
        base: &str,
        paths: Option<&[Vec<u8>]>,
    ) -> Result<Vec<RawEntry>, GitError> {
        let args = diff_args(base, &["--raw", "-z", "--no-abbrev"], paths);
        parse_raw(&self.output(&args, None)?)
    }

    /// The zero-context patch of the same, one section per file (two for a file that changed
    /// kind), keyed by path.
    pub fn sections(
        &self,
        base: &str,
        paths: Option<&[Vec<u8>]>,
    ) -> Result<HashMap<Vec<u8>, Vec<Section>>, GitError> {
        let args = diff_args(base, &["-U0", "--full-index"], paths);
        let patch = self.output(&args, None)?;
        let mut found: HashMap<Vec<u8>, Vec<Section>> = HashMap::new();
        for piece in diff::sections(&patch) {
            let section = parse_section(piece)?;
            found.entry(section.path.clone()).or_default().push(section);
        }
        Ok(found)
    }

    /// The untracked files that are not ignored (all of them, or those among `paths`), with
    /// what `git add` would store for each and how many lines each one's patch adds (as the
    /// diff shows it: files over the diff's size limit, binary and empty ones not counted).
    pub fn untracked(&self, paths: Option<&[Vec<u8>]>) -> Result<Vec<UntrackedEntry>, GitError> {
        let mut args = os(&["ls-files", "--others", "--exclude-standard", "-z"]);
        args.extend(path_args(paths));
        let raw = self.output(&args, None)?;
        // A nested repository or a worktree inside the checkout is listed as `dir/`.
        let listed: Vec<String> = git::nul_fields(&raw)
            .filter(|path| !path.ends_with('/'))
            .collect();
        untracked::untracked_entries(self.root, &listed, Some(untracked::COUNTED_BYTES))
    }

    /// The contents of the blobs `ids`, by id.
    pub fn blobs(&self, ids: &[&str]) -> Result<HashMap<String, Vec<u8>>, GitError> {
        let mut found = HashMap::new();
        if ids.is_empty() {
            return Ok(found);
        }
        let mut input = Vec::new();
        for id in ids {
            input.extend_from_slice(id.as_bytes());
            input.push(b'\n');
        }
        let raw = self.output(&os(&["cat-file", "--batch"]), Some(&input))?;
        let mut rest = raw.as_slice();
        while !rest.is_empty() {
            let end = rest
                .iter()
                .position(|byte| *byte == b'\n')
                .ok_or_else(|| GitError::Unparsed("cat-file output ended early".into()))?;
            let header = String::from_utf8_lossy(&rest[..end]).into_owned();
            rest = &rest[end + 1..];
            if header.ends_with(" missing") {
                continue;
            }
            let parts: Vec<&str> = header.split(' ').collect();
            let [id, "blob", size] = parts[..] else {
                return Err(GitError::Unparsed(format!("cat-file said {header:?}")));
            };
            let size: usize = size
                .parse()
                .map_err(|_| GitError::Unparsed(format!("cat-file said {header:?}")))?;
            if rest.len() < size + 1 {
                return Err(GitError::Unparsed("cat-file output ended early".into()));
            }
            found.insert(id.to_owned(), rest[..size].to_vec());
            rest = &rest[size + 1..];
        }
        Ok(found)
    }
}

/// Reads a section's header (path, ids, binary, kind) and counts its changed lines.
fn parse_section(bytes: &[u8]) -> Result<Section, GitError> {
    let first_line = bytes
        .split(|byte| *byte == b'\n')
        .next()
        .unwrap_or_default();
    let path = header_path(first_line).ok_or_else(|| {
        GitError::Unparsed(format!(
            "diff header {:?}",
            String::from_utf8_lossy(first_line)
        ))
    })?;
    let mut section = Section {
        path,
        old_oid: None,
        new_oid: None,
        binary: false,
        removed: 0,
        added: 0,
        bytes: bytes.to_vec(),
    };
    let mut in_hunks = false;
    for line in bytes.split(|byte| *byte == b'\n').skip(1) {
        if in_hunks {
            match line.first() {
                Some(b'+') => section.added += 1,
                Some(b'-') => section.removed += 1,
                _ => {}
            }
            continue;
        }
        if line.starts_with(b"@@ ") {
            in_hunks = true;
        } else if let Some(rest) = line.strip_prefix(b"index ") {
            let text = String::from_utf8_lossy(rest);
            let ids = text.split(' ').next().unwrap_or_default();
            if let Some((old, new)) = ids.split_once("..") {
                section.old_oid = Some(old.to_owned());
                section.new_oid = Some(new.to_owned());
            }
        } else if line.starts_with(b"Binary files ") {
            section.binary = true;
        }
    }
    Ok(section)
}

/// The path in `diff --git a/<path> b/<path>` (both the same: there are no renames), quoted
/// by git when it holds a quote, a backslash or a control character.
fn header_path(line: &[u8]) -> Option<Vec<u8>> {
    let rest = line.strip_prefix(b"diff --git ")?;
    if rest.first() == Some(&b'"') {
        let (first, _) = unquote(rest)?;
        return first.strip_prefix(b"a/").map(<[u8]>::to_vec);
    }
    // `a/<path> b/<path>`: 2|path| + 5 bytes.
    let length = rest.len().checked_sub(5)?;
    if length % 2 != 0 {
        // The second half is quoted while the first is not cannot happen; anything else is
        // not a header this reads.
        return None;
    }
    let half = length / 2;
    let (a, b) = (&rest[..2 + half], &rest[2 + half..]);
    let path = a.strip_prefix(b"a/")?;
    (b.strip_prefix(b" b/")? == path).then(|| path.to_vec())
}

/// A C-quoted string at the start of `text` (`"a\tb"`), unescaped, and what follows it.
fn unquote(text: &[u8]) -> Option<(Vec<u8>, &[u8])> {
    let mut out = Vec::new();
    let mut at = 1;
    while at < text.len() {
        match text[at] {
            b'"' => return Some((out, &text[at + 1..])),
            b'\\' => {
                let next = *text.get(at + 1)?;
                at += 2;
                out.push(match next {
                    b'a' => 7,
                    b'b' => 8,
                    b't' => b'\t',
                    b'n' => b'\n',
                    b'v' => 11,
                    b'f' => 12,
                    b'r' => b'\r',
                    b'"' => b'"',
                    b'\\' => b'\\',
                    b'0'..=b'7' => {
                        let digits = text.get(at - 1..at + 2)?;
                        at += 2;
                        let value = digits.iter().try_fold(0_u32, |acc, digit| {
                            (b'0'..=b'7')
                                .contains(digit)
                                .then(|| acc * 8 + u32::from(digit - b'0'))
                        })?;
                        u8::try_from(value).ok()?
                    }
                    _ => return None,
                });
            }
            byte => {
                out.push(byte);
                at += 1;
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_paths_plain_spaced_and_quoted() {
        assert_eq!(
            header_path(b"diff --git a/src/a.rs b/src/a.rs"),
            Some(b"src/a.rs".to_vec())
        );
        assert_eq!(
            header_path(b"diff --git a/with space b/with space"),
            Some(b"with space".to_vec())
        );
        assert_eq!(
            header_path(b"diff --git a/a b/c b/a b/c"),
            Some(b"a b/c".to_vec())
        );
        assert_eq!(
            header_path(br#"diff --git "a/we\"ird\tname\303\251" "b/we\"ird\tname\303\251""#),
            Some(b"we\"ird\tname\xc3\xa9".to_vec())
        );
        assert_eq!(header_path(b"diff --cc conflicted"), None);
    }

    #[test]
    fn raw_entries_keep_paths_as_bytes() {
        let raw = b":100644 100755 aaaa bbbb M\0a b.txt\0:000000 100644 0000 cccc A\0n\xffw\0";
        let entries = parse_raw(raw).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].path, b"a b.txt");
        assert_eq!(entries[0].new_mode, "100755");
        assert_eq!(entries[1].status, ChangeStatus::Added);
        assert_eq!(entries[1].path, b"n\xffw");
        assert!(parse_raw(b":100644 M\0x\0").is_err());
    }
}
