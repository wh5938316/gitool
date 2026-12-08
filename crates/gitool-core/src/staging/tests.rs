//! Staging against real git in synthetic repositories under the temporary folder. Every
//! repository sets its own identity; nothing reads the developer's configuration (see
//! `guard`). Expected index contents come from git itself (`git add`, `git apply --cached`)
//! or from HEAD, never from the code under test.

use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use super::*;
use crate::diff::{self, DiffTarget, PatchStreamOptions};
use crate::operations::{
    self, Cancel, Context, IndexAction, Limits, Operation, Outcome, RunEvent, RunResult,
};
use crate::testing::{Scratch, git, scratch, write};

// ---------------------------------------------------------------------------------------
// Fixtures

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

/// A repository at `<scratch>/<name>` with its own identity and no signing.
fn new_repo(scratch: &Scratch, name: &str) -> PathBuf {
    let repo = scratch.path.join(name);
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "--quiet"]);
    git(&repo, &["config", "user.name", "Stage Test"]);
    git(&repo, &["config", "user.email", "stage@example.invalid"]);
    git(&repo, &["config", "commit.gpgsign", "false"]);
    // No packing of loose objects in the background after a commit while a test copies the
    // repository or watches its files.
    git(&repo, &["config", "maintenance.auto", "false"]);
    git(&repo, &["config", "gc.auto", "0"]);
    repo
}

fn commit(repo: &Path, message: &str) {
    git(repo, &["add", "--all"]);
    git(repo, &["commit", "--quiet", "--allow-empty", "-m", message]);
}

/// git's stdout as bytes (file contents need not be UTF-8).
fn git_bytes(repo: &Path, args: &[&str]) -> Vec<u8> {
    let output = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

/// What the index holds for `path`: `mode oid` (or nothing).
fn index_entry(repo: &Path, path: &str) -> String {
    let raw = git_bytes(repo, &["ls-files", "--stage", "-z", "--", path]);
    let text = String::from_utf8_lossy(&raw);
    text.split('\0')
        .next()
        .and_then(|entry| entry.split_once('\t'))
        .map(|(meta, _)| {
            let parts: Vec<&str> = meta.split(' ').collect();
            format!("{} {}", parts[0], parts[1])
        })
        .unwrap_or_default()
}

fn index_content(repo: &Path, path: &str) -> Vec<u8> {
    git_bytes(repo, &["cat-file", "blob", &format!(":{path}")])
}

fn head_content(repo: &Path, path: &str) -> Vec<u8> {
    git_bytes(repo, &["cat-file", "blob", &format!("HEAD:{path}")])
}

fn head_entry(repo: &Path, path: &str) -> String {
    let raw = git_bytes(repo, &["ls-tree", "-z", "HEAD", "--", path]);
    let text = String::from_utf8_lossy(&raw);
    text.split('\0')
        .next()
        .and_then(|entry| entry.split_once('\t'))
        .map(|(meta, _)| {
            let parts: Vec<&str> = meta.split(' ').collect();
            format!("{} {}", parts[0], parts[2])
        })
        .unwrap_or_default()
}

/// The entry `git add` makes of `path`, found in a copy of the repository so that the one
/// under test is not touched.
fn git_add_entry(scratch: &Scratch, repo: &Path, path: &str) -> String {
    let copy = scratch.path.join(format!(
        "add-copy-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let status = Command::new("cp")
        .arg("-Rp")
        .arg(repo)
        .arg(&copy)
        .status()
        .unwrap();
    assert!(status.success());
    git(&copy, &["add", "--all", "--", path]);
    let entry = index_entry(&copy, path);
    std::fs::remove_dir_all(&copy).unwrap();
    entry
}

fn read(repo: &Path) -> Uncommitted {
    uncommitted_in(None, repo).unwrap()
}

fn file<'a>(state: &'a Uncommitted, path: &str) -> &'a UncommittedFile {
    state
        .files
        .iter()
        .find(|file| file.path == path && !file.untracked)
        .or_else(|| state.files.iter().find(|file| file.path == path))
        .unwrap_or_else(|| panic!("{path} is not in {:?}", state.files))
}

fn pick(state: &Uncommitted, path: &str, pick: Pick) -> FilePick {
    FilePick {
        path: path.to_owned(),
        fingerprint: file(state, path).fingerprint.clone(),
        pick,
    }
}

fn lines(spans: &[(Side, u32, u32)]) -> Pick {
    Pick::Lines {
        spans: spans
            .iter()
            .map(|&(side, first, last)| LineSpan { side, first, last })
            .collect(),
        mode: false,
    }
}

fn run_now(repo: &Path, operation: &Operation) -> (RunResult, Vec<RunEvent>) {
    let mut events = Vec::new();
    let result = operations::run_now(&context(), repo, operation, &mut |event| {
        events.push(event);
    });
    (result, events)
}

fn stage(repo: &Path, picks: Vec<FilePick>) -> RunResult {
    run_now(repo, &Operation::Stage { files: picks }).0
}

fn unstage(repo: &Path, picks: Vec<FilePick>) -> RunResult {
    run_now(repo, &Operation::Unstage { files: picks }).0
}

fn assert_done(result: &RunResult) {
    assert_eq!(result.outcome, Outcome::Done, "{result:#?}");
}

/// Every file of the working tree (not `.git`) with its bytes and permissions.
fn worktree(dir: &Path) -> BTreeMap<String, (Vec<u8>, u32)> {
    fn walk(root: &Path, dir: &Path, into: &mut BTreeMap<String, (Vec<u8>, u32)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if path.file_name().is_some_and(|name| name == ".git") {
                continue;
            }
            let metadata = std::fs::symlink_metadata(&path).unwrap();
            let key = path.strip_prefix(root).unwrap().display().to_string();
            if metadata.file_type().is_symlink() {
                let target = std::fs::read_link(&path).unwrap();
                into.insert(
                    key,
                    (target.into_os_string().into_encoded_bytes(), 0o120_000),
                );
            } else if metadata.is_dir() {
                walk(root, &path, into);
            } else {
                into.insert(
                    key,
                    (std::fs::read(&path).unwrap(), metadata.permissions().mode()),
                );
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(dir, dir, &mut found);
    found
}

/// Every file under `dir` with its size and modification time.
fn files_with_times(dir: &Path) -> BTreeMap<PathBuf, (u64, std::time::SystemTime)> {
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

// ---------------------------------------------------------------------------------------
// The uncommitted diff

#[test]
fn the_uncommitted_diff_is_head_against_the_working_tree_staged_or_not() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "diff");
    write(&repo, "a.txt", "one\ntwo\nthree\n");
    write(&repo, "b.txt", "bee\n");
    commit(&repo, "first");
    write(&repo, "a.txt", "one\nTWO\nthree\n");
    write(&repo, "b.txt", "bee\nmore\n");
    git(&repo, &["add", "b.txt"]);
    write(&repo, "new file.txt", "fresh\n");
    let target = DiffTarget::Uncommitted;
    let listed: Vec<String> = diff::list_changes(&repo, &target)
        .unwrap()
        .into_iter()
        .map(|file| format!("{:?} {}", file.status, file.path))
        .collect();
    assert_eq!(
        listed,
        ["Modified a.txt", "Modified b.txt", "Added new file.txt"]
    );
    let whole = diff::patch(&repo, &target, None, None).unwrap();
    let text = String::from_utf8(whole.clone()).unwrap();
    assert!(text.contains("+TWO") && text.contains("+more") && text.contains("+fresh"));
    // Full ids on every `index` line, the untracked file's too.
    for line in text.lines().filter(|line| line.starts_with("index ")) {
        let ids = line.split(' ').nth(1).unwrap();
        let (old, new) = ids.split_once("..").unwrap();
        assert_eq!((old.len(), new.len()), (40, 40), "{line}");
    }
    let mut streamed = Vec::new();
    diff::stream_patch(
        &repo,
        &target,
        PatchStreamOptions {
            batch_bytes: 16,
            ..PatchStreamOptions::default()
        },
        |batch| {
            streamed.extend_from_slice(batch);
            true
        },
    )
    .unwrap();
    assert_eq!(streamed, whole);
    let one = diff::patch(&repo, &target, Some("b.txt"), None).unwrap();
    assert!(String::from_utf8(one).unwrap().contains("+more"));

    // Staging changes neither the patch nor its fingerprint; editing changes both.
    let before = diff::fingerprint(&repo, &target).unwrap();
    git(&repo, &["add", "a.txt"]);
    assert_eq!(diff::patch(&repo, &target, None, None).unwrap(), whole);
    assert_eq!(diff::fingerprint(&repo, &target).unwrap(), before);
    write(&repo, "a.txt", "one\nTWO!\nthree\n");
    assert_ne!(diff::fingerprint(&repo, &target).unwrap(), before);

    // The user's configuration does not change which lines count as changed or how the patch
    // is printed.
    let plain = diff::patch(&repo, &target, None, None).unwrap();
    git(&repo, &["config", "diff.algorithm", "patience"]);
    git(&repo, &["config", "diff.context", "10"]);
    git(&repo, &["config", "diff.noprefix", "true"]);
    git(&repo, &["config", "diff.suppressBlankEmpty", "true"]);
    git(&repo, &["config", "diff.renames", "copies"]);
    git(&repo, &["config", "diff.external", "false"]);
    assert_eq!(diff::patch(&repo, &target, None, None).unwrap(), plain);
}

#[test]
fn before_the_first_commit_everything_is_compared_with_nothing() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "unborn");
    write(&repo, "staged.txt", "s\n");
    git(&repo, &["add", "staged.txt"]);
    write(&repo, "loose.txt", "l\n");
    let listed: Vec<String> = diff::list_changes(&repo, &DiffTarget::Uncommitted)
        .unwrap()
        .into_iter()
        .map(|file| format!("{:?} {}", file.status, file.path))
        .collect();
    assert_eq!(listed, ["Added staged.txt", "Added loose.txt"]);
    let state = read(&repo);
    assert_eq!(state.head, None);
    assert_eq!(state.branch.as_deref(), Some("main"));
    let staged = file(&state, "staged.txt");
    assert_eq!(staged.staged, Staged::All);
    assert_eq!(staged.whole.as_ref().unwrap().reason, WholeReason::Added);
    let loose = file(&state, "loose.txt");
    assert!(loose.untracked);
    assert_eq!(loose.staged, Staged::None);
    // Staging and unstaging work without a HEAD.
    assert_done(&stage(&repo, vec![pick(&state, "loose.txt", Pick::File)]));
    assert_eq!(index_content(&repo, "loose.txt"), b"l\n");
    let state = read(&repo);
    assert_done(&unstage(
        &repo,
        vec![pick(&state, "staged.txt", Pick::File)],
    ));
    assert_eq!(index_entry(&repo, "staged.txt"), "");
    assert!(repo.join("staged.txt").exists());
}

