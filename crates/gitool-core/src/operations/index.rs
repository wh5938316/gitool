//! Reading what a stage, unstage or commit depends on into a [`Snapshot`], read-only like
//! every preview: the checkout's state, each picked file and the index entry it would get (a
//! new version put together from some lines is named by a digest of its content: its git id
//! would mean writing it), and for a commit what is staged, as whom it would be committed and
//! which hooks would run.

use std::collections::HashMap;
use std::ffi::OsString;
use std::hash::{Hash, Hasher};
use std::path::Path;

use super::{
    CheckoutState, CommitState, Context, IndexAction, IndexChange, Operation, PreviewError,
    Snapshot, StagedFile,
};
use crate::diff::{ChangeStatus, UNCOMMITTED_PINNED};
use crate::git::{self, GitError};
use crate::staging::read::{self, Checkout, Located, Reader, os};
use crate::staging::{self, FilePick, Target};
use crate::tools::ToolEnvironment;

/// The most staged files a commit's snapshot lists one by one.
const MAX_LISTED: usize = 1000;
/// The most conflicted paths a checkout's snapshot names.
const MAX_CONFLICTS: usize = 20;
/// The hooks `git commit` runs, in the order it runs them.
pub(super) const COMMIT_HOOKS: [&str; 4] = [
    "pre-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
];

/// What a run needs beyond the snapshot, from the same read: each index change's path as
/// bytes and, for a new version, its content. Never shown, never handed to the page.
#[derive(Debug, Default)]
pub(super) struct Payload {
    pub paths: Vec<Vec<u8>>,
    pub blobs: Vec<Option<Vec<u8>>>,
}

/// Reads the checkout at `folder` for `operation` (stage, unstage or commit) into `snapshot`.
pub(super) fn inspect(
    context: &Context,
    folder: &Path,
    operation: &Operation,
    snapshot: &mut Snapshot,
) -> Result<Payload, PreviewError> {
    let environment = context.environment();
    let checkout = match read::checkout(environment, folder)? {
        Located::Checkout(checkout) => checkout,
        Located::NoWorkTree => {
            snapshot.checkout = Some(CheckoutState {
                folder: None,
                head: None,
                base: String::new(),
                branch: None,
                in_progress: None,
                conflicts: Vec::new(),
                conflict_count: 0,
            });
            return Ok(Payload::default());
        }
    };
    snapshot.checkout = Some(CheckoutState {
        folder: Some(checkout.root.display().to_string()),
        head: checkout.head.clone(),
        base: checkout.base.clone(),
        branch: checkout.branch.clone(),
        in_progress: checkout.in_progress.clone(),
        conflicts: checkout
            .conflicts
            .iter()
            .take(MAX_CONFLICTS)
            .cloned()
            .collect(),
        conflict_count: u32::try_from(checkout.conflicts.len()).unwrap_or(u32::MAX),
    });
    match operation {
        Operation::Stage { files } => index_changes(environment, &checkout, files, true, snapshot),
        Operation::Unstage { files } => {
            index_changes(environment, &checkout, files, false, snapshot)
        }
        Operation::Commit { .. } => {
            snapshot.commit = Some(commit_state(environment, &checkout)?);
            Ok(Payload::default())
        }
        _ => Ok(Payload::default()),
    }
}

fn index_changes(
    environment: Option<&ToolEnvironment>,
    checkout: &Checkout,
    files: &[FilePick],
    stage: bool,
    snapshot: &mut Snapshot,
) -> Result<Payload, PreviewError> {
    let mut payload = Payload::default();
    if files.is_empty() {
        return Ok(payload);
    }
    let shown: Vec<&str> = files.iter().map(|file| file.path.as_str()).collect();
    let only = staging::restriction(&shown);
    let read = staging::read_paths(environment, checkout, only.as_deref())?;
    let reader = Reader {
        environment,
        root: &checkout.root,
    };
    // HEAD's version of every file whose lines are picked, in one read.
    let mut contents = read.contents;
    let wanted: Vec<String> = files
        .iter()
        .filter(|file| matches!(file.pick, staging::Pick::Lines { .. }))
        .filter_map(|file| staging::find_path(&read.states, &file.path))
        .filter_map(|state| state.head().map(|(_, oid)| oid))
        .filter(|oid| !contents.contains_key(oid))
        .collect();
    let ids: Vec<&str> = wanted.iter().map(String::as_str).collect();
    contents.extend(reader.blobs(&ids)?);
    let mut seen = std::collections::HashSet::new();
    for file in files {
        let mut change = IndexChange {
            path: file.path.clone(),
            fingerprint: String::new(),
            action: IndexAction::Nothing,
            summary: String::new(),
            problem: None,
        };
        let Some(state) = staging::find_path(&read.states, &file.path) else {
            change.summary = format!("{}: no change", file.path);
            change.problem = Some(format!(
                "{} has no uncommitted change now; read it again",
                file.path
            ));
            payload.paths.push(file.path.as_bytes().to_vec());
            payload.blobs.push(None);
            snapshot.index_changes.push(change);
            continue;
        };
        change.fingerprint = state.fingerprint();
        if !seen.insert(state.path.clone()) {
            change.problem = Some(format!("{} is asked for twice", file.path));
        }
        let resolved = staging::resolve(state, &contents, &file.pick, stage, |oid| {
            reader
                .blobs(&[oid])?
                .remove(oid)
                .ok_or_else(|| GitError::Unparsed(format!("the blob {oid} could not be read")))
        });
        let mut blob = None;
        match resolved {
            Err(problem) => {
                change.summary = format!("{}: cannot be done", file.path);
                change.problem = Some(problem);
            }
            Ok((target, summary)) => {
                change.summary = summary;
                change.action = match target {
                    Target::Unchanged => IndexAction::Nothing,
                    Target::FromFolder => IndexAction::FromFolder,
                    Target::Head(Some((mode, oid))) => IndexAction::Set { mode, blob: oid },
                    Target::Head(None) => IndexAction::Remove,
                    Target::Blob { mode, content } => {
                        let mut hasher = std::hash::DefaultHasher::new();
                        content.hash(&mut hasher);
                        blob = Some(content);
                        IndexAction::Write {
                            mode,
                            digest: format!("{:016x}", hasher.finish()),
                        }
                    }
                };
            }
        }
        payload.paths.push(state.path.clone());
        payload.blobs.push(blob);
        snapshot.index_changes.push(change);
    }
    Ok(payload)
}

