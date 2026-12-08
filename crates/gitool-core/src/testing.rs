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
