//! Core logic for gitool. This crate must not depend on Tauri: the app shell in
//! `src-tauri` only forwards calls here, so everything can be tested without a window.

pub mod avatars;
pub mod branch;
pub mod clipboard;
pub mod commits;
pub mod diff;
pub mod folders;
mod git;
pub mod github;
pub mod guard;
mod index_stamp;
pub mod machine;
pub mod opener;
pub mod operations;
mod process;
pub mod remote;
pub mod repository;
pub mod sessions;
pub mod staging;
pub mod status;
pub mod store;
pub mod terminal;
pub mod tools;
mod untracked;
pub mod update;
pub mod watch;
pub mod worktree;

#[cfg(test)]
mod testing;

pub use git::{GitError, processes_started as git_processes_started};

/// Round-trip check used by the app's self-test to prove the shell reaches the core.
#[must_use]
pub fn ping(message: &str) -> String {
    format!("pong: {message}")
}

#[cfg(test)]
mod tests {
    use super::ping;

    #[test]
    fn ping_echoes_the_message() {
        assert_eq!(ping("hi"), "pong: hi");
    }
}
