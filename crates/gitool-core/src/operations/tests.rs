//! The operations against synthetic repositories in the temporary folder: remotes are local
//! bare repositories, gh is a fake script that records how it was called. Nothing here can
//! reach the network or a real repository (see `guard`, on in every test).

use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::*;
use crate::github::{PullRequestState, RefreshReason};
use crate::testing::{Scratch, commit_all, git, git_at_least, path_text, scratch, write};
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
    crate::testing::write_executable(path, body)
}

fn pull(branch: &str) -> Operation {
    Operation::Pull {
        branch: branch.into(),
        keep_changes: false,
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
fn a_branch_made_from_origin_main_is_pushed_as_not_pushed_yet() {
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
        "the branch's own folder is not touched"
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
    assert!(blockers("main")[0].contains("the branch the others are merged into"));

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
fn a_pull_request_opens_from_a_branch_made_from_origin_main() {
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

// ---------------------------------------------------------------------------------------
// Pull, keeping the uncommitted changes in its way

/// Ten lines, "1" to "10", with some replaced: `(line number, text)`.
fn ten_lines(changes: &[(usize, &str)]) -> String {
    (1..=10)
        .map(|at| {
            let line = changes
                .iter()
                .find(|(changed, _)| *changed == at)
                .map_or_else(|| at.to_string(), |(_, text)| (*text).to_owned());
            format!("{line}\n")
        })
        .collect()
}

/// The sample with `notes.txt` (ten lines) on main everywhere and no automatic packing (the
/// tests compare files under `.git`); then, unless `upstream` is empty, origin's main changes
/// those lines of `notes.txt` and app fetches it.
fn keep_sample(upstream: &[(usize, &str)]) -> Sample {
    let sample = sample();
    for repo in [&sample.app, &sample.other] {
        git(repo, &["config", "maintenance.auto", "false"]);
        git(repo, &["config", "gc.auto", "0"]);
    }
    commit_file(&sample.other, "notes.txt", &ten_lines(&[]), "notes");
    git(&sample.other, &["push", "--quiet"]);
    git(&sample.app, &["pull", "--quiet", "--ff-only"]);
    if !upstream.is_empty() {
        upstream_commit(&sample, |other| {
            write(other, "notes.txt", ten_lines(upstream));
        });
    }
    sample
}

/// A commit on origin's main made by `change` in `other`, fetched into app.
fn upstream_commit(sample: &Sample, change: impl Fn(&Path)) {
    change(&sample.other);
    commit_all(&sample.other, "upstream");
    git(&sample.other, &["push", "--quiet"]);
    git(&sample.app, &["fetch", "--quiet"]);
}

fn keep(branch: &str) -> Operation {
    Operation::Pull {
        branch: branch.into(),
        keep_changes: true,
    }
}

/// The plain pull's preview, and the pull that keeps the changes it offers.
fn offered(repo: &Path) -> (Preview, Preview) {
    let plain = preview(&context(), repo, &pull("main"), None).unwrap();
    let keeping = plain
        .keep_changes
        .clone()
        .unwrap_or_else(|| panic!("nothing offered: {plain:?}"));
    (plain, *keeping)
}

/// git as a person runs it, in English, whatever its exit status.
fn raw_git(repo: &Path, args: &[&str]) -> std::process::Output {
    std::process::Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("LC_ALL", "C")
        .env("LANGUAGE", "C")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .unwrap()
}

fn read_text(repo: &Path, path: &str) -> String {
    std::fs::read_to_string(repo.join(path)).unwrap()
}

/// `git hash-object --stdin --no-filters` of `text`.
fn blob_id(repo: &Path, text: &str) -> String {
    let mut child = std::process::Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .arg("-C")
        .arg(repo)
        .args(["hash-object", "--stdin", "--no-filters"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    std::io::Write::write_all(&mut child.stdin.take().unwrap(), text.as_bytes()).unwrap();
    let output = child.wait_with_output().unwrap();
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

/// The fast-forward with `--autostash` straight from git: what the pull that keeps changes
/// relies on and what rules it out, pinned on the git these tests run.
#[test]
fn git_autostash_puts_everything_back_unstaged_and_exits_0_on_conflicts() {
    let autostash = [
        "merge",
        "--ff-only",
        "--autostash",
        "refs/remotes/origin/main",
    ];

    // One line staged, another not: both come back, neither staged.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(8, "eight, staged")]));
    git(&sample.app, &["add", "notes.txt"]);
    write(
        &sample.app,
        "notes.txt",
        ten_lines(&[(8, "eight, staged"), (9, "nine, not staged")]),
    );
    let output = raw_git(&sample.app, &autostash);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        read_text(&sample.app, "notes.txt"),
        ten_lines(&[
            (1, "one, upstream"),
            (8, "eight, staged"),
            (9, "nine, not staged")
        ])
    );
    assert_eq!(
        git(&sample.app, &["diff", "--cached", "--name-only"]),
        "",
        "what was staged is no longer"
    );

    // Putting them back conflicts: exit 0 all the same, the conflict left in the file and the
    // index, the changes kept in the stash as "autostash".
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(1, "one, mine")]));
    let old_tip = tip(&sample.app, "HEAD");
    let output = raw_git(&sample.app, &autostash);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        tip(&sample.app, "HEAD"),
        tip(&sample.app, "refs/remotes/origin/main")
    );
    assert!(read_text(&sample.app, "notes.txt").contains("<<<<<<<"));
    assert!(!git(&sample.app, &["ls-files", "--unmerged"]).is_empty());
    assert_eq!(
        git(&sample.app, &["log", "-g", "--format=%gs", "refs/stash"]).trim(),
        "autostash"
    );
    assert_eq!(tip(&sample.app, "refs/stash^1"), old_tip);
    assert!(!has_ref(&sample.app, "MERGE_AUTOSTASH"));

    // Staged, then undone in the folder: put back with success, the staged content is in
    // neither the folder, the index nor the stash list; only in the autostash's index side,
    // a commit nothing points to.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    write(&sample.app, "b.txt", "bee, staged\n");
    git(&sample.app, &["add", "b.txt"]);
    write(&sample.app, "b.txt", "bee\n");
    let output = raw_git(&sample.app, &autostash);
    assert!(output.status.success(), "{output:?}");
    let said = String::from_utf8_lossy(&output.stdout).into_owned();
    let created = said
        .lines()
        .find_map(|line| line.strip_prefix("Created autostash: "))
        .unwrap_or_else(|| panic!("{said}"))
        .trim()
        .to_owned();
    let set_aside = tip(&sample.app, &created);
    assert_eq!(read_text(&sample.app, "b.txt"), "bee\n");
    assert_eq!(git(&sample.app, &["diff", "--cached", "--name-only"]), "");
    assert!(!has_ref(&sample.app, "refs/stash"));
    assert_eq!(
        git(&sample.app, &["show", &format!("{set_aside}^2:b.txt")]),
        "bee, staged\n"
    );
    let unreachable = git(&sample.app, &["fsck", "--unreachable", "--no-reflogs"]);
    assert!(
        unreachable.contains(&format!("unreachable commit {set_aside}")),
        "{unreachable}"
    );

    // A file git does not track in the way: the fast-forward fails and the changes come back
    // on the same commit.
    let sample = keep_sample(&[]);
    upstream_commit(&sample, |other| {
        write(other, "notes.txt", ten_lines(&[(1, "one, upstream")]));
        write(other, "new.txt", "theirs\n");
    });
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    write(&sample.app, "new.txt", "mine, untracked\n");
    let old_tip = tip(&sample.app, "HEAD");
    let output = raw_git(&sample.app, &autostash);
    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert_eq!(tip(&sample.app, "HEAD"), old_tip);
    assert_eq!(
        read_text(&sample.app, "notes.txt"),
        ten_lines(&[(9, "nine, mine")])
    );
    assert!(!has_ref(&sample.app, "refs/stash"));
}

#[test]
fn keeping_uncommitted_changes_pulls_and_puts_them_back_unstaged() {
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    // A change the pull does not touch.
    write(&sample.app, "b.txt", "bee, mine\n");
    let (plain, keeping) = offered(&sample.app);
    assert_eq!(
        plain.blockers,
        vec![
            "the pull would overwrite uncommitted changes to notes.txt in app; git would stop without changing anything"
        ]
    );
    assert!(plain.warnings.is_empty(), "{:?}", plain.warnings);
    assert!(keeping.available(), "{:?}", keeping.blockers);
    assert_eq!(keeping.operation, keep("main"));
    assert_eq!(keeping.expected, plain.expected, "the same snapshot");
    assert!(keeping.keep_changes.is_none());
    let target = tip(&sample.app, "refs/remotes/origin/main");
    assert_eq!(
        displays(&keeping),
        vec![
            "git fetch --no-prune --no-prune-tags --no-recurse-submodules origin refs/heads/main"
                .to_owned(),
            format!(
                "git -c branch.main.mergeOptions= merge --ff-only --no-squash --autostash --no-overwrite-ignore {target}"
            ),
        ]
    );
    assert_eq!(
        keeping.title,
        "Pull main keeping uncommitted changes, in app"
    );
    assert_eq!(
        keeping.summary,
        vec![
            "Set the uncommitted changes in app aside, move main forward to origin/main (fetched first), then put the changes back.",
            "notes.txt changed both here and on origin/main: your changes are merged into the new version without conflicts, as far as the last fetch tells.",
            "Your changes come back as they are now, not staged; files git does not track stay where they are.",
            "If origin/main has moved on since the last fetch, the run stops after fetching and changes nothing in app.",
        ]
    );
    let state = keeping.expected.fast_forward.as_ref().unwrap();
    assert_eq!(state.overwritten, vec!["notes.txt"]);
    assert_eq!(state.prediction, KeepPrediction::Clean);
    assert_eq!(
        state.merged,
        vec![MergedFile {
            path: "notes.txt".into(),
            version: blob_id(&sample.app, &ten_lines(&[(9, "nine, mine")])),
        }]
    );

    let (result, _) = run_with(&context(), &sample.app, &keeping, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        result.message,
        "main moved forward to origin/main in app; your uncommitted changes were put back."
    );
    assert_eq!(tip(&sample.app, "HEAD"), target);
    assert_eq!(
        read_text(&sample.app, "notes.txt"),
        ten_lines(&[(1, "one, upstream"), (9, "nine, mine")])
    );
    assert_eq!(read_text(&sample.app, "b.txt"), "bee, mine\n");
    assert_eq!(git(&sample.app, &["diff", "--cached", "--name-only"]), "");
    assert_eq!(
        git(&sample.app, &["diff", "--name-only"]),
        "b.txt\nnotes.txt\n"
    );
    assert!(!has_ref(&sample.app, "refs/stash"), "no stash entry left");
    assert!(!has_ref(&sample.app, "MERGE_AUTOSTASH"));
}

#[test]
fn changes_that_would_conflict_when_put_back_are_not_kept() {
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(1, "one, mine")]));
    let (plain, keeping) = offered(&sample.app);
    assert!(!plain.available());
    assert_eq!(
        keeping.blockers,
        vec![
            "putting your changes back after the pull would conflict with origin/main in notes.txt; commit them and merge instead"
        ]
    );
    assert_eq!(keeping.conflicts, vec!["notes.txt"]);
    // Staged, the same: what goes back is the folder's version.
    git(&sample.app, &["add", "notes.txt"]);
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.conflicts,
        vec!["notes.txt"],
        "{:?}",
        keeping.blockers
    );
    assert!(!keeping.available());

    // A binary file changed on both sides never merges.
    let sample = keep_sample(&[]);
    commit_file(&sample.other, "image.bin", "\0one\0", "image");
    git(&sample.other, &["push", "--quiet"]);
    git(&sample.app, &["pull", "--quiet", "--ff-only"]);
    upstream_commit(&sample, |other| write(other, "image.bin", "\0upstream\0"));
    write(&sample.app, "image.bin", "\0mine\0");
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.conflicts,
        vec!["image.bin"],
        "{:?}",
        keeping.blockers
    );
    assert!(!keeping.available());
}