// ---------------------------------------------------------------------------------------
// What is staged, line by line

#[test]
fn staged_lines_are_read_from_the_real_index() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "lines");
    let old: String = (1..=10).map(|n| format!("line {n}\n")).collect();
    write(&repo, "f.txt", &old);
    commit(&repo, "first");
    // Lines 2 and 7 changed; one line added at the end.
    let new = old
        .replace("line 2\n", "LINE 2\n")
        .replace("line 7\n", "LINE 7\n")
        + "line 11\n";
    write(&repo, "f.txt", &new);
    let state = read(&repo);
    let f = file(&state, "f.txt");
    assert_eq!(f.whole, None);
    assert_eq!(f.staged, Staged::None);
    assert_eq!(
        f.lines,
        Some(LineCounts {
            removed: 2,
            added: 3,
            staged_removed: Some(0),
            staged_added: Some(0)
        })
    );
    // What an agent stages with `git add -p` in a terminal (here: the first change only), read
    // back line by line.
    let partial = old.replace("line 2\n", "LINE 2\n");
    let blob = String::from_utf8(
        Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(["hash-object", "-w", "--stdin"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child.stdin.take().unwrap().write_all(partial.as_bytes())?;
                child.wait_with_output()
            })
            .unwrap()
            .stdout,
    )
    .unwrap();
    git(
        &repo,
        &[
            "update-index",
            "--cacheinfo",
            &format!("100644,{},f.txt", blob.trim()),
        ],
    );
    let state = read(&repo);
    let f = file(&state, "f.txt");
    assert_eq!(f.staged, Staged::Partly);
    assert_eq!(
        f.staged_lines,
        Some(StagedRanges {
            removed: vec![LineRange { first: 2, last: 2 }],
            added: vec![LineRange { first: 2, last: 2 }],
        })
    );
    let whole = staged_lines_in(&repo, "f.txt");
    assert_eq!(&whole.staged, f.staged_lines.as_ref().unwrap());
    assert_eq!(whole.fingerprint, f.fingerprint);
    // Everything staged.
    git(&repo, &["add", "f.txt"]);
    let state = read(&repo);
    assert_eq!(file(&state, "f.txt").staged, Staged::All);
    assert_eq!(file(&state, "f.txt").lines.unwrap().staged_added, Some(3));
}

fn staged_lines_in(repo: &Path, path: &str) -> FileLines {
    staged_lines(repo, path).unwrap()
}

#[test]
fn a_staged_version_that_is_not_a_choice_of_lines_is_whole_file_only() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "unreproducible");
    write(&repo, "f.txt", "a\nb\nc\n");
    commit(&repo, "first");
    // Staged "b" -> "staged", then the file changed that line again.
    write(&repo, "f.txt", "a\nstaged\nc\n");
    git(&repo, &["add", "f.txt"]);
    write(&repo, "f.txt", "a\nlater\nc\n");
    let state = read(&repo);
    let f = file(&state, "f.txt");
    assert_eq!(f.staged, Staged::Partly);
    let whole = f.whole.as_ref().unwrap();
    assert_eq!(whole.reason, WholeReason::Unreproducible);
    assert!(f.lines.unwrap().staged_added.is_none());
    // Lines cannot be staged; the whole file can, and unstaged.
    let refused = stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::New, 2, 2)]))],
    );
    assert!(
        matches!(refused.outcome, Outcome::Refused { .. }),
        "{refused:?}"
    );
    assert!(
        refused.message.contains("only the whole of f.txt"),
        "{}",
        refused.message
    );
    assert_eq!(index_content(&repo, "f.txt"), b"a\nstaged\nc\n");
    assert_done(&unstage(&repo, vec![pick(&state, "f.txt", Pick::File)]));
    assert_eq!(index_entry(&repo, "f.txt"), head_entry(&repo, "f.txt"));
    let state = read(&repo);
    assert_done(&stage(&repo, vec![pick(&state, "f.txt", Pick::File)]));
    assert_eq!(index_content(&repo, "f.txt"), b"a\nlater\nc\n");
}

#[test]
fn staged_changes_the_files_no_longer_show_are_listed_apart() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "hidden");
    write(&repo, "back.txt", "same\n");
    write(&repo, "kept.txt", "kept\n");
    commit(&repo, "first");
    // Staged, then changed back.
    write(&repo, "back.txt", "changed\n");
    git(&repo, &["add", "back.txt"]);
    write(&repo, "back.txt", "same\n");
    // Added, then deleted from the folder.
    write(&repo, "gone.txt", "g\n");
    git(&repo, &["add", "gone.txt"]);
    std::fs::remove_file(repo.join("gone.txt")).unwrap();
    // A deletion staged while the file is still there: shown as the deletion it is, and the
    // file in the folder as untracked.
    git(&repo, &["rm", "--quiet", "--cached", "kept.txt"]);
    let state = read(&repo);
    let hidden: Vec<(&str, ChangeStatus)> = state
        .hidden
        .iter()
        .map(|change| (change.path.as_str(), change.status))
        .collect();
    assert_eq!(
        hidden,
        [
            ("back.txt", ChangeStatus::Modified),
            ("gone.txt", ChangeStatus::Added)
        ]
    );
    let kept: Vec<&UncommittedFile> = state
        .files
        .iter()
        .filter(|file| file.path == "kept.txt")
        .collect();
    assert_eq!(kept.len(), 2);
    assert_eq!(kept[0].status, ChangeStatus::Deleted);
    assert_eq!(kept[0].staged, Staged::All);
    assert!(kept[1].untracked);
    assert_eq!(
        kept[0].fingerprint, kept[1].fingerprint,
        "one path, one state"
    );
    // The commit preview lists every one of them, the hidden ones marked.
    let preview = operations::preview(
        &context(),
        &repo,
        &Operation::Commit { message: None },
        None,
    )
    .unwrap();
    let commit_state = preview.expected.commit.as_ref().unwrap();
    let listed: Vec<(&str, bool)> = commit_state
        .files
        .iter()
        .map(|file| (file.path.as_str(), file.hidden))
        .collect();
    assert_eq!(
        listed,
        [("back.txt", true), ("gone.txt", true), ("kept.txt", false)]
    );
    assert!(
        preview
            .warnings
            .iter()
            .any(|warning| warning.contains("2 staged changes"))
    );
    // A hidden change can be unstaged whole.
    let back = &state.hidden[0];
    assert_done(&unstage(
        &repo,
        vec![FilePick {
            path: back.path.clone(),
            fingerprint: back.fingerprint.clone(),
            pick: Pick::File,
        }],
    ));
    assert_eq!(
        index_entry(&repo, "back.txt"),
        head_entry(&repo, "back.txt")
    );
}

// ---------------------------------------------------------------------------------------
// The three reference checks, on every kind of edge

/// One file to try: HEAD's content and the working tree's.
struct Case {
    path: &'static str,
    old: Vec<u8>,
    new: Vec<u8>,
}

fn cases() -> Vec<Case> {
    let long = "x".repeat(200_000);
    let many: String = (0..300).map(|n| format!("row {}\n", n % 7)).collect();
    let many_new: String = (0..300)
        .map(|n| match n % 11 {
            0 => format!("row {}!\n", n % 7),
            5 => String::new(),
            _ => format!("row {}\n", n % 7),
        })
        .collect::<String>()
        + "row 3\n";
    vec![
        Case {
            path: "no-newline-before.txt",
            old: b"a\nb".to_vec(),
            new: b"a\nb\nc\n".to_vec(),
        },
        Case {
            path: "no-newline-after.txt",
            old: b"a\nb\n".to_vec(),
            new: b"a\nB\nc".to_vec(),
        },
        Case {
            path: "no-newline-either.txt",
            old: b"a\nb".to_vec(),
            new: b"A\nb\nc".to_vec(),
        },
        Case {
            path: "was-empty.txt",
            old: Vec::new(),
            new: b"first\nsecond\n".to_vec(),
        },
        Case {
            path: "now-empty.txt",
            old: b"one\ntwo\n".to_vec(),
            new: Vec::new(),
        },
        Case {
            path: "crlf.txt",
            old: b"a\r\nb\r\nc\r\n".to_vec(),
            new: b"a\r\nB\r\nc\r\nd\r\n".to_vec(),
        },
        Case {
            path: "latin1.txt",
            old: b"caf\xe9\nna\xefve\n".to_vec(),
            new: b"caf\xe9!\nna\xefve\n\xff\xfe\n".to_vec(),
        },
        Case {
            path: "with space \"and quotes\".txt",
            old: b"1\n2\n3\n".to_vec(),
            new: b"1\ntwo\n3\nfour\n".to_vec(),
        },
        Case {
            path: "\u{65b0}\u{6587}\u{4ef6}.txt",
            old: "\u{4e00}\n\u{4e8c}\n".as_bytes().to_vec(),
            new: "\u{4e00}\n\u{4e09}\n".as_bytes().to_vec(),
        },
        Case {
            path: "long-line.txt",
            old: format!("{long}\nshort\n").into_bytes(),
            new: format!("{long}y\nshort\n{long}z\n").into_bytes(),
        },
        Case {
            path: "one-line.txt",
            old: b"only\n".to_vec(),
            new: b"changed\n".to_vec(),
        },
        Case {
            path: "repeats.txt",
            old: many.into_bytes(),
            new: many_new.into_bytes(),
        },
    ]
}