/// `git diff --cached` against the checkout's base with renames found, for the commit's list:
/// the same pinned options as the uncommitted diff, but `--find-renames`.
fn renamed_args(base: &str, extra: &[&str]) -> Vec<OsString> {
    let mut args = os(&["diff", "--cached"]);
    args.extend(
        UNCOMMITTED_PINNED
            .iter()
            .filter(|arg| **arg != "--no-renames")
            .map(OsString::from),
    );
    args.push("--find-renames".into());
    args.extend(os(extra));
    args.push(base.into());
    args
}

fn commit_state(
    environment: Option<&ToolEnvironment>,
    checkout: &Checkout,
) -> Result<CommitState, GitError> {
    let reader = Reader {
        environment,
        root: &checkout.root,
    };
    let base = checkout.base.as_str();
    let root = checkout.root.as_path();
    let (staged, changed, numstat, statuses, author, committer, signing, hooks) =
        std::thread::scope(|scope| {
            let staged = scope.spawn(|| reader.staged(base, None));
            let changed = scope.spawn(|| reader.changed(base, None));
            let numstat =
                scope.spawn(|| reader.output(&renamed_args(base, &["--numstat", "-z"]), None));
            let statuses =
                scope.spawn(|| reader.output(&renamed_args(base, &["--name-status", "-z"]), None));
            let author = scope.spawn(|| identity(environment, root, "GIT_AUTHOR_IDENT"));
            let committer = scope.spawn(|| identity(environment, root, "GIT_COMMITTER_IDENT"));
            let signing = scope.spawn(|| signing(environment, root));
            let hooks = hooks(environment, root, &COMMIT_HOOKS);
            (
                staged.join().expect("no panic"),
                changed.join().expect("no panic"),
                numstat.join().expect("no panic"),
                statuses.join().expect("no panic"),
                author.join().expect("no panic"),
                committer.join().expect("no panic"),
                signing.join().expect("no panic"),
                hooks,
            )
        });
    let staged = staged?;
    let shown: std::collections::HashSet<Vec<u8>> =
        changed?.into_iter().map(|entry| entry.path).collect();
    let mut hasher = std::hash::DefaultHasher::new();
    for entry in &staged {
        (
            &entry.path,
            &entry.new_mode,
            &entry.new_oid,
            entry.status as u8,
        )
            .hash(&mut hasher);
    }
    let counts = parse_numstat(&numstat?);
    let mut files = Vec::new();
    let (mut added, mut removed) = (0_u32, 0_u32);
    for (status, previous, path) in parse_name_status(&statuses?) {
        let (file_added, file_removed) = counts.get(&path).copied().unwrap_or((None, None));
        added = added.saturating_add(file_added.unwrap_or(0));
        removed = removed.saturating_add(file_removed.unwrap_or(0));
        let hidden = !shown.contains(&path)
            && previous
                .as_ref()
                .is_none_or(|previous| !shown.contains(previous));
        files.push(StagedFile {
            path: String::from_utf8_lossy(&path).into_owned(),
            previous_path: previous.map(|previous| String::from_utf8_lossy(&previous).into_owned()),
            status,
            added: file_added,
            removed: file_removed,
            hidden,
        });
    }
    let file_count = u32::try_from(files.len()).unwrap_or(u32::MAX);
    files.truncate(MAX_LISTED);
    let (author, identity_problem) = match author {
        Ok(author) => (Some(author), None),
        Err(problem) => (None, Some(problem)),
    };
    let committer = committer.ok();
    Ok(CommitState {
        files,
        file_count,
        added,
        removed,
        index_key: format!("{:016x}", hasher.finish()),
        author,
        committer,
        identity_problem,
        signing,
        hooks,
    })
}