/// The pull keeping the changes, offered with the warning about what is staged, run: it
/// succeeds, nothing is staged afterwards but `still_added`, and every file is `expected`.
fn keep_with_staged(sample: &Sample, warned: &str, still_added: &str, expected: &[(&str, String)]) {
    let (plain, keeping) = offered(&sample.app);
    assert!(!plain.available(), "the plain pull is stopped");
    assert!(keeping.available(), "{:?}", keeping.blockers);
    assert_eq!(
        keeping.warnings,
        vec![format!(
            "{warned} {} staged changes; they come back as the folder has them, but no longer staged, so stage them again after the pull",
            if warned.contains(" and ") {
                "have"
            } else {
                "has"
            }
        )]
    );
    let (result, _) = run_with(&context(), &sample.app, &keeping, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        result.message,
        format!(
            "main moved forward to origin/main in app; your uncommitted changes were put back. What was staged in {warned} is no longer staged; stage it again."
        )
    );
    for (path, text) in expected {
        assert_eq!(&read_text(&sample.app, path), text, "{path}");
    }
    assert_eq!(
        git(&sample.app, &["diff", "--cached", "--name-only"]),
        still_added
    );
    assert!(!has_ref(&sample.app, "refs/stash"));
}

#[test]
fn staged_changes_whose_content_is_in_the_folder_are_kept_but_come_back_not_staged() {
    // A whole file staged.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, staged")]));
    git(&sample.app, &["add", "notes.txt"]);
    keep_with_staged(
        &sample,
        "notes.txt",
        "",
        &[(
            "notes.txt",
            ten_lines(&[(1, "one, upstream"), (9, "nine, staged")]),
        )],
    );

    // Some of a file's lines staged, others not (as the uncommitted list stages lines).
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(7, "seven, staged")]));
    git(&sample.app, &["add", "notes.txt"]);
    write(
        &sample.app,
        "notes.txt",
        ten_lines(&[(7, "seven, staged"), (9, "nine, not staged")]),
    );
    keep_with_staged(
        &sample,
        "notes.txt",
        "",
        &[(
            "notes.txt",
            ten_lines(&[
                (1, "one, upstream"),
                (7, "seven, staged"),
                (9, "nine, not staged"),
            ]),
        )],
    );

    // Staged in a file the pull does not touch, a new file staged (it stays added), and a
    // file staged as deleted (it stays deleted, not staged).
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(
        &sample.app,
        "notes.txt",
        ten_lines(&[(9, "nine, not staged")]),
    );
    write(&sample.app, "b.txt", "bee, staged\n");
    write(&sample.app, "new.txt", "new\n");
    git(&sample.app, &["add", "b.txt", "new.txt"]);
    git(&sample.app, &["rm", "--quiet", "a.txt"]);
    keep_with_staged(
        &sample,
        "a.txt and b.txt",
        "new.txt\n",
        &[
            ("b.txt", "bee, staged\n".to_owned()),
            ("new.txt", "new\n".to_owned()),
            (
                "notes.txt",
                ten_lines(&[(1, "one, upstream"), (9, "nine, not staged")]),
            ),
        ],
    );
    assert!(!sample.app.join("a.txt").exists());
    assert_eq!(
        git(&sample.app, &["status", "--porcelain", "--", "a.txt"]),
        " D a.txt\n"
    );
}