/// Changed line numbers of each side, read from git's own patch (not from this module).
fn changed_lines(repo: &Path, path: &str) -> (Vec<u32>, Vec<u32>) {
    let patch = git_bytes(
        repo,
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--diff-algorithm=myers",
            "--indent-heuristic",
            "-U0",
            "HEAD",
            "--",
            path,
        ],
    );
    let mut removed = Vec::new();
    let mut added = Vec::new();
    let (mut old, mut new) = (0_u32, 0_u32);
    for line in patch.split(|byte| *byte == b'\n') {
        if line.starts_with(b"@@ ") {
            let text = String::from_utf8_lossy(line).into_owned();
            let parts: Vec<&str> = text.split(' ').collect();
            let start =
                |part: &str| -> u32 { part[1..].split(',').next().unwrap().parse().unwrap() };
            let count = |part: &str| -> u32 {
                part[1..]
                    .split(',')
                    .nth(1)
                    .map_or(1, |count| count.parse().unwrap())
            };
            old = start(parts[1]);
            new = start(parts[2]);
            if count(parts[1]) == 0 {
                old += 1;
            }
            if count(parts[2]) == 0 {
                new += 1;
            }
        } else if line.starts_with(b"-") && !line.starts_with(b"--- ") {
            removed.push(old);
            old += 1;
        } else if line.starts_with(b"+") && !line.starts_with(b"+++ ") {
            added.push(new);
            new += 1;
        }
    }
    (removed, added)
}

fn every_line(repo: &Path, path: &str) -> Pick {
    let (removed, added) = changed_lines(repo, path);
    let mut spans: Vec<(Side, u32, u32)> = removed
        .iter()
        .map(|&line| (Side::Old, line, line))
        .collect();
    spans.extend(added.iter().map(|&line| (Side::New, line, line)));
    lines(&spans)
}

#[test]
fn all_lines_is_git_add_no_lines_is_head_and_the_files_never_change() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "reference");
    for case in cases() {
        write(&repo, case.path, &case.old);
    }
    commit(&repo, "first");
    for case in cases() {
        write(&repo, case.path, &case.new);
    }
    let files_before = worktree(&repo);
    for case in cases() {
        let path = case.path;
        // All lines, one by one as the page would name them.
        let state = read(&repo);
        assert_eq!(
            file(&state, path).whole,
            None,
            "{path}: {:?}",
            file(&state, path)
        );
        let result = stage(&repo, vec![pick(&state, path, every_line(&repo, path))]);
        assert_done(&result);
        assert_eq!(
            index_entry(&repo, path),
            git_add_entry(&scratch, &repo, path),
            "{path}: every line staged is what git add stores"
        );
        assert_eq!(file(&read(&repo), path).staged, Staged::All, "{path}");
        // And back: no lines is HEAD's version.
        let state = read(&repo);
        assert_done(&unstage(
            &repo,
            vec![pick(&state, path, every_line(&repo, path))],
        ));
        assert_eq!(index_entry(&repo, path), head_entry(&repo, path), "{path}");
        assert_eq!(file(&read(&repo), path).staged, Staged::None, "{path}");
        // The whole file the same way.
        let state = read(&repo);
        assert_done(&stage(&repo, vec![pick(&state, path, Pick::File)]));
        assert_eq!(
            index_entry(&repo, path),
            git_add_entry(&scratch, &repo, path)
        );
        let state = read(&repo);
        assert_done(&unstage(&repo, vec![pick(&state, path, Pick::File)]));
        assert_eq!(index_entry(&repo, path), head_entry(&repo, path));
    }
    assert_eq!(worktree(&repo), files_before, "no byte of any file changed");
}

#[test]
fn a_line_without_an_end_is_staged_with_what_follows_it_or_not_at_all() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "no-newline");
    write(&repo, "f.txt", "a\nx");
    commit(&repo, "first");
    write(&repo, "f.txt", "a\nx\ny\n");
    let state = read(&repo);
    // -x (no newline) +x +y: "y" alone would follow "x" without a line end.
    let refused = stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::New, 3, 3)]))],
    );
    assert!(matches!(refused.outcome, Outcome::Refused { .. }));
    assert!(
        refused.message.contains("no line end"),
        "{}",
        refused.message
    );
    assert_eq!(index_content(&repo, "f.txt"), b"a\nx");
    assert_done(&stage(
        &repo,
        vec![pick(
            &state,
            "f.txt",
            lines(&[(Side::Old, 2, 2), (Side::New, 2, 2)]),
        )],
    ));
    assert_eq!(index_content(&repo, "f.txt"), b"a\nx\n");
    let state = read(&repo);
    assert_eq!(
        file(&state, "f.txt").staged_lines,
        Some(StagedRanges {
            removed: vec![LineRange { first: 2, last: 2 }],
            added: vec![LineRange { first: 2, last: 2 }],
        })
    );
    assert_done(&stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::New, 3, 3)]))],
    ));
    assert_eq!(index_content(&repo, "f.txt"), b"a\nx\ny\n");
}

#[test]
fn one_side_of_a_changed_line_and_stage_after_stage_then_back() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "steps");
    write(&repo, "f.txt", "1\n2\n3\n4\n5\n");
    commit(&repo, "first");
    write(&repo, "f.txt", "1\ntwo\n3\nfour\n5\nsix\n");
    // Only the removal of "2": the line goes, nothing replaces it.
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::Old, 2, 2)]))],
    ));
    assert_eq!(index_content(&repo, "f.txt"), b"1\n3\n4\n5\n");
    // Then only the addition of "four": "4" stays, "four" comes after it.
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::New, 4, 4)]))],
    ));
    assert_eq!(index_content(&repo, "f.txt"), b"1\n3\n4\nfour\n5\n");
    // Then "six".
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::New, 6, 6)]))],
    ));
    assert_eq!(index_content(&repo, "f.txt"), b"1\n3\n4\nfour\n5\nsix\n");
    let state = read(&repo);
    assert_eq!(
        file(&state, "f.txt").staged_lines,
        Some(StagedRanges {
            removed: vec![LineRange { first: 2, last: 2 }],
            added: vec![
                LineRange { first: 4, last: 4 },
                LineRange { first: 6, last: 6 }
            ],
        })
    );
    // Staging what is staged already changes nothing and runs nothing.
    let (again, events) = run_now(
        &repo,
        &Operation::Stage {
            files: vec![pick(&state, "f.txt", lines(&[(Side::New, 6, 6)]))],
        },
    );
    assert_done(&again);
    assert!(again.steps.is_empty() && events.is_empty(), "{again:?}");
    // Unstage the removal of "2" again.
    assert_done(&unstage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::Old, 2, 2)]))],
    ));
    assert_eq!(index_content(&repo, "f.txt"), b"1\n2\n3\n4\nfour\n5\nsix\n");
    // A line that is not a changed line of that side is refused.
    let state = read(&repo);
    let refused = stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::Old, 3, 3)]))],
    );
    assert!(
        refused
            .message
            .contains("line 3 of f.txt is not a removed line"),
        "{}",
        refused.message
    );
    let refused = stage(
        &repo,
        vec![pick(&state, "f.txt", lines(&[(Side::New, 1, 2)]))],
    );
    assert!(
        refused
            .message
            .contains("line 1 of f.txt is not an added line"),
        "{}",
        refused.message
    );
}

// ---------------------------------------------------------------------------------------
// Filters

#[test]
fn filters_apply_as_git_add_applies_them() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "filters");
    write(
        &repo,
        ".gitattributes",
        "*.eol text eol=crlf\n*.up filter=upper\n",
    );
    git(&repo, &["config", "filter.upper.clean", "tr a-z A-Z"]);
    git(&repo, &["config", "filter.upper.smudge", "cat"]);
    write(&repo, "auto.txt", "a\nb\nc\n");
    write(&repo, "file.eol", "a\nb\nc\n");
    write(&repo, "file.up", "A\nB\nC\n");
    commit(&repo, "first");
    git(&repo, &["config", "core.autocrlf", "true"]);
    // The working tree in the platform's other line ends, and a filter's raw input.
    write(&repo, "auto.txt", "a\r\nB\r\nc\r\nd\r\n");
    write(&repo, "file.eol", "a\r\nb\r\nC\r\n");
    write(&repo, "file.up", "a\nb\nc\nd\n");
    let files_before = worktree(&repo);
    for path in ["auto.txt", "file.eol", "file.up"] {
        let state = read(&repo);
        let f = file(&state, path);
        assert_eq!(f.whole, None, "{path}: {f:?}");
        assert_done(&stage(
            &repo,
            vec![pick(&state, path, every_line(&repo, path))],
        ));
        assert_eq!(
            index_entry(&repo, path),
            git_add_entry(&scratch, &repo, path),
            "{path}"
        );
        let state = read(&repo);
        assert_done(&unstage(
            &repo,
            vec![pick(&state, path, every_line(&repo, path))],
        ));
        assert_eq!(index_entry(&repo, path), head_entry(&repo, path), "{path}");
    }
    // Part of a file: in git's form (LF, filtered), never the working tree's bytes.
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(&state, "auto.txt", lines(&[(Side::New, 4, 4)]))],
    ));
    assert_eq!(index_content(&repo, "auto.txt"), b"a\nb\nc\nd\n");
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(&state, "file.up", lines(&[(Side::New, 4, 4)]))],
    ));
    assert_eq!(index_content(&repo, "file.up"), b"A\nB\nC\nD\n");
    assert_eq!(worktree(&repo), files_before);
}

// ---------------------------------------------------------------------------------------
// Random choices against git apply

/// A small deterministic generator (xorshift), so a failure can be run again.
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, limit: u64) -> u64 {
        self.next() % limit
    }
}

/// Random text from few distinct lines, so that equal lines on both sides are common.
fn random_text(random: &mut Random, lines: u64) -> String {
    let mut text: String = (0..lines)
        .map(|_| match random.below(6) {
            0 => "\n".to_owned(),
            1 => "}\n".to_owned(),
            n => format!("line {}\n", random.below(4 + n)),
        })
        .collect();
    if random.below(5) == 0 {
        text.pop();
    }
    text
}

