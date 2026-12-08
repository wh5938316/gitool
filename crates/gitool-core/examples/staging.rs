//! Stages, unstages and commits on synthetic repositories in the system's temporary folder,
//! without a window, checking each result against git, and times the calls the page will
//! make. The repositories are deleted afterwards; nothing outside them is touched (offline
//! mode: no global git configuration, no repository outside the temporary folder changed).
//!
//!   cargo run --release -p gitool-core --example staging [-- <runs> [end-to-end]]
//!
//! Prints what each preview and run said (the folder written as `<sample>`), whether each
//! check held, and the timings: the median of `<runs>` (5 by default). `end-to-end` runs only
//! the last part: one tick as the app goes through it, with a real watcher on the sample.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use gitool_core::diff::{self, DiffTarget, PatchStreamOptions};
use gitool_core::guard;
use gitool_core::operations::{self, Cancel, Context, Limits, Operation, Outcome, RunResult};
use gitool_core::staging::{self, FilePick, LineSpan, Pick, Side, Staged, Uncommitted};
use gitool_core::status;
use gitool_core::watch::{self, ChangeBatch, RepositoryChange};

fn git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn git_bytes(repo: &Path, args: &[&str]) -> Vec<u8> {
    let output = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .expect("git runs");
    assert!(output.status.success(), "git {args:?}");
    output.stdout
}

fn new_repo(root: &Path, name: &str) -> PathBuf {
    let repo = root.join(name);
    std::fs::create_dir_all(&repo).expect("the folder");
    git(&repo, &["init", "--quiet", "--initial-branch=main"]);
    for (key, value) in [
        ("user.name", "Sample Person"),
        ("user.email", "sample@example.invalid"),
        ("commit.gpgsign", "false"),
        ("maintenance.auto", "false"),
        ("gc.auto", "0"),
    ] {
        git(&repo, &["config", key, value]);
    }
    repo
}

fn write(repo: &Path, path: &str, content: impl AsRef<[u8]>) {
    let full = repo.join(path);
    std::fs::create_dir_all(full.parent().expect("a parent")).expect("the folder");
    std::fs::write(full, content).expect("the file");
}

fn commit_all(repo: &Path, message: &str) {
    git(repo, &["add", "--all"]);
    git(repo, &["commit", "--quiet", "-m", message]);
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

struct Checks {
    failed: Vec<String>,
    passed: usize,
}

impl Checks {
    fn check(&mut self, ok: bool, what: &str) {
        if ok {
            self.passed += 1;
        } else {
            println!("    CHECK FAILED: {what}");
            self.failed.push(what.to_owned());
        }
    }
}

fn file<'a>(state: &'a Uncommitted, path: &str) -> &'a staging::UncommittedFile {
    state
        .files
        .iter()
        .find(|file| file.path == path)
        .unwrap_or_else(|| panic!("{path} is listed"))
}

fn pick(state: &Uncommitted, path: &str, pick: Pick) -> FilePick {
    FilePick {
        path: path.to_owned(),
        fingerprint: file(state, path).fingerprint.clone(),
        pick,
    }
}

fn spans(list: &[(Side, u32, u32)]) -> Pick {
    Pick::Lines {
        spans: list
            .iter()
            .map(|&(side, first, last)| LineSpan { side, first, last })
            .collect(),
        mode: false,
    }
}

fn show(text: &str, root: &str) -> String {
    text.replace(root, "<sample>")
}

/// Previews and runs `operation` (with the preview's snapshot), printing both.
fn preview_and_run(repo: &Path, operation: &Operation, root: &str) -> RunResult {
    let preview = operations::preview(&context(), repo, operation, None).expect("a preview");
    println!("  {}", show(&preview.title, root));
    for line in &preview.summary {
        println!("    | {}", show(line, root));
    }
    for step in &preview.steps {
        println!("    $ {}", show(&step.display, root));
    }
    for blocker in &preview.blockers {
        println!("    unavailable: {}", show(blocker, root));
    }
    for warning in &preview.warnings {
        println!("    warning: {}", show(warning, root));
    }
    let result = operations::run(
        &context(),
        repo,
        operation,
        &preview.expected,
        None,
        &Cancel::new(),
        &mut |_| {},
    );
    println!(
        "    -> {:?}: {}",
        result.outcome,
        show(&result.message, root)
    );
    result
}

