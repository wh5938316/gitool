//! The local branches of a repository: how each stands against its
//! upstream and against the repository's base branch, and where each is checked out.
//!
//! Everything comes from one `git for-each-ref` (plus one small one to find the base),
//! not one process per branch, so a repository with hundreds of branches stays fast.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::git::{self, GitError};
use crate::github::{self, PullRequest, PullRequestState};
use crate::worktree::Location;

/// How the base branch was chosen, from most to least certain.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum BaseSource {
    /// The remote's default branch, as recorded in `refs/remotes/<remote>/HEAD`.
    RemoteDefault,
    /// A remote branch called `main` or `master`; the remote's default is not recorded.
    RemoteGuess,
    /// A local branch called `main` or `master`; there is no remote branch to use.
    LocalGuess,
    /// The branch checked out in the main checkout; nothing better was found.
    MainCheckout,
}

/// The branch every other branch is compared with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BaseBranch {
    /// Full ref name, as diff targets take it: `refs/remotes/origin/main`.
    pub ref_name: String,
    /// Short name for showing: `origin/main`.
    pub name: String,
    /// The branch name without its remote: `main`. A local branch of this name is the
    /// base's local copy rather than a branch.
    pub branch_name: String,
    pub source: BaseSource,
}

/// A branch's upstream and how far apart the two are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Upstream {
    /// Short name, e.g. `origin/feat/x`.
    pub name: String,
    /// Commits on the branch that the upstream does not have.
    pub ahead: u32,
    /// Commits on the upstream that the branch does not have.
    pub behind: u32,
    /// The upstream is configured but no longer exists (deleted on the remote and pruned).
    pub gone: bool,
    /// The upstream is the branch's own name on a remote: the branch has been pushed. A
    /// branch made with `git switch -c feat/x origin/main` follows `origin/main` instead and
    /// counts as not pushed yet (its first push makes it follow `origin/feat/x`), and so does
    /// one following a local branch. See [`follows_own_name`].
    pub own_name: bool,
}

/// Whether a branch called `branch`, whose upstream is `merge_ref` on `remote` (`.` for a
/// local branch), follows its own name on a remote, that is, has been pushed. The one rule
/// for the branch list and for pushing (`operations`).
#[must_use]
pub fn follows_own_name(branch: &str, remote: &str, merge_ref: &str) -> bool {
    remote != "." && merge_ref.strip_prefix("refs/heads/") == Some(branch)
}

/// How a branch stands against the base branch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BaseComparison {
    /// Commits on the branch that the base does not have.
    pub ahead: u32,
    /// Commits on the base that the branch does not have.
    pub behind: u32,
    /// The branch's work is in the base; `merged_by` says how that is known. A branch that
    /// was created and never got commits of its own is not merged, although the base has
    /// every commit of it.
    pub merged: bool,
    pub merged_by: Option<MergedBy>,
}

/// How a branch is known to be merged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MergedBy {
    /// The base has every commit of the branch, and the branch had commits of its own: its
    /// tip came into the base through a merge commit (it is not on the base's first-parent
    /// line), or this clone's reflog shows the branch moved after it was created.
    Base,
    /// Its pull request was merged on GitHub and the branch has not moved since (a squash
    /// or rebase merge, which leaves the branch's own commits out of the base).
    PullRequest,
}

/// One local branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Branch {
    /// Name without `refs/heads/`, e.g. `feat/x`.
    pub name: String,
    /// The commit the branch points at.
    pub tip: String,
    /// Committer time of the tip, in seconds since 1970.
    #[ts(type = "number")]
    pub tip_time: i64,
    /// First line of the tip's message.
    pub tip_subject: String,
    pub upstream: Option<Upstream>,
    /// `None` when the repository has no base branch, or this branch is the base.
    pub against_base: Option<BaseComparison>,
    /// Path of the location that has this branch checked out, if any.
    pub location: Option<String>,
    /// Its pull request on GitHub, as last read (see `github`); `None` when there is none or
    /// none was read.
    pub pull_request: Option<PullRequest>,
}