#[test]
fn staged_content_that_is_not_in_the_folder_is_not_kept() {
    let blocked = |path: &str| {
        format!(
            "what is staged in {path} was changed again or undone in the folder afterwards, and git puts back only what is in the folder, so staged content could be lost; commit or unstage it first"
        )
    };
    // Staged, then undone in the folder: a staged change the folder no longer shows.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    write(&sample.app, "b.txt", "bee, staged\n");
    git(&sample.app, &["add", "b.txt"]);
    write(&sample.app, "b.txt", "bee\n");
    let (plain, keeping) = offered(&sample.app);
    assert!(!plain.available());
    assert_eq!(keeping.blockers, vec![blocked("b.txt")]);

    // Staged, then changed again: what is staged is no longer part of the folder's version.
    write(&sample.app, "b.txt", "bee, changed\n");
    let (_, keeping) = offered(&sample.app);
    assert_eq!(keeping.blockers, vec![blocked("b.txt")]);

    // The same in the file the pull would overwrite.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, staged")]));
    git(&sample.app, &["add", "notes.txt"]);
    write(&sample.app, "notes.txt", ten_lines(&[]));
    let (plain, keeping) = offered(&sample.app);
    assert!(!plain.available());
    assert_eq!(keeping.blockers, vec![blocked("notes.txt")]);

    // Staged, then the next line changed too: what is staged is no longer HEAD's version with
    // some of the folder's lines, so whether all of it is in the folder is not told.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(8, "eight, staged")]));
    git(&sample.app, &["add", "notes.txt"]);
    write(
        &sample.app,
        "notes.txt",
        ten_lines(&[(8, "eight, staged"), (9, "nine, next to it")]),
    );
    let (_, keeping) = offered(&sample.app);
    assert_eq!(keeping.blockers, vec![blocked("notes.txt")]);

    // A new file staged, then changed.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    write(&sample.app, "new.txt", "new, staged\n");
    git(&sample.app, &["add", "new.txt"]);
    write(&sample.app, "new.txt", "new, changed\n");
    let (_, keeping) = offered(&sample.app);
    assert_eq!(keeping.blockers, vec![blocked("new.txt")]);

    // Staged as deleted, but still in the folder: git's own autostash would stop on it.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    git(&sample.app, &["rm", "--quiet", "--cached", "b.txt"]);
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec![
            "b.txt is staged as deleted but still in the folder (git rm --cached), which git cannot set aside; commit or unstage it first"
        ]
    );
}

