//! The operations against synthetic repositories in the temporary folder: remotes are local
//! bare repositories, gh is a fake script that records how it was called. Nothing here can
//! reach the network or a real repository (see `guard`, on in every test).

use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::*;
use crate::github::{PullRequestState, RefreshReason};
use crate::testing::{Scratch, commit_all, git, path_text, scratch, write};
use crate::tools::{ManualPaths, PathSource, ShellEnvironment};

// ---------------------------------------------------------------------------------------
// Fixtures

/// `origin.git`, a bare repository with `main` (two files); `app`, a clone of it with
/// origin/HEAD recorded; `other`, another clone, standing for a teammate.
struct Sample {
    scratch: Scratch,
    origin: PathBuf,
    app: PathBuf,
    other: PathBuf,
}

fn identity(repo: &Path) {
    git(repo, &["config", "user.name", "test"]);
    git(repo, &["config", "user.email", "test@example.invalid"]);
}

fn clone(from: &Path, to: &Path) {
    git(
        to.parent().unwrap(),
        &["clone", "--quiet", &path_text(from), &path_text(to)],
    );
    identity(to);
}

fn sample() -> Sample {
    let scratch = scratch();
    let origin = scratch.path.join("origin.git");
    git(
        &scratch.path,
        &["init", "--quiet", "--bare", &path_text(&origin)],
    );
    let seed = scratch.path.join("seed");
    std::fs::create_dir_all(&seed).unwrap();
    git(&seed, &["init", "--quiet"]);
    identity(&seed);
    write(&seed, "a.txt", "one\ntwo\nthree\n");
    write(&seed, "b.txt", "bee\n");
    commit_all(&seed, "first");
    git(&seed, &["remote", "add", "origin", &path_text(&origin)]);
    git(&seed, &["push", "--quiet", "origin", "main"]);
    let app = scratch.path.join("app");
    let other = scratch.path.join("other");
    clone(&origin, &app);
    clone(&origin, &other);
    Sample {
        scratch,
        origin,
        app,
        other,
    }
}

fn context() -> Context {
    Context {
        environment: None,
        gh: None,
        limits: Limits {
            network: Duration::from_secs(60),
            local: Duration::from_secs(60),
        },
    }
}

fn tip(repo: &Path, reference: &str) -> String {
    git(repo, &["rev-parse", reference]).trim().to_owned()
}

fn has_ref(repo: &Path, reference: &str) -> bool {
    std::process::Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .arg("-C")
        .arg(repo)
        .args(["rev-parse", "--verify", "--quiet", reference])
        .output()
        .unwrap()
        .status
        .success()
}

fn commit_file(repo: &Path, path: &str, contents: &str, message: &str) {
    write(repo, path, contents);
    commit_all(repo, message);
}

fn add_worktree(repo: &Path, path: &Path, branch: &str, start: &str) {
    git(
        repo,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            branch,
            &path_text(path),
            start,
        ],
    );
}

fn script(path: &Path, body: &str) -> PathBuf {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.to_path_buf()
}

fn pull(branch: &str) -> Operation {
    Operation::Pull {
        branch: branch.into(),
    }
}

fn push(branch: &str) -> Operation {
    Operation::Push {
        branch: branch.into(),
    }
}

fn merge(branch: &str) -> Operation {
    Operation::Merge {
        branch: branch.into(),
    }
}

fn displays(preview: &Preview) -> Vec<&str> {
    preview
        .steps
        .iter()
        .map(|step| step.display.as_str())
        .collect()
}

/// A run with the snapshot the preview took, collecting its events.
fn run_with(
    context: &Context,
    repo: &Path,
    preview: &Preview,
    pulls: Option<&[PullRequest]>,
    cancel: &Cancel,
) -> (RunResult, Vec<RunEvent>) {
    let mut events = Vec::new();
    let result = run(
        context,
        repo,
        &preview.operation,
        &preview.expected,
        pulls,
        cancel,
        &mut |event| events.push(event),
    );
    (result, events)
}

/// Previews `operation`, insists it is available, and runs it.
fn preview_and_run(repo: &Path, operation: &Operation) -> (Preview, RunResult, Vec<RunEvent>) {
    let context = context();
    let preview = preview(&context, repo, operation, None).unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    let (result, events) = run_with(&context, repo, &preview, None, &Cancel::new());
    (preview, result, events)
}

fn output_lines(events: &[RunEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            RunEvent::Output { line, .. } => Some(line.text.clone()),
            _ => None,
        })
        .collect()
}

/// Everything about a checkout that "left exactly as it was" covers: HEAD and the branch it
/// names, the index entry by entry, every file in the working tree (new ones included) with
/// its content, and which of git's in-progress markers exist.
#[derive(Debug, PartialEq, Eq)]
struct Picture {
    head: String,
    head_ref: String,
    index: String,
    files: BTreeMap<String, Vec<u8>>,
    markers: Vec<String>,
}

fn files_under(root: &Path, dir: &Path, into: &mut BTreeMap<String, Vec<u8>>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if path.file_name().is_some_and(|name| name == ".git") {
            continue;
        }
        if entry.file_type().unwrap().is_dir() {
            files_under(root, &path, into);
        } else {
            into.insert(
                path.strip_prefix(root).unwrap().display().to_string(),
                std::fs::read(&path).unwrap(),
            );
        }
    }
}

fn picture(folder: &Path) -> Picture {
    let mut files = BTreeMap::new();
    files_under(folder, folder, &mut files);
    let git_dir = PathBuf::from(git(folder, &["rev-parse", "--absolute-git-dir"]).trim());
    let markers = [
        "MERGE_HEAD",
        "MERGE_MSG",
        "MERGE_MODE",
        "AUTO_MERGE",
        "CHERRY_PICK_HEAD",
        "rebase-merge",
        "rebase-apply",
        "index.lock",
    ]
    .iter()
    .filter(|marker| git_dir.join(marker).exists())
    .map(|marker| (*marker).to_owned())
    .collect();
    Picture {
        head: tip(folder, "HEAD"),
        head_ref: git(folder, &["symbolic-ref", "HEAD"]).trim().to_owned(),
        index: git(folder, &["ls-files", "--stage"]),
        files,
        markers,
    }
}

/// Every file under `dir` (the git directory included) with its size and modification time.
fn tree_state(dir: &Path) -> BTreeMap<PathBuf, (u64, std::time::SystemTime)> {
    fn walk(dir: &Path, into: &mut BTreeMap<PathBuf, (u64, std::time::SystemTime)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let metadata = entry.metadata().unwrap();
            if metadata.is_dir() {
                walk(&entry.path(), into);
            } else {
                into.insert(entry.path(), (metadata.len(), metadata.modified().unwrap()));
            }
        }
    }
    let mut state = BTreeMap::new();
    walk(dir, &mut state);
    state
}

// ---------------------------------------------------------------------------------------
// Fetch

#[test]
fn fetch_updates_every_remote_and_prunes_branches_but_never_tags() {
    let sample = sample();
    git(
        &sample.other,
        &["push", "--quiet", "origin", "main:refs/heads/doomed"],
    );
    git(&sample.app, &["fetch", "--quiet"]);
    assert!(has_ref(&sample.app, "refs/remotes/origin/doomed"));
    // Meanwhile: a new branch, a deleted one, and a local tag the remote never had, with
    // configuration that would prune tags and fetch submodules.
    commit_file(&sample.other, "c.txt", "see\n", "more");
    git(
        &sample.other,
        &[
            "push",
            "--quiet",
            "origin",
            "main:refs/heads/fresh",
            ":refs/heads/doomed",
        ],
    );
    git(&sample.app, &["tag", "mine"]);
    git(&sample.app, &["config", "fetch.pruneTags", "true"]);
    git(&sample.app, &["config", "fetch.prune", "false"]);
    git(&sample.app, &["config", "fetch.recurseSubmodules", "yes"]);

    let (preview, result, _) = preview_and_run(&sample.app, &Operation::Fetch);
    assert_eq!(
        displays(&preview),
        vec!["git fetch --all --prune --no-prune-tags --no-recurse-submodules --progress"]
    );
    assert!(preview.cancellable);
    assert_eq!(preview.steps[0].folder, path_text(&sample.app));
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        tip(&sample.app, "refs/remotes/origin/fresh"),
        tip(&sample.other, "main")
    );
    assert!(
        !has_ref(&sample.app, "refs/remotes/origin/doomed"),
        "pruned"
    );
    assert!(
        has_ref(&sample.app, "refs/tags/mine"),
        "tags are never pruned"
    );
}