/// Finds the base branch: the remote's default branch when git knows it, otherwise a
/// branch called `main` or `master` (remote before local), otherwise the branch of the
/// main checkout. `None` in a repository without commits.
///
/// # Errors
/// Fails when git cannot be run or reports an error.
pub fn base_branch(
    repo: &Path,
    main_checkout_branch: Option<&str>,
) -> Result<Option<BaseBranch>, GitError> {
    let main_checkout_ref = main_checkout_branch.map(|branch| format!("refs/heads/{branch}"));
    let mut args = vec![
        "for-each-ref",
        "--format=%(refname)%00%(symref)%00",
        "refs/remotes/*/HEAD",
        "refs/remotes/*/main",
        "refs/remotes/*/master",
        "refs/heads/main",
        "refs/heads/master",
    ];
    if let Some(reference) = &main_checkout_ref {
        args.push(reference);
    }
    let raw = git::output(repo, &args)?;
    let records = records(&raw, 2)?;
    // A broken symbolic ref (its target deleted) is skipped by for-each-ref, so every
    // HEAD listed here points at a ref that exists.
    let mut remote_heads: Vec<(&str, &str)> = Vec::new();
    let mut refs: Vec<&str> = Vec::new();
    for record in &records {
        let (name, symref) = (record[0].as_str(), record[1].as_str());
        if let Some(remote) = name
            .strip_prefix("refs/remotes/")
            .and_then(|rest| rest.strip_suffix("/HEAD"))
        {
            if !symref.is_empty() {
                remote_heads.push((remote, symref));
            }
        } else {
            refs.push(name);
        }
    }
    // `origin` first, then the other remotes by name.
    let remote_rank = |remote: &str| (remote != "origin", remote.to_owned());
    remote_heads.sort_by_key(|(remote, _)| remote_rank(remote));
    if let Some((remote, target)) = remote_heads.first() {
        let branch_name = target
            .strip_prefix(&format!("refs/remotes/{remote}/"))
            .unwrap_or(target)
            .to_owned();
        return Ok(Some(BaseBranch {
            ref_name: (*target).to_owned(),
            name: format!("{remote}/{branch_name}"),
            branch_name,
            source: BaseSource::RemoteDefault,
        }));
    }
    let mut remote_guesses: Vec<(&str, &str)> = refs
        .iter()
        .filter_map(|name| name.strip_prefix("refs/remotes/"))
        .filter_map(|rest| rest.rsplit_once('/'))
        .filter(|(_, branch)| matches!(*branch, "main" | "master"))
        .collect();
    remote_guesses.sort_by_key(|(remote, branch)| (remote_rank(remote), *branch != "main"));
    if let Some((remote, branch)) = remote_guesses.first() {
        return Ok(Some(BaseBranch {
            ref_name: format!("refs/remotes/{remote}/{branch}"),
            name: format!("{remote}/{branch}"),
            branch_name: (*branch).to_owned(),
            source: BaseSource::RemoteGuess,
        }));
    }
    for (branch, source) in [
        ("main", BaseSource::LocalGuess),
        ("master", BaseSource::LocalGuess),
        (main_checkout_branch.unwrap_or(""), BaseSource::MainCheckout),
    ] {
        let reference = format!("refs/heads/{branch}");
        if !branch.is_empty() && refs.contains(&reference.as_str()) {
            return Ok(Some(BaseBranch {
                ref_name: reference,
                name: branch.to_owned(),
                branch_name: branch.to_owned(),
                source,
            }));
        }
    }
    Ok(None)
}

/// Fields of the branch listing, in order. `%(ahead-behind:…)` is added when there is
/// a base to compare with.
const BRANCH_FIELDS: &str = "%(refname)%00%(objectname)%00%(committerdate:unix)%00%(subject)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(upstream:remotename)%00%(upstream:remoteref)%00";
const BRANCH_FIELD_COUNT: usize = 8;

/// Every local branch, most recently committed first.
///
/// # Errors
/// Fails when git cannot be run, reports an error, or prints something unexpected.
pub fn branches(
    repo: &Path,
    base: Option<&BaseBranch>,
    locations: &[Location],
) -> Result<Vec<Branch>, GitError> {
    branches_with(repo, base, locations, AheadBehind::Atom)
}