#[test]
fn a_file_staged_as_the_upstream_has_it_is_no_obstacle() {
    // A file staged with exactly the upstream's version is no obstacle to git: nothing is
    // offered, and the plain pull goes ahead and succeeds.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(1, "one, upstream")]));
    git(&sample.app, &["add", "notes.txt"]);
    let plain = preview(&context(), &sample.app, &pull("main"), None).unwrap();
    assert!(plain.available(), "{:?}", plain.blockers);
    assert!(plain.keep_changes.is_none());
    let (result, _) = run_with(&context(), &sample.app, &plain, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        tip(&sample.app, "HEAD"),
        tip(&sample.app, "refs/remotes/origin/main")
    );
}

#[test]
fn files_in_the_way_that_git_does_not_track_rule_out_keeping_changes() {
    let sample = keep_sample(&[]);
    upstream_commit(&sample, |other| {
        write(other, "notes.txt", ten_lines(&[(1, "one, upstream")]));
        write(other, "new.txt", "theirs\n");
        write(other, "dir/inner.txt", "theirs\n");
    });
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    // Ignored counts as much as untracked; so does a file where a folder has to go.
    write(&sample.app, "new.txt", "mine, ignored\n");
    write(&sample.app, ".git/info/exclude", "new.txt\n");
    write(&sample.app, "dir", "a file, not a folder\n");
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec![
            "dir/inner.txt and new.txt are in the way of the pull and not tracked by git (or ignored); git does not set such files aside, so move or remove them first"
        ]
    );
}

#[test]
fn line_ends_are_compared_as_git_stores_them() {
    let sample = keep_sample(&[]);
    git(&sample.app, &["config", "core.autocrlf", "true"]);
    std::fs::remove_file(sample.app.join("notes.txt")).unwrap();
    git(&sample.app, &["checkout", "--", "notes.txt"]);
    assert!(read_text(&sample.app, "notes.txt").contains("\r\n"));
    upstream_commit(&sample, |other| {
        write(other, "notes.txt", ten_lines(&[(1, "one, upstream")]));
    });
    let crlf = |text: String| text.replace('\n', "\r\n");
    write(
        &sample.app,
        "notes.txt",
        crlf(ten_lines(&[(9, "nine, mine")])),
    );
    let (_, keeping) = offered(&sample.app);
    assert!(keeping.available(), "{:?}", keeping.blockers);
    let state = keeping.expected.fast_forward.as_ref().unwrap();
    // The version as git stores it: line feeds only.
    assert_eq!(
        state.merged[0].version,
        blob_id(&sample.app, &ten_lines(&[(9, "nine, mine")]))
    );
    let (result, _) = run_with(&context(), &sample.app, &keeping, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        read_text(&sample.app, "notes.txt"),
        crlf(ten_lines(&[(1, "one, upstream"), (9, "nine, mine")]))
    );
}

#[test]
fn a_keeping_run_refuses_when_the_changes_or_the_upstream_moved_since_the_preview() {
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    let (_, keeping) = offered(&sample.app);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, edited")]));
    let old_tip = tip(&sample.app, "HEAD");
    let (result, events) = run_with(&context(), &sample.app, &keeping, None, &Cancel::new());
    assert_eq!(
        result.outcome,
        Outcome::Refused {
            reasons: vec!["the uncommitted changes the pull would keep changed".into()],
            changed: true
        }
    );
    assert!(events.is_empty(), "nothing ran");

    // The upstream moved on: the fetch shows it, and nothing else is done.
    let (_, keeping) = offered(&sample.app);
    commit_file(
        &sample.other,
        "notes.txt",
        &ten_lines(&[(1, "one, upstream"), (5, "five, later")]),
        "later",
    );
    git(&sample.other, &["push", "--quiet"]);
    let (result, _) = run_with(&context(), &sample.app, &keeping, None, &Cancel::new());
    assert_eq!(
        result.outcome,
        Outcome::Refused {
            reasons: vec!["origin/main has commits the preview did not see".into()],
            changed: true
        },
        "{result:?}"
    );
    assert!(result.steps[1].skipped);
    assert_eq!(tip(&sample.app, "HEAD"), old_tip);
    assert_eq!(
        read_text(&sample.app, "notes.txt"),
        ten_lines(&[(9, "nine, edited")])
    );
    assert_eq!(
        tip(&sample.app, "refs/remotes/origin/main"),
        tip(&sample.other, "main")
    );
}

#[test]
fn previewing_a_pull_with_changes_in_its_way_writes_nothing() {
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    write(&sample.app, "b.txt", "bee, mine\n");
    let before_app = tree_state(&sample.app);
    let before_origin = tree_state(&sample.origin);
    for _ in 0..3 {
        let (_, keeping) = offered(&sample.app);
        assert!(keeping.available(), "{:?}", keeping.blockers);
        super::preview(&context(), &sample.app, &keep("main"), None).unwrap();
    }
    assert_eq!(
        tree_state(&sample.app),
        before_app,
        "nothing under app (.git included) changed"
    );
    assert_eq!(tree_state(&sample.origin), before_origin);
    // An agent half way through a commit holds the index lock: the preview needs no lock.
    let lock = sample.app.join(".git/index.lock");
    std::fs::write(&lock, "").unwrap();
    let (_, keeping) = offered(&sample.app);
    assert!(keeping.available(), "{:?}", keeping.blockers);
    assert_eq!(std::fs::read(&lock).unwrap(), b"");
}

/// Makes app's next fetches from origin run `body` (a shell script's lines) first, on the
/// remote's side: something that happens after a run read the repository again and before
/// its fast-forward, where nothing else can be fitted in.
fn during_the_fetch(sample: &Sample, body: &str) {
    let program = script(
        &sample.scratch.path.join("bin/upload-pack"),
        &format!("#!/bin/sh\n{body}\nexec git upload-pack \"$@\"\n"),
    );
    git(
        &sample.app,
        &["config", "remote.origin.uploadpack", &path_text(&program)],
    );
}