#[test]
fn fetch_without_a_remote_is_unavailable() {
    let scratch = scratch();
    let repo = crate::testing::repo_with_commit(&scratch);
    let preview = preview(&context(), &repo, &Operation::Fetch, None).unwrap();
    assert_eq!(
        preview.blockers,
        vec!["the repository has no remote to fetch from"]
    );
    assert!(preview.steps.is_empty());
}

#[test]
fn network_transports_are_refused_before_connecting() {
    let sample = sample();
    for url in [
        "https://example.invalid/acme/tool.git",
        "ssh://git@example.invalid/acme/tool.git",
        "git@example.invalid:acme/tool.git",
        "git://example.invalid/acme/tool.git",
    ] {
        git(&sample.app, &["remote", "set-url", "origin", url]);
        let started = Instant::now();
        let (_, result, _) = preview_and_run(&sample.app, &Operation::Fetch);
        assert!(
            matches!(result.outcome, Outcome::Failed { .. }),
            "{url}: {result:?}"
        );
        assert!(
            result.details.contains("not allowed"),
            "{url}: git must refuse the transport itself: {}",
            result.details
        );
        assert!(started.elapsed() < Duration::from_secs(10));
    }
}

#[test]
fn a_network_step_can_be_cancelled_and_times_out() {
    let sample = sample();
    // The remote end of a fetch, made to hang: what a dead network looks like to git.
    let hang = script(
        &sample.scratch.path.join("bin/hanging-upload-pack"),
        "#!/bin/sh\nsleep 60\n",
    );
    git(
        &sample.app,
        &["config", "remote.origin.uploadpack", &path_text(&hang)],
    );
    let context = context();
    let preview = preview(&context, &sample.app, &Operation::Fetch, None).unwrap();

    let cancel = Cancel::new();
    let trigger = cancel.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        trigger.cancel();
    });
    let started = Instant::now();
    let (result, _) = run_with(&context, &sample.app, &preview, None, &cancel);
    assert_eq!(result.outcome, Outcome::Cancelled, "{result:?}");
    assert!(result.steps[0].cancelled);
    assert!(started.elapsed() < Duration::from_secs(10));

    let short = Context {
        limits: Limits {
            network: Duration::from_millis(800),
            local: Duration::from_secs(60),
        },
        ..context
    };
    let started = Instant::now();
    let (result, _) = run_with(&short, &sample.app, &preview, None, &Cancel::new());
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert!(result.steps[0].timed_out);
    assert!(
        result.message.contains("did not finish within"),
        "{}",
        result.message
    );
    assert!(started.elapsed() < Duration::from_secs(10));
}

// ---------------------------------------------------------------------------------------
// Pull

#[test]
fn pull_fast_forwards_a_branch_in_the_folder_where_it_is_checked_out() {
    let sample = sample();
    let work = sample.scratch.path.join("work");
    git(&sample.other, &["switch", "--quiet", "-c", "feat"]);
    git(&sample.other, &["push", "--quiet", "-u", "origin", "feat"]);
    git(&sample.app, &["fetch", "--quiet"]);
    git(
        &sample.app,
        &[
            "worktree",
            "add",
            "--quiet",
            "--track",
            "-b",
            "feat",
            &path_text(&work),
            "origin/feat",
        ],
    );
    commit_file(&sample.other, "feat.txt", "new\n", "feature");
    git(&sample.other, &["push", "--quiet"]);

    let (preview, result, _) = preview_and_run(&sample.app, &pull("feat"));
    assert_eq!(
        displays(&preview),
        vec![
            "git fetch --no-prune --no-prune-tags --no-recurse-submodules origin refs/heads/feat",
            "git -c branch.feat.mergeOptions= merge --ff-only --no-squash --no-autostash --no-overwrite-ignore refs/remotes/origin/feat",
        ]
    );
    assert_eq!(preview.steps[0].folder, path_text(&sample.app));
    assert_eq!(preview.steps[1].folder, path_text(&work));
    assert!(preview.steps[0].network && !preview.steps[1].network);
    assert_eq!(preview.title, "Pull feat, in work");
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(tip(&work, "HEAD"), tip(&sample.other, "feat"));
    assert_eq!(
        std::fs::read_to_string(work.join("feat.txt")).unwrap(),
        "new\n"
    );
}

#[test]
fn pull_moves_a_branch_checked_out_nowhere_on_its_ref_alone() {
    let sample = sample();
    git(
        &sample.app,
        &["branch", "--track", "main-copy", "origin/main"],
    );
    commit_file(&sample.other, "c.txt", "see\n", "more");
    git(&sample.other, &["push", "--quiet"]);
    // Configuration that would prune, tags included, on any fetch.
    git(&sample.app, &["tag", "mine"]);
    git(&sample.app, &["config", "fetch.prune", "true"]);
    git(&sample.app, &["config", "fetch.pruneTags", "true"]);
    let before = picture(&sample.app);

    let (preview, result, _) = preview_and_run(&sample.app, &pull("main-copy"));
    assert_eq!(
        displays(&preview)[1],
        "git fetch --no-prune --no-prune-tags --no-write-fetch-head . refs/remotes/origin/main:refs/heads/main-copy"
    );
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(tip(&sample.app, "main-copy"), tip(&sample.other, "main"));
    assert_eq!(
        picture(&sample.app),
        before,
        "the main checkout is not touched"
    );
    assert!(has_ref(&sample.app, "refs/tags/mine"), "no tag was pruned");
}

#[test]
fn pull_never_rebases_or_merges_whatever_the_configuration_says() {
    let sample = sample();
    for (key, value) in [
        ("pull.rebase", "true"),
        ("branch.main.rebase", "true"),
        ("pull.ff", "false"),
        ("merge.ff", "false"),
        ("rebase.autoStash", "true"),
        ("merge.autoStash", "true"),
    ] {
        git(&sample.app, &["config", key, value]);
    }
    commit_file(&sample.other, "c.txt", "theirs\n", "theirs");
    git(&sample.other, &["push", "--quiet"]);
    commit_file(&sample.app, "d.txt", "ours\n", "ours");
    let before = picture(&sample.app);
    let reflog = git(&sample.app, &["reflog", "show", "main"]);

    // As last fetched, main is only ahead: the preview cannot know it has diverged.
    let (preview, result, _) = preview_and_run(&sample.app, &pull("main"));
    assert!(preview.available());
    let Outcome::Refused { reasons, changed } = &result.outcome else {
        panic!("{result:?}");
    };
    assert!(!changed);
    assert!(reasons[0].contains("diverged"), "{reasons:?}");
    assert!(result.steps[1].skipped, "no fast-forward step ran");
    assert_eq!(
        picture(&sample.app),
        before,
        "nothing rebased, merged or stashed"
    );
    assert_eq!(git(&sample.app, &["reflog", "show", "main"]), reflog);
    assert_eq!(
        tip(&sample.app, "refs/remotes/origin/main"),
        tip(&sample.other, "main"),
        "only the remote-tracking branch moved"
    );

    // Now that the fetch shows it, the preview says so and offers nothing.
    let again = super::preview(&context(), &sample.app, &pull("main"), None).unwrap();
    assert!(
        again.blockers[0].contains("diverged"),
        "{:?}",
        again.blockers
    );
}

#[test]
fn pull_with_nothing_new_or_ahead_changes_nothing() {
    let sample = sample();
    let (_, result, events) = preview_and_run(&sample.app, &pull("main"));
    assert_eq!(result.outcome, Outcome::Done);
    assert!(
        result.message.contains("already up to date"),
        "{}",
        result.message
    );
    assert!(
        events
            .iter()
            .any(|event| matches!(event, RunEvent::Skipped { index: 1, .. }))
    );
    commit_file(&sample.app, "d.txt", "ours\n", "ours");
    let (_, result, _) = preview_and_run(&sample.app, &pull("main"));
    assert_eq!(result.outcome, Outcome::Done);
    assert!(
        result.message.contains("Nothing to pull"),
        "{}",
        result.message
    );
}

#[test]
fn pull_is_unavailable_without_an_upstream_or_with_one_gone() {
    let sample = sample();
    git(&sample.app, &["branch", "lonely"]);
    let lonely = preview(&context(), &sample.app, &pull("lonely"), None).unwrap();
    assert!(
        lonely.blockers[0].contains("has no upstream"),
        "{:?}",
        lonely.blockers
    );
    assert!(lonely.steps.is_empty());

    git(&sample.app, &["push", "--quiet", "-u", "origin", "lonely"]);
    git(
        &sample.other,
        &["push", "--quiet", "origin", ":refs/heads/lonely"],
    );
    git(&sample.app, &["fetch", "--quiet", "--prune"]);
    let gone = preview(&context(), &sample.app, &pull("lonely"), None).unwrap();
    assert!(gone.blockers[0].contains("is gone"), "{:?}", gone.blockers);
    assert!(matches!(
        preview(&context(), &sample.app, &pull("nope"), None),
        Err(PreviewError::Invalid(_))
    ));
    assert!(matches!(
        preview(&context(), &sample.app, &pull("--upload-pack=x"), None),
        Err(PreviewError::Invalid(_))
    ));
}