/// How to count commits against the base.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum AheadBehind {
    /// `%(ahead-behind:<base>)` in the same `for-each-ref` (git 2.41 and later).
    Atom,
    /// One `git rev-list --count` per branch, for an older git.
    PerBranch,
}

fn branches_with(
    repo: &Path,
    base: Option<&BaseBranch>,
    locations: &[Location],
    mode: AheadBehind,
) -> Result<Vec<Branch>, GitError> {
    let use_atom = mode == AheadBehind::Atom && base.is_some();
    let mut format = format!("--format={BRANCH_FIELDS}");
    if let (true, Some(base)) = (use_atom, base) {
        format.push_str(&format!(
            "%(ahead-behind:{})%00",
            git::checked_revision(&base.ref_name)?
        ));
    }
    let args = [
        "for-each-ref",
        "--sort=-committerdate",
        &format,
        "refs/heads",
    ];
    let raw = match git::output(repo, &args) {
        Ok(raw) => raw,
        Err(error)
            if use_atom
                && error
                    .stderr()
                    .is_some_and(|text| text.contains("ahead-behind")) =>
        {
            return branches_with(repo, base, locations, AheadBehind::PerBranch);
        }
        Err(error) => return Err(error),
    };
    let field_count = BRANCH_FIELD_COUNT + usize::from(use_atom);
    let checked_out: HashMap<&str, &str> = locations
        .iter()
        .filter_map(|location| Some((location.branch.as_deref()?, location.path.as_str())))
        .collect();

    let mut branches = Vec::new();
    for record in records(&raw, field_count)? {
        let reference = &record[0];
        let Some(name) = reference.strip_prefix("refs/heads/") else {
            continue;
        };
        let is_base = base.is_some_and(|base| &base.ref_name == reference);
        let against_base = if use_atom && !is_base {
            Some(parse_ahead_behind(&record[BRANCH_FIELD_COUNT])?)
        } else {
            None
        };
        branches.push(Branch {
            name: name.to_owned(),
            tip: record[1].clone(),
            tip_time: record[2].parse().unwrap_or(0),
            tip_subject: record[3].replace('\n', " "),
            upstream: parse_upstream(&record[4], &record[5]).map(|mut upstream| {
                upstream.own_name = follows_own_name(name, &record[6], &record[7]);
                upstream
            }),
            against_base,
            location: checked_out.get(name).map(|path| (*path).to_owned()),
            pull_request: None,
        });
    }

    if let (false, Some(base)) = (use_atom, base) {
        let counts = git::parallel_map(&branches, 8, |branch| {
            if base.ref_name == format!("refs/heads/{}", branch.name) {
                return Ok(None);
            }
            count_against(repo, &base.ref_name, &branch.tip).map(Some)
        });
        for (branch, comparison) in branches.iter_mut().zip(counts) {
            branch.against_base = comparison?;
        }
    }
    if let Some(base) = base {
        mark_merged(repo, base, &mut branches)?;
    }
    Ok(branches)
}

