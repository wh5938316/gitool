use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::*;
use crate::diff::{self, ChangeStatus, DiffTarget, PatchStreamOptions};
use crate::operations::{self, Context, Operation};
use crate::testing::{Scratch, git, git_with, path_text, scratch, write};

/// A moment in 2023; commits in a test are minutes apart from it.
const T0: i64 = 1_700_000_000;

fn new_repo(scratch: &Scratch, name: &str) -> PathBuf {
    let repo = scratch.path.join(name);
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "--quiet"]);
    repo
}

fn tip(repo: &Path, revision: &str) -> String {
    git(repo, &["rev-parse", revision]).trim().to_owned()
}

/// Commits everything in the working tree with `message` at `when`; returns the commit.
fn commit_at(repo: &Path, message: &str, when: i64) -> String {
    let date = format!("@{when} +0000");
    git(repo, &["add", "--all"]);
    git_with(
        repo,
        &[
            ("GIT_AUTHOR_DATE", OsStr::new(&date)),
            ("GIT_COMMITTER_DATE", OsStr::new(&date)),
        ],
        &["commit", "--quiet", "--allow-empty", "--message", message],
    );
    tip(repo, "HEAD")
}

fn all(branch: &str) -> CommitRange {
    CommitRange::All {
        branch: branch.into(),
    }
}

fn ids(page: &CommitPage) -> Vec<String> {
    page.commits
        .iter()
        .map(|commit| commit.id.clone())
        .collect()
}

#[test]
fn a_branch_lists_newest_first_a_page_at_a_time() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "paged");
    let mut made = Vec::new();
    for n in 0..120 {
        write(&repo, "n.txt", n.to_string());
        made.push(commit_at(&repo, &format!("commit {n}"), T0 + n * 60));
    }
    made.reverse();
    let first = page(&repo, &all("main"), 0, 50).unwrap();
    assert_eq!(ids(&first), made[..50]);
    assert_eq!(first.commits[0].subject, "commit 119");
    assert_eq!(first.commits[0].author_time, T0 + 119 * 60);
    assert_eq!(first.commits[0].author_name, "test");
    assert_eq!(first.commits[0].author_email, "test@example.invalid");
    assert!(first.has_more && first.skip == 0);
    let second = page(&repo, &all("main"), 50, 50).unwrap();
    assert_eq!(ids(&second), made[50..100]);
    assert!(second.has_more);
    let third = page(&repo, &all("main"), 100, 50).unwrap();
    assert_eq!(ids(&third), made[100..]);
    assert!(!third.has_more, "the last page says so");
    let root = third.commits.last().unwrap();
    assert!(root.parents.is_empty() && !root.merge);
    assert_eq!(first.commits[0].parents, vec![made[1].clone()]);
    // A page of exactly what is left has nothing after it.
    assert!(!page(&repo, &all("main"), 70, 50).unwrap().has_more);
    // No remote: nothing is measured, nothing is marked.
    assert_eq!(first.pushed_to, None);
    assert!(first.commits.iter().all(|commit| !commit.unpushed));
}

