//! Runs the user's own `git` binary, so their config, credentials and hooks apply.
//!
//! Which git, and the PATH it and everything it starts get, comes from `tools`: the login
//! shell's, resolved at startup, or a path chosen in Settings.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};

use crate::tools;

/// Why a git call did not produce a usable answer.
#[derive(Debug, thiserror::Error)]
pub enum GitError {
    /// There is no git to run: not found on PATH, or the one chosen in Settings is unusable.
    #[error("{0}")]
    Unavailable(String),
    /// The `git` program could not be started at all.
    #[error("could not start git: {0}")]
    Spawn(#[source] std::io::Error),
    /// git started but its output could not be read.
    #[error("could not read git's output: {0}")]
    Read(#[source] std::io::Error),
    /// git ran and reported failure.
    #[error("`git {args}` failed ({status}): {stderr}")]
    Failed {
        /// The arguments after the ones every call shares.
        args: String,
        /// The exit status as the OS reports it.
        status: String,
        /// What git wrote to stderr, trimmed.
        stderr: String,
    },
    /// git answered in a shape this code does not know.
    #[error("git printed something gitool does not understand: {0}")]
    Unparsed(String),
    /// The caller asked for something git must not be given (an option where a
    /// revision belongs, for instance).
    #[error("{0}")]
    Invalid(String),
}

impl GitError {
    /// What git wrote to stderr, when it ran and failed.
    pub(crate) fn stderr(&self) -> Option<&str> {
        match self {
            Self::Failed { stderr, .. } => Some(stderr),
            _ => None,
        }
    }
}

/// A `git` command for the checkout at `repo`, set up so that it never interferes with
/// anything else working in the same checkout and never waits for a person.
///
/// `--no-optional-locks` matters: a background `git status` or `git diff` otherwise
/// refreshes the index and takes `index.lock`, which makes a concurrent `git commit`
/// (an agent's, for instance) fail. It also keeps gitool's own reads from writing the
/// index, which the file watcher would otherwise report as a change (see `watch`).
///
/// # Errors
/// Fails when there is no git to run (see [`GitError::Unavailable`]).
pub(crate) fn command(repo: &Path) -> Result<Command, GitError> {
    command_with(repo, Pathspecs::Literal)
}

/// How a command reads the paths it is given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pathspecs {
    /// As file names, never as glob patterns (`--literal-pathspecs`).
    Literal,
    /// The command takes plain path names and refuses `--literal-pathspecs`
    /// (`check-ignore`).
    NotTaken,
}

fn command_with(repo: &Path, pathspecs: Pathspecs) -> Result<Command, GitError> {
    let environment = tools::current();
    let mut command = match &environment {
        Some(environment) => {
            let mut command =
                Command::new(environment.git_program().map_err(GitError::Unavailable)?);
            environment.apply(&mut command);
            command
        }
        None => Command::new("git"),
    };
    command.arg("--no-optional-locks");
    if pathspecs == Pathspecs::Literal {
        // Paths given after `--` are file names, never glob patterns: a file called
        // `*.ts` must not select every TypeScript file.
        command.arg("--literal-pathspecs");
    }
    command
        .arg("-C")
        .arg(repo)
        // Paths as they are, not octal-escaped, so non-ASCII file names stay readable.
        .args(["-c", "core.quotePath=false"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    Ok(command)
}

/// Runs `git <args>` in `repo` and returns everything it wrote to stdout.
pub(crate) fn output(repo: &Path, args: &[&str]) -> Result<Vec<u8>, GitError> {
    let output = command(repo)?
        .args(args)
        .output()
        .map_err(GitError::Spawn)?;
    if !output.status.success() {
        return Err(failed(args, &output.status, &output.stderr));
    }
    Ok(output.stdout)
}

/// Runs `git <args>` in `repo` with `input` on its stdin and returns its stdout.
pub(crate) fn output_with_input(
    repo: &Path,
    args: &[&str],
    input: &[u8],
) -> Result<Vec<u8>, GitError> {
    let output = run_with_input(repo, args, input, Pathspecs::Literal)?;
    if !output.status.success() {
        return Err(failed(args, &output.status, &output.stderr));
    }
    Ok(output.stdout)
}

/// Runs `git <args>` in `repo` with `input` on its stdin, whatever its exit status: for
/// commands whose status is an answer (`check-ignore` exits 1 when nothing is ignored).
pub(crate) fn run_with_input(
    repo: &Path,
    args: &[&str],
    input: &[u8],
    pathspecs: Pathspecs,
) -> Result<Output, GitError> {
    let mut child = command_with(repo, pathspecs)?
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(GitError::Spawn)?;
    let mut stdin = child.stdin.take().expect("stdin was requested as a pipe");
    let input = input.to_vec();
    // Written from its own thread: git may fill its stdout pipe before it has read all
    // of its input, and would then wait for us while we wait for it.
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let output = child.wait_with_output().map_err(GitError::Read)?;
    let _ = writer.join();
    Ok(output)
}

pub(crate) fn failed(args: &[&str], status: &std::process::ExitStatus, stderr: &[u8]) -> GitError {
    GitError::Failed {
        args: args.join(" "),
        status: status.to_string(),
        stderr: String::from_utf8_lossy(stderr).trim().to_owned(),
    }
}

/// Splits NUL-terminated output (`-z`) into its fields, as text.
pub(crate) fn nul_fields(raw: &[u8]) -> impl Iterator<Item = String> + '_ {
    raw.split(|byte| *byte == 0)
        .filter(|field| !field.is_empty())
        .map(|field| String::from_utf8_lossy(field).into_owned())
}

/// Refuses a revision that git would read as an option.
pub(crate) fn checked_revision(revision: &str) -> Result<&str, GitError> {
    if revision.is_empty() || revision.starts_with('-') || revision.contains(char::is_whitespace) {
        return Err(GitError::Invalid(format!(
            "{revision:?} is not a revision gitool will pass to git"
        )));
    }
    Ok(revision)
}

/// Runs `work` on every item with at most `threads` at a time, keeping the order.
/// For independent git processes (one `git status` per checkout, for instance).
pub(crate) fn parallel_map<T: Sync, R: Send>(
    items: &[T],
    threads: usize,
    work: impl Fn(&T) -> R + Sync,
) -> Vec<R> {
    if items.len() <= 1 || threads <= 1 {
        return items.iter().map(work).collect();
    }
    let next = std::sync::atomic::AtomicUsize::new(0);
    let results: Vec<std::sync::Mutex<Option<R>>> =
        items.iter().map(|_| std::sync::Mutex::new(None)).collect();
    std::thread::scope(|scope| {
        for _ in 0..threads.min(items.len()) {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(item) = items.get(index) else { break };
                    let result = work(item);
                    *results[index]
                        .lock()
                        .expect("no other thread panics holding it") = Some(result);
                }
            });
        }
    });
    results
        .into_iter()
        .map(|slot| {
            slot.into_inner()
                .expect("no thread panicked")
                .expect("every item was processed")
        })
        .collect()
}