/// Decides `merged` for the branches the base has every commit of (`ahead == 0`). git alone
/// cannot tell a branch merged by fast-forward from one created at a commit of the base and
/// never committed to; two more reads, each one process for all such branches, tell most of
/// them apart:
/// - `git name-rev --refs=<base>`: a tip named with `^` is reached only through a merge
///   commit's second parent, so it came in through a merge (and had commits of its own);
/// - `git log -g` over the branches' reflogs: a branch whose reflog holds more than one
///   commit moved after it was created (it was committed to, then fast-forward merged).
///
/// A branch is merged when either holds. Limits: a branch without a reflog (expired after
/// git's 90 days, or made by `git fetch`) that was fast-forward merged reads as not merged;
/// so does one checked out from a teammate's branch and fast-forward merged without a
/// commit here; a branch created at another branch's tip that later came in through a merge
/// reads as merged; a branch moved by hand (`git branch -f`, a reset) to a commit of the
/// base reads as merged. Pull requests settle the squash and rebase merges (see
/// [`apply_pull_requests`]). When either read fails, the branches it would have decided read as
/// not merged: the branch list matters more than this mark.
fn mark_merged(repo: &Path, base: &BaseBranch, branches: &mut [Branch]) -> Result<(), GitError> {
    // The base's local copy (local `main` for `origin/main`) is where branches are merged, not
    // a branch: it is never "merged", and its long reflog is not read.
    let candidates: Vec<usize> = branches
        .iter()
        .enumerate()
        .filter(|(_, branch)| {
            branch.name != base.branch_name
                && branch
                    .against_base
                    .is_some_and(|against| against.ahead == 0)
        })
        .map(|(index, _)| index)
        .collect();
    if candidates.is_empty() {
        return Ok(());
    }
    let refs = format!("--refs={}", git::checked_revision(&base.ref_name)?);
    let mut args = vec!["name-rev", refs.as_str()];
    for &index in &candidates {
        args.push(git::checked_revision(&branches[index].tip)?);
    }
    let named = git::output(repo, &args)
        .map(|raw| String::from_utf8_lossy(&raw).into_owned())
        .unwrap_or_default();
    let through_merge: HashMap<&str, bool> = named
        .lines()
        .filter_map(|line| line.split_once(' '))
        .map(|(commit, name)| (commit, name != "undefined" && name.contains('^')))
        .collect();
    let mut decided = HashMap::new();
    let mut unsure = Vec::new();
    for &index in &candidates {
        if through_merge.get(branches[index].tip.as_str()) == Some(&true) {
            decided.insert(index, true);
        } else {
            unsure.push(index);
        }
    }
    if !unsure.is_empty() {
        let references: Vec<String> = unsure
            .iter()
            .map(|&index| format!("refs/heads/{}", branches[index].name))
            .collect();
        let mut args = vec!["log", "--walk-reflogs", "--format=%gD%x00%H%x00"];
        args.extend(references.iter().map(String::as_str));
        let raw = git::output(repo, &args).unwrap_or_default();
        let fields: Vec<String> = git::nul_fields(&raw).collect();
        let mut seen: HashMap<String, Vec<String>> = HashMap::new();
        for pair in fields.as_chunks::<2>().0 {
            let selector = pair[0].trim_start_matches('\n');
            let reference = selector
                .rsplit_once("@{")
                .map_or(selector, |(reference, _)| reference);
            let commits = seen.entry(reference.to_owned()).or_default();
            if !commits.contains(&pair[1]) {
                commits.push(pair[1].clone());
            }
        }
        for (&index, reference) in unsure.iter().zip(&references) {
            let moved = seen.get(reference).is_some_and(|commits| commits.len() > 1);
            decided.insert(index, moved);
        }
    }
    for (index, merged) in decided {
        if let Some(against) = branches[index].against_base.as_mut() {
            against.merged = merged;
            against.merged_by = merged.then_some(MergedBy::Base);
        }
    }
    Ok(())
}

/// Attaches to each branch its pull request from `pulls` (by the branch's name) and marks
/// merged a branch whose pull request was merged while the branch has not
/// moved since (its tip is the pull request's head commit).
pub fn apply_pull_requests(branches: &mut [Branch], pulls: &[PullRequest]) {
    for branch in branches {
        // A branch is pushed under its own name (see `operations`: one following a branch of
        // another name counts as not pushed yet), so its pull request's head is that name.
        branch.pull_request = github::pull_request_for(pulls, &branch.name).cloned();
        let merged_unmoved = branch.pull_request.as_ref().is_some_and(|pull| {
            pull.state == PullRequestState::Merged && pull.head_commit == branch.tip
        });
        if let Some(against) = branch.against_base.as_mut()
            && merged_unmoved
            && !against.merged
        {
            against.merged = true;
            against.merged_by = Some(MergedBy::PullRequest);
        }
    }
}

