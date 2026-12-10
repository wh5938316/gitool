//! Uncommitted changes of one location, from `git status --porcelain=v2`: staged,
//! unstaged, untracked and conflicted files, kept apart. They belong to the checkout,
//! not to a branch.

use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::diff::ChangeStatus;
use crate::git::{self, GitError};

/// A file with staged or unstaged changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StatusEntry {
    /// Path relative to the checkout root.
    pub path: String,
    /// Where a renamed or copied file came from.
    pub previous_path: Option<String>,
    pub status: ChangeStatus,
}

/// Everything `git status` reports for one checkout.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LocationStatus {
    /// The commit checked out; `None` before the first commit.
    pub head: Option<String>,
    /// The branch checked out; `None` when detached.
    pub branch: Option<String>,
    /// Changes in the index, against HEAD.
    pub staged: Vec<StatusEntry>,
    /// Changes in the working tree, against the index. Includes files added with
    /// `git add --intent-to-add`.
    pub unstaged: Vec<StatusEntry>,
    /// Files git does not track and does not ignore. Every file is listed, also inside
    /// new directories; a nested repository or worktree is left out (it is not a file).
    pub untracked: Vec<String>,
    /// Files with merge conflicts. Listed only here, not as staged or unstaged.
    pub conflicted: Vec<String>,
}

/// How many files are in each part of a location's status: what the branch list shows.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StatusCounts {
    pub staged: u32,
    pub unstaged: u32,
    pub untracked: u32,
    pub conflicted: u32,
}

impl LocationStatus {
    #[must_use]
    pub fn counts(&self) -> StatusCounts {
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        StatusCounts {
            staged: count(self.staged.len()),
            unstaged: count(self.unstaged.len()),
            untracked: count(self.untracked.len()),
            conflicted: count(self.conflicted.len()),
        }
    }
}

/// The status of the checkout at `path`.
///
/// `--untracked-files=all` lists each new file instead of collapsing a new directory
/// into one entry, so the counts match the files the diff shows.
///
/// # Errors
/// Fails when git cannot be run or `path` is not a checkout.
pub fn location_status(path: &Path) -> Result<LocationStatus, GitError> {
    let raw = git::output(
        path,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
    )?;
    parse_status(&raw)
}

/// Reads `git status --porcelain=v2 -z --branch`. Each entry is one NUL-terminated
/// field, except a rename or copy, whose original path follows in the next field.
fn parse_status(raw: &[u8]) -> Result<LocationStatus, GitError> {
    let mut status = LocationStatus::default();
    let mut fields = raw
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty())
        .map(String::from_utf8_lossy);
    while let Some(field) = fields.next() {
        let unparsed = || GitError::Unparsed(format!("status entry {field:?}"));
        let (kind, rest) = field.split_once(' ').ok_or_else(unparsed)?;
        match kind {
            "#" => read_header(&mut status, rest),
            // 1 XY sub mH mI mW hH hI path
            "1" => {
                let parts: Vec<&str> = rest.splitn(8, ' ').collect();
                let [xy, .., path] = parts[..] else {
                    return Err(unparsed());
                };
                if parts.len() != 8 {
                    return Err(unparsed());
                }
                add_changes(&mut status, xy, path, None);
            }
            // 2 XY sub mH mI mW hH hI Xscore path, then the original path
            "2" => {
                let parts: Vec<&str> = rest.splitn(9, ' ').collect();
                let [xy, .., path] = parts[..] else {
                    return Err(unparsed());
                };
                if parts.len() != 9 {
                    return Err(unparsed());
                }
                let previous = fields.next().ok_or_else(unparsed)?;
                add_changes(&mut status, xy, path, Some(&previous));
            }
            // u XY sub m1 m2 m3 mW h1 h2 h3 path
            "u" => {
                let parts: Vec<&str> = rest.splitn(10, ' ').collect();
                let path = parts
                    .get(9)
                    .filter(|_| parts.len() == 10)
                    .ok_or_else(unparsed)?;
                status.conflicted.push((*path).to_owned());
            }
            "?" if !rest.ends_with('/') => status.untracked.push(rest.to_owned()),
            // A nested repository or worktree ("dir/"), or an ignored file ("!").
            "?" | "!" => {}
            _ => return Err(unparsed()),
        }
    }
    Ok(status)
}

fn read_header(status: &mut LocationStatus, header: &str) {
    let (key, value) = header.split_once(' ').unwrap_or((header, ""));
    match key {
        "branch.oid" if value != "(initial)" => status.head = Some(value.to_owned()),
        "branch.head" if value != "(detached)" => status.branch = Some(value.to_owned()),
        _ => {}
    }
}