#[test]
fn a_conflict_when_the_changes_go_back_says_where_they_are() {
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    let (_, keeping) = offered(&sample.app);
    assert!(keeping.available(), "{:?}", keeping.blockers);
    // The prediction was right for what it saw; while the run fetches (after it read the
    // folder again), the first line is changed too, the way the upstream changed it.
    let notes = sample.app.join("notes.txt");
    during_the_fetch(
        &sample,
        &format!(
            "printf '{}' > '{}'",
            ten_lines(&[(1, "one, meanwhile"), (9, "nine, mine")]).replace('\n', "\\n"),
            path_text(&notes)
        ),
    );
    let old_tip = tip(&sample.app, "HEAD");
    let (result, _) = run_with(&context(), &sample.app, &keeping, None, &Cancel::new());
    assert_eq!(
        result.outcome,
        Outcome::Failed {
            restored: Some(false)
        },
        "{result:?}"
    );
    let stash = tip(&sample.app, "refs/stash");
    assert_eq!(
        result.message,
        format!(
            "main moved forward to origin/main in app, but putting your changes back conflicted in notes.txt. git marked the conflicts in those files and kept your changes in the stash as well (commit {}, named autostash): resolve the conflicts in an editor and mark them resolved (git add), then drop that stash entry once nothing in it is needed.",
            &stash[..12]
        )
    );
    assert!(result.details.contains("autostash"), "{}", result.details);
    assert_eq!(tip(&sample.app, "refs/stash^1"), old_tip);
    assert!(read_text(&sample.app, "notes.txt").contains("<<<<<<<"));
    assert!(!git(&sample.app, &["ls-files", "--unmerged"]).is_empty());
}

#[test]
fn a_keeping_run_stopped_before_the_changes_go_back_says_they_are_in_merge_autostash() {
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    let (_, keeping) = offered(&sample.app);
    assert!(keeping.available(), "{:?}", keeping.blockers);
    // A post-merge hook that hangs, put in while the run fetches: the preview saw none (a
    // repository with one is never offered this), the fast-forward runs it all the same.
    let hook = sample.app.join(".git/hooks/post-merge");
    during_the_fetch(
        &sample,
        &format!(
            "printf '#!/bin/sh\\nsleep 30\\n' > '{0}' && chmod +x '{0}'",
            path_text(&hook)
        ),
    );
    let context = Context {
        limits: Limits {
            network: Duration::from_secs(60),
            local: Duration::from_secs(2),
        },
        ..context()
    };
    let started = Instant::now();
    let (result, _) = run_with(&context, &sample.app, &keeping, None, &Cancel::new());
    assert!(started.elapsed() < Duration::from_secs(20));
    assert_eq!(
        result.outcome,
        Outcome::Failed {
            restored: Some(false)
        },
        "{result:?}"
    );
    let pending = tip(&sample.app, "MERGE_AUTOSTASH");
    assert_eq!(
        result.message,
        format!(
            "git merge did not finish within 2 s and was stopped. main moved forward to origin/main in app, but your uncommitted changes were not put back: git keeps them in MERGE_AUTOSTASH (commit {}), not in the files. In a terminal in app, git merge --quit moves them to the stash list, and git stash pop puts them back.",
            &pending[..12]
        )
    );
    assert_eq!(
        read_text(&sample.app, "notes.txt"),
        ten_lines(&[(1, "one, upstream")])
    );

    // While they wait there, git sets no more aside.
    git(
        &sample.app,
        &["config", "--unset", "remote.origin.uploadpack"],
    );
    std::fs::remove_file(&hook).unwrap();
    upstream_commit(&sample, |other| {
        write(
            other,
            "notes.txt",
            ten_lines(&[(1, "one, upstream"), (5, "five, upstream")]),
        );
    });
    write(
        &sample.app,
        "notes.txt",
        ten_lines(&[(1, "one, upstream"), (10, "ten, mine")]),
    );
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec![
            "changes an earlier pull or merge set aside are still kept in MERGE_AUTOSTASH in app, and git sets no more aside while they are; in a terminal there, git merge --quit moves them to the stash list"
        ]
    );
}

#[test]
fn a_post_merge_hook_git_would_run_rules_out_keeping_changes() {
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    let refused = "app runs a post-merge hook (post-merge), which git runs while your changes are set aside; gitool keeps no changes around a hook that could change or commit files then";

    // In the hooks folder, executable: git runs it. The plain pull is stopped all the same.
    let hook = sample.app.join(".git/hooks/post-merge");
    script(&hook, "#!/bin/sh\nexit 0\n");
    let (plain, keeping) = offered(&sample.app);
    assert!(!plain.available());
    assert_eq!(keeping.blockers, vec![refused]);
    assert_eq!(
        keeping.expected.fast_forward.as_ref().unwrap().prediction,
        KeepPrediction::NotTried
    );

    // Not executable: git ignores it, and so does this.
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o644)).unwrap();
    let (_, keeping) = offered(&sample.app);
    assert!(keeping.available(), "{:?}", keeping.blockers);

    // In the folder `core.hooksPath` names.
    let elsewhere = sample.scratch.path.join("hooks-elsewhere");
    script(&elsewhere.join("post-merge"), "#!/bin/sh\nexit 0\n");
    git(
        &sample.app,
        &["config", "core.hooksPath", &path_text(&elsewhere)],
    );
    let (_, keeping) = offered(&sample.app);
    assert_eq!(keeping.blockers, vec![refused]);

    // Set in the configuration, by name: git runs such hooks from 2.54 on, the release that
    // brought them (and `git hook list`). An older git runs none, so keeping is offered there.
    git(&sample.app, &["config", "--unset", "core.hooksPath"]);
    git(&sample.app, &["config", "hook.deps.event", "post-merge"]);
    git(&sample.app, &["config", "hook.deps.command", "true"]);
    let (_, keeping) = offered(&sample.app);
    if git_at_least(2, 54) {
        assert!(
            keeping.blockers[0].contains("(post-merge: deps)"),
            "{:?}",
            keeping.blockers
        );
    } else {
        assert!(keeping.available(), "{:?}", keeping.blockers);
    }
}