/// `git rev-list --left-right --count base...tip`: one process, for an older git.
fn count_against(repo: &Path, base: &str, tip: &str) -> Result<BaseComparison, GitError> {
    let range = format!(
        "{}...{}",
        git::checked_revision(base)?,
        git::checked_revision(tip)?
    );
    let raw = git::output(repo, &["rev-list", "--left-right", "--count", &range])?;
    let text = String::from_utf8_lossy(&raw);
    let mut numbers = text.split_whitespace().map(str::parse::<u32>);
    match (numbers.next(), numbers.next()) {
        (Some(Ok(behind)), Some(Ok(ahead))) => Ok(BaseComparison {
            ahead,
            behind,
            merged: false,
            merged_by: None,
        }),
        _ => Err(GitError::Unparsed(format!("rev-list counts {text:?}"))),
    }
}

/// `%(ahead-behind:…)` prints "<ahead> <behind>".
fn parse_ahead_behind(field: &str) -> Result<BaseComparison, GitError> {
    let mut numbers = field.split_whitespace().map(str::parse::<u32>);
    match (numbers.next(), numbers.next()) {
        (Some(Ok(ahead)), Some(Ok(behind))) => Ok(BaseComparison {
            ahead,
            behind,
            merged: false,
            merged_by: None,
        }),
        _ => Err(GitError::Unparsed(format!("ahead-behind {field:?}"))),
    }
}

/// `%(upstream:track,nobracket)` prints "ahead 2, behind 1", "ahead 2", "behind 1",
/// "gone", or nothing when the two are even.
fn parse_upstream(name: &str, track: &str) -> Option<Upstream> {
    if name.is_empty() {
        return None;
    }
    let mut upstream = Upstream {
        name: name.to_owned(),
        ahead: 0,
        behind: 0,
        gone: track.trim() == "gone",
        own_name: false,
    };
    for part in track.split(',').map(str::trim) {
        if let Some(count) = part.strip_prefix("ahead ") {
            upstream.ahead = count.parse().unwrap_or(0);
        } else if let Some(count) = part.strip_prefix("behind ") {
            upstream.behind = count.parse().unwrap_or(0);
        }
    }
    Some(upstream)
}

