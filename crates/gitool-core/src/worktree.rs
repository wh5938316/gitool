//! Locations: the places a repository is checked out. The main checkout is simply the
//! first entry `git worktree list` reports; linked worktrees follow.

use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::git::{self, GitError};

/// One checkout of a repository, as `git worktree list` describes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Location {
    /// Absolute path of the checkout.
    pub path: String,
    /// The first entry git lists: the repository's main checkout (or the bare
    /// repository itself).
    pub is_main: bool,
    /// The commit checked out. `None` before the first commit.
    pub head: Option<String>,
    /// The branch checked out, without `refs/heads/`. `None` when detached or bare.
    pub branch: Option<String>,
    /// HEAD points at a commit rather than a branch.
    pub detached: bool,
    /// A bare repository: there is no working tree, so no uncommitted changes.
    pub bare: bool,
    /// Present when the worktree is locked; the reason, which may be empty.
    pub locked: Option<String>,
    /// Present when git would prune this worktree (its directory is gone); git's reason.
    pub prunable: Option<String>,
}

impl Location {
    /// Whether there is a working tree to ask `git status` about.
    #[must_use]
    pub fn has_working_tree(&self) -> bool {
        !self.bare && self.prunable.is_none()
    }
}

/// Every checkout of the repository that `repo` is part of, main checkout first.
/// `repo` can be any of them, or a directory inside one.
///
/// # Errors
/// Fails when git cannot be run or `repo` is not inside a git repository.
pub fn locations(repo: &Path) -> Result<Vec<Location>, GitError> {
    let raw = git::output(repo, &["worktree", "list", "--porcelain", "-z"])?;
    parse_worktree_list(&raw)
}

/// Reads `git worktree list --porcelain -z`: one NUL-terminated `key value` field per
/// attribute, and an empty field after each worktree. Unknown attributes are skipped,
/// so a newer git that reports more does not break this.
pub(crate) fn parse_worktree_list(raw: &[u8]) -> Result<Vec<Location>, GitError> {
    let mut locations: Vec<Location> = Vec::new();
    let mut current: Option<Location> = None;
    for field in raw.split(|byte| *byte == 0) {
        let field = String::from_utf8_lossy(field);
        if field.is_empty() {
            locations.extend(current.take());
            continue;
        }
        let (key, value) = field.split_once(' ').unwrap_or((&field, ""));
        if key == "worktree" {
            locations.extend(current.take());
            current = Some(Location {
                path: value.to_owned(),
                is_main: locations.is_empty(),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: None,
                prunable: None,
            });
            continue;
        }
        let Some(location) = current.as_mut() else {
            return Err(GitError::Unparsed(format!(
                "worktree attribute {field:?} before any worktree"
            )));
        };
        match key {
            // All zeros (40 or, in a SHA-256 repository, 64) before the first commit.
            "HEAD" if !value.bytes().all(|byte| byte == b'0') => {
                location.head = Some(value.to_owned());
            }
            "branch" => {
                location.branch = Some(value.strip_prefix("refs/heads/").unwrap_or(value).into());
            }
            "detached" => location.detached = true,
            "bare" => location.bare = true,
            "locked" => location.locked = Some(value.to_owned()),
            "prunable" => location.prunable = Some(value.to_owned()),
            _ => {}
        }
    }
    locations.extend(current);
    Ok(locations)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{git, path_text, repo_with_commit, scratch};

    #[test]
    fn parses_every_kind_of_entry() {
        let raw = b"worktree /r/main\0HEAD 1111111111111111111111111111111111111111\0branch refs/heads/main\0\0\
worktree /r/det\0HEAD 2222222222222222222222222222222222222222\0detached\0\0\
worktree /r/lk\0HEAD 3333333333333333333333333333333333333333\0branch refs/heads/feat/x\0locked busy\0\0\
worktree /r/gone\0HEAD 3333333333333333333333333333333333333333\0branch refs/heads/old\0prunable gitdir file points to non-existent location\0future-flag\0\0";
        let list = parse_worktree_list(raw).unwrap();
        assert_eq!(list.len(), 4);
        assert!(list[0].is_main && !list[1].is_main);
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert!(list[1].detached && list[1].branch.is_none());
        assert_eq!(list[2].branch.as_deref(), Some("feat/x"));
        assert_eq!(list[2].locked.as_deref(), Some("busy"));
        assert!(list[3].prunable.is_some() && !list[3].has_working_tree());
    }

    #[test]
    fn bare_and_unborn_entries() {
        let raw = b"worktree /r/bare.git\0bare\0\0worktree /r/new\0HEAD 0000000000000000000000000000000000000000\0branch refs/heads/main\0\0";
        let list = parse_worktree_list(raw).unwrap();
        assert!(list[0].bare && list[0].is_main && !list[0].has_working_tree());
        assert_eq!(list[1].head, None, "no commit yet");
        assert_eq!(list[1].branch.as_deref(), Some("main"));
    }

    #[test]
    fn lists_linked_and_detached_worktrees_from_any_of_them() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let linked = scratch.path.join("linked");
        let detached = scratch.path.join("\u{5206}\u{652f}-detached");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feat/x",
                &path_text(&linked),
            ],
        );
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
        std::fs::create_dir_all(linked.join("sub/dir")).unwrap();

        for asked in [repo.clone(), linked.join("sub/dir"), detached.clone()] {
            let list = locations(&asked).unwrap();
            assert_eq!(list.len(), 3, "asked from {asked:?}");
            assert_eq!(list[0].path, path_text(&repo));
            assert!(list[0].is_main);
            let linked_entry = list.iter().find(|l| l.path == path_text(&linked)).unwrap();
            assert_eq!(linked_entry.branch.as_deref(), Some("feat/x"));
            let detached_entry = list
                .iter()
                .find(|l| l.path == path_text(&detached))
                .unwrap();
            assert!(detached_entry.detached && detached_entry.branch.is_none());
            assert_eq!(detached_entry.head, list[0].head);
        }
    }

    #[test]
    fn a_deleted_worktree_is_reported_prunable() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let gone = scratch.path.join("gone");
        git(
            &repo,
            &["worktree", "add", "--quiet", "-b", "old", &path_text(&gone)],
        );
        std::fs::remove_dir_all(&gone).unwrap();
        let list = locations(&repo).unwrap();
        let entry = list.iter().find(|l| l.path == path_text(&gone)).unwrap();
        assert!(entry.prunable.is_some());
        assert_eq!(entry.branch.as_deref(), Some("old"));
    }

    #[test]
    fn a_directory_outside_any_repository_is_an_error() {
        let scratch = scratch();
        assert!(matches!(
            locations(&scratch.path),
            Err(GitError::Failed { .. })
        ));
    }
}