#[test]
fn pull_that_would_overwrite_local_changes_fails_and_changes_nothing() {
    let sample = sample();
    commit_file(&sample.other, "a.txt", "theirs\n", "theirs");
    git(&sample.other, &["push", "--quiet"]);
    write(&sample.app, "a.txt", "mine, not committed\n");
    let preview = preview(&context(), &sample.app, &pull("main"), None).unwrap();
    assert!(preview.available());
    assert!(preview.warnings[0].contains("uncommitted changes"));
    let before = picture(&sample.app);
    let (result, _) = run_with(&context(), &sample.app, &preview, None, &Cancel::new());
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert!(
        result.details.contains("would be overwritten"),
        "{}",
        result.details
    );
    assert_eq!(picture(&sample.app), before);
}

#[test]
fn a_run_refuses_when_the_repository_changed_since_the_preview() {
    let sample = sample();
    let context = context();
    let preview = preview(&context, &sample.app, &pull("main"), None).unwrap();
    commit_file(&sample.app, "d.txt", "later\n", "later");
    let (result, events) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    let Outcome::Refused { reasons, changed } = &result.outcome else {
        panic!("{result:?}");
    };
    assert!(changed);
    assert_eq!(reasons, &vec!["main moved".to_owned()]);
    assert!(events.is_empty() && result.steps.is_empty(), "nothing ran");

    let preview = super::preview(&context, &sample.app, &pull("main"), None).unwrap();
    write(&sample.app, "a.txt", "edited\n");
    let (result, _) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    assert_eq!(
        result.outcome,
        Outcome::Refused {
            reasons: vec!["app now has uncommitted changes".into()],
            changed: true
        }
    );
}

#[test]
fn one_operation_runs_per_repository_at_a_time() {
    let sample = sample();
    let context = context();
    let preview = preview(&context, &sample.app, &Operation::Fetch, None).unwrap();
    let held = Running::claim(&sample.app).unwrap();
    assert!(is_running(&sample.app));
    let (result, _) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    let Outcome::Refused { reasons, .. } = &result.outcome else {
        panic!("{result:?}");
    };
    assert!(reasons[0].contains("another operation"), "{reasons:?}");
    // Another repository is not held up.
    let other = super::preview(&context, &sample.other, &Operation::Fetch, None).unwrap();
    assert_eq!(
        run_with(&context, &sample.other, &other, None, &Cancel::new())
            .0
            .outcome,
        Outcome::Done
    );
    // Named by one of its other checkouts, it is still the same repository.
    let work = sample.scratch.path.join("work");
    add_worktree(&sample.app, &work, "feat", "main");
    let (result, _) = run_with(&context, &work, &preview, None, &Cancel::new());
    assert!(
        matches!(&result.outcome, Outcome::Refused { reasons, .. } if reasons[0].contains("another operation")),
        "{result:?}"
    );
    drop(held);
    assert!(!is_running(&sample.app));
    assert_eq!(
        run_with(&context, &sample.app, &preview, None, &Cancel::new())
            .0
            .outcome,
        Outcome::Done
    );
}

// ---------------------------------------------------------------------------------------
// Push

#[test]
fn push_names_its_refspec_and_is_never_widened_narrowed_or_forced_by_configuration() {
    let sample = sample();
    git(&sample.app, &["switch", "--quiet", "-c", "feat"]);
    git(&sample.app, &["push", "--quiet", "-u", "origin", "feat"]);
    commit_file(&sample.app, "feat.txt", "one\n", "feature");
    git(&sample.app, &["tag", "-a", "-m", "tag", "v1"]);
    // Another branch with commits of its own, which "matching" or a forced mirror refspec
    // would push too.
    git(&sample.app, &["switch", "--quiet", "main"]);
    commit_file(&sample.app, "main.txt", "local only\n", "unpushed main");
    git(&sample.app, &["switch", "--quiet", "feat"]);
    for (key, value) in [
        ("push.default", "matching"),
        ("remote.origin.push", "+refs/heads/*:refs/heads/*"),
        ("push.followTags", "true"),
        ("push.recurseSubmodules", "on-demand"),
    ] {
        git(&sample.app, &["config", key, value]);
    }
    let origin_main = tip(&sample.origin, "main");

    let (preview, result, _) = preview_and_run(&sample.app, &push("feat"));
    assert_eq!(
        displays(&preview),
        vec![
            "git push --porcelain --progress --no-follow-tags --recurse-submodules=no origin refs/heads/feat:refs/heads/feat"
        ]
    );
    assert!(
        !preview.steps[0]
            .args
            .iter()
            .any(|arg| arg.starts_with('+') || arg.contains("force"))
    );
    assert_eq!(preview.title, "Push feat to origin/feat");
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(tip(&sample.origin, "feat"), tip(&sample.app, "feat"));
    assert_eq!(
        tip(&sample.origin, "main"),
        origin_main,
        "main was not pushed"
    );
    assert!(
        !has_ref(&sample.origin, "refs/tags/v1"),
        "no tag was pushed"
    );

    // "nothing" would refuse a plain `git push`; the named refspec still goes.
    git(&sample.app, &["config", "push.default", "nothing"]);
    commit_file(&sample.app, "feat.txt", "two\n", "feature 2");
    let (_, result, _) = preview_and_run(&sample.app, &push("feat"));
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(tip(&sample.origin, "feat"), tip(&sample.app, "feat"));
}

#[test]
fn a_first_push_sets_the_upstream_on_the_chosen_remote() {
    let sample = sample();
    git(&sample.app, &["switch", "--quiet", "-c", "feat/new"]);
    commit_file(&sample.app, "n.txt", "n\n", "new work");
    let (preview, result, _) = preview_and_run(&sample.app, &push("feat/new"));
    assert_eq!(
        displays(&preview),
        vec![
            "git push --porcelain --progress --no-follow-tags --recurse-submodules=no --set-upstream origin refs/heads/feat/new:refs/heads/feat/new"
        ]
    );
    assert!(
        preview.summary[0].contains("new branch feat/new (1 commit)"),
        "{:?}",
        preview.summary
    );
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        git(
            &sample.app,
            &["rev-parse", "--abbrev-ref", "feat/new@{upstream}"]
        )
        .trim(),
        "origin/feat/new"
    );

    // With several remotes and no origin, it asks for remote.pushDefault...
    git(&sample.app, &["remote", "rename", "origin", "first"]);
    git(
        &sample.app,
        &["remote", "add", "second", &path_text(&sample.origin)],
    );
    git(&sample.app, &["switch", "--quiet", "-c", "feat/two"]);
    let unsure = super::preview(&context(), &sample.app, &push("feat/two"), None).unwrap();
    assert!(
        unsure.blockers[0].contains("none is called origin"),
        "{:?}",
        unsure.blockers
    );
    // ...and follows it.
    git(&sample.app, &["config", "remote.pushDefault", "second"]);
    let chosen = super::preview(&context(), &sample.app, &push("feat/two"), None).unwrap();
    assert!(chosen.steps[0].args.contains(&"second".to_owned()));
}

#[test]
fn a_push_the_remote_refuses_says_why_and_changes_nothing() {
    let sample = sample();
    commit_file(&sample.other, "c.txt", "theirs\n", "theirs");
    git(&sample.other, &["push", "--quiet"]);
    commit_file(&sample.app, "d.txt", "ours\n", "ours");
    let remote_before = tip(&sample.origin, "main");
    // As last fetched, main is only ahead.
    let (preview, result, _) = preview_and_run(&sample.app, &push("main"));
    assert!(preview.available());
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert!(
        result.message.contains("has commits main does not have"),
        "{}",
        result.message
    );
    assert!(result.message.contains("never forces"));
    assert_eq!(tip(&sample.origin, "main"), remote_before);
}

