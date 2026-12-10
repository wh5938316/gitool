//! What the process tests share: the one way they start the helper program ([`Place::helper`]),
//! and the temporary folder each test keeps its samples in.
//!
//! The test process is in offline mode like the core's own tests ([`guard::enable`], first thing
//! in every test), and every helper runs with an emptied environment plus only what is set here:
//! a synthetic home and temporary folder, its data folder, and `GITOOL_SELFTEST`. Its welcome
//! saying `offline` is the proof. `GITOOL_HELPER_BIN` runs another build of the helper (the
//! static Linux one, a release build) instead of this one's.

#![allow(dead_code, reason = "each test file uses its own part of it")]

use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus};
use std::time::{Duration, Instant};

use gitool_core::guard;
use gitool_core::remote::client::Client;

pub const PATIENCE: Duration = Duration::from_secs(20);

pub fn program() -> PathBuf {
    std::env::var_os("GITOOL_HELPER_BIN").map_or_else(
        || PathBuf::from(env!("CARGO_BIN_EXE_gitool-helper")),
        PathBuf::from,
    )
}

/// One test's temporary folder: a home, a temporary folder and data for its helpers, and its
/// sample repositories.
pub struct Place {
    _dir: tempfile::TempDir,
    pub root: PathBuf,
    data: PathBuf,
}

/// A place whose helpers keep their data in `install/data`.
pub fn place() -> Place {
    place_with_data(&["install", "data"])
}

/// A place whose helpers keep their data in `folders` under it (a resident helper's socket path
/// must be short).
pub fn place_with_data(folders: &[&str]) -> Place {
    guard::enable();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for folder in ["home", "tmp"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    let data = folders
        .iter()
        .fold(root.clone(), |path, folder| path.join(folder));
    Place {
        _dir: dir,
        root,
        data,
    }
}

impl Place {
    pub fn data(&self) -> PathBuf {
        self.data.clone()
    }

    /// The helper with an emptied environment and only what offline mode needs.
    pub fn helper(&self, arguments: &[&str]) -> Command {
        let mut command = Command::new(program());
        command
            .env_clear()
            .args(arguments)
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", self.root.join("home"))
            // The whole test folder: offline mode keeps a helper's data only under it.
            .env("TMPDIR", &self.root)
            .env("GITOOL_DATA_DIR", &self.data)
            .env("GITOOL_SELFTEST", "1");
        command
    }

    pub fn client(&self, window: u64) -> Client {
        let client = Client::spawn(self.helper(&["serve"]), "test", window).unwrap();
        assert!(
            client.welcome().offline,
            "the helper is not in offline mode"
        );
        client
    }

    /// A repository with one commit, its own identity, and nothing git does on its own.
    pub fn repository(&self, name: &str) -> PathBuf {
        let repo = self.root.join(name);
        std::fs::create_dir_all(&repo).unwrap();
        self.git(&repo, &["init", "--quiet", "--initial-branch=main"]);
        for (key, value) in [
            ("user.name", "test"),
            ("user.email", "test@example.invalid"),
            ("commit.gpgsign", "false"),
            ("maintenance.auto", "false"),
            ("gc.auto", "0"),
        ] {
            self.git(&repo, &["config", key, value]);
        }
        std::fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
        self.git(&repo, &["add", "--all"]);
        self.git(&repo, &["commit", "--quiet", "--message", "first"]);
        repo
    }

    /// git without any configuration but the repository's own.
    pub fn git(&self, dir: &Path, arguments: &[&str]) {
        let output = Command::new("git")
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", self.root.join("home"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .arg("-C")
            .arg(dir)
            .args(arguments)
            .output()
            .expect("git is needed to run these tests");
        assert!(
            output.status.success(),
            "git {arguments:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

pub fn text(path: &Path) -> String {
    path.to_str().unwrap().to_owned()
}

/// Waits for `child` to end, at most `within`; kills it after (and says so with `None`).
pub fn wait_within(child: &mut Child, within: Duration) -> Option<ExitStatus> {
    let deadline = Instant::now() + within;
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return Some(status);
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