#[test]
fn a_branch_lists_its_own_commits_and_the_history_it_shares_on_demand() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "app");
    write(&repo, "a.txt", "a\n");
    let c1 = commit_at(&repo, "one", T0);
    let c2 = commit_at(&repo, "two", T0 + 60);
    git(&repo, &["branch", "fresh"]);
    git(&repo, &["switch", "--quiet", "-c", "feat/x"]);
    write(&repo, "x.txt", "x\n");
    let x1 = commit_at(&repo, "x one", T0 + 120);
    let x2 = commit_at(&repo, "x two", T0 + 240);
    git(&repo, &["switch", "--quiet", "main"]);
    let c3 = commit_at(&repo, "main moves on", T0 + 180);
    let base = "refs/heads/main".to_owned();
    let own = |branch: &str| CommitRange::Own {
        branch: branch.into(),
        base: base.clone(),
    };
    let shared = |branch: &str| CommitRange::Shared {
        branch: branch.into(),
        base: base.clone(),
    };

    let mine = page(&repo, &own("feat/x"), 0, 50).unwrap();
    assert_eq!(ids(&mine), [x2.clone(), x1.clone()]);
    assert!(!mine.has_more);
    // What it shares with main: from where they meet down, not main's newer commit.
    let earlier = page(&repo, &shared("feat/x"), 0, 50).unwrap();
    assert_eq!(ids(&earlier), [c2.clone(), c1.clone()]);
    // Paged like any other part.
    let one = page(&repo, &shared("feat/x"), 0, 1).unwrap();
    assert_eq!((ids(&one), one.has_more), (vec![c2.clone()], true));

    // Created at main and never committed to: nothing of its own, all of it shared.
    let nothing = page(&repo, &own("fresh"), 0, 50).unwrap();
    assert!(nothing.commits.is_empty() && !nothing.has_more);
    assert_eq!(
        ids(&page(&repo, &shared("fresh"), 0, 50).unwrap()),
        [c2.clone(), c1.clone()]
    );

    // The base's own list: everything it reaches.
    assert_eq!(
        ids(&page(&repo, &all("main"), 0, 50).unwrap()),
        [c3, c2, c1]
    );

    // A branch that shares nothing with the base has no shared part, and that is no error.
    git(&repo, &["switch", "--quiet", "--orphan", "lone"]);
    write(&repo, "lone.txt", "lone\n");
    commit_at(&repo, "alone", T0 + 300);
    let lone = page(&repo, &shared("lone"), 0, 50).unwrap();
    assert!(lone.commits.is_empty() && !lone.has_more);
    assert_eq!(page(&repo, &own("lone"), 0, 50).unwrap().commits.len(), 1);
}

fn changes(repo: &Path, target: &DiffTarget) -> Vec<String> {
    diff::list_changes(repo, target)
        .unwrap()
        .into_iter()
        .map(|file| format!("{:?} {}", file.status, file.path))
        .collect()
}

fn streamed(repo: &Path, target: &DiffTarget) -> String {
    let mut bytes = Vec::new();
    diff::stream_patch(repo, target, PatchStreamOptions::default(), |batch| {
        bytes.extend_from_slice(batch);
        true
    })
    .unwrap();
    String::from_utf8(bytes).unwrap()
}

/// main: a root commit with a.txt, then `side` (s.txt) merged into main (which added m.txt
/// meanwhile) by a merge commit. Returns the root, main's commit before the merge, and the
/// merge.
fn merged(scratch: &Scratch) -> (PathBuf, String, String, String) {
    let repo = new_repo(scratch, "merged");
    write(&repo, "a.txt", "one\ntwo\n");
    let root = commit_at(&repo, "first", T0);
    git(&repo, &["switch", "--quiet", "-c", "side"]);
    write(&repo, "s.txt", "side\n");
    commit_at(&repo, "side work", T0 + 60);
    git(&repo, &["switch", "--quiet", "main"]);
    write(&repo, "m.txt", "main\n");
    let before = commit_at(&repo, "main work", T0 + 120);
    let date = format!("@{} +0000", T0 + 180);
    git_with(
        &repo,
        &[
            ("GIT_AUTHOR_DATE", OsStr::new(&date)),
            ("GIT_COMMITTER_DATE", OsStr::new(&date)),
        ],
        &[
            "merge",
            "--quiet",
            "--no-ff",
            "--no-edit",
            "-m",
            "Merge side",
            "side",
        ],
    );
    let merge = tip(&repo, "HEAD");
    (repo, root, before, merge)
}