/// `git var <variable>` without its date: the name and address git would record, or what it
/// says when it has none.
fn identity(
    environment: Option<&ToolEnvironment>,
    root: &Path,
    variable: &str,
) -> Result<String, String> {
    let output =
        git::status_in(environment, root, &["var", variable]).map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    // `Name <address> 1700000000 +0000`: the date is not part of who.
    Ok(match text.rfind('>') {
        Some(end) => text[..=end].to_owned(),
        None => text,
    })
}

/// How a commit would be signed, when `commit.gpgSign` says it is.
fn signing(environment: Option<&ToolEnvironment>, root: &Path) -> Option<String> {
    let value = |key: &str, kind: Option<&str>| -> Option<String> {
        let mut args = vec!["config"];
        args.extend(kind);
        args.extend(["--get", key]);
        let output = git::status_in(environment, root, &args).ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    };
    (value("commit.gpgsign", Some("--type=bool")).as_deref() == Some("true"))
        .then(|| value("gpg.format", None).unwrap_or_else(|| "openpgp".to_owned()))
}

/// The hooks git would run in the checkout at `root` for `events` (`COMMIT_HOOKS` for a
/// commit): `git hook list` (hooks set in the configuration too) where git has it, otherwise
/// the executable files in the hooks folder (`core.hooksPath` heeded, a linked worktree's
/// shared with the main checkout).
pub(super) fn hooks(
    environment: Option<&ToolEnvironment>,
    root: &Path,
    events: &[&str],
) -> Vec<String> {
    let mut found = Vec::new();
    for &event in events {
        let listed = git::status_in(environment, root, &["hook", "list", "-z", event]);
        match listed {
            Ok(output) if output.status.success() => {
                for name in git::nul_fields(&output.stdout) {
                    if name.starts_with("hook from hookdir") || name == event {
                        found.push(event.to_owned());
                    } else {
                        found.push(format!("{event}: {name}"));
                    }
                }
            }
            // Exit 1: none for this event.
            Ok(output) if output.status.code() == Some(1) => {}
            // An older git without `git hook list`.
            _ => {
                let path = git::output_in(
                    environment,
                    root,
                    &[
                        "rev-parse",
                        "--path-format=absolute",
                        "--git-path",
                        &format!("hooks/{event}"),
                    ],
                )
                .ok()
                .map(|raw| String::from_utf8_lossy(&raw).trim().to_owned());
                let executable = path.is_some_and(|path| {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::metadata(path)
                        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
                });
                if executable {
                    found.push(event.to_owned());
                }
            }
        }
    }
    found
}

/// `git diff --numstat -z` with renames: per path, lines added and removed (`None` for a
/// binary file).
fn parse_numstat(raw: &[u8]) -> HashMap<Vec<u8>, (Option<u32>, Option<u32>)> {
    let mut counts = HashMap::new();
    let mut fields = raw.split(|byte| *byte == 0);
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        let mut parts = field.splitn(3, |byte| *byte == b'\t');
        let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let number = |text: &[u8]| String::from_utf8_lossy(text).parse::<u32>().ok();
        // A rename: the path field is empty, the old and new paths follow.
        let path = if path.is_empty() {
            let _old = fields.next();
            fields.next().unwrap_or_default().to_vec()
        } else {
            path.to_vec()
        };
        counts.insert(path, (number(added), number(removed)));
    }
    counts
}

/// `git diff --name-status -z` with renames: status, where a rename came from, path.
fn parse_name_status(raw: &[u8]) -> Vec<(ChangeStatus, Option<Vec<u8>>, Vec<u8>)> {
    let mut entries = Vec::new();
    let mut fields = raw
        .split(|byte| *byte == 0)
        .filter(|field| !field.is_empty());
    while let Some(letter) = fields.next() {
        let status = ChangeStatus::from_letter(letter[0]);
        let first = fields.next().unwrap_or_default().to_vec();
        if status.has_previous_path() {
            let second = fields.next().unwrap_or_default().to_vec();
            entries.push((status, Some(first), second));
        } else {
            entries.push((status, None, first));
        }
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numstat_and_name_status_with_renames() {
        let numstat = b"3\t1\ta.txt\0-\t-\tpic.png\0\x30\t0\t\0old name\0new name\0";
        let counts = parse_numstat(numstat);
        assert_eq!(counts[&b"a.txt".to_vec()], (Some(3), Some(1)));
        assert_eq!(counts[&b"pic.png".to_vec()], (None, None));
        assert_eq!(counts[&b"new name".to_vec()], (Some(0), Some(0)));
        let statuses = parse_name_status(b"M\0a.txt\0R100\0old name\0new name\0D\0gone\0");
        assert_eq!(statuses.len(), 3);
        assert_eq!(statuses[1].0, ChangeStatus::Renamed);
        assert_eq!(statuses[1].1.as_deref(), Some(&b"old name"[..]));
        assert_eq!(statuses[2], (ChangeStatus::Deleted, None, b"gone".to_vec()));
    }
}