/// Splits `for-each-ref` output whose format ends every field with `%00` into records
/// of `fields` fields. Each record is followed by the newline for-each-ref adds, which
/// therefore starts the next record's first field.
fn records(raw: &[u8], fields: usize) -> Result<Vec<Vec<String>>, GitError> {
    let mut parts: Vec<String> = raw
        .split(|byte| *byte == 0)
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .collect();
    // What follows the last NUL: the final newline, or nothing.
    let tail = parts.pop().unwrap_or_default();
    if !tail.trim().is_empty() || !parts.len().is_multiple_of(fields) {
        return Err(GitError::Unparsed(format!(
            "for-each-ref output does not split into records of {fields} fields"
        )));
    }
    Ok(parts
        .chunks(fields)
        .map(|chunk| {
            let mut record = chunk.to_vec();
            record[0] = record[0].trim_start_matches('\n').to_owned();
            record
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{commit_all, git, path_text, repo_with_commit, scratch, write};
    use crate::worktree::locations;

    #[test]
    fn upstream_tracking_text() {
        let up = |track| parse_upstream("origin/x", track).unwrap();
        assert_eq!(
            (
                up("ahead 2, behind 1").ahead,
                up("ahead 2, behind 1").behind
            ),
            (2, 1)
        );
        assert_eq!((up("behind 3").ahead, up("behind 3").behind), (0, 3));
        assert!(up("gone").gone);
        assert_eq!((up("").ahead, up("").behind, up("").gone), (0, 0, false));
        assert!(parse_upstream("", "").is_none());
    }

    #[test]
    fn records_split_on_fields_not_lines() {
        let raw = b"refs/heads/a\0x\0\nrefs/heads/b\0two\nlines\0\n";
        let parsed = records(raw, 2).unwrap();
        assert_eq!(parsed[1], vec!["refs/heads/b", "two\nlines"]);
        assert!(records(b"refs/heads/a\0x\0\nrefs/heads/b\0\n", 2).is_err());
        assert!(records(b"", 2).unwrap().is_empty());
    }

    /// main with three commits; a remote `origin` that has them; branches:
    /// - `feat/x`: two commits ahead of main, checked out in a linked worktree
    /// - `old-start`: created at main's first commit and never committed to
    /// - `both`: one commit of its own, from main's first commit (ahead 1, behind 2)
    /// - `\u{65e5}\u{672c}`: same commit as main, checked out nowhere
    /// - `pushed`: pushed to origin, then one more local commit (ahead of upstream 1)
    fn sample() -> (crate::testing::Scratch, std::path::PathBuf) {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        git(&repo, &["branch", "both"]);
        git(&repo, &["branch", "old-start"]);
        write(&repo, "b.txt", "b\n");
        commit_all(&repo, "second");
        write(&repo, "c.txt", "c\n");
        commit_all(&repo, "third");
        git(&repo, &["branch", "\u{65e5}\u{672c}"]);
        git(&repo, &["branch", "pushed"]);
        let linked = scratch.path.join("linked");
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
        write(&linked, "x1.txt", "1\n");
        commit_all(&linked, "x one");
        write(&linked, "x2.txt", "2\n");
        commit_all(&linked, "x two:\u{2003}subject with \u{00e9}");
        git(&repo, &["switch", "--quiet", "both"]);
        write(&repo, "both.txt", "both\n");
        commit_all(&repo, "both");
        git(&repo, &["switch", "--quiet", "main"]);

        let origin = scratch.path.join("origin.git");
        git(
            &scratch.path,
            &["init", "--quiet", "--bare", &path_text(&origin)],
        );
        git(&repo, &["remote", "add", "origin", &path_text(&origin)]);
        git(&repo, &["push", "--quiet", "origin", "main", "pushed"]);
        git(
            &repo,
            &["branch", "--set-upstream-to=origin/pushed", "pushed"],
        );
        git(&repo, &["switch", "--quiet", "pushed"]);
        write(&repo, "p.txt", "p\n");
        commit_all(&repo, "pushed local");
        git(&repo, &["switch", "--quiet", "main"]);
        (scratch, repo)
    }

    fn find<'a>(branches: &'a [Branch], name: &str) -> &'a Branch {
        branches.iter().find(|branch| branch.name == name).unwrap()
    }

    fn check_sample(branches: &[Branch], linked: &str) {
        let against = |name| find(branches, name).against_base.unwrap();
        assert_eq!(
            find(branches, "main").against_base,
            None,
            "main is the base's local copy"
        );
        let feat = find(branches, "feat/x");
        assert_eq!((against("feat/x").ahead, against("feat/x").behind), (2, 0));
        assert!(!against("feat/x").merged);
        assert_eq!(feat.location.as_deref(), Some(linked));
        assert_eq!(feat.tip_subject, "x two:\u{2003}subject with \u{00e9}");
        assert!(feat.tip_time > 1_600_000_000);
        assert_eq!(
            (against("old-start").ahead, against("old-start").behind),
            (0, 2)
        );
        // The base has every commit of it, but it never had one of its own.
        assert!(!against("old-start").merged);
        assert_eq!(against("old-start").merged_by, None);
        assert_eq!((against("both").ahead, against("both").behind), (1, 2));
        assert!(!against("both").merged);
        assert_eq!(find(branches, "\u{65e5}\u{672c}").location, None);
        let pushed = find(branches, "pushed");
        let upstream = pushed.upstream.as_ref().unwrap();
        assert_eq!(
            (upstream.name.as_str(), upstream.ahead, upstream.behind),
            ("origin/pushed", 1, 0)
        );
        assert!(upstream.own_name);
        assert_eq!(find(branches, "feat/x").upstream, None);
    }

    #[test]
    fn a_branch_counts_as_pushed_only_when_it_follows_its_own_name_on_a_remote() {
        assert!(follows_own_name("feat/x", "origin", "refs/heads/feat/x"));
        // Made with `git switch -c feat/x origin/main`: not pushed yet.
        assert!(!follows_own_name("feat/x", "origin", "refs/heads/main"));
        // Following a local branch of the same name is not a push either.
        assert!(!follows_own_name("feat/x", ".", "refs/heads/feat/x"));
        assert!(!follows_own_name("feat/x", "origin", "refs/heads/feat/xy"));
    }

    #[test]
    fn lists_branches_against_upstream_and_base() {
        let (scratch, repo) = sample();
        let list = locations(&repo).unwrap();
        // No origin/HEAD recorded (the remote was added, not cloned): origin/main is a guess.
        let base = base_branch(&repo, Some("main")).unwrap().unwrap();
        assert_eq!(base.ref_name, "refs/remotes/origin/main");
        assert_eq!(base.source, BaseSource::RemoteGuess);
        let branches = branches(&repo, Some(&base), &list).unwrap();
        assert_eq!(branches.len(), 6);
        assert_eq!(
            find(&branches, "main").location.as_deref(),
            Some(path_text(&repo).as_str())
        );
        // Against origin/main, local main is a branch like any other with nothing ahead.
        check_sample(
            &branches_against_local(&repo, &list),
            &path_text(&scratch.path.join("linked")),
        );
    }

    fn branches_against_local(repo: &Path, list: &[Location]) -> Vec<Branch> {
        let base = BaseBranch {
            ref_name: "refs/heads/main".into(),
            name: "main".into(),
            branch_name: "main".into(),
            source: BaseSource::LocalGuess,
        };
        branches(repo, Some(&base), list).unwrap()
    }

    #[test]
    fn the_per_branch_fallback_counts_the_same() {
        let (_scratch, repo) = sample();
        let list = locations(&repo).unwrap();
        let base = BaseBranch {
            ref_name: "refs/heads/main".into(),
            name: "main".into(),
            branch_name: "main".into(),
            source: BaseSource::LocalGuess,
        };
        let atom = branches_with(&repo, Some(&base), &list, AheadBehind::Atom).unwrap();
        let fallback = branches_with(&repo, Some(&base), &list, AheadBehind::PerBranch).unwrap();
        assert_eq!(atom, fallback);
    }

    fn merged_of(repo: &Path, name: &str) -> (bool, Option<MergedBy>) {
        let list = locations(repo).unwrap();
        let base = base_branch(repo, Some("main")).unwrap().unwrap();
        let branches = branches(repo, Some(&base), &list).unwrap();
        let against = find(&branches, name).against_base.unwrap();
        (against.merged, against.merged_by)
    }

    #[test]
    fn merged_needs_commits_of_its_own_in_the_base() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        git(&repo, &["branch", "fresh-old"]);
        // Merged through a merge commit.
        git(&repo, &["switch", "--quiet", "-c", "side"]);
        write(&repo, "s.txt", "s\n");
        commit_all(&repo, "side");
        git(&repo, &["switch", "--quiet", "main"]);
        write(&repo, "m.txt", "m\n");
        commit_all(&repo, "main moves");
        git(&repo, &["merge", "--quiet", "--no-ff", "--no-edit", "side"]);
        // Committed to here, then merged by fast-forward.
        git(&repo, &["switch", "--quiet", "-c", "quick"]);
        write(&repo, "q.txt", "q\n");
        commit_all(&repo, "quick");
        git(&repo, &["switch", "--quiet", "main"]);
        git(&repo, &["merge", "--quiet", "--ff-only", "quick"]);
        // The same, with its reflog gone (expired, or never kept).
        git(&repo, &["switch", "--quiet", "-c", "forgotten"]);
        write(&repo, "f.txt", "f\n");
        commit_all(&repo, "forgotten");
        git(&repo, &["switch", "--quiet", "main"]);
        git(&repo, &["merge", "--quiet", "--ff-only", "forgotten"]);
        git(
            &repo,
            &["reflog", "expire", "--expire=all", "refs/heads/forgotten"],
        );
        // Created just now at main's tip.
        git(&repo, &["branch", "fresh-now"]);

        assert_eq!(merged_of(&repo, "fresh-old"), (false, None));
        assert_eq!(merged_of(&repo, "fresh-now"), (false, None));
        assert_eq!(merged_of(&repo, "side"), (true, Some(MergedBy::Base)));
        assert_eq!(merged_of(&repo, "quick"), (true, Some(MergedBy::Base)));
        assert_eq!(
            merged_of(&repo, "forgotten"),
            (false, None),
            "a known limit: no reflog, fast-forward merged"
        );
        // The only branch left to decide by its reflog has none: git prints nothing.
        for name in ["fresh-old", "fresh-now", "side", "quick"] {
            git(&repo, &["branch", "-D", name]);
        }
        assert_eq!(merged_of(&repo, "forgotten"), (false, None));
    }

    #[test]
    fn a_merged_pull_request_counts_while_the_branch_has_not_moved() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        // Squash-merged on GitHub: the base has the change, not the branch's commit.
        git(&repo, &["switch", "--quiet", "-c", "feat/squashed"]);
        write(&repo, "x.txt", "x\n");
        commit_all(&repo, "work");
        let tip = git(&repo, &["rev-parse", "HEAD"]).trim().to_owned();
        git(&repo, &["switch", "--quiet", "main"]);
        git(&repo, &["branch", "feat/moved", &tip]);
        let pull = |number: u64, head: &str, commit: &str, state| PullRequest {
            number,
            state,
            title: "work".into(),
            head: head.into(),
            head_commit: commit.into(),
            base: "main".into(),
            url: format!("https://github.com/o/r/pull/{number}"),
            cross_repository: false,
            updated_at: "2026-12-01T00:00:00Z".into(),
        };
        let pulls = vec![
            pull(1, "feat/squashed", &tip, PullRequestState::Merged),
            pull(
                2,
                "feat/moved",
                "0000000000000000000000000000000000000000",
                PullRequestState::Merged,
            ),
        ];
        let list = locations(&repo).unwrap();
        let base = base_branch(&repo, Some("main")).unwrap().unwrap();
        let mut listed = branches(&repo, Some(&base), &list).unwrap();
        assert!(!find(&listed, "feat/squashed").against_base.unwrap().merged);
        apply_pull_requests(&mut listed, &pulls);
        let squashed = find(&listed, "feat/squashed");
        assert_eq!(squashed.pull_request.as_ref().unwrap().number, 1);
        assert_eq!(
            squashed.against_base.unwrap().merged_by,
            Some(MergedBy::PullRequest)
        );
        let moved = find(&listed, "feat/moved");
        assert_eq!(moved.pull_request.as_ref().unwrap().number, 2);
        assert!(
            !moved.against_base.unwrap().merged,
            "it moved after the merge"
        );
        assert_eq!(find(&listed, "main").pull_request, None);
    }

    #[test]
    fn base_prefers_the_recorded_remote_default() {
        let (_scratch, repo) = sample();
        git(
            &repo,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/pushed",
            ],
        );
        let base = base_branch(&repo, Some("main")).unwrap().unwrap();
        assert_eq!(base.source, BaseSource::RemoteDefault);
        assert_eq!(base.name, "origin/pushed");
        assert_eq!(base.branch_name, "pushed");
    }

    #[test]
    fn base_falls_back_to_local_branches() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let base = base_branch(&repo, Some("main")).unwrap().unwrap();
        assert_eq!(
            (base.ref_name.as_str(), base.source),
            ("refs/heads/main", BaseSource::LocalGuess)
        );
        git(&repo, &["branch", "--move", "main", "trunk"]);
        let base = base_branch(&repo, Some("trunk")).unwrap().unwrap();
        assert_eq!(
            (base.name.as_str(), base.source),
            ("trunk", BaseSource::MainCheckout)
        );
    }

    #[test]
    fn a_repository_without_commits_has_no_base_and_no_branches() {
        let scratch = scratch();
        let repo = scratch.path.join("empty");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "--quiet"]);
        let list = locations(&repo).unwrap();
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert_eq!(base_branch(&repo, Some("main")).unwrap(), None);
        assert!(branches(&repo, None, &list).unwrap().is_empty());
    }
}
