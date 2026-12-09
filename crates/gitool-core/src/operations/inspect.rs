//! Reading what an operation depends on into a [`Snapshot`] (for stage, unstage and commit,
//! see `index`). Read-only: every git call here
//! goes through `git.rs` (`--no-optional-locks`, so `git status` refreshes no index), and the
//! merge prediction writes its objects into a throwaway object directory, never into the
//! repository's (so does the pull's, see `keep`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::index::{self, Payload};
use super::keep;
use super::{
    BranchState, Context, FolderState, MergePrediction, MergeState, Operation, PreviewError,
    PushState, RemoteState, Snapshot, UpstreamState,
};
use crate::branch;
use crate::git::{self, GitError};
use crate::github::{self, PullRequest};
use crate::tools::ToolEnvironment;
use crate::worktree::{self, Location};

/// Reads everything `operation` depends on in `repository`.
///
/// # Errors
/// Fails when git cannot read the repository, or the branch does not exist.
pub fn inspect(
    context: &Context,
    repository: &Path,
    operation: &Operation,
    pull_requests: Option<&[PullRequest]>,
) -> Result<Snapshot, PreviewError> {
    inspect_with_payload(context, repository, operation, pull_requests)
        .map(|(snapshot, _)| snapshot)
}

/// [`inspect`], with what a run of a stage or unstage needs beyond the snapshot.
pub(super) fn inspect_with_payload(
    context: &Context,
    repository: &Path,
    operation: &Operation,
    pull_requests: Option<&[PullRequest]>,
) -> Result<(Snapshot, Payload), PreviewError> {
    let reader = Reader {
        environment: context.environment(),
        repository,
    };
    let locations = worktree::parse_worktree_list(&reader.output(&[
        "worktree",
        "list",
        "--porcelain",
        "-z",
    ])?)?;
    let main = locations
        .first()
        .ok_or_else(|| GitError::Unparsed("git listed no worktrees".into()))?;
    let mut snapshot = Snapshot::empty(main.path.clone());
    if matches!(
        operation,
        Operation::Stage { .. } | Operation::Unstage { .. } | Operation::Commit { .. }
    ) {
        let payload = index::inspect(context, repository, operation, &mut snapshot)?;
        return Ok((snapshot, payload));
    }
    let config = reader.config()?;
    snapshot.remotes = reader.remotes(&config)?;
    let Some(name) = operation.branch() else {
        return Ok((snapshot, Payload::default()));
    };
    let name = checked_branch_name(name)?;
    let mut wanted = vec![name.to_owned()];
    if matches!(
        operation,
        Operation::Merge { .. } | Operation::OpenPullRequest { .. }
    ) {
        snapshot.base = branch::base_branch(repository, main.branch.as_deref())?;
        if let Some(base) = &snapshot.base
            && base.branch_name != name
        {
            wanted.push(base.branch_name.clone());
        }
    }
    let mut records = reader.branches(&wanted)?;
    let record = records
        .remove(name)
        .ok_or_else(|| PreviewError::Invalid(format!("there is no branch called {name}")))?;
    let branch = reader.branch_state(record, &locations)?;

    match operation {
        Operation::Pull { .. } => {
            snapshot.fast_forward = keep::fast_forward_state(reader.environment, &branch);
        }
        Operation::Fetch
        | Operation::Stage { .. }
        | Operation::Unstage { .. }
        | Operation::Commit { .. } => {}
        Operation::Push { .. } => {
            snapshot.push = Some(reader.push_state(&branch, &snapshot.remotes, &config)?);
        }
        Operation::Merge { .. } => {
            if let Some(base) = &snapshot.base {
                let receiving = match records.remove(&base.branch_name) {
                    Some(record) => Some(reader.branch_state(record, &locations)?),
                    // The branch is itself the base's local copy: nothing to merge into but itself.
                    None if base.branch_name == name => Some(branch.clone()),
                    None => None,
                };
                if let Some(receiving) = &receiving {
                    snapshot.merge = Some(reader.merge_state(&branch, receiving)?);
                }
                snapshot.receiving = receiving;
            }
        }
        Operation::OpenPullRequest { .. } => {
            let push = reader.push_state(&branch, &snapshot.remotes, &config)?;
            snapshot.open_pull_request = pull_requests.and_then(|list| {
                let head = push.remote_ref.strip_prefix("refs/heads/")?;
                github::open_pull_request_for(list, head).cloned()
            });
            snapshot.push = Some(push);
        }
    }
    snapshot.branch = Some(branch);
    Ok((snapshot, Payload::default()))
}