#[test]
fn push_is_unavailable_when_it_could_not_or_need_not_go() {
    let sample = sample();
    let blockers = |branch: &str| {
        super::preview(&context(), &sample.app, &push(branch), None)
            .unwrap()
            .blockers
    };
    assert!(
        blockers("main")[0].contains("even with origin/main"),
        "{:?}",
        blockers("main")
    );

    commit_file(&sample.other, "c.txt", "theirs\n", "theirs");
    git(&sample.other, &["push", "--quiet"]);
    git(&sample.app, &["fetch", "--quiet"]);
    assert!(
        blockers("main")[0].contains("pull instead"),
        "{:?}",
        blockers("main")
    );
    commit_file(&sample.app, "d.txt", "ours\n", "ours");
    assert!(
        blockers("main")[0].contains("would refuse the push"),
        "{:?}",
        blockers("main")
    );

    git(&sample.app, &["config", "remote.origin.mirror", "true"]);
    git(&sample.app, &["branch", "fresh-one"]);
    assert!(
        blockers("fresh-one")[0].contains("mirror"),
        "{:?}",
        blockers("fresh-one")
    );
}

#[test]
fn a_task_made_from_origin_main_is_pushed_as_not_pushed_yet() {
    let sample = sample();
    // Made the usual ways: both follow origin/main, as git sets them up.
    let work = sample.scratch.path.join("work");
    git(
        &sample.app,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feat/x",
            &path_text(&work),
            "origin/main",
        ],
    );
    commit_file(&work, "x.txt", "x\n", "task x");
    git(
        &sample.app,
        &["switch", "--quiet", "-c", "feat/y", "origin/main"],
    );
    commit_file(&sample.app, "y.txt", "y\n", "task y");
    git(
        &sample.app,
        &["branch", "--track", "local-follower", "main"],
    );
    for name in ["feat/x", "feat/y"] {
        assert_eq!(
            git(
                &sample.app,
                &["rev-parse", "--abbrev-ref", &format!("{name}@{{upstream}}")]
            )
            .trim(),
            "origin/main"
        );
    }
    let origin_main = tip(&sample.origin, "main");

    let (preview, result, _) = preview_and_run(&sample.app, &push("feat/x"));
    assert_eq!(
        displays(&preview),
        vec![
            "git push --porcelain --progress --no-follow-tags --recurse-submodules=no --set-upstream origin refs/heads/feat/x:refs/heads/feat/x"
        ]
    );
    assert_eq!(preview.title, "Push feat/x to origin/feat/x");
    assert!(
        preview.summary.contains(
            &"feat/x follows origin/main now; after this push it follows origin/feat/x. Nothing is pushed to origin/main.".to_owned()
        ),
        "{:?}",
        preview.summary
    );
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        tip(&sample.origin, "main"),
        origin_main,
        "the remote's main is untouched"
    );
    assert_eq!(tip(&sample.origin, "feat/x"), tip(&sample.app, "feat/x"));
    assert_eq!(
        git(
            &sample.app,
            &["rev-parse", "--abbrev-ref", "feat/x@{upstream}"]
        )
        .trim(),
        "origin/feat/x"
    );
    // Now it is pushed: the next push is a plain one to its own name.
    commit_file(&work, "x2.txt", "x2\n", "task x again");
    let next = super::preview(&context(), &sample.app, &push("feat/x"), None).unwrap();
    assert!(!next.steps[0].args.contains(&"--set-upstream".to_owned()));

    // A branch following a local branch is not pushed yet either.
    let local = super::preview(&context(), &sample.app, &push("local-follower"), None).unwrap();
    assert!(local.steps[0].args.contains(&"--set-upstream".to_owned()));
    assert!(
        local.summary[1].starts_with("local-follower follows main now"),
        "{:?}",
        local.summary
    );

    // The first-push blocker still holds: the remote has a feat/y with commits of its own.
    git(&sample.other, &["switch", "--quiet", "-c", "feat/y"]);
    commit_file(
        &sample.other,
        "other-y.txt",
        "theirs\n",
        "someone else's feat/y",
    );
    git(&sample.other, &["push", "--quiet", "origin", "feat/y"]);
    git(&sample.app, &["fetch", "--quiet"]);
    let clash = super::preview(&context(), &sample.app, &push("feat/y"), None).unwrap();
    assert!(
        clash.blockers[0]
            .contains("origin already has a branch feat/y with 1 commit that feat/y does not have"),
        "{:?}",
        clash.blockers
    );
    assert_eq!(tip(&sample.origin, "main"), origin_main);
}

#[test]
fn last_fetched_follows_fetches_and_not_moves_inside_the_repository() {
    let sample = sample();
    assert_eq!(
        super::last_fetched(&context(), &sample.app),
        None,
        "a fresh clone"
    );
    let (_, result, _) = preview_and_run(&sample.app, &Operation::Fetch);
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    let fetched = super::last_fetched(&context(), &sample.app).expect("fetched");
    let now = i64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap();
    assert!((now - fetched).abs() < 60_000, "{now} {fetched}");

    // A linked worktree's fetch counts too.
    let work = sample.scratch.path.join("work");
    git(
        &sample.app,
        &["worktree", "add", "--quiet", "--detach", &path_text(&work)],
    );
    let head = sample.app.join(".git/FETCH_HEAD");
    let old = std::fs::File::options().write(true).open(&head).unwrap();
    old.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000))
        .unwrap();
    assert_eq!(
        super::last_fetched(&context(), &sample.app),
        Some(1_000_000_000)
    );
    git(&work, &["fetch", "--quiet"]);
    assert!(super::last_fetched(&context(), &sample.app).unwrap() > 1_000_000_000);
    assert_eq!(
        super::last_fetched(&context(), &work),
        super::last_fetched(&context(), &sample.app)
    );

    // Pulling a branch checked out nowhere moves it inside the repository after fetching
    // just its upstream: that fetch counts, the move does not rewrite FETCH_HEAD.
    git(&sample.app, &["branch", "--quiet", "side", "origin/main"]);
    commit_file(&sample.other, "n.txt", "n\n", "new on main");
    git(&sample.other, &["push", "--quiet"]);
    git(&sample.app, &["switch", "--quiet", "--detach"]);
    let (preview, result, _) = preview_and_run(&sample.app, &pull("side"));
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert!(
        displays(&preview)[1].contains("--no-write-fetch-head"),
        "{:?}",
        displays(&preview)
    );
    let contents = std::fs::read_to_string(&head).unwrap();
    assert!(contents.contains("branch 'main' of"), "{contents}");
}

#[test]
fn a_network_step_that_cannot_sign_in_says_to_run_it_once_in_a_terminal() {
    let sample = sample();
    // What git prints when it would have to ask for a user name: a pre-push hook says it,
    // since a real remote that asks is not to be had offline.
    script(
        &sample.app.join(".git/hooks/pre-push"),
        "#!/bin/sh\necho \"fatal: could not read Username for 'https://example.invalid': terminal prompts disabled\" >&2\nexit 128\n",
    );
    git(&sample.app, &["switch", "--quiet", "-c", "feat/creds"]);
    commit_file(&sample.app, "c.txt", "c\n", "c");
    let (preview, result, _) = preview_and_run(&sample.app, &push("feat/creds"));
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert!(
        result
            .message
            .contains("Run the command below once in a terminal, then try again"),
        "{}",
        result.message
    );
    assert!(result.details.contains("terminal prompts disabled"));
    let sign_in = result.sign_in.expect("what to run");
    assert_eq!(sign_in.display, displays(&preview)[0]);
    assert_eq!(sign_in.folder, path_text(&sample.app));
    assert_eq!(
        sign_in.command,
        format!("cd {} && {}", path_text(&sample.app), displays(&preview)[0])
    );

    // Any other failure says only that the command failed.
    script(
        &sample.app.join(".git/hooks/pre-push"),
        "#!/bin/sh\necho 'no pushing today' >&2\nexit 1\n",
    );
    let (_, other, _) = preview_and_run(&sample.app, &push("feat/creds"));
    assert!(matches!(other.outcome, Outcome::Failed { .. }), "{other:?}");
    assert_eq!(other.sign_in, None);
    assert_eq!(other.message, "git push failed.");
}