#[test]
fn what_git_cannot_merge_by_content_rules_out_keeping_changes() {
    // Deleted upstream, changed here.
    let sample = keep_sample(&[]);
    upstream_commit(&sample, |other| {
        std::fs::remove_file(other.join("notes.txt")).unwrap();
    });
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec![
            "your changes cannot be merged by content with what the pull brings in notes.txt (deleted upstream)"
        ]
    );

    // Staged as deleted here, changed upstream: what goes back has no file, which cannot
    // be merged with the upstream's change.
    let sample = keep_sample(&[(1, "one, upstream")]);
    git(&sample.app, &["rm", "--quiet", "notes.txt"]);
    let (plain, keeping) = offered(&sample.app);
    assert!(!plain.available());
    assert_eq!(
        keeping.blockers,
        vec![
            "your changes cannot be merged by content with what the pull brings in notes.txt (deleted here)"
        ]
    );

    // A new file staged here that the upstream adds too, otherwise.
    let sample = keep_sample(&[]);
    upstream_commit(&sample, |other| {
        write(other, "notes.txt", ten_lines(&[(1, "one, upstream")]));
        write(other, "new.txt", "theirs\n");
    });
    write(&sample.app, "new.txt", "mine\n");
    git(&sample.app, &["add", "new.txt"]);
    let (plain, keeping) = offered(&sample.app);
    assert!(!plain.available());
    assert_eq!(
        keeping.blockers,
        vec![
            "your changes cannot be merged by content with what the pull brings in new.txt (added upstream)"
        ]
    );

    // Only its permissions changed here.
    let sample = keep_sample(&[(1, "one, upstream")]);
    let notes = sample.app.join("notes.txt");
    std::fs::set_permissions(&notes, std::fs::Permissions::from_mode(0o755)).unwrap();
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec![
            "your changes cannot be merged by content with what the pull brings in notes.txt (its permissions changed here)"
        ]
    );

    // A merge driver or a filter for it in the attributes.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    write(
        &sample.app,
        ".git/info/attributes",
        "notes.txt merge=union\n",
    );
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec![
            "your changes cannot be merged by content with what the pull brings in notes.txt (a merge setting is given for it in .gitattributes)"
        ]
    );
    write(
        &sample.app,
        ".git/info/attributes",
        "notes.txt filter=upper\n",
    );
    git(&sample.app, &["config", "filter.upper.clean", "cat"]);
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec![
            "your changes cannot be merged by content with what the pull brings in notes.txt (a filter is set for it in .gitattributes)"
        ]
    );

    // Added with `git add -N`: git cannot set it aside at all.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    write(&sample.app, "later.txt", "to add\n");
    git(&sample.app, &["add", "--intent-to-add", "later.txt"]);
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec!["later.txt was added with git add -N, which git cannot set aside"]
    );
}