fn random_edit(random: &mut Random, old: &str) -> String {
    let mut lines: Vec<String> = old.split_inclusive('\n').map(str::to_owned).collect();
    for _ in 0..1 + random.below(6) {
        let at = random.below(lines.len() as u64 + 1) as usize;
        match random.below(3) {
            0 if at < lines.len() => {
                lines.remove(at);
            }
            1 if at < lines.len() => lines[at] = format!("edited {}\n", random.below(5)),
            _ => lines.insert(at, format!("new {}\n", random.below(5))),
        }
    }
    let mut text = lines.concat();
    if random.below(4) == 0 && text.ends_with('\n') {
        text.pop();
    }
    text
}

/// The staged lines a file reports, as line numbers of each side.
fn reported(file: &UncommittedFile, removed: &[u32], added: &[u32]) -> (Vec<u32>, Vec<u32>) {
    match (&file.staged, &file.staged_lines) {
        (_, Some(ranges)) => {
            let expand = |runs: &[LineRange]| -> Vec<u32> {
                runs.iter().flat_map(|run| run.first..=run.last).collect()
            };
            (expand(&ranges.removed), expand(&ranges.added))
        }
        (Staged::All, None) => (removed.to_vec(), added.to_vec()),
        _ => (Vec::new(), Vec::new()),
    }
}

/// The index content `git apply --cached` makes from HEAD with the chosen lines, the way
/// `git add -p`'s edit does it: unchosen removed lines become context, unchosen added lines
/// are dropped. The patch is git's own with the whole file as context.
fn applied_by_git(
    scratch: &Scratch,
    repo: &Path,
    path: &str,
    removed: &[u32],
    added: &[u32],
) -> Option<Vec<u8>> {
    let patch = git_bytes(
        repo,
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--diff-algorithm=myers",
            "--indent-heuristic",
            "-U100000",
            "HEAD",
            "--",
            path,
        ],
    );
    let mut edited = Vec::new();
    let (mut old, mut new) = (0_u32, 0_u32);
    let mut in_hunk = false;
    let mut last_kept = true;
    let body = patch.strip_suffix(b"\n").unwrap_or(&patch);
    for line in body.split(|byte| *byte == b'\n') {
        if line.starts_with(b"@@ ") {
            let text = String::from_utf8_lossy(line).into_owned();
            let parts: Vec<&str> = text.split(' ').collect();
            let start =
                |part: &str| -> u32 { part[1..].split(',').next().unwrap().parse().unwrap() };
            old = start(parts[1]).max(1);
            new = start(parts[2]).max(1);
            in_hunk = true;
            edited.extend_from_slice(line);
            edited.push(b'\n');
            continue;
        }
        if !in_hunk {
            edited.extend_from_slice(line);
            edited.push(b'\n');
            continue;
        }
        match line.first() {
            Some(b'-') => {
                if removed.contains(&old) {
                    edited.extend_from_slice(line);
                } else {
                    edited.push(b' ');
                    edited.extend_from_slice(&line[1..]);
                }
                edited.push(b'\n');
                old += 1;
                last_kept = true;
            }
            Some(b'+') => {
                last_kept = added.contains(&new);
                if last_kept {
                    edited.extend_from_slice(line);
                    edited.push(b'\n');
                }
                new += 1;
            }
            Some(b'\\') => {
                if last_kept {
                    edited.extend_from_slice(line);
                    edited.push(b'\n');
                }
            }
            _ => {
                edited.extend_from_slice(line);
                edited.push(b'\n');
                old += 1;
                new += 1;
                last_kept = true;
            }
        }
    }
    // Apply with an index of its own that starts as HEAD's (the repository's index is left
    // alone; the blobs git apply writes are harmless in a test repository).
    let index = scratch.path.join("oracle.index");
    let _ = std::fs::remove_file(&index);
    let with_index = |args: &[&str]| {
        Command::new("git")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_INDEX_FILE", &index)
            .arg("-C")
            .arg(repo)
            .args(args)
            .output()
            .unwrap()
    };
    assert!(with_index(&["read-tree", "HEAD"]).status.success());
    let patch_file = scratch.path.join("edited.patch");
    std::fs::write(&patch_file, &edited).unwrap();
    let applied = with_index(&[
        "apply",
        "--cached",
        "--recount",
        "--whitespace=nowarn",
        patch_file.to_str().unwrap(),
    ]);
    if !applied.status.success() {
        return None;
    }
    let content = with_index(&["cat-file", "blob", &format!(":{path}")]);
    assert!(content.status.success());
    Some(content.stdout)
}

#[test]
fn random_choices_give_what_git_apply_gives_and_read_back_as_chosen() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "random");
    let mut random = Random(0x9e37_79b9_7f4a_7c15);
    let mut compared = 0;
    for round in 0..40 {
        let count = 4 + random.below(30);
        let old = random_text(&mut random, count);
        let new = random_edit(&mut random, &old);
        if old == new {
            continue;
        }
        let path = format!("r{round}.txt");
        write(&repo, &path, &old);
        commit(&repo, &format!("round {round}"));
        write(&repo, &path, &new);
        let (removed, added) = changed_lines(&repo, &path);
        // A few choices one after another, staging and unstaging, each checked.
        let mut chosen_removed: Vec<u32> = Vec::new();
        let mut chosen_added: Vec<u32> = Vec::new();
        for step in 0..3 {
            let take_removed: Vec<u32> = removed
                .iter()
                .copied()
                .filter(|_| random.below(2) == 0)
                .collect();
            let take_added: Vec<u32> = added
                .iter()
                .copied()
                .filter(|_| random.below(2) == 0)
                .collect();
            let staging = step != 2;
            let mut spans: Vec<(Side, u32, u32)> =
                take_removed.iter().map(|&n| (Side::Old, n, n)).collect();
            spans.extend(take_added.iter().map(|&n| (Side::New, n, n)));
            let mut next_removed = chosen_removed.clone();
            let mut next_added = chosen_added.clone();
            for n in &take_removed {
                next_removed.retain(|m| m != n);
                if staging {
                    next_removed.push(*n);
                }
            }
            for n in &take_added {
                next_added.retain(|m| m != n);
                if staging {
                    next_added.push(*n);
                }
            }
            next_removed.sort_unstable();
            next_added.sort_unstable();
            let expected = applied_by_git(&scratch, &repo, &path, &next_removed, &next_added);
            let state = read(&repo);
            let f = file(&state, &path);
            if f.whole.is_some() {
                // A choice made before that git could not tell apart either; start over.
                assert_done(&unstage(&repo, vec![pick(&state, &path, Pick::File)]));
                chosen_removed.clear();
                chosen_added.clear();
                continue;
            }
            let operation_pick = pick(&state, &path, lines(&spans));
            let result = if staging {
                stage(&repo, vec![operation_pick])
            } else {
                unstage(&repo, vec![operation_pick])
            };
            match (&result.outcome, &expected) {
                (Outcome::Done, Some(expected)) => {
                    assert_eq!(
                        &index_content(&repo, &path),
                        expected,
                        "round {round} step {step}: {next_removed:?} {next_added:?}\nold {old:?}\nnew {new:?}"
                    );
                    compared += 1;
                    // Read back: the staged lines reported, staged again from HEAD, give the
                    // same content. The next step starts from what is reported, as the page
                    // does: with equal lines in a change, which of them shows as staged need
                    // not be the one picked (the content is the same).
                    let state = read(&repo);
                    let f = file(&state, &path);
                    assert_eq!(f.whole, None, "round {round}: {f:?}");
                    (chosen_removed, chosen_added) = reported(f, &removed, &added);
                    // Once a round (it costs a few git calls).
                    if let Some(ranges) = f.staged_lines.as_ref().filter(|_| step == 1) {
                        let mut spans: Vec<(Side, u32, u32)> = ranges
                            .removed
                            .iter()
                            .map(|range| (Side::Old, range.first, range.last))
                            .collect();
                        spans.extend(
                            ranges
                                .added
                                .iter()
                                .map(|range| (Side::New, range.first, range.last)),
                        );
                        let staged_now = index_content(&repo, &path);
                        assert_done(&unstage(&repo, vec![pick(&state, &path, Pick::File)]));
                        let state = read(&repo);
                        assert_done(&stage(&repo, vec![pick(&state, &path, lines(&spans))]));
                        assert_eq!(
                            index_content(&repo, &path),
                            staged_now,
                            "round {round}: read back"
                        );
                    }
                }
                (Outcome::Refused { reasons, .. }, _)
                    if reasons.iter().any(|reason| reason.contains("no line end")) =>
                {
                    // A line without an end would be followed: refused, the index as it was.
                }
                (Outcome::Done, None) => {
                    // git apply refused a patch that leaves a line without an end in the
                    // middle; this module refuses those too, so it cannot be done here.
                    panic!("round {round}: done where git apply refused: {result:?}");
                }
                _ => panic!("round {round} step {step}: {result:#?}"),
            }
        }
    }
    assert!(compared >= 60, "only {compared} choices compared");
}

// ---------------------------------------------------------------------------------------
// Whole files