#[test]
fn a_merge_is_marked_and_shows_what_it_brought_against_its_first_parent() {
    let scratch = scratch();
    let (repo, root, before, merge) = merged(&scratch);
    let listed = page(&repo, &all("main"), 0, 50).unwrap();
    let top = &listed.commits[0];
    assert_eq!(top.id, merge);
    assert!(top.merge);
    assert_eq!(top.parents.len(), 2);
    assert_eq!(top.parents[0], before);
    assert_eq!(
        listed.commits.iter().filter(|commit| commit.merge).count(),
        1
    );

    let target = DiffTarget::Commit { id: merge.clone() };
    assert_eq!(changes(&repo, &target), ["Added s.txt"]);
    let patch = streamed(&repo, &target);
    assert!(
        patch.contains("+side") && !patch.contains("m.txt"),
        "{patch}"
    );
    let one = String::from_utf8(diff::patch(&repo, &target, Some("s.txt"), None).unwrap()).unwrap();
    assert!(one.contains("+side"));
    // A commit never changes: its fingerprint neither.
    let print = diff::fingerprint(&repo, &target).unwrap();
    assert_eq!(diff::fingerprint(&repo, &target).unwrap(), print);
    assert_ne!(
        diff::fingerprint(&repo, &DiffTarget::Commit { id: root.clone() }).unwrap(),
        print
    );
    // A short id names the same commit.
    assert_eq!(
        changes(
            &repo,
            &DiffTarget::Commit {
                id: merge[..10].to_owned()
            }
        ),
        ["Added s.txt"]
    );
}

#[test]
fn the_first_commit_is_compared_with_nothing() {
    let scratch = scratch();
    let (repo, root, _, _) = merged(&scratch);
    let target = DiffTarget::Commit { id: root };
    assert_eq!(changes(&repo, &target), ["Added a.txt"]);
    let patch = streamed(&repo, &target);
    assert!(
        patch.contains("new file mode") && patch.contains("+one\n+two\n"),
        "{patch}"
    );
    assert!(
        diff::list_changes(&repo, &target)
            .unwrap()
            .iter()
            .all(|file| file.status == ChangeStatus::Added)
    );
}

#[test]
fn text_that_is_not_utf8_is_read_with_replacement_characters() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "latin");
    write(&repo, "a.txt", "a\n");
    let parent = commit_at(&repo, "plain", T0);
    // A Latin-1 name and message, as an old tool would have written them. `git commit` would
    // turn them into UTF-8 (it takes bytes that are not UTF-8 for Latin-1), so the commit is
    // made by hand.
    let tree = tip(&repo, "HEAD^{tree}");
    let mut raw = format!("tree {tree}\nparent {parent}\n").into_bytes();
    raw.extend_from_slice(b"author Ren\xe9 Latin <latin@example.invalid> 1700000060 +0000\n");
    raw.extend_from_slice(b"committer test <test@example.invalid> 1700000060 +0000\n\n");
    raw.extend_from_slice(b"Caf\xe9 fix\n\nIn the caf\xe9 module.\n");
    let file = scratch.path.join("commit");
    std::fs::write(&file, raw).unwrap();
    let latin = git(
        &repo,
        &["hash-object", "-t", "commit", "-w", &path_text(&file)],
    )
    .trim()
    .to_owned();
    git(&repo, &["update-ref", "refs/heads/main", &latin]);

    let listed = page(&repo, &all("main"), 0, 50).unwrap();
    assert_eq!(listed.commits.len(), 2, "the whole page, not a failure");
    let read = &listed.commits[0];
    assert_eq!(read.id, latin);
    assert_eq!(read.author_name, "Ren\u{fffd} Latin");
    assert_eq!(read.subject, "Caf\u{fffd} fix");
    assert_eq!(read.body_preview, "In the caf\u{fffd} module.");
    assert_eq!(listed.commits[1].subject, "plain");
    let one = details(&repo, &latin, None).unwrap();
    assert_eq!(one.summary.author_name, "Ren\u{fffd} Latin");
    assert_eq!(one.message, "Caf\u{fffd} fix\n\nIn the caf\u{fffd} module.");
}

