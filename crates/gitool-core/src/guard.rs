//! Offline mode: under `cargo test` and in every self-test, nothing gitool runs may reach the
//! network, run a real `gh`, or change a repository outside the system's temporary folders.
//!
//! This is structural, not something each test remembers:
//! - every git command built in `git.rs` gets `GIT_ALLOW_PROTOCOL=file`, so git refuses
//!   https, ssh and git transports before it connects (a remote that is a local bare
//!   repository still works), and the developer's global and system git configuration is
//!   left out (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`): a signing key, a
//!   hooks folder or a credential helper of a real person never runs on a synthetic repository;
//! - a `gh` that does not live under a temporary folder is refused before it starts, and so is
//!   `<gh> --version`;
//! - an operation that changes a repository refuses one outside a temporary folder, so that a
//!   mistake in a test can never point it at a real checkout.
//!
//! It is on in this crate's own tests (`cfg(test)`), in any process whose environment has
//! `GITOOL_SELFTEST` (the app in self-test mode, whichever runner started it), and once
//! [`enable`] has been called. It cannot be turned off again.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

/// Present in the environment of every self-test launch (see `src-tauri/src/selftest.rs`).
pub const SELFTEST_ENV: &str = "GITOOL_SELFTEST";

static ENABLED: AtomicBool = AtomicBool::new(false);

/// Turns offline mode on for the rest of this process.
pub fn enable() {
    ENABLED.store(true, Ordering::SeqCst);
}

/// Whether offline mode is on; see the module comment.
#[must_use]
pub fn active() -> bool {
    static FROM_ENVIRONMENT: OnceLock<bool> = OnceLock::new();
    cfg!(test)
        || ENABLED.load(Ordering::SeqCst)
        || *FROM_ENVIRONMENT.get_or_init(|| std::env::var_os(SELFTEST_ENV).is_some())
}

/// Sets what offline mode needs on a git command (or on a program that runs git, like gh).
pub(crate) fn apply_git(command: &mut Command) {
    if active() {
        command
            .env("GIT_ALLOW_PROTOCOL", "file")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null");
    }
}

/// The folders offline mode treats as temporary: this process's temporary folder and `/tmp`,
/// each as its canonical path (on macOS `/var/folders/...` and `/tmp` are links into
/// `/private`). The temporary folder is `$TMPDIR` when that is set: macOS sets one per user;
/// on Linux it is usually unset (then `/tmp`), and a run that must keep its files elsewhere
/// sets it to a folder of its own, never to a folder that holds real repositories.
fn temporary_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for root in [std::env::temp_dir(), PathBuf::from("/tmp")] {
        if let Ok(canonical) = root.canonicalize()
            && !roots.contains(&canonical)
        {
            roots.push(canonical);
        }
    }
    roots
}

/// Whether `path` (canonicalised; it must exist) lies under a temporary folder.
fn under_temporary(path: &Path) -> bool {
    let Ok(canonical) = path.canonicalize() else {
        return false;
    };
    under_temporary_resolved(&canonical)
}

/// Whether `path`, already resolved, lies under a temporary folder.
fn under_temporary_resolved(path: &Path) -> bool {
    temporary_roots().iter().any(|root| path.starts_with(root))
}

/// Refuses, in offline mode, a gh that does not live under a temporary folder: there it can
/// only be a fake one written by a test.
///
/// # Errors
/// Says why the program may not run.
pub(crate) fn check_gh(program: &Path) -> Result<(), String> {
    if !active() || under_temporary(program) {
        return Ok(());
    }
    Err(format!(
        "offline mode (a test or self-test) runs no gh outside the temporary folder, and {} is not in it",
        program.display()
    ))
}

/// Refuses, in offline mode, a helper's data folder outside a temporary folder: a test never
/// touches real data. The folder need not exist yet (its nearest existing parent is checked).
///
/// # Errors
/// The folder is not under a temporary folder.
pub fn check_data_dir(dir: &Path) -> Result<(), String> {
    if !active() {
        return Ok(());
    }
    let refused = || {
        format!(
            "offline mode (a test or self-test) keeps a helper's data only under the temporary folder, and {} is not in it",
            dir.display()
        )
    };
    let absolute = std::path::absolute(dir).map_err(|_| refused())?;
    // The part that exists is resolved; the rest must be plain names (a `..` has none).
    let mut existing = absolute.as_path();
    let mut rest = Vec::new();
    while !existing.exists() {
        let (Some(parent), Some(name)) = (existing.parent(), existing.file_name()) else {
            return Err(refused());
        };
        rest.push(name);
        existing = parent;
    }
    let mut whole = existing.canonicalize().map_err(|_| refused())?;
    for name in rest.iter().rev() {
        whole.push(name);
    }
    if under_temporary_resolved(&whole) {
        Ok(())
    } else {
        Err(refused())
    }
}

/// Refuses, in offline mode, to change a repository outside a temporary folder.
///
/// # Errors
/// Says why the repository may not be changed.
pub(crate) fn check_repository(path: &Path) -> Result<(), String> {
    if !active() || under_temporary(path) {
        return Ok(());
    }
    Err(format!(
        "offline mode (a test or self-test) changes no repository outside the temporary folder, and {} is not in it",
        path.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::scratch;

    #[test]
    fn tests_always_run_offline() {
        assert!(active());
        let mut command = Command::new("git");
        apply_git(&mut command);
        let set: Vec<_> = command
            .get_envs()
            .map(|(name, value)| (name.to_owned(), value.map(ToOwned::to_owned)))
            .collect();
        assert!(set.contains(&("GIT_ALLOW_PROTOCOL".into(), Some("file".into()))));
        assert!(set.contains(&("GIT_CONFIG_GLOBAL".into(), Some("/dev/null".into()))));
        assert!(set.contains(&("GIT_CONFIG_NOSYSTEM".into(), Some("1".into()))));
    }

    #[test]
    fn only_programs_and_repositories_in_a_temporary_folder_pass() {
        let scratch = scratch();
        let fake = scratch.path.join("gh");
        std::fs::write(&fake, "#!/bin/sh\n").unwrap();
        assert_eq!(check_gh(&fake), Ok(()));
        assert_eq!(check_repository(&scratch.path), Ok(()));
        // This crate's own folder is never temporary.
        let real = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(check_repository(real).unwrap_err().contains("offline mode"));
        assert!(check_gh(&real.join("Cargo.toml")).is_err());
        assert!(check_gh(Path::new("/opt/homebrew/bin/gh")).is_err());
        assert!(check_gh(Path::new("/nonexistent/gh")).is_err());
    }
}