#[test]
fn whole_file_kinds_are_named_and_stage_as_git_add() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "kinds");
    write(&repo, "deleted.txt", "d\n");
    write(&repo, "binary.bin", b"\x00\x01\x02");
    write(&repo, "mode.sh", "#!/bin/sh\n");
    write(&repo, "both.sh", "#!/bin/sh\necho 1\n");
    write(&repo, "kind.txt", "a file\n");
    std::os::unix::fs::symlink("deleted.txt", repo.join("link")).unwrap();
    let sub = repo.join("sub");
    std::fs::create_dir_all(&sub).unwrap();
    git(&sub, &["init", "--quiet"]);
    write(&sub, "s.txt", "s\n");
    git(&sub, &["add", "s.txt"]);
    git(&sub, &["commit", "--quiet", "-m", "sub"]);
    commit(&repo, "first");
    std::fs::remove_file(repo.join("deleted.txt")).unwrap();
    write(&repo, "binary.bin", b"\x00\x01\x03");
    std::fs::set_permissions(repo.join("mode.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
    write(&repo, "both.sh", "#!/bin/sh\necho 2\n");
    std::fs::set_permissions(repo.join("both.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::remove_file(repo.join("kind.txt")).unwrap();
    std::os::unix::fs::symlink("mode.sh", repo.join("kind.txt")).unwrap();
    std::fs::remove_file(repo.join("link")).unwrap();
    std::os::unix::fs::symlink("binary.bin", repo.join("link")).unwrap();
    write(&sub, "s.txt", "t\n");
    git(&sub, &["commit", "--quiet", "-am", "moved"]);
    write(&repo, "untracked.txt", "u\n");
    write(&repo, "added.txt", "a\n");
    git(&repo, &["add", "added.txt"]);
    let state = read(&repo);
    let reason = |path: &str| file(&state, path).whole.as_ref().map(|whole| whole.reason);
    assert_eq!(reason("deleted.txt"), Some(WholeReason::Deleted));
    assert_eq!(reason("binary.bin"), Some(WholeReason::Binary));
    assert_eq!(reason("mode.sh"), Some(WholeReason::ModeOnly));
    assert_eq!(reason("kind.txt"), Some(WholeReason::TypeChanged));
    assert_eq!(reason("link"), Some(WholeReason::Symlink));
    assert_eq!(reason("sub"), Some(WholeReason::Submodule));
    assert_eq!(reason("untracked.txt"), Some(WholeReason::Untracked));
    assert_eq!(reason("added.txt"), Some(WholeReason::Added));
    assert_eq!(
        reason("both.sh"),
        None,
        "content and mode: lines, the mode apart"
    );
    assert_eq!(
        file(&state, "mode.sh").mode,
        Some(ModeChange {
            old: "100644".into(),
            new: "100755".into(),
            staged: false
        })
    );
    let files_before = worktree(&repo);
    for path in [
        "deleted.txt",
        "binary.bin",
        "mode.sh",
        "kind.txt",
        "link",
        "sub",
        "untracked.txt",
    ] {
        let expected = git_add_entry(&scratch, &repo, path);
        let state = read(&repo);
        let result = stage(&repo, vec![pick(&state, path, Pick::File)]);
        assert_done(&result);
        assert_eq!(index_entry(&repo, path), expected, "{path}");
        assert_eq!(file(&read(&repo), path).staged, Staged::All, "{path}");
        let state = read(&repo);
        assert_done(&unstage(&repo, vec![pick(&state, path, Pick::File)]));
        assert_eq!(index_entry(&repo, path), head_entry(&repo, path), "{path}");
        // Lines cannot be picked.
        let state = read(&repo);
        if file(&state, path).untracked {
            continue;
        }
        let refused = stage(&repo, vec![pick(&state, path, lines(&[(Side::New, 1, 1)]))]);
        assert!(
            matches!(refused.outcome, Outcome::Refused { .. }),
            "{path}: {refused:?}"
        );
    }
    assert_eq!(worktree(&repo), files_before);
}

#[test]
fn content_and_permission_changes_stage_apart() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "mode");
    write(&repo, "run.sh", "#!/bin/sh\necho 1\necho 2\n");
    commit(&repo, "first");
    write(&repo, "run.sh", "#!/bin/sh\necho one\necho 2\necho 3\n");
    std::fs::set_permissions(repo.join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let state = read(&repo);
    // Lines without the mode: HEAD's mode stays.
    assert_done(&stage(
        &repo,
        vec![pick(&state, "run.sh", lines(&[(Side::New, 4, 4)]))],
    ));
    let entry = index_entry(&repo, "run.sh");
    assert!(entry.starts_with("100644 "), "{entry}");
    let state = read(&repo);
    let f = file(&state, "run.sh");
    assert_eq!(f.staged, Staged::Partly);
    assert!(!f.mode.as_ref().unwrap().staged);
    // The mode alone.
    assert_done(&stage(
        &repo,
        vec![pick(
            &state,
            "run.sh",
            Pick::Lines {
                spans: Vec::new(),
                mode: true,
            },
        )],
    ));
    let state = read(&repo);
    let f = file(&state, "run.sh");
    assert!(f.mode.as_ref().unwrap().staged);
    assert!(index_entry(&repo, "run.sh").starts_with("100755 "));
    assert_eq!(
        index_content(&repo, "run.sh"),
        b"#!/bin/sh\necho 1\necho 2\necho 3\n"
    );
    // The rest of the lines: everything, as git add.
    assert_done(&stage(
        &repo,
        vec![pick(&state, "run.sh", every_line(&repo, "run.sh"))],
    ));
    assert_eq!(
        index_entry(&repo, "run.sh"),
        git_add_entry(&scratch, &repo, "run.sh")
    );
    assert_eq!(file(&read(&repo), "run.sh").staged, Staged::All);
}

#[test]
fn a_path_that_is_not_utf8_is_handled_by_its_bytes() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "bytes");
    write(&repo, "plain.txt", "p\n");
    commit(&repo, "first");
    // A name this file system cannot hold (macOS refuses it), committed from elsewhere: it can
    // only be in HEAD and the index, so the working tree lacks it.
    let blob = git(&repo, &["rev-parse", "HEAD:plain.txt"]);
    let mut entry = format!("100644 {}\t", blob.trim()).into_bytes();
    entry.extend_from_slice(b"caf\xe9.txt\0");
    let mut child = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .arg("-C")
        .arg(&repo)
        .args(["update-index", "--add", "-z", "--index-info"])
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    {
        use std::io::Write;
        child.stdin.take().unwrap().write_all(&entry).unwrap();
    }
    assert!(child.wait().unwrap().success());
    git(&repo, &["commit", "--quiet", "-m", "latin-1 name"]);
    let state = read(&repo);
    let shown = "caf\u{fffd}.txt";
    let f = file(&state, shown);
    assert_eq!(f.status, ChangeStatus::Deleted);
    assert_done(&stage(&repo, vec![pick(&state, shown, Pick::File)]));
    let listed = git_bytes(&repo, &["ls-files", "-z"]);
    assert!(
        !listed.windows(4).any(|window| window == b"caf\xe9"),
        "the deletion is staged"
    );
    let state = read(&repo);
    assert_done(&unstage(&repo, vec![pick(&state, shown, Pick::File)]));
    let listed = git_bytes(&repo, &["ls-files", "-z"]);
    assert!(
        listed.windows(4).any(|window| window == b"caf\xe9"),
        "and unstaged by its bytes"
    );
}

// ---------------------------------------------------------------------------------------
// Refusals, races and locks

#[test]
fn a_file_changed_since_it_was_read_is_refused_and_nothing_changes() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "race");
    write(&repo, "f.txt", "a\nb\n");
    commit(&repo, "first");
    write(&repo, "f.txt", "a\nB\n");
    let state = read(&repo);
    let stale = pick(&state, "f.txt", lines(&[(Side::New, 2, 2)]));
    write(&repo, "f.txt", "a\nB\nc\n");
    let result = stage(&repo, vec![stale.clone()]);
    let Outcome::Refused { reasons, changed } = &result.outcome else {
        panic!("{result:?}")
    };
    assert!(changed);
    assert!(
        reasons[0].contains("changed since it was read"),
        "{reasons:?}"
    );
    assert_eq!(index_entry(&repo, "f.txt"), head_entry(&repo, "f.txt"));
    // Between a preview and its run: the run reads again and refuses.
    let state = read(&repo);
    let operation = Operation::Stage {
        files: vec![pick(&state, "f.txt", lines(&[(Side::New, 3, 3)]))],
    };
    let preview = operations::preview(&context(), &repo, &operation, None).unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    assert_eq!(
        preview
            .steps
            .iter()
            .map(|step| step.display.as_str())
            .collect::<Vec<_>>(),
        [
            "git hash-object -w -t blob --no-filters --stdin",
            "git update-index --add -z --index-info"
        ]
    );
    write(&repo, "f.txt", "a\nB\nc\nd\n");
    let result = operations::run(
        &context(),
        &repo,
        &operation,
        &preview.expected,
        None,
        &Cancel::new(),
        &mut |_| {},
    );
    assert!(
        matches!(result.outcome, Outcome::Refused { changed: true, .. }),
        "{result:?}"
    );
    assert!(result.steps.is_empty());
    assert_eq!(index_entry(&repo, "f.txt"), head_entry(&repo, "f.txt"));
}

#[test]
fn a_held_index_lock_fails_once_with_gits_words_and_stays() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "lock");
    write(&repo, "f.txt", "a\n");
    commit(&repo, "first");
    write(&repo, "f.txt", "b\n");
    let state = read(&repo);
    let lock = repo.join(".git/index.lock");
    std::fs::write(&lock, "an agent's").unwrap();
    for pick in [
        pick(&state, "f.txt", Pick::File),
        pick(&state, "f.txt", every_line(&repo, "f.txt")),
    ] {
        let result = stage(&repo, vec![pick]);
        assert!(
            matches!(result.outcome, Outcome::Failed { .. }),
            "{result:?}"
        );
        assert!(result.details.contains("index.lock"), "{}", result.details);
        let attempts = result
            .steps
            .iter()
            .filter(|step| step.display.contains("update-index"))
            .count();
        assert_eq!(attempts, 1, "tried once: {:?}", result.steps);
    }
    assert_eq!(
        std::fs::read(&lock).unwrap(),
        b"an agent's",
        "the lock is untouched"
    );
    std::fs::remove_file(&lock).unwrap();
    assert_eq!(index_entry(&repo, "f.txt"), head_entry(&repo, "f.txt"));
}

fn blockers(repo: &Path, operation: &Operation) -> Vec<String> {
    operations::preview(&context(), repo, operation, None)
        .unwrap()
        .blockers
}