/// `XY`: X is the index against HEAD, Y the working tree against the index; `.` is
/// no change.
fn add_changes(status: &mut LocationStatus, xy: &str, path: &str, previous: Option<&str>) {
    let mut letters = xy.bytes();
    let (staged, unstaged) = (letters.next(), letters.next());
    if let Some(letter) = staged.filter(|letter| *letter != b'.') {
        let status_of = ChangeStatus::from_letter(letter);
        status.staged.push(StatusEntry {
            path: path.to_owned(),
            previous_path: previous
                .filter(|_| status_of.has_previous_path())
                .map(Into::into),
            status: status_of,
        });
    }
    if let Some(letter) = unstaged.filter(|letter| *letter != b'.') {
        status.unstaged.push(StatusEntry {
            path: path.to_owned(),
            previous_path: None,
            status: ChangeStatus::from_letter(letter),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{commit_all, git, path_text, repo_with_commit, scratch, write};

    #[test]
    fn parses_every_kind_of_entry() {
        let raw = b"# branch.oid 1111111111111111111111111111111111111111\0# branch.head feat/x\0\
# branch.upstream origin/feat/x\0# branch.ab +1 -0\0\
1 M. N... 100644 100644 100644 aaaa bbbb staged only.txt\0\
1 .M N... 100644 100644 100644 aaaa aaaa unstaged.txt\0\
1 MM N... 100644 100644 100644 aaaa bbbb both.txt\0\
1 .A N... 000000 000000 100644 0000 0000 intent.txt\0\
2 R. N... 100644 100644 100644 aaaa aaaa R100 new name.txt\0old name.txt\0\
u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflict.txt\0\
? new/file.txt\0? nested-repo/\0";
        let status = parse_status(raw).unwrap();
        assert_eq!(status.branch.as_deref(), Some("feat/x"));
        assert!(status.head.is_some());
        let paths = |entries: &[StatusEntry]| {
            entries
                .iter()
                .map(|entry| entry.path.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            paths(&status.staged),
            vec!["staged only.txt", "both.txt", "new name.txt"]
        );
        assert_eq!(
            paths(&status.unstaged),
            vec!["unstaged.txt", "both.txt", "intent.txt"]
        );
        assert_eq!(status.unstaged[2].status, ChangeStatus::Added);
        assert_eq!(
            status.staged[2].previous_path.as_deref(),
            Some("old name.txt")
        );
        assert_eq!(status.staged[2].status, ChangeStatus::Renamed);
        assert_eq!(status.conflicted, vec!["conflict.txt"]);
        assert_eq!(status.untracked, vec!["new/file.txt"]);
        assert_eq!(
            status.counts(),
            StatusCounts {
                staged: 3,
                unstaged: 3,
                untracked: 1,
                conflicted: 1
            }
        );
    }

    #[test]
    fn detached_and_initial_headers() {
        let status = parse_status(b"# branch.oid (initial)\0# branch.head (detached)\0").unwrap();
        assert_eq!((status.head, status.branch), (None, None));
        assert!(parse_status(b"1 M.\0").is_err());
        assert!(parse_status(b"2 R. N... 100644 100644 100644 a a R100 new\0").is_err());
    }

    #[test]
    fn reads_a_real_checkout() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, "\u{6587}\u{4ef6}.txt", "x\n");
        write(&repo, "rename-me.txt", "same\n");
        commit_all(&repo, "more");
        // Staged: a rename and a new file. Unstaged: an edit. Untracked: a file in a new
        // directory and a nested repository, which is not listed.
        git(&repo, &["mv", "rename-me.txt", "renamed.txt"]);
        write(&repo, "staged-new.txt", "s\n");
        git(&repo, &["add", "staged-new.txt"]);
        write(&repo, "\u{6587}\u{4ef6}.txt", "y\n");
        write(&repo, "fresh/dir/new.txt", "n\n");
        let nested = repo.join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        git(&nested, &["init", "--quiet"]);

        let status = location_status(&repo).unwrap();
        assert_eq!(status.branch.as_deref(), Some("main"));
        let renamed = status
            .staged
            .iter()
            .find(|e| e.path == "renamed.txt")
            .unwrap();
        assert_eq!(renamed.status, ChangeStatus::Renamed);
        assert_eq!(renamed.previous_path.as_deref(), Some("rename-me.txt"));
        assert!(
            status
                .staged
                .iter()
                .any(|e| e.path == "staged-new.txt" && e.status == ChangeStatus::Added)
        );
        assert_eq!(status.unstaged.len(), 1);
        assert_eq!(status.unstaged[0].path, "\u{6587}\u{4ef6}.txt");
        assert_eq!(status.untracked, vec!["fresh/dir/new.txt"]);
        assert!(status.conflicted.is_empty());
    }

    #[test]
    fn reports_conflicts_apart() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        git(&repo, &["switch", "--quiet", "-c", "other"]);
        write(&repo, "a.txt", "other\n");
        commit_all(&repo, "other");
        git(&repo, &["switch", "--quiet", "main"]);
        write(&repo, "a.txt", "mine\n");
        commit_all(&repo, "mine");
        let merge = std::process::Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@e.invalid",
                "merge",
                "other",
            ])
            .output()
            .unwrap();
        assert!(!merge.status.success(), "the merge conflicts");
        let status = location_status(&repo).unwrap();
        assert_eq!(status.conflicted, vec!["a.txt"]);
        assert!(status.staged.is_empty() && status.unstaged.is_empty());
    }

    #[test]
    fn a_detached_worktree() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let detached = scratch.path.join("detached");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "--detach",
                &path_text(&detached),
                "HEAD",
            ],
        );
        write(&detached, "scratch.txt", "x\n");
        let status = location_status(&detached).unwrap();
        assert_eq!(status.branch, None);
        assert!(status.head.is_some());
        assert_eq!(status.untracked, vec!["scratch.txt"]);
    }
}