#[test]
fn hooks_run_in_the_same_environment_without_a_terminal_and_are_part_of_the_stream() {
    let sample = sample();
    let marker_dir = sample.scratch.path.join("marker-bin");
    std::fs::create_dir_all(&marker_dir).unwrap();
    // A credential prompt, as a hook or a helper would cause one: git must neither run the
    // configured askpass program nor wait at a terminal.
    let asked = sample.scratch.path.join("askpass-was-run");
    let askpass = script(
        &sample.scratch.path.join("bin/askpass"),
        &format!("#!/bin/sh\ntouch '{}'\necho secret\n", asked.display()),
    );
    git(
        &sample.app,
        &["config", "core.askPass", &path_text(&askpass)],
    );
    script(
        &sample.app.join(".git/hooks/pre-push"),
        "#!/bin/sh\necho \"hook-path=$PATH\"\n\
         if (exec 3</dev/tty) 2>/dev/null; then echo hook-has-tty; else echo hook-no-tty; fi\n\
         echo \"hook-editor=$GIT_EDITOR askpass=[$GIT_ASKPASS]\" >&2\n\
         echo \"hook-literal=[$GIT_LITERAL_PATHSPECS] hook-config=[$GIT_CONFIG_PARAMETERS]\"\n\
         printf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill 2>&1 | sed 's/^/hook-credential: /'\n",
    );
    commit_file(&sample.app, "d.txt", "ours\n", "ours");
    // The environment every git call gets: PATH as the login shell gave it.
    let path = format!(
        "{}:{}",
        marker_dir.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let environment = crate::tools::ToolEnvironment::build(
        ShellEnvironment {
            source: PathSource::LoginShell {
                shell: "/bin/test-shell".into(),
            },
            variables: vec![("PATH".into(), path.clone())],
        },
        ManualPaths::default(),
    );
    let context = Context {
        environment: Some(std::sync::Arc::new(environment)),
        ..context()
    };
    let preview = super::preview(&context, &sample.app, &push("main"), None).unwrap();
    let (result, events) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    let lines = output_lines(&events);
    // git puts its own exec path first for hooks; the rest is the environment's PATH.
    let hook_path = lines
        .iter()
        .find_map(|line| line.strip_prefix("hook-path="))
        .unwrap_or_else(|| panic!("{lines:?}"));
    let (exec_path, rest) = hook_path.split_once(':').unwrap();
    assert!(exec_path.ends_with("git-core"), "{hook_path}");
    assert_eq!(rest, path);
    assert!(lines.contains(&"hook-no-tty".to_owned()), "{lines:?}");
    assert!(
        lines.contains(&"hook-editor=false askpass=[]".to_owned()),
        "{lines:?}"
    );
    // gitool's own read options do not reach the hook's git.
    assert!(
        lines.contains(&"hook-literal=[] hook-config=[]".to_owned()),
        "{lines:?}"
    );
    assert!(
        lines
            .iter()
            .any(|line| line.starts_with("hook-credential: ")
                && line.contains("terminal prompts disabled")),
        "{lines:?}"
    );
    assert!(!asked.exists(), "the askpass program was not run");
}

// ---------------------------------------------------------------------------------------
// Merge

/// What the merge of `branch` would go into, in `repo`.
fn receiving_of(repo: &Path, branch: &str) -> Option<String> {
    let preview = preview(&context(), repo, &merge(branch), None).unwrap();
    preview.expected.receiving.map(|receiving| receiving.name)
}

#[test]
fn a_merge_goes_into_the_local_branch_the_base_stands_for() {
    // origin/HEAD -> origin/main: local main.
    let sample = sample();
    git(&sample.app, &["branch", "feat"]);
    assert_eq!(receiving_of(&sample.app, "feat").as_deref(), Some("main"));

    // origin/HEAD -> origin/release/2.0: the local branch of that name, slashes and all.
    git(
        &sample.other,
        &["push", "--quiet", "origin", "main:refs/heads/release/2.0"],
    );
    git(&sample.app, &["fetch", "--quiet"]);
    git(
        &sample.app,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/release/2.0",
        ],
    );
    assert_eq!(
        receiving_of(&sample.app, "feat"),
        None,
        "no local release/2.0 yet"
    );
    git(
        &sample.app,
        &["branch", "--track", "release/2.0", "origin/release/2.0"],
    );
    assert_eq!(
        receiving_of(&sample.app, "feat").as_deref(),
        Some("release/2.0")
    );

    // No origin/HEAD, a remote called upstream with master: local master.
    let scratch = scratch();
    let repo = crate::testing::repo_with_commit(&scratch);
    git(&repo, &["branch", "-m", "main", "master"]);
    let bare = scratch.path.join("up.git");
    git(
        &scratch.path,
        &["init", "--quiet", "--bare", &path_text(&bare)],
    );
    git(&repo, &["remote", "add", "upstream", &path_text(&bare)]);
    git(&repo, &["push", "--quiet", "upstream", "master"]);
    git(&repo, &["branch", "task"]);
    assert_eq!(receiving_of(&repo, "task").as_deref(), Some("master"));

    // No remote: local main; else the main checkout's branch.
    let local = crate::testing::scratch();
    let repo = crate::testing::repo_with_commit(&local);
    git(&repo, &["branch", "task"]);
    assert_eq!(receiving_of(&repo, "task").as_deref(), Some("main"));
    git(&repo, &["branch", "-m", "main", "trunk"]);
    assert_eq!(receiving_of(&repo, "task").as_deref(), Some("trunk"));
}

/// `app` with `main` checked out in its main checkout and `feat` (one commit adding
/// `feat.txt`) in the linked worktree `work`.
fn merge_sample() -> (Sample, PathBuf) {
    let sample = sample();
    let work = sample.scratch.path.join("work");
    add_worktree(&sample.app, &work, "feat", "main");
    commit_file(&work, "feat.txt", "feature\n", "feature");
    commit_file(&sample.app, "main.txt", "main moved on\n", "main moved on");
    (sample, work)
}

#[test]
fn a_merge_makes_a_merge_commit_in_the_receiving_folder_whatever_the_configuration_says() {
    let (sample, work) = merge_sample();
    let editor_called = sample.scratch.path.join("editor-called");
    let editor = script(
        &sample.scratch.path.join("bin/editor"),
        &format!("#!/bin/sh\ntouch '{}'\nsleep 30\n", editor_called.display()),
    );
    for (key, value) in [
        ("core.editor", path_text(&editor)),
        ("merge.ff", "only".into()),
        (
            "branch.main.mergeOptions",
            "--squash --ff-only --edit -s ours -Xours".into(),
        ),
        ("merge.autoStash", "true".into()),
    ] {
        git(&sample.app, &["config", key, &value]);
    }
    let before_main = tip(&sample.app, "main");
    let feat = tip(&sample.app, "feat");
    let work_before = picture(&work);

    let (preview, result, _) = preview_and_run(&sample.app, &merge("feat"));
    assert_eq!(preview.title, "Merge feat into main, in app");
    assert_eq!(
        displays(&preview),
        vec![
            "git -c branch.main.mergeOptions= merge --no-ff --commit --no-squash --no-edit --no-autostash --no-overwrite-ignore --strategy=ort --no-strategy-option -m 'Merge branch '\\''feat'\\'' into main' refs/heads/feat"
        ]
    );
    assert_eq!(preview.steps[0].folder, path_text(&sample.app));
    assert!(!preview.cancellable, "a merge is local: no cancel");
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    let parents = git(&sample.app, &["rev-list", "--parents", "-n", "1", "main"]);
    assert_eq!(
        parents.split_whitespace().skip(1).collect::<Vec<_>>(),
        vec![before_main.as_str(), feat.as_str()],
        "a real merge commit, not a squash, a fast-forward or 'ours'"
    );
    assert_eq!(
        git(&sample.app, &["log", "-1", "--format=%s", "main"]).trim(),
        "Merge branch 'feat' into main"
    );
    assert_eq!(
        std::fs::read_to_string(sample.app.join("feat.txt")).unwrap(),
        "feature\n"
    );
    assert!(!editor_called.exists(), "no editor was started");
    assert_eq!(
        picture(&work),
        work_before,
        "the task's own folder is not touched"
    );
}

#[test]
fn a_merge_warns_when_the_receiving_branch_is_behind_its_upstream() {
    let (sample, _work) = merge_sample();
    let quiet = preview(&context(), &sample.app, &merge("feat"), None).unwrap();
    assert!(quiet.warnings.is_empty(), "{:?}", quiet.warnings);
    commit_file(&sample.other, "c.txt", "theirs\n", "theirs");
    git(&sample.other, &["push", "--quiet"]);
    git(&sample.app, &["fetch", "--quiet"]);
    let preview = preview(&context(), &sample.app, &merge("feat"), None).unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    assert!(
        preview.warnings.contains(
            &"main is 1 commit behind origin/main as last fetched; pull main first to merge into the latest".to_owned()
        ),
        "{:?}",
        preview.warnings
    );
}