#[test]
fn states_where_staging_or_committing_is_refused() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "states");
    write(&repo, "f.txt", "base\n");
    commit(&repo, "first");
    git(&repo, &["switch", "--quiet", "-c", "other"]);
    write(&repo, "f.txt", "other\n");
    commit(&repo, "other");
    git(&repo, &["switch", "--quiet", "main"]);
    write(&repo, "f.txt", "mine\n");
    commit(&repo, "mine");
    write(&repo, "g.txt", "g\n");
    let stage_g = |repo: &Path| {
        let state = read(repo);
        Operation::Stage {
            files: state
                .files
                .iter()
                .filter(|file| file.path == "g.txt")
                .map(|file| FilePick {
                    path: file.path.clone(),
                    fingerprint: file.fingerprint.clone(),
                    pick: Pick::File,
                })
                .collect(),
        }
    };
    let commit_op = Operation::Commit {
        message: Some("m".into()),
    };
    // A merge with a conflict.
    let merge = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .arg("-C")
        .arg(&repo)
        .args(["merge", "--quiet", "other"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let words = blockers(&repo, &stage_g(&repo)).join(" | ");
    assert!(words.contains("a merge is under way"), "{words}");
    assert!(words.contains("1 file has unresolved conflicts"), "{words}");
    let words = blockers(&repo, &commit_op).join(" | ");
    assert!(words.contains("a merge is under way"), "{words}");
    assert_eq!(read(&repo).blockers.len(), 2);
    git(&repo, &["merge", "--abort"]);
    // A cherry-pick, a revert and a rebase under way: their markers are what is looked at.
    let git_dir = repo.join(".git");
    for (marker, words) in [
        ("CHERRY_PICK_HEAD", "a cherry-pick"),
        ("REVERT_HEAD", "a revert"),
        ("rebase-merge", "a rebase"),
    ] {
        if marker == "rebase-merge" {
            std::fs::create_dir(git_dir.join(marker)).unwrap();
        } else {
            std::fs::write(git_dir.join(marker), git(&repo, &["rev-parse", "HEAD"])).unwrap();
        }
        assert!(
            blockers(&repo, &stage_g(&repo)).join(" ").contains(words),
            "{marker}"
        );
        assert!(
            blockers(&repo, &commit_op).join(" ").contains(words),
            "{marker}"
        );
        if marker == "rebase-merge" {
            std::fs::remove_dir(git_dir.join(marker)).unwrap();
        } else {
            std::fs::remove_file(git_dir.join(marker)).unwrap();
        }
    }
    // Detached: staging is fine, committing is not.
    git(&repo, &["switch", "--quiet", "--detach"]);
    assert_eq!(blockers(&repo, &stage_g(&repo)), Vec::<String>::new());
    let words = blockers(&repo, &commit_op).join(" ");
    assert!(words.contains("HEAD is detached"), "{words}");
    git(&repo, &["switch", "--quiet", "main"]);
    // Nothing staged; an empty message.
    let words = blockers(&repo, &commit_op).join(" ");
    assert!(words.contains("nothing is staged"), "{words}");
    let words = blockers(
        &repo,
        &Operation::Commit {
            message: Some(" \n\t".into()),
        },
    )
    .join(" ");
    assert!(words.contains("needs a message"), "{words}");
    // A bare repository.
    let bare = scratch.path.join("bare.git");
    git(&scratch.path, &["init", "--quiet", "--bare", "bare.git"]);
    let state = uncommitted_in(None, &bare).unwrap();
    assert_eq!(state.blockers, [NO_WORK_TREE.to_owned()]);
    for operation in [Operation::Stage { files: Vec::new() }, commit_op.clone()] {
        let words = blockers(&bare, &operation).join(" ");
        assert!(words.contains("no working tree"), "{words}");
    }
}

#[test]
fn outside_the_temporary_folder_nothing_is_staged_or_committed_in_tests() {
    // This crate's own folder: the offline guard refuses before git runs there at all.
    let real = Path::new(env!("CARGO_MANIFEST_DIR"));
    for operation in [
        Operation::Stage {
            files: vec![FilePick {
                path: "Cargo.toml".into(),
                fingerprint: String::new(),
                pick: Pick::File,
            }],
        },
        Operation::Commit {
            message: Some("never".into()),
        },
    ] {
        let snapshot = operations::Snapshot {
            repository: real.display().to_string(),
            remotes: Vec::new(),
            branch: None,
            base: None,
            receiving: None,
            merge: None,
            push: None,
            open_pull_request: None,
            checkout: None,
            index_changes: Vec::new(),
            commit: None,
            fast_forward: None,
        };
        let result = operations::run(
            &context(),
            real,
            &operation,
            &snapshot,
            None,
            &Cancel::new(),
            &mut |_| {},
        );
        let Outcome::Refused { reasons, .. } = &result.outcome else {
            panic!("{result:?}")
        };
        assert!(reasons[0].contains("offline mode"), "{reasons:?}");
        assert!(result.steps.is_empty());
    }
}

// ---------------------------------------------------------------------------------------
// Reads write nothing

#[test]
fn the_reads_write_nothing_in_the_repository() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "read-only");
    write(&repo, "a.txt", "1\n2\n3\n");
    write(&repo, "b.txt", "b\n");
    commit(&repo, "first");
    write(&repo, "hooked", "");
    write(&repo, ".git/hooks/pre-commit", "#!/bin/sh\nexit 0\n");
    std::fs::set_permissions(
        repo.join(".git/hooks/pre-commit"),
        std::fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    write(&repo, "a.txt", "1\ntwo\n3\nfour\n");
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(&state, "a.txt", lines(&[(Side::New, 4, 4)]))],
    ));
    write(&repo, "b.txt", "bee\n");
    write(&repo, "c.txt", "new\n");
    let before = files_with_times(&repo.join(".git"));
    // Past the moment git would see the index and the files apart in time.
    std::thread::sleep(Duration::from_millis(1100));
    let target = DiffTarget::Uncommitted;
    for _ in 0..2 {
        let state = read(&repo);
        assert_eq!(file(&state, "a.txt").staged, Staged::Partly);
        staged_lines(&repo, "a.txt").unwrap();
        diff::list_changes(&repo, &target).unwrap();
        diff::patch(&repo, &target, None, None).unwrap();
        diff::fingerprint(&repo, &target).unwrap();
        diff::stream_patch(&repo, &target, PatchStreamOptions::default(), |_| true).unwrap();
        for operation in [
            Operation::Commit { message: None },
            Operation::Stage {
                files: vec![
                    pick(
                        &state,
                        "a.txt",
                        lines(&[(Side::Old, 2, 2), (Side::New, 2, 2)]),
                    ),
                    pick(&state, "b.txt", Pick::File),
                    pick(&state, "c.txt", Pick::File),
                ],
            },
            Operation::Unstage {
                files: vec![pick(&state, "a.txt", lines(&[(Side::New, 4, 4)]))],
            },
        ] {
            let preview = operations::preview(&context(), &repo, &operation, None).unwrap();
            assert!(preview.available(), "{:?}", preview.blockers);
        }
    }
    assert_eq!(files_with_times(&repo.join(".git")), before);
}

// ---------------------------------------------------------------------------------------
// Commit

fn commit_now(repo: &Path, message: &str) -> (operations::Preview, RunResult, Vec<RunEvent>) {
    let operation = Operation::Commit {
        message: Some(message.to_owned()),
    };
    let preview = operations::preview(&context(), repo, &operation, None).unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    let mut events = Vec::new();
    let result = operations::run(
        &context(),
        repo,
        &operation,
        &preview.expected,
        None,
        &Cancel::new(),
        &mut |event| events.push(event),
    );
    (preview, result, events)
}

fn hook(repo: &Path, name: &str, body: &str) {
    let path = repo.join(".git/hooks").join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, body).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn output_text(events: &[RunEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match event {
            RunEvent::Output { line, .. } => Some(line.text.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_commit_records_only_what_is_staged_with_the_message_as_written() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "commit");
    write(&repo, "a.txt", "1\n2\n");
    write(&repo, "b.txt", "b\n");
    commit(&repo, "first");
    write(&repo, "a.txt", "1\ntwo\nthree\n");
    write(&repo, "b.txt", "bee\n");
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(
            &state,
            "a.txt",
            lines(&[(Side::Old, 2, 2), (Side::New, 2, 2)]),
        )],
    ));
    // Configuration that would change what is recorded, all pinned.
    git(&repo, &["config", "commit.cleanup", "strip"]);
    git(&repo, &["config", "i18n.commitEncoding", "ISO-8859-1"]);
    write(&repo, "template.txt", "template text\n");
    git(&repo, &["config", "commit.template", "template.txt"]);
    let message = "#12 starts with a hash\n\nBody, caf\u{e9}.\n";
    let (preview, result, _) = commit_now(&repo, message);
    assert_eq!(preview.title, "Commit to main, in commit");
    let commit_state = preview.expected.commit.as_ref().unwrap();
    assert_eq!(commit_state.file_count, 1);
    assert_eq!(commit_state.files[0].path, "a.txt");
    assert_eq!(
        (commit_state.files[0].added, commit_state.files[0].removed),
        (Some(1), Some(1))
    );
    assert_eq!(
        commit_state.author.as_deref(),
        Some("Stage Test <stage@example.invalid>")
    );
    assert_eq!(commit_state.hooks, Vec::<String>::new());
    assert_eq!(
        preview.steps[0].display,
        "git -c i18n.commitEncoding=UTF-8 commit --cleanup=whitespace --untracked-files=no --file=-"
    );
    assert_done(&result);
    let id = result.commit.clone().unwrap();
    assert_eq!(id, git(&repo, &["rev-parse", "HEAD"]).trim());
    let raw = git_bytes(&repo, &["cat-file", "commit", "HEAD"]);
    let raw = String::from_utf8(raw).unwrap();
    assert!(!raw.contains("\nencoding "), "{raw}");
    assert!(
        raw.ends_with("\n\n#12 starts with a hash\n\nBody, caf\u{e9}.\n"),
        "{raw}"
    );
    assert_eq!(head_content(&repo, "a.txt"), b"1\ntwo\n");
    assert_eq!(
        head_content(&repo, "b.txt"),
        b"b\n",
        "unstaged changes stay out"
    );
    assert_eq!(std::fs::read(repo.join("b.txt")).unwrap(), b"bee\n");
    // No message: a run refuses.
    let state = read(&repo);
    assert_done(&stage(&repo, vec![pick(&state, "b.txt", Pick::File)]));
    let operation = Operation::Commit { message: None };
    let preview = operations::preview(&context(), &repo, &operation, None).unwrap();
    assert!(preview.available());
    let refused = operations::run(
        &context(),
        &repo,
        &operation,
        &preview.expected,
        None,
        &Cancel::new(),
        &mut |_| {},
    );
    assert!(
        matches!(refused.outcome, Outcome::Refused { .. }),
        "{refused:?}"
    );
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]).trim(), id);
    // Something staged after the preview: the run refuses.
    let preview = operations::preview(
        &context(),
        &repo,
        &Operation::Commit {
            message: Some("m".into()),
        },
        None,
    )
    .unwrap();
    write(&repo, "c.txt", "c\n");
    git(&repo, &["add", "c.txt"]);
    let refused = operations::run(
        &context(),
        &repo,
        &Operation::Commit {
            message: Some("m".into()),
        },
        &preview.expected,
        None,
        &Cancel::new(),
        &mut |_| {},
    );
    let Outcome::Refused {
        reasons,
        changed: true,
    } = &refused.outcome
    else {
        panic!("{refused:?}")
    };
    assert!(
        reasons
            .iter()
            .any(|reason| reason.contains("what is staged changed")),
        "{reasons:?}"
    );
}