#[test]
fn messages_are_split_into_a_subject_and_a_body_and_kept_small_in_a_page() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "messages");
    write(&repo, "a.txt", "a\n");
    let paragraphs =
        "Fix the thing\nacross two lines\n\nFirst paragraph,\nstill first.\n\nSecond paragraph.";
    let several = commit_at(&repo, paragraphs, T0);
    let long_subject = "s".repeat(400);
    let body: String = (0..100).map(|n| format!("line {n}\n")).collect();
    let long = commit_at(&repo, &format!("{long_subject}\n\n{body}"), T0 + 60);
    let huge_body = "word ".repeat(16 * 1024);
    let huge = commit_at(&repo, &format!("huge\n\n{huge_body}"), T0 + 120);
    let subject_only = commit_at(&repo, "only a subject", T0 + 180);

    let listed = page(&repo, &all("main"), 0, 50).unwrap();
    let by_id = |id: &str| {
        listed
            .commits
            .iter()
            .find(|commit| commit.id == id)
            .unwrap()
    };
    let first = by_id(&several);
    assert_eq!(first.subject, "Fix the thing across two lines");
    assert_eq!(
        first.body_preview,
        "First paragraph,\nstill first.\n\nSecond paragraph."
    );
    assert!(!first.subject_cut && !first.body_cut);
    let cut = by_id(&long);
    assert!(cut.subject_cut);
    assert_eq!(cut.subject.chars().count(), SUBJECT_CHARS);
    assert!(cut.body_cut);
    assert_eq!(cut.body_preview.lines().count(), PREVIEW_LINES);
    let big = by_id(&huge);
    assert!(big.body_cut && big.body_preview.chars().count() <= PREVIEW_CHARS);
    let bare = by_id(&subject_only);
    assert_eq!((bare.body_preview.as_str(), bare.body_cut), ("", false));
    // However long the messages, the page stays small.
    let json = serde_json::to_string(&listed).unwrap();
    assert!(json.len() < 8 * 1024, "{} bytes", json.len());

    // The whole message is one commit away.
    let whole = details(&repo, &several, None).unwrap();
    assert_eq!(whole.message, paragraphs);
    assert!(!whole.message_cut);
    let long_whole = details(&repo, &long, None).unwrap();
    assert!(long_whole.message.ends_with("line 99"));
    let huge_whole = details(&repo, &huge, None).unwrap();
    assert!(huge_whole.message_cut);
    assert!(huge_whole.message.len() <= MESSAGE_BYTES);
}

/// A repository with a remote and branches in each situation a push preview knows:
/// - `main`: pushed with no upstream set, then one more commit (`m3`);
/// - `feat/pushed`: pushed under its own name and following it, then one more (`p2`);
/// - `feat/from-origin`: made from `origin/main` and following it, two commits (`f1`, `f2`);
/// - `feat/none`: made from local main, no upstream, one commit (`n1`).
struct Upstreams {
    scratch: Scratch,
    repo: PathBuf,
    c: [String; 2],
    m3: String,
    p: [String; 2],
    f: [String; 2],
    n1: String,
}