#[test]
fn keeping_changes_works_in_a_linked_worktree() {
    let sample = keep_sample(&[]);
    git(&sample.other, &["switch", "--quiet", "-c", "feat"]);
    git(&sample.other, &["push", "--quiet", "-u", "origin", "feat"]);
    git(&sample.app, &["fetch", "--quiet"]);
    let work = sample.scratch.path.join("work");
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
    commit_file(
        &sample.other,
        "notes.txt",
        &ten_lines(&[(1, "one, upstream")]),
        "upstream",
    );
    git(&sample.other, &["push", "--quiet"]);
    git(&sample.app, &["fetch", "--quiet"]);
    write(&work, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    // The hooks a linked worktree runs are the main checkout's.
    let hook = sample.app.join(".git/hooks/post-merge");
    script(&hook, "#!/bin/sh\nexit 0\n");
    let plain = preview(&context(), &sample.app, &pull("feat"), None).unwrap();
    let keeping = *plain.keep_changes.clone().expect("offered");
    assert!(
        keeping.blockers[0].starts_with("work runs a post-merge hook (post-merge)"),
        "{:?}",
        keeping.blockers
    );
    std::fs::remove_file(&hook).unwrap();
    let main_before = picture(&sample.app);

    let plain = preview(&context(), &sample.app, &pull("feat"), None).unwrap();
    assert!(!plain.available());
    let keeping = *plain.keep_changes.clone().expect("offered");
    assert!(keeping.available(), "{:?}", keeping.blockers);
    assert_eq!(
        keeping.title,
        "Pull feat keeping uncommitted changes, in work"
    );
    assert_eq!(keeping.steps[1].folder, path_text(&work));
    let (result, _) = run_with(&context(), &sample.app, &keeping, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        result.message,
        "feat moved forward to origin/feat in work; your uncommitted changes were put back."
    );
    assert_eq!(
        read_text(&work, "notes.txt"),
        ten_lines(&[(1, "one, upstream"), (9, "nine, mine")])
    );
    assert_eq!(git(&work, &["diff", "--cached", "--name-only"]), "");
    assert!(!has_ref(&work, "refs/stash"));
    assert!(!has_ref(&work, "MERGE_AUTOSTASH"));
    assert_eq!(
        picture(&sample.app),
        main_before,
        "the main checkout is not touched"
    );
}

#[test]
fn a_submodule_out_of_step_is_no_obstacle_and_rules_out_keeping_changes() {
    let sample = keep_sample(&[]);
    // A repository standing for the submodule, with three commits.
    let source = sample.scratch.path.join("sub-source");
    std::fs::create_dir_all(&source).unwrap();
    git(&source, &["init", "--quiet"]);
    identity(&source);
    let commits: Vec<String> = (1..=3)
        .map(|n| {
            commit_file(&source, "s.txt", &format!("{n}\n"), "s");
            tip(&source, "HEAD")
        })
        .collect();
    // The superproject records it at the first commit (an empty folder where it is not
    // checked out, as git leaves it); here it is checked out at the second.
    let record = |commit: &str| {
        let entry = format!("160000,{commit},sub");
        git(
            &sample.other,
            &["update-index", "--add", "--cacheinfo", &entry],
        );
        git(&sample.other, &["commit", "--quiet", "-m", "sub"]);
        git(&sample.other, &["push", "--quiet"]);
        git(&sample.app, &["fetch", "--quiet"]);
    };
    std::fs::create_dir_all(sample.other.join("sub")).unwrap();
    record(&commits[0]);
    git(&sample.app, &["pull", "--quiet", "--ff-only"]);
    let _ = std::fs::remove_dir(sample.app.join("sub"));
    git(
        &sample.scratch.path,
        &[
            "clone",
            "--quiet",
            &path_text(&source),
            &path_text(&sample.app.join("sub")),
        ],
    );
    git(
        &sample.app.join("sub"),
        &["checkout", "--quiet", &commits[1]],
    );
    // origin moves it to the third: git fast-forwards over it all the same.
    record(&commits[2]);
    let plain = preview(&context(), &sample.app, &pull("main"), None).unwrap();
    assert!(plain.available(), "{:?}", plain.blockers);
    assert!(plain.keep_changes.is_none());
    let (result, _) = run_with(&context(), &sample.app, &plain, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        tip(&sample.app, "HEAD"),
        tip(&sample.app, "refs/remotes/origin/main")
    );
    assert_eq!(
        tip(&sample.app.join("sub"), "HEAD"),
        commits[1],
        "untouched"
    );

    // With a text file in the way as well: keeping is offered, but not with the submodule.
    upstream_commit(&sample, |other| {
        write(other, "notes.txt", ten_lines(&[(1, "one, upstream")]));
    });
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    let (_, keeping) = offered(&sample.app);
    assert_eq!(
        keeping.blockers,
        vec!["the submodule sub has changes, which gitool does not set aside"]
    );
}

#[test]
fn when_it_cannot_be_told_for_sure_git_decides_and_nothing_is_offered() {
    let warning = "app has uncommitted changes; git stops without changing anything if the pull would overwrite them";

    // Putting the changes back cannot be worked out: a git whose merge-tree is too old.
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));
    let real = crate::tools::find_in_path("git", &std::env::var_os("PATH").unwrap()).unwrap();
    let bin = sample.scratch.path.join("old-git");
    script(
        &bin.join("git"),
        &format!(
            "#!/bin/sh\nfor arg in \"$@\"; do\n  if [ \"$arg\" = merge-tree ]; then\n    echo 'usage: git merge-tree <base-tree> <branch1> <branch2>' >&2\n    exit 129\n  fi\ndone\nexec '{}' \"$@\"\n",
            path_text(&real)
        ),
    );
    let path = format!("{}:{}", path_text(&bin), std::env::var("PATH").unwrap());
    let environment = crate::tools::ToolEnvironment::build(
        ShellEnvironment {
            source: PathSource::LoginShell {
                shell: "/bin/test-shell".into(),
            },
            variables: vec![("PATH".into(), path)],
        },
        ManualPaths::default(),
    );
    let old = Context {
        environment: Some(std::sync::Arc::new(environment)),
        ..context()
    };
    let plain = preview(&old, &sample.app, &pull("main"), None).unwrap();
    let state = plain.expected.fast_forward.as_ref().unwrap();
    assert_eq!(state.overwritten, vec!["notes.txt"]);
    assert!(
        matches!(&state.prediction, KeepPrediction::Unknown { reason } if reason.contains("git 2.38 or later")),
        "{:?}",
        state.prediction
    );
    assert!(plain.available(), "{:?}", plain.blockers);
    assert_eq!(plain.warnings, vec![warning]);
    assert!(plain.keep_changes.is_none());
    // git says no itself, as it always did.
    let (result, _) = run_with(&old, &sample.app, &plain, None, &Cancel::new());
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert!(
        result.details.contains("would be overwritten"),
        "{}",
        result.details
    );

    // A case not tried against git: a staged change to a file the upstream deleted.
    let sample = keep_sample(&[]);
    upstream_commit(&sample, |other| {
        std::fs::remove_file(other.join("notes.txt")).unwrap();
    });
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, staged")]));
    git(&sample.app, &["add", "notes.txt"]);
    let plain = preview(&context(), &sample.app, &pull("main"), None).unwrap();
    assert_eq!(
        plain.expected.fast_forward.as_ref().unwrap().unsure,
        vec!["notes.txt"]
    );
    assert!(plain.available(), "{:?}", plain.blockers);
    assert_eq!(plain.warnings, vec![warning]);
    assert!(plain.keep_changes.is_none());
    let keeping = preview(&context(), &sample.app, &keep("main"), None).unwrap();
    assert_eq!(
        keeping.blockers,
        vec![
            "whether git would let the pull go ahead over your changes to notes.txt cannot be told for sure; pull without keeping changes and let git decide"
        ]
    );
    let (result, _) = run_with(&context(), &sample.app, &plain, None, &Cancel::new());
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "git decides: {result:?}"
    );
    assert!(
        result.details.contains("would be overwritten"),
        "{}",
        result.details
    );
}