#[test]
fn the_first_commit_of_a_repository() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "first");
    write(&repo, "a.txt", "a\n");
    let state = read(&repo);
    assert_done(&stage(&repo, vec![pick(&state, "a.txt", Pick::File)]));
    let (preview, result, _) = commit_now(&repo, "first");
    assert!(
        preview.summary[0].contains("first commit"),
        "{:?}",
        preview.summary
    );
    assert_done(&result);
    assert_eq!(head_content(&repo, "a.txt"), b"a\n");
}

#[test]
fn hooks_run_and_their_failure_their_changes_and_their_words_are_reported() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "hooks");
    write(&repo, "a.txt", "a\n");
    commit(&repo, "first");
    write(&repo, "a.txt", "b\n");
    write(&repo, "extra.txt", "x\n");
    let state = read(&repo);
    assert_done(&stage(&repo, vec![pick(&state, "a.txt", Pick::File)]));
    // A pre-commit hook that fails: no commit, its words come back, line by line too.
    hook(
        &repo,
        "pre-commit",
        "#!/bin/sh\necho 'lint: 2 problems' >&2\nexit 1\n",
    );
    let before = git(&repo, &["rev-parse", "HEAD"]);
    let (preview, result, events) = commit_now(&repo, "change a");
    assert_eq!(
        preview.expected.commit.as_ref().unwrap().hooks,
        ["pre-commit"]
    );
    assert!(
        preview
            .summary
            .iter()
            .any(|line| line.contains("pre-commit"))
    );
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert!(
        result.details.contains("lint: 2 problems"),
        "{}",
        result.details
    );
    assert!(
        result.message.contains("No commit was made"),
        "{}",
        result.message
    );
    assert!(output_text(&events).contains(&"lint: 2 problems".to_owned()));
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]), before);
    assert_eq!(result.commit, None);
    // A pre-commit hook that stages another file, and a commit-msg hook that rewrites the
    // message: allowed, and the result says what was made.
    hook(&repo, "pre-commit", "#!/bin/sh\ngit add extra.txt\n");
    hook(
        &repo,
        "commit-msg",
        "#!/bin/sh\nprintf 'rewritten by the hook\\n' > \"$1\"\n",
    );
    let (preview, result, _) = commit_now(&repo, "change a");
    assert_eq!(
        preview.expected.commit.as_ref().unwrap().hooks,
        ["pre-commit", "commit-msg"]
    );
    assert_done(&result);
    let id = result.commit.unwrap();
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]).trim(), id);
    assert_eq!(head_content(&repo, "extra.txt"), b"x\n");
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%B"]).trim(),
        "rewritten by the hook"
    );
}

#[test]
fn a_commit_is_signed_as_the_repository_says() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "signed");
    write(&repo, "a.txt", "a\n");
    commit(&repo, "first");
    write(&repo, "a.txt", "b\n");
    let state = read(&repo);
    assert_done(&stage(&repo, vec![pick(&state, "a.txt", Pick::File)]));
    // A signing program that refuses: the commit is not made, and the preview said it would be
    // signed.
    let signer = scratch.path.join("refusing-gpg");
    std::fs::write(&signer, "#!/bin/sh\necho 'no secret key' >&2\nexit 2\n").unwrap();
    std::fs::set_permissions(&signer, std::fs::Permissions::from_mode(0o755)).unwrap();
    git(&repo, &["config", "commit.gpgsign", "true"]);
    git(&repo, &["config", "gpg.program", signer.to_str().unwrap()]);
    let operation = Operation::Commit {
        message: Some("signed".into()),
    };
    let preview = operations::preview(&context(), &repo, &operation, None).unwrap();
    assert_eq!(
        preview.expected.commit.as_ref().unwrap().signing.as_deref(),
        Some("openpgp")
    );
    let result = operations::run(
        &context(),
        &repo,
        &operation,
        &preview.expected,
        None,
        &Cancel::new(),
        &mut |_| {},
    );
    assert!(
        matches!(result.outcome, Outcome::Failed { .. }),
        "{result:?}"
    );
    assert_eq!(
        git(&repo, &["log", "--format=%s"])
            .lines()
            .collect::<Vec<_>>(),
        ["first"]
    );
}

#[test]
fn index_actions_say_what_each_file_gets() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "actions");
    write(&repo, "a.txt", "1\n2\n");
    commit(&repo, "first");
    write(&repo, "a.txt", "1\n2\n3\n");
    write(&repo, "n.txt", "n\n");
    let state = read(&repo);
    let preview = operations::preview(
        &context(),
        &repo,
        &Operation::Stage {
            files: vec![
                pick(&state, "a.txt", lines(&[(Side::New, 3, 3)])),
                pick(&state, "n.txt", Pick::File),
            ],
        },
        None,
    )
    .unwrap();
    let actions: Vec<&IndexAction> = preview
        .expected
        .index_changes
        .iter()
        .map(|change| &change.action)
        .collect();
    assert!(matches!(actions[0], IndexAction::Write { .. }));
    assert_eq!(actions[1], &IndexAction::FromFolder);
    assert_eq!(preview.title, "Stage 2 files, in actions");
    assert_eq!(preview.summary, ["Stage 1 line of a.txt.", "Stage n.txt."]);
    assert_eq!(preview.steps.len(), 3);
    assert!(!preview.cancellable);
}

/// One path of a patch: the ids of its `index` lines, and the changed line numbers of each
/// side.
type PatchFacts = (Vec<(String, String)>, Vec<u32>, Vec<u32>);

/// Per path of a patch, what [`PatchFacts`] holds, read from the patch's own hunk headers and
/// markers.
fn patch_facts(patch: &[u8]) -> BTreeMap<String, PatchFacts> {
    let mut facts: BTreeMap<String, PatchFacts> = BTreeMap::new();
    let text = String::from_utf8_lossy(patch).into_owned();
    let mut path = String::new();
    let (mut old, mut new) = (0_u32, 0_u32);
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git a/") {
            // Plain names only in this test: `a/<p> b/<p>`.
            path = rest[..(rest.len() - 3) / 2].to_owned();
            facts.entry(path.clone()).or_default();
        } else if let Some(rest) = line.strip_prefix("index ") {
            let ids = rest.split(' ').next().unwrap();
            let (a, b) = ids.split_once("..").unwrap();
            facts
                .get_mut(&path)
                .unwrap()
                .0
                .push((a.to_owned(), b.to_owned()));
        } else if line.starts_with("@@ ") {
            let parts: Vec<&str> = line.split(' ').collect();
            let start =
                |part: &str| -> u32 { part[1..].split(',').next().unwrap().parse().unwrap() };
            old = start(parts[1]);
            new = start(parts[2]);
        } else if line.starts_with('-') && !line.starts_with("--- ") {
            facts.get_mut(&path).unwrap().1.push(old);
            old += 1;
        } else if line.starts_with('+') && !line.starts_with("+++ ") {
            facts.get_mut(&path).unwrap().2.push(new);
            new += 1;
        } else if line.starts_with(' ') {
            old += 1;
            new += 1;
        }
    }
    facts
}

#[test]
fn the_list_matches_the_diff_the_page_draws() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "match");
    let old: String = (1..=40).map(|n| format!("line {n}\n")).collect();
    write(&repo, "partly.txt", &old);
    write(&repo, "gone.txt", "g\n");
    write(&repo, "mode.sh", "#!/bin/sh\n");
    write(&repo, "kind.txt", "k\n");
    commit(&repo, "first");
    let new = old
        .replace("line 3\n", "LINE 3\n")
        .replace("line 20\n", "line 20\nadded\n")
        .replace("line 33\n", "");
    write(&repo, "partly.txt", &new);
    std::fs::remove_file(repo.join("gone.txt")).unwrap();
    std::fs::set_permissions(repo.join("mode.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::remove_file(repo.join("kind.txt")).unwrap();
    std::os::unix::fs::symlink("mode.sh", repo.join("kind.txt")).unwrap();
    write(&repo, "fresh.txt", "f\n");
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![pick(
            &state,
            "partly.txt",
            lines(&[(Side::Old, 3, 3), (Side::New, 21, 21), (Side::Old, 33, 33)]),
        )],
    ));
    let state = read(&repo);
    let facts = patch_facts(&diff::patch(&repo, &DiffTarget::Uncommitted, None, None).unwrap());
    let zero = "0".repeat(40);
    for file in &state.files {
        let (ids, removed, added) = &facts[&file.path];
        let head = file.head_blob.clone().unwrap_or_else(|| zero.clone());
        let worktree = file.worktree_blob.clone().unwrap_or_else(|| zero.clone());
        if file
            .whole
            .as_ref()
            .is_some_and(|whole| whole.reason == WholeReason::ModeOnly)
        {
            assert!(
                ids.is_empty(),
                "{}: no index line when only the mode changed",
                file.path
            );
            assert_eq!(file.head_blob, file.worktree_blob);
        } else if ids.len() == 2 {
            // Changed kind: a deletion and an addition.
            assert_eq!(
                (ids[0].0.clone(), ids[1].1.clone()),
                (head, worktree),
                "{}",
                file.path
            );
        } else {
            assert_eq!(ids, &vec![(head, worktree)], "{}", file.path);
        }
        if let Some(ranges) = &file.staged_lines {
            for run in &ranges.removed {
                for line in run.first..=run.last {
                    assert!(
                        removed.contains(&line),
                        "{}: -{line} is a removed line",
                        file.path
                    );
                }
            }
            for run in &ranges.added {
                for line in run.first..=run.last {
                    assert!(
                        added.contains(&line),
                        "{}: +{line} is an added line",
                        file.path
                    );
                }
            }
        }
    }
    let partly = file(&state, "partly.txt");
    assert_eq!(
        partly.staged_lines,
        Some(StagedRanges {
            removed: vec![
                LineRange { first: 3, last: 3 },
                LineRange {
                    first: 33,
                    last: 33
                }
            ],
            added: vec![LineRange {
                first: 21,
                last: 21
            }],
        })
    );
    assert_eq!(partly.lines.unwrap().staged_removed, Some(2));
}