#[test]
fn a_merge_warns_of_unpushed_commits_only_for_a_branch_that_was_pushed() {
    let (sample, _work) = merge_sample();
    // Made the usual way: it follows origin/main, which is no news about pushing.
    git(
        &sample.app,
        &["branch", "--quiet", "--track", "usual", "origin/main"],
    );
    git(&sample.app, &["branch", "--quiet", "-f", "usual", "feat"]);
    let usual = preview(&context(), &sample.app, &merge("usual"), None).unwrap();
    assert!(usual.warnings.is_empty(), "{:?}", usual.warnings);
    // Pushed, then committed to: the merge takes commits the remote has not seen.
    git(&sample.app, &["push", "--quiet", "-u", "origin", "usual"]);
    git(&sample.app, &["branch", "--quiet", "-f", "usual", "feat"]);
    let work = sample.scratch.path.join("usual");
    git(
        &sample.app,
        &["worktree", "add", "--quiet", &path_text(&work), "usual"],
    );
    commit_file(&work, "u.txt", "u\n", "one more");
    let pushed = preview(&context(), &sample.app, &merge("usual"), None).unwrap();
    assert_eq!(
        pushed.warnings,
        vec!["usual has 1 commit not pushed to origin/usual; the merge includes them".to_owned()]
    );
}

