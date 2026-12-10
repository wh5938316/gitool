//! Helpers for tests that run real git in throwaway repositories.

use std::path::{Path, PathBuf};
use std::process::Command;

/// Runs `git <args>` in `dir` with a fixed identity and returns its stdout. Panics
/// when git fails: a test that cannot set up its repository has nothing to test.
pub fn git(dir: &Path, args: &[&str]) -> String {
    git_with(dir, &[], args)
}

/// [`git`] with more environment: a commit's dates (`GIT_COMMITTER_DATE`), an author name
/// that is not UTF-8 (`GIT_AUTHOR_NAME`).
pub fn git_with(dir: &Path, environment: &[(&str, &std::ffi::OsStr)], args: &[&str]) -> String {
    let output = Command::new("git")
        .envs(environment.iter().copied())
        // The developer's own configuration (a signing key, a hooks folder) stays out of
        // the synthetic repositories, as it does for the code under test (see `guard`).
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "init.defaultBranch=main",
            "-c",
            "core.quotePath=false",
        ])
        .args(args)
        .output()
        .expect("git is needed to run these tests");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

/// A temporary directory and its canonical path. Temporary directories on macOS live
/// under `/var`, which is a link to `/private/var`; git reports the canonical form.
pub struct Scratch {
    _dir: tempfile::TempDir,
    pub path: PathBuf,
}

pub fn scratch() -> Scratch {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().canonicalize().unwrap();
    Scratch { _dir: dir, path }
}

/// Writes `contents` to `path` inside `repo`, creating directories as needed.
pub fn write(repo: &Path, path: &str, contents: impl AsRef<[u8]>) {
    let full = repo.join(path);
    std::fs::create_dir_all(full.parent().unwrap()).unwrap();
    std::fs::write(full, contents).unwrap();
}

/// Writes a program for a test to run (a fake gh or git, a hook, a shell), executable by
/// anyone, creating its folder; returns its path.
///
/// A short-lived `sh` writes it, so that this process never has it open for writing. Linux
/// refuses to run a file that some process holds open for writing ("Text file busy"), and
/// while this process had it open, a child that another test thread starts at that moment
/// would hold a copy of the descriptor until it runs its own program: running the new program
/// right away then failed now and then.
pub fn write_executable(path: &Path, contents: impl AsRef<[u8]>) -> PathBuf {
    use std::io::Write as _;
    use std::os::unix::fs::PermissionsExt as _;
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut writer = Command::new("/bin/sh")
        .args(["-c", "cat > \"$1\"", "sh"])
        .arg(path)
        .stdin(std::process::Stdio::piped())
        .spawn()
        .expect("sh is needed to run these tests");
    writer
        .stdin
        .take()
        .unwrap()
        .write_all(contents.as_ref())
        .unwrap();
    let status = writer.wait().unwrap();
    assert!(status.success(), "{} was not written", path.display());
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.to_path_buf()
}

/// Commits everything in the working tree with `message`.
pub fn commit_all(repo: &Path, message: &str) {
    git(repo, &["add", "--all"]);
    git(
        repo,
        &["commit", "--quiet", "--allow-empty", "--message", message],
    );
}

/// A repository at `<scratch>/main` on branch `main` with one commit holding `a.txt`.
pub fn repo_with_commit(scratch: &Scratch) -> PathBuf {
    let repo = scratch.path.join("main");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "--quiet"]);
    write(&repo, "a.txt", "one\ntwo\n");
    commit_all(&repo, "first");
    repo
}

pub fn path_text(path: &Path) -> String {
    path.to_str().unwrap().to_owned()
}

/// Whether the git on PATH is `major.minor` or later, read from `git version`
/// (`git version 2.39.5 (Apple Git-154)` is 2.39). For a test of something git only does from
/// some release on: the test then says what an older git does instead.
pub fn git_at_least(major: u32, minor: u32) -> bool {
    let output = Command::new("git")
        .arg("version")
        .output()
        .expect("git is needed to run these tests");
    let text = String::from_utf8_lossy(&output.stdout);
    let mut numbers = text
        .trim()
        .strip_prefix("git version ")
        .unwrap_or_default()
        .split(|c: char| !c.is_ascii_digit())
        .map(|part| part.parse::<u32>().ok());
    match (numbers.next().flatten(), numbers.next().flatten()) {
        (Some(found_major), Some(found_minor)) => (found_major, found_minor) >= (major, minor),
        _ => panic!("cannot read git's version from {text:?}"),
    }
}