fn index_content(repo: &Path, path: &str) -> Vec<u8> {
    git_bytes(repo, &["cat-file", "blob", &format!(":{path}")])
}

fn walkthrough(root: &Path, checks: &mut Checks) {
    let shown_root = root.display().to_string();
    let repo = new_repo(root, "walk");
    write(&repo, "a.txt", "one\ntwo\nthree\nfour\n");
    write(&repo, "gone.txt", "bye\n");
    write(&repo, "image.bin", b"\x00\x01\x02");
    write(&repo, "crlf.txt", "a\nb\n");
    commit_all(&repo, "first");
    git(&repo, &["config", "core.autocrlf", "true"]);
    write(&repo, "a.txt", "one\nTWO\nthree\nfour\nfive\n");
    std::fs::remove_file(repo.join("gone.txt")).expect("removed");
    write(&repo, "image.bin", b"\x00\x01\x03");
    write(&repo, "crlf.txt", "a\r\nB\r\nc\r\n");
    write(&repo, "new.txt", "new\n");
    let before: Vec<(String, Vec<u8>)> = ["a.txt", "image.bin", "crlf.txt", "new.txt"]
        .iter()
        .map(|path| {
            (
                (*path).to_owned(),
                std::fs::read(repo.join(path)).expect("read"),
            )
        })
        .collect();

    println!("walkthrough:");
    let state = staging::uncommitted(&repo).expect("the state");
    for file in &state.files {
        println!(
            "  {} {:?}{} staged {:?}",
            file.path,
            file.status,
            file.whole
                .as_ref()
                .map_or_else(String::new, |whole| format!(
                    " (whole file: {})",
                    whole.words
                )),
            file.staged
        );
    }
    // A line: "two" -> "TWO" as the page would send it, both sides of the pair.
    let result = preview_and_run(
        &repo,
        &Operation::Stage {
            files: vec![pick(
                &state,
                "a.txt",
                spans(&[(Side::Old, 2, 2), (Side::New, 2, 2)]),
            )],
        },
        &shown_root,
    );
    checks.check(result.outcome == Outcome::Done, "stage a pair of lines");
    checks.check(
        index_content(&repo, "a.txt") == b"one\nTWO\nthree\nfour\n",
        "the pair staged, nothing else",
    );
    let state = staging::uncommitted(&repo).expect("the state");
    checks.check(
        file(&state, "a.txt").staged == Staged::Partly,
        "read back as partly staged",
    );
    // A hunk: the page expands it to its lines; here the added "five".
    let result = operations::run_now(
        &context(),
        &repo,
        &Operation::Stage {
            files: vec![pick(&state, "a.txt", spans(&[(Side::New, 5, 5)]))],
        },
        &mut |_| {},
    );
    println!("  stage a.txt line 5 at once -> {:?}", result.outcome);
    checks.check(
        index_content(&repo, "a.txt") == b"one\nTWO\nthree\nfour\nfive\n",
        "every line staged",
    );
    // Whole files of every other kind.
    let state = staging::uncommitted(&repo).expect("the state");
    let result = preview_and_run(
        &repo,
        &Operation::Stage {
            files: ["gone.txt", "image.bin", "crlf.txt", "new.txt"]
                .iter()
                .map(|path| pick(&state, path, Pick::File))
                .collect(),
        },
        &shown_root,
    );
    checks.check(result.outcome == Outcome::Done, "stage whole files");
    checks.check(
        index_content(&repo, "crlf.txt") == b"a\nB\nc\n",
        "line ends as git add stores them",
    );
    // Unstage one line again, and a whole file.
    let state = staging::uncommitted(&repo).expect("the state");
    let result = preview_and_run(
        &repo,
        &Operation::Unstage {
            files: vec![
                pick(&state, "a.txt", spans(&[(Side::New, 5, 5)])),
                pick(&state, "image.bin", Pick::File),
            ],
        },
        &shown_root,
    );
    checks.check(result.outcome == Outcome::Done, "unstage a line and a file");
    checks.check(
        index_content(&repo, "a.txt") == b"one\nTWO\nthree\nfour\n",
        "the line unstaged",
    );
    // A hook that fails, then the commit.
    let hook = repo.join(".git/hooks/pre-commit");
    std::fs::write(&hook, "#!/bin/sh\necho 'checking...'\nexit 1\n").expect("hook");
    std::process::Command::new("chmod")
        .arg("+x")
        .arg(&hook)
        .status()
        .expect("chmod");
    let message = Operation::Commit {
        message: Some("Stage what was picked\n\nFrom the example.".to_owned()),
    };
    let result = preview_and_run(&repo, &message, &shown_root);
    checks.check(
        matches!(result.outcome, Outcome::Failed { .. }) && result.details.contains("checking"),
        "a failing hook stops the commit and its words come back",
    );
    std::fs::remove_file(&hook).expect("hook removed");
    let result = preview_and_run(&repo, &message, &shown_root);
    checks.check(
        result.outcome == Outcome::Done && result.commit.is_some(),
        "commit",
    );
    checks.check(
        git(&repo, &["show", "HEAD:a.txt"]) == "one\nTWO\nthree\nfour\n",
        "only what was staged is committed",
    );
    for (path, bytes) in &before {
        checks.check(
            std::fs::read(repo.join(path)).expect("read") == *bytes,
            &format!("{path} unchanged on disk"),
        );
    }
}