#[test]
fn several_files_in_one_operation_each_get_their_own_version() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "several");
    let text = |name: &str| -> String { (1..=12).map(|n| format!("{name} {n}\n")).collect() };
    for name in ["a", "b", "c"] {
        write(&repo, &format!("{name}.txt"), text(name));
    }
    commit(&repo, "first");
    for name in ["a", "b", "c"] {
        let edited = text(name)
            .replace(&format!("{name} 2\n"), &format!("{name} two\n"))
            .replace(&format!("{name} 7\n"), &format!("{name} 7\n{name} extra\n"))
            .replace(&format!("{name} 11\n"), "");
        write(&repo, &format!("{name}.txt"), edited);
    }
    // Lines of a and c in one stage: two new versions, written by one process.
    let state = read(&repo);
    let result = stage(
        &repo,
        vec![
            pick(
                &state,
                "a.txt",
                lines(&[(Side::Old, 2, 2), (Side::New, 2, 2), (Side::New, 8, 8)]),
            ),
            pick(&state, "c.txt", lines(&[(Side::Old, 11, 11)])),
        ],
    );
    assert_done(&result);
    assert!(
        result.steps[0].display.ends_with("--stdin-paths"),
        "{:?}",
        result.steps
    );
    assert_eq!(
        Some(index_content(&repo, "a.txt")),
        applied_by_git(&scratch, &repo, "a.txt", &[2], &[2, 8])
    );
    assert_eq!(
        Some(index_content(&repo, "c.txt")),
        applied_by_git(&scratch, &repo, "c.txt", &[11], &[])
    );
    let state = read(&repo);
    assert_done(&stage(&repo, vec![pick(&state, "b.txt", Pick::File)]));
    // One unstage of lines of a, the whole of b and lines of c: two new versions and HEAD's
    // entry back, each to its own path.
    let state = read(&repo);
    let result = unstage(
        &repo,
        vec![
            pick(&state, "a.txt", lines(&[(Side::New, 8, 8)])),
            pick(&state, "b.txt", Pick::File),
            pick(&state, "c.txt", lines(&[(Side::Old, 11, 11)])),
        ],
    );
    assert_done(&result);
    assert_eq!(
        Some(index_content(&repo, "a.txt")),
        applied_by_git(&scratch, &repo, "a.txt", &[2], &[2])
    );
    assert_eq!(index_entry(&repo, "b.txt"), head_entry(&repo, "b.txt"));
    assert_eq!(index_entry(&repo, "c.txt"), head_entry(&repo, "c.txt"));
    // And once more with three new versions, in an order other than the paths'.
    let state = read(&repo);
    assert_done(&stage(
        &repo,
        vec![
            pick(&state, "c.txt", lines(&[(Side::New, 8, 8)])),
            pick(&state, "b.txt", lines(&[(Side::Old, 2, 2)])),
            pick(&state, "a.txt", lines(&[(Side::Old, 11, 11)])),
        ],
    ));
    assert_eq!(
        Some(index_content(&repo, "a.txt")),
        applied_by_git(&scratch, &repo, "a.txt", &[2, 11], &[2])
    );
    assert_eq!(
        Some(index_content(&repo, "b.txt")),
        applied_by_git(&scratch, &repo, "b.txt", &[2], &[])
    );
    assert_eq!(
        Some(index_content(&repo, "c.txt")),
        applied_by_git(&scratch, &repo, "c.txt", &[], &[8])
    );
}

// ---------------------------------------------------------------------------------------
// Line counts of files staged and unstaged only whole

/// Each file's lines added and removed as the Uncommitted diff the page loads shows them (the
/// same size limit), by section, in the diff's order: `None` for a section with no hunk.
fn counts_in_diff(repo: &Path) -> Vec<(String, Option<(u32, u32)>)> {
    let mut patch = Vec::new();
    diff::stream_patch(
        repo,
        &DiffTarget::Uncommitted,
        PatchStreamOptions {
            max_file_bytes: Some(crate::untracked::COUNTED_BYTES),
            ..PatchStreamOptions::default()
        },
        |batch| {
            patch.extend_from_slice(batch);
            true
        },
    )
    .unwrap();
    diff::sections(&patch)
        .into_iter()
        .map(|section| {
            let text = String::from_utf8_lossy(section);
            let first = text.lines().next().unwrap_or("");
            let path = first.rsplit(" b/").next().unwrap_or("").to_owned();
            let mut in_hunk = false;
            let (mut removed, mut added) = (0, 0);
            for line in text.lines() {
                if line.starts_with("@@ ") {
                    in_hunk = true;
                } else if in_hunk && line.starts_with('+') {
                    added += 1;
                } else if in_hunk && line.starts_with('-') {
                    removed += 1;
                }
            }
            (path, in_hunk.then_some((removed, added)))
        })
        .collect()
}

#[test]
fn files_staged_only_whole_say_how_many_lines_they_have_as_the_diff_does() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "counts");
    write(&repo, "gone.txt", "a\nb\n");
    write(&repo, "twin.txt", "x\ny\nz\n");
    commit(&repo, "first");
    // Untracked: lines, a last line without an end, empty, binary by content and by attribute,
    // over the diff's size limit.
    write(&repo, "new.txt", "1\n2\n3\n");
    write(&repo, "no-end.txt", "1\n2");
    write(&repo, "empty.txt", "");
    write(&repo, "bin.dat", b"text\0more\n");
    write(&repo, ".gitattributes", "marked.txt binary\n");
    write(&repo, "marked.txt", "looks like text\n");
    write(
        &repo,
        "big.txt",
        "a\n".repeat(crate::untracked::COUNTED_BYTES / 2 + 1),
    );
    // Staged as added, deleted, and a deletion staged while the file is still there.
    write(&repo, "added.txt", "p\nq\n");
    git(&repo, &["add", "added.txt"]);
    std::fs::remove_file(repo.join("gone.txt")).unwrap();
    git(&repo, &["rm", "--cached", "--quiet", "twin.txt"]);

    let state = read(&repo);
    let counts = |path: &str, untracked: bool| {
        state
            .files
            .iter()
            .find(|file| file.path == path && file.untracked == untracked)
            .unwrap_or_else(|| panic!("{path} is not in {:?}", state.files))
            .lines
            .map(|lines| (lines.removed, lines.added))
    };
    assert_eq!(counts("new.txt", true), Some((0, 3)));
    assert_eq!(counts("no-end.txt", true), Some((0, 2)));
    assert_eq!(counts("empty.txt", true), None);
    assert_eq!(counts("bin.dat", true), None);
    assert_eq!(counts("marked.txt", true), None);
    assert_eq!(
        counts("big.txt", true),
        None,
        "over the diff's limit: not counted"
    );
    assert_eq!(counts("added.txt", false), Some((0, 2)));
    assert_eq!(counts("gone.txt", false), Some((2, 0)));
    // The two records of twin.txt: its deletion staged, and the file as untracked.
    assert_eq!(counts("twin.txt", false), Some((3, 0)));
    assert_eq!(counts("twin.txt", true), Some((0, 3)));

    // Every count is the diff's own, record by record in the diff's order.
    let listed: Vec<(String, Option<(u32, u32)>)> = state
        .files
        .iter()
        .map(|file| {
            (
                file.path.clone(),
                file.lines.map(|lines| (lines.removed, lines.added)),
            )
        })
        .collect();
    assert_eq!(listed, counts_in_diff(&repo));
}

/// The list carries the stamp of the index it was read from: the stamp the watcher takes of
/// that index (`watch::IndexOnly`), right after a tick as later; and another once someone
/// else stages something.
#[test]
fn the_list_carries_the_stamp_of_the_index_it_read() {
    let scratch = scratch();
    let repo = new_repo(&scratch, "stamped");
    write(&repo, "a.txt", "one\ntwo\n");
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "--quiet", "-m", "first"]);
    write(&repo, "a.txt", "one\nTWO\n");
    write(&repo, "new.txt", "new\n");
    let index = repo.join(".git/index");
    let own = || crate::index_stamp::of(&index, "sha1");

    let state = read(&repo);
    assert_eq!(state.index_stamp, own());
    assert_done(&stage(
        &repo,
        vec![
            pick(&state, "a.txt", Pick::File),
            pick(&state, "new.txt", Pick::File),
        ],
    ));
    let after = read(&repo);
    assert!(after.index_stamp.is_some());
    assert_ne!(after.index_stamp, state.index_stamp);
    assert_eq!(
        after.index_stamp,
        own(),
        "as the index is once the read is over"
    );
    assert_eq!(
        read(&repo).index_stamp,
        after.index_stamp,
        "read again: the same"
    );

    write(&repo, "a.txt", "three\n");
    git(&repo, &["add", "a.txt"]);
    let theirs = read(&repo).index_stamp;
    assert!(theirs.is_some());
    assert_ne!(theirs, after.index_stamp);
}