fn upstreams() -> Upstreams {
    let scratch = scratch();
    let repo = new_repo(&scratch, "app");
    write(&repo, "a.txt", "a\n");
    let c1 = commit_at(&repo, "one", T0);
    let c2 = commit_at(&repo, "two", T0 + 60);
    let origin = scratch.path.join("origin.git");
    git(
        &scratch.path,
        &["init", "--quiet", "--bare", &path_text(&origin)],
    );
    git(&repo, &["remote", "add", "origin", &path_text(&origin)]);
    git(&repo, &["push", "--quiet", "origin", "main"]);
    git(&repo, &["switch", "--quiet", "-c", "feat/pushed"]);
    write(&repo, "p.txt", "1\n");
    let p1 = commit_at(&repo, "pushed one", T0 + 120);
    git(
        &repo,
        &["push", "--quiet", "--set-upstream", "origin", "feat/pushed"],
    );
    write(&repo, "p.txt", "2\n");
    let p2 = commit_at(&repo, "pushed two", T0 + 180);
    git(
        &repo,
        &[
            "switch",
            "--quiet",
            "-c",
            "feat/from-origin",
            "--track",
            "origin/main",
        ],
    );
    write(&repo, "f.txt", "1\n");
    let f1 = commit_at(&repo, "from origin one", T0 + 240);
    write(&repo, "f.txt", "2\n");
    let f2 = commit_at(&repo, "from origin two", T0 + 300);
    git(&repo, &["switch", "--quiet", "-c", "feat/none", "main"]);
    write(&repo, "n.txt", "1\n");
    let n1 = commit_at(&repo, "no upstream", T0 + 360);
    git(&repo, &["switch", "--quiet", "main"]);
    write(&repo, "m.txt", "3\n");
    let m3 = commit_at(&repo, "main three", T0 + 420);
    Upstreams {
        scratch,
        repo,
        c: [c1, c2],
        m3,
        p: [p1, p2],
        f: [f1, f2],
        n1,
    }
}

fn unpushed(repo: &Path, branch: &str) -> (Vec<String>, Option<PushTarget>) {
    let listed = page(repo, &all(branch), 0, 50).unwrap();
    let marked = listed
        .commits
        .iter()
        .filter(|commit| commit.unpushed)
        .map(|commit| commit.id.clone())
        .collect();
    (marked, listed.pushed_to)
}

/// What the push operation's preview says it would send.
fn push_would_send(repo: &Path, branch: &str) -> usize {
    let preview = operations::preview(
        &Context::current(),
        repo,
        &Operation::Push {
            branch: branch.into(),
        },
        None,
    )
    .unwrap();
    preview.expected.push.unwrap().unpushed as usize
}

fn target(kind: PushTargetKind, name: &str) -> Option<PushTarget> {
    Some(PushTarget {
        kind,
        name: name.into(),
    })
}

#[test]
fn unpushed_means_what_a_push_would_send_whatever_the_branch_follows() {
    let sample = upstreams();
    let repo = &sample.repo;
    assert_eq!(
        unpushed(repo, "feat/pushed"),
        (
            vec![sample.p[1].clone()],
            target(PushTargetKind::Upstream, "origin/feat/pushed")
        )
    );
    // Following origin/main is not being pushed: its own commits are not on the remote, the
    // ones it shares with origin/main are.
    assert_eq!(
        unpushed(repo, "feat/from-origin"),
        (
            vec![sample.f[1].clone(), sample.f[0].clone()],
            target(PushTargetKind::Remote, "origin")
        )
    );
    assert_eq!(
        unpushed(repo, "feat/none"),
        (
            vec![sample.n1.clone()],
            target(PushTargetKind::Remote, "origin")
        )
    );
    assert_eq!(
        unpushed(repo, "main"),
        (
            vec![sample.m3.clone()],
            target(PushTargetKind::Remote, "origin")
        )
    );
    let shared = page(
        repo,
        &CommitRange::Shared {
            branch: "feat/from-origin".into(),
            base: "refs/remotes/origin/main".into(),
        },
        0,
        50,
    )
    .unwrap();
    assert_eq!(ids(&shared), [sample.c[1].clone(), sample.c[0].clone()]);
    assert!(shared.commits.iter().all(|commit| !commit.unpushed));

    for branch in ["feat/pushed", "feat/from-origin", "feat/none", "main"] {
        assert_eq!(
            unpushed(repo, branch).0.len(),
            push_would_send(repo, branch),
            "{branch}: the list and the push preview agree"
        );
    }

    // Its upstream deleted on the remote: then anything of the remote's counts, and its first
    // commit is on none of them any more.
    git(
        repo,
        &["push", "--quiet", "origin", "--delete", "feat/pushed"],
    );
    let (marked, pushed_to) = unpushed(repo, "feat/pushed");
    assert_eq!(marked, [sample.p[1].clone(), sample.p[0].clone()]);
    assert_eq!(pushed_to, target(PushTargetKind::Remote, "origin"));
    assert_eq!(marked.len(), push_would_send(repo, "feat/pushed"));

    // One commit at a time, for its own view.
    let one = details(repo, &sample.f[0], Some("feat/from-origin")).unwrap();
    assert!(one.summary.unpushed);
    assert_eq!(one.pushed_to, target(PushTargetKind::Remote, "origin"));
    let shared_one = details(repo, &sample.c[0], Some("feat/from-origin")).unwrap();
    assert!(!shared_one.summary.unpushed);
    assert_eq!(details(repo, &sample.c[0], None).unwrap().pushed_to, None);
    drop(sample.scratch);
}