fn median(mut times: Vec<f64>) -> f64 {
    times.sort_by(f64::total_cmp);
    times[times.len() / 2]
}

fn time<T>(runs: usize, mut work: impl FnMut() -> T) -> (f64, T) {
    let mut times = Vec::new();
    let mut last = None;
    for _ in 0..runs {
        let started = Instant::now();
        last = Some(work());
        times.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    (median(times), last.expect("at least one run"))
}

/// One file of 50,000 lines, every other one changed (25,000 changes of one line each), and
/// one of 50,000 lines all replaced (one change of 50,000 lines each way).
fn big_files(root: &Path, runs: usize, checks: &mut Checks) {
    println!("50,000 lines:");
    let repo = new_repo(root, "big");
    let old: String = (0..50_000)
        .map(|n| format!("line {n} of the old text\n"))
        .collect();
    let alternate: String = (0..50_000)
        .map(|n| {
            if n % 2 == 0 {
                format!("line {n} of the new text\n")
            } else {
                format!("line {n} of the old text\n")
            }
        })
        .collect();
    let replaced: String = (0..50_000).map(|n| format!("row {n}, all new\n")).collect();
    write(&repo, "alternate.txt", &old);
    write(&repo, "replaced.txt", &old);
    commit_all(&repo, "first");
    write(&repo, "alternate.txt", &alternate);
    write(&repo, "replaced.txt", &replaced);
    for (path, changed) in [("alternate.txt", 25_000_u32), ("replaced.txt", 50_000)] {
        // One line (a pair: the old and the new line), then every other changed line.
        let mut one = Vec::new();
        let mut half = Vec::new();
        let mut half_lines = Vec::new();
        let unstage_all = |repo: &Path| {
            git(repo, &["reset", "--quiet", "--", path]);
        };
        for _ in 0..runs {
            unstage_all(&repo);
            let state = staging::uncommitted(&repo).expect("state");
            let line = if path == "alternate.txt" {
                2 * 100 + 1
            } else {
                101
            };
            let operation = Operation::Stage {
                files: vec![pick(
                    &state,
                    path,
                    spans(&[(Side::Old, line, line), (Side::New, line, line)]),
                )],
            };
            let started = Instant::now();
            let result = operations::run_now(&context(), &repo, &operation, &mut |_| {});
            one.push(started.elapsed().as_secs_f64() * 1000.0);
            checks.check(
                result.outcome == Outcome::Done,
                &format!("{path}: one line"),
            );

            unstage_all(&repo);
            let state = staging::uncommitted(&repo).expect("state");
            // Every other changed line of each side.
            let numbers: Vec<u32> = if path == "alternate.txt" {
                (0..changed).map(|k| 2 * k + 1).collect()
            } else {
                (1..=changed).collect()
            };
            let mut list = Vec::new();
            for (at, number) in numbers.iter().enumerate() {
                if at % 2 == 0 {
                    list.push(LineSpan {
                        side: Side::Old,
                        first: *number,
                        last: *number,
                    });
                    list.push(LineSpan {
                        side: Side::New,
                        first: *number,
                        last: *number,
                    });
                }
            }
            half_lines.push(list.len());
            let operation = Operation::Stage {
                files: vec![pick(
                    &state,
                    path,
                    Pick::Lines {
                        spans: list,
                        mode: false,
                    },
                )],
            };
            let started = Instant::now();
            let result = operations::run_now(&context(), &repo, &operation, &mut |_| {});
            half.push(started.elapsed().as_secs_f64() * 1000.0);
            checks.check(
                result.outcome == Outcome::Done,
                &format!("{path}: every other line ({:?})", result.outcome),
            );
        }
        let (read_ms, state) = time(runs, || staging::uncommitted(&repo).expect("state"));
        let entry = file(&state, path);
        checks.check(
            entry.staged == Staged::Partly,
            &format!("{path}: read back as partly staged"),
        );
        checks.check(
            entry.staged_lines_on_request && entry.staged_lines.is_none(),
            &format!("{path}: its runs come on request"),
        );
        let (lines_ms, lines) = time(runs, || staging::staged_lines(&repo, path).expect("lines"));
        let bytes = lines.to_bytes();
        let json = serde_json::to_vec(&lines).expect("json");
        let runs_count = lines.staged.removed.len() + lines.staged.added.len();
        println!(
            "  {path}: stage one line {:.0} ms, every other line ({} spans) {:.0} ms; read the list {:.0} ms; its staged lines {:.0} ms, {} runs: {} bytes as bytes, {} as JSON",
            median(one),
            half_lines[0],
            median(half),
            read_ms,
            lines_ms,
            runs_count,
            bytes.len(),
            json.len()
        );
    }
}

/// 500 changed files: a third with nothing staged, a third partly, a third whole.
fn many_files(root: &Path, runs: usize, checks: &mut Checks) {
    println!("500 files:");
    let repo = new_repo(root, "many");
    let body = |n: usize, version: &str| -> String {
        (0..120)
            .map(|line| {
                if line % 10 == 3 {
                    format!("fn item_{n}_{line}() {{ {version} }}\n")
                } else {
                    format!("// file {n}, line {line}\n")
                }
            })
            .collect()
    };
    for n in 0..500 {
        write(&repo, &format!("src/module_{n:03}.rs"), body(n, "old"));
    }
    commit_all(&repo, "first");
    for n in 0..500 {
        write(&repo, &format!("src/module_{n:03}.rs"), body(n, "new"));
    }
    git(&repo, &["add", "--", "src/module_0*.rs"]);
    let state = staging::uncommitted(&repo).expect("state");
    let partly: Vec<FilePick> = (300..400)
        .map(|n| {
            let path = format!("src/module_{n:03}.rs");
            pick(
                &state,
                &path,
                spans(&[(Side::Old, 4, 4), (Side::New, 4, 4)]),
            )
        })
        .collect();
    let started = Instant::now();
    let result = operations::run_now(
        &context(),
        &repo,
        &Operation::Stage { files: partly },
        &mut |_| {},
    );
    let staging_100 = started.elapsed().as_secs_f64() * 1000.0;
    checks.check(
        result.outcome == Outcome::Done,
        "stage a line in 100 files at once",
    );
    // The usual click: one changed line of a small file, among 500 changed files.
    let mut one_line = Vec::new();
    for _ in 0..runs {
        git(&repo, &["reset", "--quiet", "--", "src/module_450.rs"]);
        let state = staging::uncommitted(&repo).expect("state");
        let operation = Operation::Stage {
            files: vec![pick(
                &state,
                "src/module_450.rs",
                spans(&[(Side::Old, 14, 14), (Side::New, 14, 14)]),
            )],
        };
        let started = Instant::now();
        let result = operations::run_now(&context(), &repo, &operation, &mut |_| {});
        one_line.push(started.elapsed().as_secs_f64() * 1000.0);
        checks.check(
            result.outcome == Outcome::Done,
            "stage one line of a small file",
        );
    }
    git(&repo, &["reset", "--quiet", "--", "src/module_450.rs"]);
    let (read_ms, state) = time(runs, || staging::uncommitted(&repo).expect("state"));
    let json = serde_json::to_vec(&state).expect("json");
    let counts = |kind: Staged| {
        state
            .files
            .iter()
            .filter(|file| file.staged == kind)
            .count()
    };
    checks.check(
        state.files.len() == 500
            && counts(Staged::All) == 100
            && counts(Staged::Partly) == 100
            && counts(Staged::None) == 300,
        "500 files: 100 staged, 100 partly, 300 not",
    );
    let target = DiffTarget::Uncommitted;
    let (fingerprint_ms, _) = time(runs, || {
        diff::fingerprint(&repo, &target).expect("fingerprint")
    });
    let (stream_ms, bytes) = time(runs, || {
        let mut total = 0;
        diff::stream_patch(&repo, &target, PatchStreamOptions::default(), |batch| {
            total += batch.len();
            true
        })
        .expect("stream");
        total
    });
    let commit = Operation::Commit { message: None };
    let (preview_ms, preview) = time(runs, || {
        operations::preview(&context(), &repo, &commit, None).expect("preview")
    });
    checks.check(
        preview
            .expected
            .commit
            .as_ref()
            .is_some_and(|state| state.file_count == 200),
        "the commit preview lists 200 staged files",
    );
    println!(
        "  read the list {:.0} ms ({} files, {} KB as JSON); stage one line of one file {:.0} ms; stage a line in 100 files at once {:.0} ms; uncommitted fingerprint {:.0} ms; whole uncommitted patch {:.0} ms ({} KB); commit preview {:.0} ms",
        read_ms,
        state.files.len(),
        json.len() / 1024,
        median(one_line),
        staging_100,
        fingerprint_ms,
        stream_ms,
        bytes / 1024,
        preview_ms
    );
}

/// 500 untracked files of 120 lines each, beside the 500 changed ones: reading the list counts
/// every one's lines (as the diff shows them), which the list then shows.
fn many_untracked(root: &Path, runs: usize, checks: &mut Checks) {
    println!("500 untracked files:");
    let repo = new_repo(root, "untracked");
    write(&repo, "README.md", "a sample\n");
    commit_all(&repo, "first");
    let body = |n: usize| -> String {
        (0..120)
            .map(|line| format!("// new file {n}, line {line}\n"))
            .collect()
    };
    for n in 0..500 {
        write(&repo, &format!("new/file_{n:03}.rs"), body(n));
    }
    let (read_ms, state) = time(runs, || staging::uncommitted(&repo).expect("state"));
    checks.check(
        state.files.len() == 500
            && state
                .files
                .iter()
                .all(|file| file.untracked && file.lines.is_some_and(|lines| lines.added == 120)),
        "500 untracked files, each with its 120 lines counted",
    );
    println!(
        "  read the list {read_ms:.0} ms ({} files)",
        state.files.len()
    );
}

/// What a tick costs in the core with many uncommitted files (`count`, a third of them new and
/// untracked, two tracked files and one new one near the diff's 1 MB limit): reading the list,
/// the Uncommitted fingerprint and the whole patch as the page loads it, ticking and unticking
/// a new file whole and one line of a tracked file. Each with the git processes it started.
fn many_ticks(root: &Path, runs: usize, count: usize, checks: &mut Checks) {
    println!("{count} uncommitted files, a third untracked, three near 1 MB:");
    let repo = new_repo(root, &format!("ticks-{count}"));
    let tracked = count * 2 / 3;
    let lines_of = |n: usize, version: &str| -> String {
        (0..20 + (n * 37) % 300)
            .map(|line| {
                if line % 25 == 7 {
                    format!("let item_{n}_{line} = \"{version}\";\n")
                } else {
                    format!("// file {n}, line {line}\n")
                }
            })
            .collect()
    };
    let big = |version: &str| -> String {
        // About 900 KB: under the diff's 1 MB limit, so loaded with everything else.
        (0..15_000)
            .map(|line| format!("// big file, line {line:06}, {version} ....................\n"))
            .collect()
    };
    for n in 0..tracked {
        write(&repo, &format!("src/m_{n:04}.rs"), lines_of(n, "old"));
    }
    write(&repo, "big/one.txt", big("old"));
    write(&repo, "big/two.txt", big("old"));
    commit_all(&repo, "first");
    for n in 0..tracked {
        write(&repo, &format!("src/m_{n:04}.rs"), lines_of(n, "new"));
    }
    write(&repo, "big/one.txt", big("new"));
    write(&repo, "big/two.txt", big("new"));
    for n in tracked..count {
        write(&repo, &format!("new/n_{n:04}.rs"), lines_of(n, "fresh"));
    }
    write(&repo, "new/big.txt", big("fresh"));
    let target = DiffTarget::Uncommitted;
    let counted = |work: &mut dyn FnMut()| {
        let before = gitool_core::git_processes_started();
        work();
        gitool_core::git_processes_started() - before
    };
    let mut list_processes = 0;
    let (read_ms, state) = time(runs, || {
        let before = gitool_core::git_processes_started();
        let state = staging::uncommitted(&repo).expect("state");
        list_processes = gitool_core::git_processes_started() - before;
        state
    });
    checks.check(
        state.files.len() == count + 3,
        &format!("{count} uncommitted files listed"),
    );
    let fingerprint_processes = counted(&mut || {
        diff::fingerprint(&repo, &target).expect("fingerprint");
    });
    let (fingerprint_ms, fingerprint) = time(runs, || {
        diff::fingerprint(&repo, &target).expect("fingerprint")
    });
    let options = || PatchStreamOptions {
        max_file_bytes: Some(1_000_000),
        ..PatchStreamOptions::default()
    };
    let stream_processes = counted(&mut || {
        diff::stream_patch(&repo, &target, options(), |_| true).expect("stream");
    });
    let (stream_ms, bytes) = time(runs, || {
        let mut total = 0;
        diff::stream_patch(&repo, &target, options(), |batch| {
            total += batch.len();
            true
        })
        .expect("stream");
        total
    });
    // A new file ticked whole, then unticked; then one line of a tracked file.
    let new_file = format!("new/n_{:04}.rs", tracked + (count - tracked) / 2);
    let tracked_file = format!("src/m_{:04}.rs", tracked / 2);
    let mut fingerprint_moved = false;
    let (stage_new_ms, stage_new_processes, unstage_new_ms, unstage_new_processes) = {
        let mut stage = Vec::new();
        let mut unstage = Vec::new();
        let (mut stage_processes, mut unstage_processes) = (0, 0);
        for _ in 0..runs {
            let state = staging::uncommitted(&repo).expect("state");
            let before = gitool_core::git_processes_started();
            let started = Instant::now();
            let result = operations::run_now(
                &context(),
                &repo,
                &Operation::Stage {
                    files: vec![pick(&state, &new_file, Pick::File)],
                },
                &mut |_| {},
            );
            stage.push(started.elapsed().as_secs_f64() * 1000.0);
            stage_processes = gitool_core::git_processes_started() - before;
            checks.check(result.outcome == Outcome::Done, "stage a new file whole");
            fingerprint_moved |=
                diff::fingerprint(&repo, &target).expect("fingerprint") != fingerprint;
            let state = staging::uncommitted(&repo).expect("state");
            let before = gitool_core::git_processes_started();
            let started = Instant::now();
            let result = operations::run_now(
                &context(),
                &repo,
                &Operation::Unstage {
                    files: vec![pick(&state, &new_file, Pick::File)],
                },
                &mut |_| {},
            );
            unstage.push(started.elapsed().as_secs_f64() * 1000.0);
            unstage_processes = gitool_core::git_processes_started() - before;
            checks.check(result.outcome == Outcome::Done, "unstage a new file whole");
        }
        (
            median(stage),
            stage_processes,
            median(unstage),
            unstage_processes,
        )
    };
    let mut times = |name: &str, operation: &dyn Fn(&Uncommitted) -> Operation| {
        let mut taken = Vec::new();
        let mut processes = 0;
        for _ in 0..runs {
            let state = staging::uncommitted(&repo).expect("state");
            let operation = operation(&state);
            let before = gitool_core::git_processes_started();
            let started = Instant::now();
            let result = operations::run_now(&context(), &repo, &operation, &mut |_| {});
            taken.push(started.elapsed().as_secs_f64() * 1000.0);
            processes = gitool_core::git_processes_started() - before;
            checks.check(result.outcome == Outcome::Done, name);
        }
        (median(taken), processes)
    };
    let (line_ms, line_processes) = times("stage and unstage one line", &|state: &Uncommitted| {
        let staged = file(state, &tracked_file).staged != Staged::None;
        let picked = pick(state, &tracked_file, spans(&[(Side::Old, 8, 8)]));
        if staged {
            Operation::Unstage {
                files: vec![picked],
            }
        } else {
            Operation::Stage {
                files: vec![picked],
            }
        }
    });
    // Select-all: every file whole (a path once), then every one back.
    let whole_picks = |state: &Uncommitted| -> Vec<FilePick> {
        let mut seen = std::collections::HashSet::new();
        state
            .files
            .iter()
            .filter(|listed| seen.insert(listed.path.clone()))
            .map(|listed| pick(state, &listed.path, Pick::File))
            .collect()
    };
    let state = staging::uncommitted(&repo).expect("state");
    let before = gitool_core::git_processes_started();
    let started = Instant::now();
    let result = operations::run_now(
        &context(),
        &repo,
        &Operation::Stage {
            files: whole_picks(&state),
        },
        &mut |_| {},
    );
    let all_ms = started.elapsed().as_secs_f64() * 1000.0;
    let all_processes = gitool_core::git_processes_started() - before;
    checks.check(result.outcome == Outcome::Done, "tick every file");
    let state = staging::uncommitted(&repo).expect("state");
    checks.check(
        state
            .files
            .iter()
            .all(|listed| listed.staged == Staged::All),
        "every file ticked",
    );
    let before = gitool_core::git_processes_started();
    let started = Instant::now();
    let result = operations::run_now(
        &context(),
        &repo,
        &Operation::Unstage {
            files: whole_picks(&state),
        },
        &mut |_| {},
    );
    let none_ms = started.elapsed().as_secs_f64() * 1000.0;
    let none_processes = gitool_core::git_processes_started() - before;
    checks.check(result.outcome == Outcome::Done, "untick every file");
    println!(
        "  tick every file (select-all) {all_ms:.0} ms ({all_processes} git), untick every file {none_ms:.0} ms ({none_processes} git)"
    );
    println!(
        "  read the list {read_ms:.0} ms ({list_processes} git); uncommitted fingerprint {fingerprint_ms:.0} ms ({fingerprint_processes} git); whole patch as the page loads it {stream_ms:.0} ms ({} KB, {stream_processes} git)",
        bytes / 1024
    );
    println!(
        "  tick a new file whole {stage_new_ms:.0} ms ({stage_new_processes} git), untick it {unstage_new_ms:.0} ms ({unstage_new_processes} git); tick or untick one line {line_ms:.0} ms ({line_processes} git); the fingerprint moved when a new file was ticked: {fingerprint_moved}"
    );
}

/// A tick, made from the list as it is.
type TickOf<'a> = dyn Fn(&Uncommitted) -> Operation + 'a;

/// One tick end to end, as the app goes through it, with `count` uncommitted files (a third of
/// them new): the operation; the staging controller reading the list back; and what each of the
/// watcher's reports of it sets off on the page (`src/features/live/refresh.ts`): the checkout's
/// status (its counts), the Uncommitted diff comparing its fingerprint, and the list read again,
/// which the page skips when the report is of the index alone with the stamp the controller's
/// read carries. A real watcher on the sample makes the reports. Git processes per step.
fn end_to_end(root: &Path, count: usize, checks: &mut Checks) {
    println!("one tick end to end, {count} uncommitted files (a third new), a watcher on them:");
    let repo = new_repo(root, &format!("end-to-end-{count}"));
    let tracked = count * 2 / 3;
    let lines_of = |n: usize, version: &str| -> String {
        (0..40)
            .map(|line| {
                if line % 10 == 3 {
                    format!("let v_{n}_{line} = \"{version}\";\n")
                } else {
                    format!("// file {n}, line {line}\n")
                }
            })
            .collect()
    };
    for n in 0..tracked {
        write(&repo, &format!("src/m_{n:04}.rs"), lines_of(n, "old"));
    }
    commit_all(&repo, "first");
    for n in 0..tracked {
        write(&repo, &format!("src/m_{n:04}.rs"), lines_of(n, "new"));
    }
    for n in tracked..count {
        write(&repo, &format!("new/n_{n:04}.rs"), lines_of(n, "fresh"));
    }
    let key = repo.display().to_string();
    let (sender, receiver) = std::sync::mpsc::channel::<ChangeBatch>();
    let watcher = watch::Watcher::start(move |batch| {
        let _ = sender.send(batch);
    })
    .expect("the watcher");
    watcher.set_repositories(vec![watch::WatchedRepository {
        id: 1,
        path: key.clone(),
    }]);
    // Reports until none has come for `quiet`.
    let reports = |quiet: Duration| -> Vec<ChangeBatch> {
        let mut batches = Vec::new();
        while let Ok(batch) = receiver.recv_timeout(quiet) {
            batches.push(batch);
        }
        batches
    };
    reports(Duration::from_millis(1500));
    let counted = |work: &mut dyn FnMut()| {
        let before = gitool_core::git_processes_started();
        work();
        gitool_core::git_processes_started() - before
    };
    let index = repo.join(".git/index");
    let new_file = format!("new/n_{tracked:04}.rs");
    let ticks: [(&str, Box<TickOf>); 4] = [
        (
            "a new file whole",
            Box::new(|state| Operation::Stage {
                files: vec![pick(state, &new_file, Pick::File)],
            }),
        ),
        (
            "a tracked file whole",
            Box::new(|state| Operation::Stage {
                files: vec![pick(state, "src/m_0000.rs", Pick::File)],
            }),
        ),
        (
            "one line",
            Box::new(|state| Operation::Stage {
                files: vec![pick(state, "src/m_0001.rs", spans(&[(Side::Old, 4, 4)]))],
            }),
        ),
        (
            "every file (select-all)",
            Box::new(|state| {
                let mut seen = std::collections::HashSet::new();
                Operation::Stage {
                    files: state
                        .files
                        .iter()
                        .filter(|listed| listed.staged != Staged::All)
                        .filter(|listed| seen.insert(listed.path.clone()))
                        .map(|listed| pick(state, &listed.path, Pick::File))
                        .collect(),
                }
            }),
        ),
    ];
    for (name, operation) in &ticks {
        let state = staging::uncommitted(&repo).expect("state");
        // What reading the list before set off (a refresh of the index) is not this tick's.
        reports(Duration::from_millis(1500));
        let operation = operation(&state);
        let tick = counted(&mut || {
            let result = operations::run_now(&context(), &repo, &operation, &mut |_| {});
            checks.check(result.outcome == Outcome::Done, name);
        });
        let written = std::fs::read(&index).expect("the index");
        let mut read = None;
        let started = Instant::now();
        let list = counted(&mut || read = Some(staging::uncommitted(&repo).expect("state")));
        let list_ms = started.elapsed().as_secs_f64() * 1000.0;
        let rewrote = std::fs::read(&index).expect("the index") != written;
        let stamp = read.and_then(|read| read.index_stamp);
        let batches = reports(Duration::from_millis(2500));
        let changes: Vec<&RepositoryChange> = batches
            .iter()
            .flat_map(|batch| &batch.repositories)
            .filter(|change| change.locations.contains(&key))
            .collect();
        let kept = !changes.is_empty()
            && changes.iter().all(|change| {
                !change.refs
                    && change
                        .index_only
                        .iter()
                        .any(|only| only.location == key && Some(&only.stamp) == stamp.as_ref())
            });
        let status = counted(&mut || {
            status::location_status(&repo).expect("status");
        });
        let fingerprint = counted(&mut || {
            diff::fingerprint(&repo, &DiffTarget::Uncommitted).expect("fingerprint");
        });
        let reported = changes.len();
        let reads_before = 1 + reported;
        let reads_after = if kept { 1 } else { reads_before };
        let others = (status + fingerprint) * reported;
        println!(
            "  {name}: {reported} report(s), the index alone with the read's stamp: {kept}; the read rewrote the index: {rewrote}"
        );
        println!(
            "    list reads {reads_before} -> {reads_after} ({list_ms:.0} ms, {list} git each); git processes {} -> {} (the tick {tick}, status {status} and fingerprint {fingerprint} per report)",
            tick + list * reads_before + others,
            tick + list * reads_after + others,
        );
        checks.check(
            kept,
            &format!("{name}: the report is of what the list read back"),
        );
    }
}

fn main() {
    let runs: usize = std::env::args()
        .nth(1)
        .map_or(5, |text| text.parse().expect("a number of runs"));
    let only_end_to_end = std::env::args().nth(2).as_deref() == Some("end-to-end");
    guard::enable();
    let root = std::env::temp_dir()
        .canonicalize()
        .expect("the temporary folder")
        .join(format!("gitool-staging-example-{}", std::process::id()));
    std::fs::create_dir_all(&root).expect("the sample folder");
    let mut checks = Checks {
        failed: Vec::new(),
        passed: 0,
    };
    if !only_end_to_end {
        walkthrough(&root, &mut checks);
        big_files(&root, runs, &mut checks);
        many_files(&root, runs, &mut checks);
        many_untracked(&root, runs, &mut checks);
        many_ticks(&root, runs, 300, &mut checks);
        many_ticks(&root, runs, 1000, &mut checks);
    }
    end_to_end(&root, 120, &mut checks);
    end_to_end(&root, 1000, &mut checks);
    std::fs::remove_dir_all(&root).expect("the sample folder goes");
    println!(
        "checks: {} passed, {} failed",
        checks.passed,
        checks.failed.len()
    );
    if !checks.failed.is_empty() {
        std::process::exit(1);
    }
}