#[test]
fn a_merge_is_unavailable_when_it_has_nowhere_to_go_or_nothing_to_do() {
    let (sample, work) = merge_sample();
    let blockers = |branch: &str| {
        super::preview(&context(), &sample.app, &merge(branch), None)
            .unwrap()
            .blockers
    };
    assert_eq!(blockers("feat"), Vec::<String>::new());
    assert!(blockers("main")[0].contains("the branch tasks are merged into"));

    git(&sample.app, &["branch", "behind", "main~1"]);
    assert!(
        blockers("behind")[0].contains("already has every commit"),
        "{:?}",
        blockers("behind")
    );

    write(&sample.app, "a.txt", "uncommitted\n");
    assert!(
        blockers("feat")[0].contains("uncommitted changes"),
        "{:?}",
        blockers("feat")
    );
    git(&sample.app, &["checkout", "--quiet", "--", "a.txt"]);

    // Untracked files are no obstacle; git refuses by itself if one would be overwritten.
    write(&sample.app, "scratch.txt", "mine\n");
    assert_eq!(blockers("feat"), Vec::<String>::new());

    // main checked out nowhere: the main checkout is on another branch.
    git(&sample.app, &["switch", "--quiet", "--detach"]);
    assert!(
        blockers("feat")[0].contains("not checked out in any folder"),
        "{:?}",
        blockers("feat")
    );
    git(&sample.app, &["switch", "--quiet", "main"]);

    // A merge already under way there.
    git(&sample.app, &["branch", "clash", "main~1"]);
    git(&work, &["switch", "--quiet", "clash"]);
    commit_file(&work, "main.txt", "clashing\n", "clash");
    let output = std::process::Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .args(["-C", &path_text(&sample.app), "merge", "--no-edit", "clash"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(
        blockers("feat")
            .iter()
            .any(|b| b.contains("a merge is under way in app")),
        "{:?}",
        blockers("feat")
    );
    git(&sample.app, &["merge", "--abort"]);

    // No local branch for the base.
    git(&sample.app, &["switch", "--quiet", "--detach"]);
    git(&sample.app, &["branch", "-D", "main"]);
    assert!(
        blockers("feat")[0].contains("there is no local branch main"),
        "{:?}",
        blockers("feat")
    );
}

#[test]
fn conflicts_are_predicted_without_touching_any_folder_index_or_ref() {
    let (sample, work) = merge_sample();
    commit_file(&work, "main.txt", "the task's version\n", "clash");
    commit_file(&work, "b.txt", "task bee\n", "bee");
    commit_file(&sample.app, "b.txt", "main bee\n", "bee on main");
    let before_app = tree_state(&sample.app);
    let before_work = tree_state(&work);
    let before_origin = tree_state(&sample.origin);

    let preview = preview(&context(), &sample.app, &merge("feat"), None).unwrap();
    assert_eq!(preview.conflicts, vec!["b.txt", "main.txt"]);
    assert!(
        preview.blockers[0].contains("would conflict in 2 files"),
        "{:?}",
        preview.blockers
    );
    assert!(preview.steps.is_empty(), "no merge is offered");
    for operation in [
        Operation::Fetch,
        pull("main"),
        push("feat"),
        merge("feat"),
        Operation::OpenPullRequest {
            branch: "feat".into(),
            form: None,
        },
    ] {
        let _ = super::preview(&context(), &sample.app, &operation, None).unwrap();
    }
    assert_eq!(
        tree_state(&sample.app),
        before_app,
        "nothing under app (.git included) changed"
    );
    assert_eq!(tree_state(&work), before_work);
    assert_eq!(tree_state(&sample.origin), before_origin);
}

#[test]
fn a_preview_takes_no_lock_an_agent_could_trip_over() {
    let (sample, _work) = merge_sample();
    // An agent half way through `git commit` holds the index lock.
    let lock = sample.app.join(".git/index.lock");
    std::fs::write(&lock, "").unwrap();
    for operation in [Operation::Fetch, pull("main"), push("feat"), merge("feat")] {
        super::preview(&context(), &sample.app, &operation, None).unwrap();
    }
    assert!(lock.exists(), "the agent's lock is untouched");
    assert_eq!(std::fs::read(&lock).unwrap(), b"");
}

#[test]
fn previews_make_the_watcher_report_nothing() {
    use crate::watch::{WatchedRepository, Watcher};
    let (sample, _work) = merge_sample();
    let (sender, receiver) = std::sync::mpsc::channel();
    let watcher = Watcher::start(move |batch| {
        let _ = sender.send(batch);
    })
    .unwrap();
    watcher.set_repositories(vec![WatchedRepository {
        id: 1,
        path: path_text(&sample.app),
    }]);
    let quiet = |within: Duration| receiver.recv_timeout(within).is_err();
    // Whatever setting up caused, let it pass.
    let mut settled = false;
    for _ in 0..10 {
        if quiet(Duration::from_millis(1500)) {
            settled = true;
            break;
        }
    }
    assert!(settled, "batches kept coming before any preview");
    for _ in 0..3 {
        for operation in [Operation::Fetch, pull("main"), push("feat"), merge("feat")] {
            super::preview(&context(), &sample.app, &operation, None).unwrap();
        }
    }
    assert!(
        quiet(Duration::from_millis(2500)),
        "a preview made the watcher report a change"
    );
}

/// A merge that fails while it runs is aborted, and the folder is left exactly as it was:
/// HEAD, index, every file (an untracked one included), no merge under way.
fn assert_failed_merge_restores(configure: impl Fn(&Path), limits: Limits) {
    let (sample, _work) = merge_sample();
    write(&sample.app, "notes.txt", "untracked, mine\n");
    configure(&sample.app);
    let context = Context {
        limits,
        ..context()
    };
    let preview = preview(&context, &sample.app, &merge("feat"), None).unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    let before = picture(&sample.app);
    let started = Instant::now();
    let (result, _) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    assert_eq!(
        result.outcome,
        Outcome::Failed {
            restored: Some(true)
        },
        "{result:?}"
    );
    assert!(
        result.message.contains("put back exactly as it was"),
        "{}",
        result.message
    );
    assert_eq!(picture(&sample.app), before);
    assert!(
        started.elapsed() < Duration::from_secs(20),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn a_merge_rejected_by_a_hook_is_undone() {
    assert_failed_merge_restores(
        |repo| {
            script(
                &repo.join(".git/hooks/pre-merge-commit"),
                "#!/bin/sh\necho 'not today' >&2\nexit 1\n",
            );
        },
        context().limits,
    );
}

#[test]
fn a_signing_program_that_fails_leaves_the_folder_as_it_was() {
    assert_failed_merge_restores(
        |repo| {
            let signer = script(
                &repo.parent().unwrap().join("bin/failing-signer"),
                "#!/bin/sh\necho 'no key' >&2\nexit 1\n",
            );
            git(repo, &["config", "commit.gpgsign", "true"]);
            git(repo, &["config", "gpg.program", &path_text(&signer)]);
        },
        context().limits,
    );
}

#[test]
fn a_signing_program_that_hangs_times_out_and_the_folder_is_put_back() {
    assert_failed_merge_restores(
        |repo| {
            // Waits for a passphrase nobody will type.
            let signer = script(
                &repo.parent().unwrap().join("bin/hanging-signer"),
                "#!/bin/sh\nsleep 60\n",
            );
            git(repo, &["config", "commit.gpgsign", "true"]);
            git(repo, &["config", "gpg.program", &path_text(&signer)]);
        },
        Limits {
            network: Duration::from_secs(60),
            local: Duration::from_secs(2),
        },
    );
}

#[test]
fn a_merge_that_would_overwrite_an_untracked_file_is_refused_by_git_untouched() {
    let (sample, _work) = merge_sample();
    write(&sample.app, "feat.txt", "my own, untracked\n");
    let context = context();
    let preview = preview(&context, &sample.app, &merge("feat"), None).unwrap();
    let before = picture(&sample.app);
    let (result, _) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    assert_eq!(
        result.outcome,
        Outcome::Failed {
            restored: Some(true)
        },
        "{result:?}"
    );
    assert!(
        result
            .details
            .contains("untracked working tree files would be overwritten")
    );
    assert_eq!(picture(&sample.app), before);
}

// ---------------------------------------------------------------------------------------
// Pull requests

/// A fake gh in the temporary folder: records each call's arguments (NUL-separated, one
/// call per line), the variables that matter, whether it had a terminal, and its stdin;
/// answers `pr list` from `list.json` and `pr create` from `create.out` and `create.code`.
struct FakeGh {
    dir: PathBuf,
    program: PathBuf,
}

impl FakeGh {
    fn new(scratch: &Scratch) -> Self {
        let dir = scratch.path.join("fake-gh");
        let program = script(
            &dir.join("gh"),
            r#"#!/bin/sh
dir="$(dirname "$0")"
{ for a in "$@"; do printf '%s\0' "$a"; done; printf '\n'; } >> "$dir/calls"
env | grep -E '^(GH_|NO_COLOR|CLICOLOR|DO_NOT_TRACK|GIT_TERMINAL_PROMPT|GIT_ALLOW_PROTOCOL|GIT_CONFIG_GLOBAL|GIT_ASKPASS|GIT_EDITOR)' | sort > "$dir/env"
if [ -t 0 ]; then echo stdin-tty; else echo stdin-not-tty; fi >> "$dir/env"
if (exec 3</dev/tty) 2>/dev/null; then echo has-tty; else echo no-tty; fi >> "$dir/env"
case "$1 $2" in
  "pr create") cat > "$dir/stdin"; cat "$dir/create.out"; exit "$(cat "$dir/create.code" 2>/dev/null || echo 0)";;
  "pr list") cat "$dir/list.json";;
  *) echo "unexpected: $*" >&2; exit 1;;
esac
"#,
        );
        std::fs::write(
            dir.join("create.out"),
            "https://github.com/acme/tool/pull/42\n",
        )
        .unwrap();
        std::fs::write(dir.join("list.json"), "[]").unwrap();
        Self { dir, program }
    }

    fn calls(&self) -> Vec<Vec<String>> {
        std::fs::read_to_string(self.dir.join("calls"))
            .unwrap_or_default()
            .lines()
            .map(|line| {
                line.split('\0')
                    .filter(|arg| !arg.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .collect()
    }

    fn file(&self, name: &str) -> String {
        std::fs::read_to_string(self.dir.join(name)).unwrap_or_default()
    }

    fn context(&self) -> Context {
        Context {
            gh: Some(self.program.clone()),
            ..context()
        }
    }
}

/// `app` with origin named as acme/tool on github.com (pushes still go to the local bare
/// repository) and a branch `feat/login` with one commit, not pushed.
fn github_sample() -> (Sample, FakeGh) {
    let sample = sample();
    git(
        &sample.app,
        &[
            "remote",
            "set-url",
            "origin",
            "https://github.com/acme/tool.git",
        ],
    );
    git(
        &sample.app,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            &path_text(&sample.origin),
        ],
    );
    git(&sample.app, &["switch", "--quiet", "-c", "feat/login"]);
    commit_file(&sample.app, "login.txt", "login\n", "Add the login page");
    let gh = FakeGh::new(&sample.scratch);
    (sample, gh)
}

fn open_pull_request(form: Option<PullRequestForm>) -> Operation {
    Operation::OpenPullRequest {
        branch: "feat/login".into(),
        form,
    }
}

#[test]
fn opening_a_pull_request_pushes_first_then_gives_gh_the_form_safely() {
    let (sample, gh) = github_sample();
    let context = gh.context();
    let defaults = preview(&context, &sample.app, &open_pull_request(None), None).unwrap();
    assert_eq!(
        defaults.form,
        Some(PullRequestForm {
            base: "main".into(),
            title: "Add the login page".into(),
            body: String::new(),
            draft: false,
        })
    );
    // A title and body that would be options, or shell, anywhere else.
    let form = PullRequestForm {
        base: "main".into(),
        title: "--draft; $(touch /tmp/x) 'quoted'".into(),
        body: "--body-file=/etc/passwd\n$(rm -rf ~)\n`id`\n".into(),
        draft: true,
    };
    let preview = preview(
        &context,
        &sample.app,
        &open_pull_request(Some(form.clone())),
        None,
    )
    .unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    assert_eq!(
        displays(&preview),
        vec![
            "git push --porcelain --progress --no-follow-tags --recurse-submodules=no --set-upstream origin refs/heads/feat/login:refs/heads/feat/login",
            "gh pr create --repo=github.com/acme/tool --base=main --head=feat/login '--title=--draft; $(touch /tmp/x) '\\''quoted'\\''' --body-file=- --draft",
        ]
    );
    assert_eq!(
        preview.steps[1].input.as_deref(),
        Some("the description from the form")
    );

    let (result, _) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        result.pull_request,
        Some(CreatedPullRequest {
            number: 42,
            url: "https://github.com/acme/tool/pull/42".into()
        })
    );
    assert_eq!(
        tip(&sample.origin, "feat/login"),
        tip(&sample.app, "feat/login")
    );
    assert_eq!(
        gh.calls(),
        vec![vec![
            "pr".to_owned(),
            "create".into(),
            "--repo=github.com/acme/tool".into(),
            "--base=main".into(),
            "--head=feat/login".into(),
            "--title=--draft; $(touch /tmp/x) 'quoted'".into(),
            "--body-file=-".into(),
            "--draft".into(),
        ]]
    );
    assert_eq!(
        gh.file("stdin"),
        form.body,
        "the body came on stdin, as it is"
    );
    let env = gh.file("env");
    for line in [
        "GH_PROMPT_DISABLED=1",
        "GH_NO_UPDATE_NOTIFIER=1",
        "GH_NO_EXTENSION_UPDATE_NOTIFIER=1",
        "GH_SPINNER_DISABLED=1",
        "GH_TELEMETRY=false",
        "GH_PAGER=cat",
        "NO_COLOR=1",
        "GIT_TERMINAL_PROMPT=0",
        "GIT_ALLOW_PROTOCOL=file",
        "GIT_CONFIG_GLOBAL=/dev/null",
        "GIT_ASKPASS=",
        "stdin-not-tty",
        "no-tty",
    ] {
        assert!(env.lines().any(|seen| seen == line), "{line} in {env}");
    }
}

#[test]
fn a_pull_request_opens_from_a_task_made_from_origin_main() {
    let (sample, gh) = github_sample();
    git(
        &sample.app,
        &["switch", "--quiet", "-c", "feat/usual", "origin/main"],
    );
    commit_file(&sample.app, "usual.txt", "usual\n", "The usual task");
    let origin_main = tip(&sample.origin, "main");
    let context = gh.context();
    let operation = Operation::OpenPullRequest {
        branch: "feat/usual".into(),
        form: None,
    };
    let preview = preview(&context, &sample.app, &operation, None).unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    assert_eq!(
        displays(&preview),
        vec![
            "git push --porcelain --progress --no-follow-tags --recurse-submodules=no --set-upstream origin refs/heads/feat/usual:refs/heads/feat/usual",
            "gh pr create --repo=github.com/acme/tool --base=main --head=feat/usual '--title=The usual task' --body-file=-",
        ]
    );
    assert!(
        preview.summary[1].contains("follows origin/main now"),
        "{:?}",
        preview.summary
    );
    let (result, _) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        tip(&sample.origin, "main"),
        origin_main,
        "the remote's main is untouched"
    );
    assert_eq!(
        tip(&sample.origin, "feat/usual"),
        tip(&sample.app, "feat/usual")
    );
    assert_eq!(gh.calls()[0][4], "--head=feat/usual");
}

#[test]
fn an_already_pushed_branch_goes_straight_to_gh_and_an_open_one_is_not_opened_twice() {
    let (sample, gh) = github_sample();
    git(
        &sample.app,
        &["push", "--quiet", "-u", "origin", "feat/login"],
    );
    git(
        &sample.app,
        &["update-ref", "refs/remotes/origin/feat/login", "feat/login"],
    );
    let context = gh.context();
    let preview = preview(&context, &sample.app, &open_pull_request(None), None).unwrap();
    assert_eq!(preview.steps.len(), 1, "{:?}", displays(&preview));
    assert_eq!(preview.steps[0].program, Program::Gh);

    let open = PullRequest {
        number: 7,
        state: PullRequestState::Draft,
        title: "Login".into(),
        head: "feat/login".into(),
        head_commit: tip(&sample.app, "feat/login"),
        base: "main".into(),
        url: "https://github.com/acme/tool/pull/7".into(),
        cross_repository: false,
        updated_at: "2026-12-01T00:00:00Z".into(),
    };
    let blocked = super::preview(
        &context,
        &sample.app,
        &open_pull_request(None),
        Some(std::slice::from_ref(&open)),
    )
    .unwrap();
    assert!(
        blocked.blockers[0].contains("already has an open pull request, #7"),
        "{:?}",
        blocked.blockers
    );
    // A run with that knowledge refuses too, and gh is never called.
    let (result, _) = run_with(
        &context,
        &sample.app,
        &blocked,
        Some(&[open]),
        &Cancel::new(),
    );
    assert!(
        matches!(result.outcome, Outcome::Refused { changed: false, .. }),
        "{result:?}"
    );
    assert!(gh.calls().is_empty());
}

#[test]
fn a_pull_request_needs_a_github_remote_and_a_title() {
    let (sample, gh) = github_sample();
    let context = gh.context();
    let untitled = PullRequestForm {
        base: "main".into(),
        title: "  ".into(),
        body: String::new(),
        draft: false,
    };
    let preview = preview(
        &context,
        &sample.app,
        &open_pull_request(Some(untitled)),
        None,
    )
    .unwrap();
    assert!(
        preview
            .blockers
            .contains(&"the pull request needs a title".to_owned())
    );
    git(
        &sample.app,
        &[
            "remote",
            "set-url",
            "origin",
            "https://gitlab.example/acme/tool.git",
        ],
    );
    git(
        &sample.app,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "https://gitlab.example/acme/tool.git",
        ],
    );
    let preview = super::preview(&context, &sample.app, &open_pull_request(None), None).unwrap();
    assert!(
        preview.blockers[0].contains("not a repository on github.com"),
        "{:?}",
        preview.blockers
    );
}