/// A context whose git says it is `version` and, like git 2.38 to 2.42, refuses `merge-tree`
/// strategy options (`-X…`) with a usage error; everything else goes to the real git.
fn git_without_strategy_options(sample: &Sample, version: &str) -> Context {
    let real = crate::tools::find_in_path("git", &std::env::var_os("PATH").unwrap()).unwrap();
    let bin = sample.scratch.path.join("git-without-x");
    script(
        &bin.join("git"),
        &format!(
            "#!/bin/sh\n\
             if [ \"$#\" = 1 ] && [ \"$1\" = --version ]; then\n  echo 'git version {version}'\n  exit 0\nfi\n\
             merge=no\nstrategy=no\n\
             for arg in \"$@\"; do\n  case \"$arg\" in\n    merge-tree) merge=yes ;;\n    -X*) strategy=yes ;;\n  esac\ndone\n\
             if [ $merge = yes ] && [ $strategy = yes ]; then\n  echo \"error: unknown switch \\`X'\" >&2\n  echo 'usage: git merge-tree [--write-tree] [<options>] <branch1> <branch2>' >&2\n  exit 129\nfi\n\
             exec '{}' \"$@\"\n",
            path_text(&real)
        ),
    );
    let path = format!("{}:{}", path_text(&bin), std::env::var("PATH").unwrap());
    let environment = crate::tools::ToolEnvironment::build(
        ShellEnvironment {
            source: PathSource::LoginShell {
                shell: "/bin/test-shell".into(),
            },
            variables: vec![("PATH".into(), path)],
        },
        ManualPaths::default(),
    );
    assert_eq!(
        environment.report().git.version.as_deref(),
        Some(version),
        "the fake git answers --version"
    );
    Context {
        environment: Some(std::sync::Arc::new(environment)),
        ..context()
    }
}

#[test]
fn a_git_without_merge_tree_strategy_options_says_so_for_a_repository_with_a_diff_algorithm() {
    let warning = "app has uncommitted changes; git stops without changing anything if the pull would overwrite them";
    let sample = keep_sample(&[(1, "one, upstream")]);
    write(&sample.app, "notes.txt", ten_lines(&[(9, "nine, mine")]));

    // git 2.39 (macOS's own is 2.39.5) has `merge-tree --write-tree` but not `-X`: without
    // diff.algorithm set nothing changes, the changes go back cleanly and keeping is offered.
    let old = git_without_strategy_options(&sample, "2.39.5");
    let plain = preview(&old, &sample.app, &pull("main"), None).unwrap();
    assert!(plain.keep_changes.is_some(), "{plain:?}");
    let keeping = plain.keep_changes.as_deref().unwrap();
    assert_eq!(
        keeping.expected.fast_forward.as_ref().unwrap().prediction,
        KeepPrediction::Clean
    );

    // With it set the prediction would need `-X`: nothing is offered (predicting without it
    // could disagree with how git puts the changes back), and the reason says why.
    git(&sample.app, &["config", "diff.algorithm", "histogram"]);
    let plain = preview(&old, &sample.app, &pull("main"), None).unwrap();
    let state = plain.expected.fast_forward.as_ref().unwrap();
    assert_eq!(state.overwritten, vec!["notes.txt"]);
    assert_eq!(
        state.prediction,
        KeepPrediction::Unknown {
            reason: "this repository sets diff.algorithm, and working it out with that takes git 2.43 or later (this is git 2.39.5)".into()
        }
    );
    assert!(plain.available(), "{:?}", plain.blockers);
    assert_eq!(plain.warnings, vec![warning]);
    assert!(plain.keep_changes.is_none());
    let keeping = preview(&old, &sample.app, &keep("main"), None).unwrap();
    assert!(
        keeping.blockers.iter().any(|blocker| blocker.contains(
            "this repository sets diff.algorithm, and working it out with that takes git 2.43 or later (this is git 2.39.5)"
        )),
        "{:?}",
        keeping.blockers
    );

    // A git that says it is 2.43 or later yet refuses: `-X` was not the cause, so the reason
    // is the one for any git too old for merge-tree's way, as before.
    let odd = git_without_strategy_options(&sample, "2.43.0");
    let plain = preview(&odd, &sample.app, &pull("main"), None).unwrap();
    assert_eq!(
        plain.expected.fast_forward.as_ref().unwrap().prediction,
        KeepPrediction::Unknown {
            reason:
                "this git cannot work it out without touching the folder (git 2.38 or later can)"
                    .into()
        }
    );

    // The real git with diff.algorithm set: from 2.43 it takes `-X` and keeping is offered;
    // an older one is the case above.
    let plain = preview(&context(), &sample.app, &pull("main"), None).unwrap();
    let state = plain.expected.fast_forward.as_ref().unwrap();
    if git_at_least(2, 43) {
        assert!(plain.keep_changes.is_some(), "{plain:?}");
        assert_eq!(
            plain
                .keep_changes
                .as_deref()
                .unwrap()
                .expected
                .fast_forward
                .as_ref()
                .unwrap()
                .prediction,
            KeepPrediction::Clean
        );
    } else {
        assert!(plain.keep_changes.is_none(), "{plain:?}");
        assert!(
            matches!(&state.prediction, KeepPrediction::Unknown { reason } if reason.contains("diff.algorithm")),
            "{:?}",
            state.prediction
        );
    }
}

#[test]
fn a_file_deleted_in_the_folder_is_no_obstacle_and_nothing_is_offered() {
    // git does not refuse: it puts the new version where the deleted file was.
    let sample = keep_sample(&[(1, "one, upstream")]);
    std::fs::remove_file(sample.app.join("notes.txt")).unwrap();
    let plain = preview(&context(), &sample.app, &pull("main"), None).unwrap();
    assert!(plain.available(), "{:?}", plain.blockers);
    assert!(plain.keep_changes.is_none());
    let keeping = preview(&context(), &sample.app, &keep("main"), None).unwrap();
    assert_eq!(
        keeping.blockers,
        vec![
            "as last fetched, the pull would not overwrite any uncommitted change in app; pull without keeping changes"
        ]
    );
    let (result, _) = run_with(&context(), &sample.app, &plain, None, &Cancel::new());
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert_eq!(
        read_text(&sample.app, "notes.txt"),
        ten_lines(&[(1, "one, upstream")])
    );
}