/// Refuses a branch name git could read as an option or that no branch can have.
fn checked_branch_name(name: &str) -> Result<&str, PreviewError> {
    let bad = name.is_empty()
        || name.starts_with('-')
        || name.chars().any(|c| c.is_whitespace() || c.is_control())
        || name.contains("..");
    if bad {
        return Err(PreviewError::Invalid(format!(
            "{name:?} is not a branch name gitool will pass to git"
        )));
    }
    Ok(name)
}

/// A branch as `for-each-ref` lists it, before anything else is read about it.
struct BranchRecord {
    name: String,
    tip: String,
    subject: String,
    /// `%(upstream)`: the tracking ref, empty without an upstream.
    tracking_ref: String,
    upstream_short: String,
    upstream_remote: String,
    merge_ref: String,
}

/// The repository's configuration as `git config --get-regexp` prints it, keys as git
/// normalises them (section and variable lower case, the subsection as written).
type Config = Vec<(String, String)>;

fn config_value<'a>(config: &'a Config, key: &str) -> Option<&'a str> {
    config
        .iter()
        .rev()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
}

struct Reader<'a> {
    environment: Option<&'a ToolEnvironment>,
    repository: &'a Path,
}

impl Reader<'_> {
    fn output(&self, args: &[&str]) -> Result<Vec<u8>, GitError> {
        git::output_in(self.environment, self.repository, args)
    }

    fn output_in(&self, folder: &Path, args: &[&str]) -> Result<Vec<u8>, GitError> {
        git::output_in(self.environment, folder, args)
    }

    fn text(&self, args: &[&str]) -> Result<String, GitError> {
        Ok(String::from_utf8_lossy(&self.output(args)?).into_owned())
    }

    /// Remote and branch configuration. `--get-regexp` exits 1 when nothing matches.
    fn config(&self) -> Result<Config, GitError> {
        let args = ["config", "-z", "--get-regexp", r"^(remote|branch)\."];
        let output = git::status_in(self.environment, self.repository, &args)?;
        match output.status.code() {
            Some(0) => {}
            Some(1) => return Ok(Vec::new()),
            _ => return Err(git::failed(&args, &output.status, &output.stderr)),
        }
        Ok(git::nul_fields(&output.stdout)
            .map(|entry| match entry.split_once('\n') {
                Some((key, value)) => (key.to_owned(), value.to_owned()),
                None => (entry, String::new()),
            })
            .collect())
    }

    /// The remotes with their URLs as git uses them (`insteadOf` applied).
    fn remotes(&self, config: &Config) -> Result<Vec<RemoteState>, GitError> {
        let text = self.text(&["remote", "-v"])?;
        let mut remotes: Vec<RemoteState> = Vec::new();
        for line in text.lines() {
            let Some((name, rest)) = line.split_once('\t') else {
                continue;
            };
            let (url, kind) = match rest.rsplit_once(' ') {
                Some((url, kind)) => (url.to_owned(), kind),
                None => (rest.to_owned(), ""),
            };
            let index = match remotes.iter().position(|remote| remote.name == name) {
                Some(index) => index,
                None => {
                    remotes.push(RemoteState {
                        name: name.to_owned(),
                        fetch_url: None,
                        push_url: None,
                        mirror: config_value(config, &format!("remote.{name}.mirror"))
                            .is_some_and(|value| matches!(value, "true" | "yes" | "on" | "1")),
                    });
                    remotes.len() - 1
                }
            };
            match kind {
                "(fetch)" => remotes[index].fetch_url = Some(url),
                "(push)" => remotes[index].push_url = Some(url),
                _ => {}
            }
        }
        remotes.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(remotes)
    }

    /// The local branches called `names`, by name; a name with no branch is left out.
    fn branches(&self, names: &[String]) -> Result<HashMap<String, BranchRecord>, GitError> {
        let format = "--format=%(refname)%00%(objectname)%00%(subject)%00%(upstream)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00";
        let patterns: Vec<String> = names
            .iter()
            .map(|name| format!("refs/heads/{name}"))
            .collect();
        let mut args = vec!["for-each-ref", format];
        args.extend(patterns.iter().map(String::as_str));
        let raw = self.output(&args)?;
        let fields: Vec<String> = raw
            .split(|byte| *byte == 0)
            .map(|field| String::from_utf8_lossy(field).into_owned())
            .collect();
        let mut found = HashMap::new();
        // Seven fields per branch; for-each-ref's newline starts the next record's first.
        for chunk in fields.as_chunks::<7>().0 {
            let reference = chunk[0].trim_start_matches('\n');
            // A pattern matches every ref under it too (`refs/heads/feat` matches
            // `refs/heads/feat/x`): only the exact names count.
            let Some(name) = reference.strip_prefix("refs/heads/") else {
                continue;
            };
            if !names.iter().any(|wanted| wanted == name) {
                continue;
            }
            found.insert(
                name.to_owned(),
                BranchRecord {
                    name: name.to_owned(),
                    tip: chunk[1].clone(),
                    subject: chunk[2].replace('\n', " "),
                    tracking_ref: chunk[3].clone(),
                    upstream_short: chunk[4].clone(),
                    upstream_remote: chunk[5].clone(),
                    merge_ref: chunk[6].clone(),
                },
            );
        }
        Ok(found)
    }

    /// The commit `reference` points at, if it exists.
    fn tip(&self, reference: &str) -> Result<Option<String>, GitError> {
        let raw = self.output(&[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00",
            reference,
        ])?;
        let fields: Vec<String> = git::nul_fields(&raw).collect();
        Ok(fields
            .as_chunks::<2>()
            .0
            .iter()
            .find(|pair| pair[0].trim_start_matches('\n') == reference)
            .map(|pair| pair[1].clone()))
    }

    /// Commits only on `left` and only on `right`.
    fn apart(&self, left: &str, right: &str) -> Result<(u32, u32), GitError> {
        let range = format!(
            "{}...{}",
            git::checked_revision(left)?,
            git::checked_revision(right)?
        );
        let text = self.text(&["rev-list", "--left-right", "--count", &range])?;
        let mut numbers = text.split_whitespace().map(str::parse::<u32>);
        match (numbers.next(), numbers.next()) {
            (Some(Ok(left)), Some(Ok(right))) => Ok((left, right)),
            _ => Err(GitError::Unparsed(format!("rev-list counts {text:?}"))),
        }
    }

    fn branch_state(
        &self,
        record: BranchRecord,
        locations: &[Location],
    ) -> Result<BranchState, GitError> {
        let upstream = if record.tracking_ref.is_empty() {
            None
        } else {
            let tip = self.tip(&record.tracking_ref)?;
            let (ahead, behind) = match &tip {
                Some(upstream_tip) => self.apart(&record.tip, upstream_tip)?,
                None => (0, 0),
            };
            Some(UpstreamState {
                name: record.upstream_short.clone(),
                remote: record.upstream_remote.clone(),
                merge_ref: record.merge_ref.clone(),
                tracking_ref: record.tracking_ref.clone(),
                tip,
                ahead,
                behind,
            })
        };
        let folder = match locations
            .iter()
            .find(|location| location.branch.as_deref() == Some(record.name.as_str()))
        {
            Some(location) => Some(self.folder_state(location)?),
            None => None,
        };
        Ok(BranchState {
            name: record.name,
            tip: record.tip,
            subject: record.subject,
            upstream,
            folder,
        })
    }

    fn folder_state(&self, location: &Location) -> Result<FolderState, GitError> {
        let path = PathBuf::from(&location.path);
        let present = location.prunable.is_none() && !location.bare && path.is_dir();
        let (in_progress, tracked_changes) = if present {
            (self.in_progress(&path)?, self.tracked_changes(&path)?)
        } else {
            (None, false)
        };
        Ok(FolderState {
            path: location.path.clone(),
            present,
            head: location.head.clone(),
            branch: location.branch.clone(),
            in_progress,
            tracked_changes,
        })
    }

    /// Which of git's multi-step commands is under way in the checkout at `folder`.
    fn in_progress(&self, folder: &Path) -> Result<Option<String>, GitError> {
        const MARKERS: &[(&str, &str)] = &[
            ("MERGE_HEAD", "a merge"),
            ("rebase-merge", "a rebase"),
            ("rebase-apply", "a rebase"),
            ("CHERRY_PICK_HEAD", "a cherry-pick"),
            ("REVERT_HEAD", "a revert"),
            ("BISECT_LOG", "a bisect"),
        ];
        let mut args = vec!["rev-parse", "--path-format=absolute"];
        for (marker, _) in MARKERS {
            args.push("--git-path");
            args.push(marker);
        }
        let raw = self.output_in(folder, &args)?;
        let text = String::from_utf8_lossy(&raw);
        Ok(text
            .lines()
            .zip(MARKERS)
            .find(|(path, _)| Path::new(path).exists())
            .map(|(_, (_, what))| (*what).to_owned()))
    }

    /// Whether the checkout at `folder` has staged or unstaged changes to tracked files.
    fn tracked_changes(&self, folder: &Path) -> Result<bool, GitError> {
        let raw = self.output_in(
            folder,
            &["status", "--porcelain=v2", "-z", "--untracked-files=no"],
        )?;
        Ok(git::nul_fields(&raw).any(|field| !field.starts_with('#')))
    }

    /// Where a push of `branch` goes: its upstream, or for a first push the branch's push
    /// remote, `remote.pushDefault`, `origin`, or the only remote, in that order.
    fn push_state(
        &self,
        branch: &BranchState,
        remotes: &[RemoteState],
        config: &Config,
    ) -> Result<PushState, GitError> {
        let own_ref = format!("refs/heads/{}", branch.name);
        let known = |name: &str| remotes.iter().find(|remote| remote.name == name);
        let mut state = PushState {
            remote: None,
            remote_ref: own_ref.clone(),
            set_upstream: false,
            remote_tip: None,
            unpushed: 0,
            remote_ahead: 0,
            replaces_upstream: None,
            problem: None,
        };
        // Pushed already: its upstream is its own name on a remote. Anything else (no
        // upstream, a local branch, or a branch of another name such as `origin/main`, which
        // is what `git switch -c feat origin/main` sets up) counts as not pushed yet.
        let pushed = branch.upstream.as_ref().filter(|upstream| {
            branch::follows_own_name(&branch.name, &upstream.remote, &upstream.merge_ref)
        });
        let chosen = if let Some(upstream) = pushed {
            state.remote_ref = upstream.merge_ref.clone();
            Some(upstream.remote.clone())
        } else {
            state.set_upstream = true;
            state.replaces_upstream = branch
                .upstream
                .as_ref()
                .map(|upstream| upstream.name.clone());
            let configured = config_value(config, &format!("branch.{}.pushremote", branch.name))
                .or_else(|| config_value(config, "remote.pushdefault"))
                .map(str::to_owned);
            match configured {
                Some(remote) => Some(remote),
                None if known("origin").is_some() => Some("origin".to_owned()),
                None if remotes.len() == 1 => Some(remotes[0].name.clone()),
                None if remotes.is_empty() => {
                    state.problem = Some("the repository has no remote to push to".to_owned());
                    None
                }
                None => {
                    state.problem = Some(format!(
                        "the repository has {} remotes and none is called origin; set remote.pushDefault to say which one to push to",
                        remotes.len()
                    ));
                    None
                }
            }
        };
        let Some(remote) = chosen else {
            return Ok(state);
        };
        match known(&remote) {
            None => {
                state.problem = Some(format!("there is no remote called {remote}"));
                return Ok(state);
            }
            Some(found) if found.mirror => {
                state.problem = Some(format!(
                    "{remote} is set up as a mirror (remote.{remote}.mirror), and a push there would replace every branch; gitool does not push to it"
                ));
                return Ok(state);
            }
            Some(_) => {}
        }
        state.remote_tip = match &branch.upstream {
            Some(upstream) if !state.set_upstream => upstream.tip.clone(),
            _ => {
                let short = state
                    .remote_ref
                    .strip_prefix("refs/heads/")
                    .unwrap_or(&state.remote_ref);
                self.tip(&format!("refs/remotes/{remote}/{short}"))?
            }
        };
        state.remote_ahead = match (&branch.upstream, &state.remote_tip) {
            (Some(upstream), _) if !state.set_upstream => upstream.behind,
            (_, Some(remote_tip)) => self.apart(&branch.tip, remote_tip)?.1,
            (_, None) => 0,
        };
        state.unpushed = match &branch.upstream {
            Some(upstream) if !state.set_upstream && upstream.tip.is_some() => upstream.ahead,
            _ => {
                let remotes_of = format!("--remotes={remote}");
                let text = self.text(&[
                    "rev-list",
                    "--count",
                    git::checked_revision(&branch.tip)?,
                    "--not",
                    &remotes_of,
                ])?;
                text.trim().parse().unwrap_or(0)
            }
        };
        state.remote = Some(remote);
        Ok(state)
    }

    /// How `branch` stands against `receiving` and what merging it would give.
    fn merge_state(
        &self,
        branch: &BranchState,
        receiving: &BranchState,
    ) -> Result<MergeState, GitError> {
        if branch.name == receiving.name {
            return Ok(MergeState {
                ahead: 0,
                behind: 0,
                prediction: MergePrediction::NotNeeded,
            });
        }
        let (behind, ahead) = self.apart(&receiving.tip, &branch.tip)?;
        let prediction = if ahead == 0 {
            MergePrediction::NotNeeded
        } else {
            self.predict(&receiving.tip, &branch.tip)?
        };
        Ok(MergeState {
            ahead,
            behind,
            prediction,
        })
    }

    /// `git merge-tree --write-tree`: the merge git would make, without touching any
    /// checkout, index or ref. It writes the merged trees as objects; they go into a
    /// throwaway object directory (the repository's own objects are read through it as an
    /// alternate), so nothing is left behind in the repository.
    fn predict(&self, ours: &str, theirs: &str) -> Result<MergePrediction, GitError> {
        let objects = self.text(&[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects",
        ])?;
        let objects = objects.trim();
        let scratch = match ScratchDir::new() {
            Ok(scratch) => scratch,
            Err(error) => {
                return Ok(MergePrediction::Unknown {
                    reason: format!("no temporary folder to work in: {error}"),
                });
            }
        };
        let args = [
            "merge-tree",
            "--write-tree",
            "-z",
            "--name-only",
            "--no-messages",
            git::checked_revision(ours)?,
            git::checked_revision(theirs)?,
        ];
        let output = git::command_in(self.environment, self.repository, git::Pathspecs::Literal)?
            .args(args)
            .env("GIT_OBJECT_DIRECTORY", &scratch.0)
            .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", objects)
            .output()
            .map_err(GitError::Spawn)?;
        drop(scratch);
        match output.status.code() {
            Some(0) => Ok(MergePrediction::Clean),
            Some(1) => {
                // The merged tree first, then one name per conflicted file.
                let mut files: Vec<String> = git::nul_fields(&output.stdout).skip(1).collect();
                files.dedup();
                Ok(MergePrediction::Conflicts { files })
            }
            _ => {
                let words = String::from_utf8_lossy(&output.stderr).trim().to_owned();
                let reason = if words.contains("--write-tree") || words.contains("usage:") {
                    "this git cannot predict a merge without touching the folder (git 2.38 or later can)".to_owned()
                } else {
                    format!("git merge-tree failed: {words}")
                };
                Ok(MergePrediction::Unknown { reason })
            }
        }
    }
}

/// A folder of its own under the system's temporary folder, deleted when dropped.
pub(super) struct ScratchDir(pub(super) PathBuf);

impl ScratchDir {
    pub(super) fn new() -> std::io::Result<Self> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos());
        let path = std::env::temp_dir().join(format!(
            "gitool-merge-tree-{}-{nanos}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