#[test]
fn with_several_remotes_and_none_chosen_any_remote_counts() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "app");
    write(&repo, "a.txt", "a\n");
    let first = commit_at(&repo, "one", T0);
    for name in ["alpha", "beta"] {
        let bare = scratch.path.join(format!("{name}.git"));
        git(
            &scratch.path,
            &["init", "--quiet", "--bare", &path_text(&bare)],
        );
        git(&repo, &["remote", "add", name, &path_text(&bare)]);
    }
    git(&repo, &["push", "--quiet", "beta", "main"]);
    let second = commit_at(&repo, "two", T0 + 60);
    let (marked, pushed_to) = unpushed(&repo, "main");
    assert_eq!(marked, [second]);
    assert_eq!(pushed_to, target(PushTargetKind::AnyRemote, "any remote"));
    // remote.pushDefault chooses one: alpha has nothing.
    git(&repo, &["config", "remote.pushDefault", "alpha"]);
    let (marked, pushed_to) = unpushed(&repo, "main");
    assert_eq!(marked.len(), 2);
    assert!(marked.contains(&first));
    assert_eq!(pushed_to, target(PushTargetKind::Remote, "alpha"));
}

#[test]
fn names_that_look_like_options_and_things_that_are_not_commits_are_refused() {
    let scratch = scratch();
    let (repo, _, _, _) = merged(&scratch);
    let refused = |target: DiffTarget| {
        matches!(
            diff::list_changes(&repo, &target),
            Err(GitError::Invalid(_))
        )
    };
    assert!(refused(DiffTarget::Commit {
        id: "--output=/tmp/x".into()
    }));
    assert!(refused(DiffTarget::Commit {
        id: tip(&repo, "HEAD^{tree}")
    }));
    assert!(refused(DiffTarget::Commit {
        id: "0123456789abcdef0123456789abcdef01234567".into()
    }));
    assert!(matches!(
        details(&repo, "-p", None),
        Err(GitError::Invalid(_))
    ));
    assert!(matches!(
        page(&repo, &all("-x"), 0, 50),
        Err(GitError::Invalid(_))
    ));
    assert!(matches!(
        page(
            &repo,
            &CommitRange::Own {
                branch: "main".into(),
                base: "--all".into()
            },
            0,
            50
        ),
        Err(GitError::Invalid(_))
    ));
    assert!(matches!(
        list_key(&repo, "main", Some("--all")),
        Err(GitError::Invalid(_))
    ));
    assert!(page(&repo, &all("no-such-branch"), 0, 50).is_err());
}

/// Every file under `dir`, with its size and modification time.
fn files(dir: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
    let mut found = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(next) = stack.pop() {
        for entry in std::fs::read_dir(&next).unwrap() {
            let entry = entry.unwrap();
            let metadata = entry.metadata().unwrap();
            if metadata.is_dir() {
                stack.push(entry.path());
            } else {
                found.insert(entry.path(), (metadata.len(), metadata.modified().unwrap()));
            }
        }
    }
    found
}