#[test]
fn gh_failures_say_what_happened_and_what_was_done() {
    let (sample, gh) = github_sample();
    std::fs::write(gh.dir.join("create.out"), "").unwrap();
    std::fs::write(gh.dir.join("create.code"), "4").unwrap();
    let context = gh.context();
    let preview = preview(&context, &sample.app, &open_pull_request(None), None).unwrap();
    let (result, _) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert!(
        result.message.contains("not logged in"),
        "{}",
        result.message
    );
    // Not the gh command itself: pasted into a terminal it would wait for a description.
    assert_eq!(result.sign_in.as_ref().unwrap().display, "gh auth login");
    assert!(
        result.message.contains("The branch was pushed"),
        "{}",
        result.message
    );
}

#[test]
fn a_gh_outside_the_temporary_folder_never_runs() {
    let (sample, _gh) = github_sample();
    git(
        &sample.app,
        &["push", "--quiet", "-u", "origin", "feat/login"],
    );
    for program in ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/true"] {
        let context = Context {
            gh: Some(PathBuf::from(program)),
            ..context()
        };
        let preview = preview(&context, &sample.app, &open_pull_request(None), None).unwrap();
        let (result, events) = run_with(&context, &sample.app, &preview, None, &Cancel::new());
        assert!(
            matches!(result.outcome, Outcome::Failed { .. }),
            "{result:?}"
        );
        assert!(
            result.details.contains("offline mode"),
            "{}",
            result.details
        );
        assert!(output_lines(&events).is_empty());
        let read = crate::github::read_pull_requests(&context, &sample.app);
        assert!(read.problem.unwrap().contains("offline mode"));
    }
    // Neither is a gh found on PATH (the real one, on a developer's machine).
    let read = crate::github::read_pull_requests(&context(), &sample.app);
    let problem = read.problem.unwrap();
    assert!(
        problem.contains("offline mode") || problem.contains("not found"),
        "{problem}"
    );
}

#[test]
fn pull_request_state_is_read_with_gh_and_kept_in_memory() {
    let (sample, gh) = github_sample();
    std::fs::write(
        gh.dir.join("list.json"),
        r#"[{"number": 3, "state": "MERGED", "isDraft": false, "title": "Login",
             "headRefName": "feat/login", "headRefOid": "abc", "baseRefName": "main",
             "url": "https://github.com/acme/tool/pull/3", "isCrossRepository": false,
             "updatedAt": "2026-11-30T00:00:00Z"}]"#,
    )
    .unwrap();
    let context = gh.context();
    let cache = crate::github::PullRequestCache::default();
    let read = cache.refresh(&context, &sample.app, RefreshReason::Opened);
    assert_eq!(read.problem, None);
    assert_eq!(read.github.as_deref(), Some("acme/tool"));
    assert_eq!(read.pulls[0].number, 3);
    assert_eq!(
        gh.calls(),
        vec![vec![
            "pr".to_owned(),
            "list".into(),
            "--repo=github.com/acme/tool".into(),
            "--state=all".into(),
            "--limit=200".into(),
            "--json=number,state,isDraft,title,headRefName,headRefOid,baseRefName,url,isCrossRepository,updatedAt".into(),
        ]]
    );
    // Opened again or focused within minutes: gh is not asked again. After an operation: it is.
    cache.refresh(&context, &sample.app, RefreshReason::Opened);
    cache.refresh(&context, &sample.app, RefreshReason::Focus);
    assert_eq!(gh.calls().len(), 1);
    cache.refresh(&context, &sample.app, RefreshReason::AfterOperation);
    assert_eq!(gh.calls().len(), 2);
    let key = path_text(&sample.app);
    assert_eq!(
        cache.url(&key, 3).unwrap(),
        "https://github.com/acme/tool/pull/3"
    );

    // No GitHub remote: a reason, and gh is not asked.
    git(
        &sample.app,
        &["remote", "set-url", "origin", &path_text(&sample.origin)],
    );
    let read = crate::github::read_pull_requests(&context, &sample.app);
    assert_eq!(
        read.problem.as_deref(),
        Some("no remote of this repository is on github.com")
    );
    assert_eq!(gh.calls().len(), 2);
}

// ---------------------------------------------------------------------------------------
// Commands as shown

#[test]
fn commands_are_shown_as_a_person_would_type_them() {
    assert_eq!(
        shell_quote("refs/heads/feat/x:refs/heads/feat/x"),
        "refs/heads/feat/x:refs/heads/feat/x"
    );
    assert_eq!(shell_quote("--title=Fix it"), "'--title=Fix it'");
    assert_eq!(shell_quote("it's"), "'it'\\''s'");
    assert_eq!(shell_quote(""), "''");
    assert_eq!(shell_quote("$HOME"), "'$HOME'");
}

// ---------------------------------------------------------------------------------------
// The checkout an index operation is asked in

#[test]
fn only_a_checkout_of_the_repository_is_taken() {
    let sample = sample();
    let context = Context::default();
    let linked = sample.scratch.path.join("linked");
    git(
        &sample.app,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feat/linked",
            &path_text(&linked),
        ],
    );
    // The main checkout and a linked worktree, each named from the repository.
    assert_eq!(
        checkout_folder(&context, &sample.app, &sample.app).unwrap(),
        sample.app.canonicalize().unwrap()
    );
    assert_eq!(
        checkout_folder(&context, &sample.app, &linked)
            .unwrap()
            .canonicalize()
            .unwrap(),
        linked.canonicalize().unwrap()
    );
    // Through a symbolic link to it: the same checkout.
    let link = sample.scratch.path.join("link-to-linked");
    std::os::unix::fs::symlink(&linked, &link).unwrap();
    assert!(checkout_folder(&context, &sample.app, &link).is_ok());
    // A folder inside a checkout, another repository, a folder that is not there: refused.
    std::fs::create_dir_all(sample.app.join("sub")).unwrap();
    let inside = checkout_folder(&context, &sample.app, &sample.app.join("sub")).unwrap_err();
    assert_eq!(inside, "sub is not a checkout of this repository");
    assert!(checkout_folder(&context, &sample.app, &sample.other).is_err());
    let gone = checkout_folder(&context, &sample.app, &sample.scratch.path.join("nowhere"));
    assert_eq!(gone.unwrap_err(), "nowhere is not a folder on this disk");
    // A linked worktree whose folder was removed has no working tree to stage in.
    std::fs::remove_file(&link).unwrap();
    std::fs::rename(&linked, sample.scratch.path.join("moved")).unwrap();
    let moved = sample.scratch.path.join("moved");
    assert!(checkout_folder(&context, &sample.app, &moved).is_err());
}