#[test]
fn listing_commits_and_reading_one_write_nothing_in_the_repository() {
    let sample = upstreams();
    let repo = &sample.repo;
    git(
        repo,
        &["merge", "--quiet", "--no-ff", "--no-edit", "feat/none"],
    );
    let merge = tip(repo, "HEAD");
    let root = sample.c[0].clone();
    // Uncommitted edits too: a read must not refresh the index over them.
    write(repo, "a.txt", "edited\n");
    let before = files(&repo.join(".git"));
    // Past the moment git would notice the index and the files differ in time.
    std::thread::sleep(std::time::Duration::from_millis(1100));

    let base = "refs/remotes/origin/main".to_owned();
    for branch in ["main", "feat/pushed", "feat/from-origin", "feat/none"] {
        for range in [
            all(branch),
            CommitRange::Own {
                branch: branch.into(),
                base: base.clone(),
            },
            CommitRange::Shared {
                branch: branch.into(),
                base: base.clone(),
            },
        ] {
            page(repo, &range, 0, 50).unwrap();
            page(repo, &range, 1, 1).unwrap();
        }
        list_key(repo, branch, Some(&base)).unwrap();
        list_key(repo, branch, None).unwrap();
    }
    for id in [&merge, &root] {
        details(repo, id, Some("main")).unwrap();
        let target = DiffTarget::Commit { id: id.clone() };
        diff::list_changes(repo, &target).unwrap();
        streamed(repo, &target);
        diff::patch(repo, &target, None, None).unwrap();
        diff::fingerprint(repo, &target).unwrap();
    }
    assert_eq!(files(&repo.join(".git")), before);
}

#[test]
fn the_list_key_follows_the_tips_a_list_depends_on_and_nothing_else() {
    let sample = upstreams();
    let repo = &sample.repo;
    let base = Some("refs/remotes/origin/main");
    let key = |branch: &str| list_key(repo, branch, base).unwrap();
    let pushed = key("feat/pushed");
    let none = key("feat/none");
    assert_eq!(key("feat/pushed"), pushed, "asking again changes nothing");

    // A file edited, another branch committed to: the same.
    write(repo, "a.txt", "edited\n");
    assert_eq!(key("feat/pushed"), pushed);
    git(repo, &["stash", "--quiet"]);
    git(repo, &["switch", "--quiet", "feat/from-origin"]);
    write(repo, "f.txt", "3\n");
    commit_at(repo, "from origin three", T0 + 500);
    assert_eq!(key("feat/pushed"), pushed);

    // The branch itself moving.
    git(repo, &["switch", "--quiet", "feat/pushed"]);
    write(repo, "p.txt", "3\n");
    commit_at(repo, "pushed three", T0 + 560);
    let moved = key("feat/pushed");
    assert_ne!(moved, pushed);
    // Its upstream moving (pushed).
    git(repo, &["push", "--quiet", "origin", "feat/pushed"]);
    let after_push = key("feat/pushed");
    assert_ne!(after_push, moved);
    // The base moving.
    git(repo, &["switch", "--quiet", "main"]);
    git(repo, &["push", "--quiet", "origin", "main"]);
    assert_ne!(key("feat/pushed"), after_push);
    // A branch that follows no upstream of its own: any branch of origin may hold its commits.
    assert_ne!(key("feat/none"), none);
    // The base's own list (no base): its tip and its push target only.
    let main = list_key(repo, "main", None).unwrap();
    assert_eq!(list_key(repo, "main", None).unwrap(), main);
}

#[test]
fn log_output_with_a_field_too_few_is_an_error_not_a_wrong_page() {
    assert!(parse_log(b"").unwrap().is_empty());
    assert!(matches!(
        parse_log(b"0123456789012345678901234567890123456789\0\0a\0b\0"),
        Err(GitError::Unparsed(_))
    ));
}
