//! The programs gitool runs (git, and later gh) and the environment it runs them in.
//!
//! An app started from Finder gets launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), not
//! the one the user's shell sets up. The git it finds is then often not the git the user
//! runs (Homebrew's, say), and neither are the programs git starts in turn: credential
//! helpers, hooks, git-lfs. So the login shell is asked for its PATH once at startup
//! ([`resolve_shell_environment`]) and every child process gets it ([`ToolEnvironment::apply`]).
//!
//! Only the variables in [`IMPORTED_VARIABLES`] come from the shell; the rest of the
//! environment stays the app's own. Importing another variable is adding its name there.
//!
//! The environment is held here, process-wide, so that `git.rs` can use it without the app
//! shell threading it through every call. Until the shell starts a resolution, git runs with
//! this process's own environment, which is what tests and the examples rely on.
//!
//! Asking the shell takes from a tenth of a second to [`SHELL_TIMEOUT`], and git calls made
//! meanwhile would have to wait. So the app remembers the last answer ([`Remembered`]) and
//! starts with it ([`provisional`]) while the shell is asked again; when the answer differs,
//! it replaces the remembered one ([`settle`]) and the page reads everything again once.

use std::ffi::OsString;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use process_wrap::std::{CommandWrap, ProcessSession};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The variables taken from the login shell and set on every child process.
pub const IMPORTED_VARIABLES: &[&str] = &["PATH"];

/// How long the login shell may take to print its environment. Slow startup files (version
/// managers, prompts that ask the network) take a second or two; a shell that waits for input
/// never answers at all.
pub const SHELL_TIMEOUT: Duration = Duration::from_secs(5);

/// How long `<tool> --version` may take.
const VERSION_TIMEOUT: Duration = Duration::from_secs(5);

/// The shell to ask when `$SHELL` names none: macOS's default.
const DEFAULT_SHELL: &str = "/bin/zsh";

/// PATH when the shell cannot be asked: where Homebrew (Apple silicon, then Intel) and
/// MacPorts install, then the system's directories. The app's own PATH entries follow.
pub const FALLBACK_DIRECTORIES: &[&str] = &[
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/opt/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
];

/// Where the PATH that child processes get came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum PathSource {
    /// The user's login shell printed it, at this launch.
    LoginShell { shell: String },
    /// `shell` printed it at an earlier launch. With `reason` null the shell is being asked
    /// again right now; otherwise it could not be asked at this launch (`reason` says why)
    /// and the remembered PATH stays in use, as more likely right than the fallback.
    Remembered {
        shell: String,
        reason: Option<String>,
    },
    /// The shell could not be asked (`reason`), so a fixed list of usual directories is used.
    Fallback { shell: String, reason: String },
    /// Nothing was resolved: this process's own PATH (tests, the examples).
    Inherited,
}

/// A program gitool runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Tool {
    Git,
    Gh,
}

impl Tool {
    /// The program's name, as looked up on PATH.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Git => "git",
            Self::Gh => "gh",
        }
    }

    /// Where a path chosen by hand is kept in the database's settings.
    #[must_use]
    pub fn setting_key(self) -> &'static str {
        match self {
            Self::Git => "tools.git.path",
            Self::Gh => "tools.gh.path",
        }
    }
}

/// What is known about one tool.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ToolStatus {
    /// The program that is run; `null` when there is none that can be used.
    pub path: Option<String>,
    /// The version it reports, e.g. `2.54.0`.
    pub version: Option<String>,
    /// The path chosen by hand, if one was; `problem` says why it cannot be used, if it
    /// cannot. `null` means the tool is looked up on PATH.
    pub manual_path: Option<String>,
    /// Why the tool cannot be used. For a tool looked up on PATH and not found, "not found".
    pub problem: Option<String>,
}

impl ToolStatus {
    /// Whether the tool can be run.
    #[must_use]
    pub fn usable(&self) -> bool {
        self.path.is_some() && self.problem.is_none()
    }
}

/// Paths chosen by hand, from the settings; `None` looks the tool up on PATH.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ManualPaths {
    pub git: Option<String>,
    pub gh: Option<String>,
}

impl ManualPaths {
    fn get(&self, tool: Tool) -> Option<&str> {
        match tool {
            Tool::Git => self.git.as_deref(),
            Tool::Gh => self.gh.as_deref(),
        }
    }

    /// These paths with `tool`'s replaced.
    #[must_use]
    pub fn with(&self, tool: Tool, path: Option<String>) -> Self {
        let mut next = self.clone();
        match tool {
            Tool::Git => next.git = path,
            Tool::Gh => next.gh = path,
        }
        next
    }
}

/// What the page shows about the environment: where PATH came from, its directories, and
/// each tool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ToolsReport {
    pub path_source: PathSource,
    /// The directories of the PATH child processes get, in order.
    pub path_entries: Vec<String>,
    pub git: ToolStatus,
    pub gh: ToolStatus,
}

/// The variables a shell (or the fallback) supplied, before the tools are looked up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellEnvironment {
    pub source: PathSource,
    /// Name and value of each variable to set on child processes.
    pub variables: Vec<(String, String)>,
}

impl ShellEnvironment {
    /// What to remember of this for the next launch: only a login shell's answer. The
    /// fallback is never remembered, or one slow start would stick to every later launch.
    #[must_use]
    pub fn to_remember(&self) -> Option<Remembered> {
        match &self.source {
            PathSource::LoginShell { shell } => Some(Remembered {
                shell: shell.clone(),
                variables: self.variables.clone(),
            }),
            _ => None,
        }
    }
}

/// A login shell's answer kept from an earlier launch (in the database's settings).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Remembered {
    /// The shell that printed it.
    pub shell: String,
    /// The variables it printed, PATH among them.
    pub variables: Vec<(String, String)>,
}

/// The environment child processes run in, and the tools found in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolEnvironment {
    source: PathSource,
    variables: Vec<(String, String)>,
    manual: ManualPaths,
    git: ToolStatus,
    gh: ToolStatus,
}

impl ToolEnvironment {
    /// Looks up git and gh in `shell`'s PATH, or takes the paths chosen by hand, and asks
    /// each for its version. A tool that cannot be used says why in its status.
    #[must_use]
    pub fn build(shell: ShellEnvironment, manual: ManualPaths) -> Self {
        let mut environment = Self {
            source: shell.source,
            variables: shell.variables,
            manual,
            git: ToolStatus::default(),
            gh: ToolStatus::default(),
        };
        // Side by side: `gh --version` alone can take a fifth of a second, and git calls
        // wait for this environment.
        let (git, gh) = std::thread::scope(|scope| {
            let gh = scope.spawn(|| environment.find(Tool::Gh));
            let git = environment.find(Tool::Git);
            (git, gh.join().unwrap_or_default())
        });
        environment.git = git;
        environment.gh = gh;
        environment
    }

    /// The same environment, said to come from `source`.
    #[must_use]
    pub fn with_source(&self, source: PathSource) -> Self {
        Self {
            source,
            ..self.clone()
        }
    }

    /// Where the variables came from.
    #[must_use]
    pub fn source(&self) -> &PathSource {
        &self.source
    }

    /// The same variables with other paths chosen by hand.
    #[must_use]
    pub fn with_manual(&self, manual: ManualPaths) -> Self {
        Self::build(
            ShellEnvironment {
                source: self.source.clone(),
                variables: self.variables.clone(),
            },
            manual,
        )
    }

    /// This process's own environment, as used before (or without) a resolution.
    #[must_use]
    pub fn inherited() -> Self {
        Self::build(
            ShellEnvironment {
                source: PathSource::Inherited,
                variables: Vec::new(),
            },
            ManualPaths::default(),
        )
    }

    /// Sets the imported variables on `command`, in place of this process's own.
    pub fn apply(&self, command: &mut Command) {
        for (name, value) in &self.variables {
            command.env(name, value);
        }
    }

    /// The git to run, or why there is none.
    ///
    /// # Errors
    /// Fails when git was not found on PATH or the path chosen by hand cannot be used.
    pub fn git_program(&self) -> Result<&Path, String> {
        program_of(&self.git, Tool::Git)
    }

    /// The gh to run, or why there is none.
    ///
    /// # Errors
    /// Fails when gh was not found on PATH or the path chosen by hand cannot be used.
    pub fn gh_program(&self) -> Result<&Path, String> {
        program_of(&self.gh, Tool::Gh)
    }

    /// The paths chosen by hand.
    #[must_use]
    pub fn manual(&self) -> &ManualPaths {
        &self.manual
    }

    #[must_use]
    pub fn report(&self) -> ToolsReport {
        ToolsReport {
            path_source: self.source.clone(),
            path_entries: self
                .path()
                .map(|path| split_path(&path))
                .unwrap_or_default(),
            git: self.git.clone(),
            gh: self.gh.clone(),
        }
    }

    /// The PATH child processes get: the imported one, or this process's own.
    fn path(&self) -> Option<OsString> {
        self.variables
            .iter()
            .find(|(name, _)| name == "PATH")
            .map(|(_, value)| OsString::from(value))
            .or_else(|| std::env::var_os("PATH"))
    }

    fn find(&self, tool: Tool) -> ToolStatus {
        if let Some(manual) = self.manual.get(tool) {
            return match check_program(tool, Path::new(manual), self) {
                Ok(version) => ToolStatus {
                    path: Some(manual.to_owned()),
                    version: Some(version),
                    manual_path: Some(manual.to_owned()),
                    problem: None,
                },
                Err(problem) => ToolStatus {
                    path: None,
                    version: None,
                    manual_path: Some(manual.to_owned()),
                    problem: Some(problem.to_string()),
                },
            };
        }
        let Some(found) = self
            .path()
            .and_then(|path| find_in_path(tool.name(), &path))
        else {
            return ToolStatus {
                problem: Some("not found".to_owned()),
                ..ToolStatus::default()
            };
        };
        let shown = found.to_string_lossy().into_owned();
        match version_of(tool, &found, self) {
            Ok(version) => ToolStatus {
                path: Some(shown),
                version: Some(version),
                manual_path: None,
                problem: None,
            },
            Err(problem) => ToolStatus {
                path: Some(shown),
                version: None,
                manual_path: None,
                problem: Some(problem.to_string()),
            },
        }
    }
}

fn program_of(status: &ToolStatus, tool: Tool) -> Result<&Path, String> {
    match (&status.path, &status.problem) {
        (Some(path), None) => Ok(Path::new(path)),
        (_, Some(problem)) => Err(match &status.manual_path {
            Some(manual) => format!(
                "the {} chosen in Settings ({manual}): {problem}",
                tool.name()
            ),
            None if status.path.is_none() => {
                format!(
                    "{} was not found on PATH; choose it in Settings",
                    tool.name()
                )
            }
            None => format!(
                "{} cannot be run: {problem}; choose another in Settings",
                tool.name()
            ),
        }),
        (None, None) => Err(format!(
            "{} was not found; choose it in Settings",
            tool.name()
        )),
    }
}

/// The directories of a PATH value, empty entries (the current directory) left out.
#[must_use]
pub fn split_path(path: &std::ffi::OsStr) -> Vec<String> {
    std::env::split_paths(path)
        .filter(|entry| !entry.as_os_str().is_empty())
        .map(|entry| entry.to_string_lossy().into_owned())
        .collect()
}

/// The first executable file called `name` in the directories of `path`.
#[must_use]
pub fn find_in_path(name: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable_file(candidate))
}

fn is_executable_file(path: &Path) -> bool {
    std::fs::metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}

/// Why a program cannot be used as a tool.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ToolError {
    #[error("{0} is not a full path; give one that starts with /")]
    NotAbsolute(String),
    #[error("there is no file at {0}")]
    Missing(String),
    #[error("{0} is a folder, not a program")]
    Folder(String),
    #[error("{0} is not executable")]
    NotExecutable(String),
    #[error("{path} could not be run: {reason}")]
    Run { path: String, reason: String },
    #[error("{path} did not answer `--version` within {seconds} s")]
    TimedOut { path: String, seconds: u64 },
    #[error("{path} does not report a {tool} version (it printed {printed:?})")]
    NotTheTool {
        path: String,
        tool: &'static str,
        printed: String,
    },
}

/// Checks a path chosen by hand: the file exists, is executable, and answers `--version`
/// as `tool` does. Returns the version.
///
/// # Errors
/// Fails when any of those does not hold.
pub fn check_program(
    tool: Tool,
    path: &Path,
    environment: &ToolEnvironment,
) -> Result<String, ToolError> {
    let shown = path.display().to_string();
    let metadata = std::fs::metadata(path).map_err(|_| ToolError::Missing(shown.clone()))?;
    if metadata.is_dir() {
        return Err(ToolError::Folder(shown));
    }
    if metadata.permissions().mode() & 0o111 == 0 {
        return Err(ToolError::NotExecutable(shown));
    }
    version_of(tool, path, environment)
}

/// Checks the path chosen by hand for `tool` (`None`: look it up on PATH again) and returns
/// the environment that uses it, with the path to store. A path starting with `~/` is taken
/// from the home folder.
///
/// # Errors
/// Fails when the path is not absolute or does not pass [`check_program`].
pub fn choose_tool_path(
    base: &ToolEnvironment,
    tool: Tool,
    path: Option<&str>,
) -> Result<(ToolEnvironment, Option<String>), ToolError> {
    let chosen = match path.map(str::trim).filter(|path| !path.is_empty()) {
        None => None,
        Some(raw) => {
            let expanded = match (raw.strip_prefix("~/"), std::env::var_os("HOME")) {
                (Some(rest), Some(home)) => PathBuf::from(home).join(rest),
                _ => PathBuf::from(raw),
            };
            if !expanded.is_absolute() {
                return Err(ToolError::NotAbsolute(raw.to_owned()));
            }
            check_program(tool, &expanded, base)?;
            Some(expanded.to_string_lossy().into_owned())
        }
    };
    let environment = base.with_manual(base.manual().with(tool, chosen.clone()));
    Ok((environment, chosen))
}

/// Runs `<program> --version` in `environment` and reads the version from its first line.
fn version_of(
    tool: Tool,
    program: &Path,
    environment: &ToolEnvironment,
) -> Result<String, ToolError> {
    let shown = program.display().to_string();
    if tool == Tool::Gh {
        // Offline mode (tests, self-tests) runs no real gh at all, not even this.
        crate::guard::check_gh(program).map_err(|reason| ToolError::Run {
            path: shown.clone(),
            reason,
        })?;
    }
    let mut command = Command::new(program);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    environment.apply(&mut command);
    if tool == Tool::Gh {
        crate::github::quiet_gh(&mut command);
    }
    let mut child = command.spawn().map_err(|error| ToolError::Run {
        path: shown.clone(),
        reason: error.to_string(),
    })?;
    let stdout = child.stdout.take().expect("stdout was requested as a pipe");
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stdout.take(64 * 1024).read_to_end(&mut text);
        let _ = sender.send(text);
    });
    let Ok(printed) = receiver.recv_timeout(VERSION_TIMEOUT) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(ToolError::TimedOut {
            path: shown,
            seconds: VERSION_TIMEOUT.as_secs(),
        });
    };
    let _ = child.wait();
    let printed = String::from_utf8_lossy(&printed);
    parse_version(tool, &printed).ok_or_else(|| ToolError::NotTheTool {
        path: shown,
        tool: tool.name(),
        printed: printed
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(120)
            .collect(),
    })
}

/// The version in `git version 2.54.0` or `gh version 2.83.0 (2025-11-04)`.
fn parse_version(tool: Tool, printed: &str) -> Option<String> {
    let first = printed.lines().next()?.trim();
    let rest = first.strip_prefix(tool.name())?.strip_prefix(" version ")?;
    let version = rest.split_whitespace().next()?;
    version
        .starts_with(|c: char| c.is_ascii_digit())
        .then(|| version.to_owned())
}

/// The shell to ask: `$SHELL` when it names an existing absolute path, else zsh.
#[must_use]
pub fn login_shell() -> PathBuf {
    std::env::var_os("SHELL")
        .map(PathBuf::from)
        .filter(|shell| shell.is_absolute() && shell.is_file())
        .unwrap_or_else(|| PathBuf::from(DEFAULT_SHELL))
}

/// Why the login shell gave no environment.
#[derive(Debug, thiserror::Error)]
pub enum ShellError {
    #[error("could not start {shell}: {source}")]
    Spawn {
        shell: String,
        #[source]
        source: std::io::Error,
    },
    #[error("{shell} did not answer within {seconds} s")]
    TimedOut { shell: String, seconds: f64 },
    #[error("{shell} did not print its environment{status}")]
    NoAnswer { shell: String, status: String },
}

/// Asks `shell`, started as an interactive login shell (`-l -i -c`, as a terminal starts
/// it, so that PATH set in `.zprofile` and in `.zshrc` both count), for the variables in
/// `names`. A variable the shell does not set is `None`.
///
/// Whatever its startup files print is skipped: the values are read between markers that
/// no startup file can print. The shell runs in a session of its own, without the terminal
/// the app may have been started from, so that it cannot take that terminal over; when it
/// does not answer within `timeout` it is killed together with what it started.
///
/// # Errors
/// Fails when the shell cannot be started, does not answer in time, or answers without the
/// markers (a shell that does not take `-l -i -c`, for one).
pub fn ask_login_shell(
    shell: &Path,
    names: &[&str],
    timeout: Duration,
) -> Result<Vec<(String, Option<String>)>, ShellError> {
    let shell_text = shell.display().to_string();
    let marker = format!(
        "_GITOOL_ENV_{}_{}_",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos())
    );
    let script = probe_script(&marker, names);
    let mut command = Command::new(shell);
    command
        .args(["-l", "-i", "-c", &script])
        // Lets startup files tell this run from a person's terminal, and keeps oh-my-zsh
        // from asking whether to update.
        .env("GITOOL_RESOLVING_ENVIRONMENT", "1")
        .env("DISABLE_AUTO_UPDATE", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        // Startup files write warnings here; none of it is kept, so none of it is logged.
        .stderr(Stdio::null());
    let mut wrapped = CommandWrap::from(command);
    wrapped.wrap(ProcessSession);
    let mut child = wrapped.spawn().map_err(|source| ShellError::Spawn {
        shell: shell_text.clone(),
        source,
    })?;
    let mut stdout = child
        .stdout()
        .take()
        .expect("stdout was requested as a pipe");
    let markers_needed = names.len() + 1;
    let reader_marker = marker.clone();
    let (sender, receiver) = mpsc::channel();
    // The read happens on its own thread and is never waited for past the timeout: a
    // program the startup files left running in the background can hold the pipe open
    // long after the shell itself is gone.
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let mut chunk = [0_u8; 8192];
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    output.extend_from_slice(&chunk[..read]);
                    if count_occurrences(&output, reader_marker.as_bytes()) >= markers_needed {
                        break;
                    }
                }
            }
        }
        let _ = sender.send(output);
    });
    let started = Instant::now();
    let received = receiver.recv_timeout(timeout);
    let answer = match received {
        Ok(output) => match parse_probe(&output, &marker, names) {
            Some(values) => Ok(values),
            None => {
                let status = match child.try_wait() {
                    Ok(Some(status)) => format!(" (it exited with {status})"),
                    _ => String::new(),
                };
                Err(ShellError::NoAnswer {
                    shell: shell_text,
                    status,
                })
            }
        },
        Err(_) => {
            let _ = child.start_kill();
            Err(ShellError::TimedOut {
                shell: shell_text,
                seconds: started.elapsed().as_secs_f64().max(timeout.as_secs_f64()),
            })
        }
    };
    // Reaped in the background: a shell that printed its answer may still be running its
    // logout files.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    answer
}

/// `printf '%s' M; /usr/bin/printenv NAME; printf '%s' M; ...`: each value between two
/// markers. `printenv` (not `echo $NAME`) because it prints what child processes get, in
/// the same form whatever the shell's own syntax, fish included.
fn probe_script(marker: &str, names: &[&str]) -> String {
    let mut script = format!("printf '%s' '{marker}'");
    for name in names {
        script.push_str(&format!(
            "; /usr/bin/printenv {name}; printf '%s' '{marker}'"
        ));
    }
    script
}

fn count_occurrences(haystack: &[u8], needle: &[u8]) -> usize {
    if needle.is_empty() || haystack.len() < needle.len() {
        return 0;
    }
    haystack
        .windows(needle.len())
        .filter(|window| *window == needle)
        .count()
}

/// Reads the values between the markers; `None` when the markers are not all there.
fn parse_probe(
    output: &[u8],
    marker: &str,
    names: &[&str],
) -> Option<Vec<(String, Option<String>)>> {
    let text = String::from_utf8_lossy(output);
    let parts: Vec<&str> = text.split(marker).collect();
    // Before the first marker and after the last: whatever the startup files printed.
    if parts.len() < names.len() + 2 {
        return None;
    }
    Some(
        names
            .iter()
            .zip(&parts[1..=names.len()])
            .map(|(name, value)| {
                let value = value.strip_suffix('\n').unwrap_or(value);
                (
                    (*name).to_owned(),
                    (!value.is_empty()).then(|| value.to_owned()),
                )
            })
            .collect(),
    )
}

/// The environment to give child processes: what `shell` prints for
/// [`IMPORTED_VARIABLES`], or, when it cannot be asked or prints no PATH, the fallback
/// directories followed by this process's own PATH.
#[must_use]
pub fn resolve_shell_environment(shell: &Path, timeout: Duration) -> ShellEnvironment {
    let shell_text = shell.display().to_string();
    let reason = match ask_login_shell(shell, IMPORTED_VARIABLES, timeout) {
        Ok(values) => {
            let variables: Vec<(String, String)> = values
                .into_iter()
                .filter_map(|(name, value)| value.map(|value| (name, value)))
                .collect();
            if variables
                .iter()
                .any(|(name, value)| name == "PATH" && !split_path(value.as_ref()).is_empty())
            {
                return ShellEnvironment {
                    source: PathSource::LoginShell { shell: shell_text },
                    variables,
                };
            }
            format!("{shell_text} printed an empty PATH")
        }
        Err(error) => error.to_string(),
    };
    ShellEnvironment {
        source: PathSource::Fallback {
            shell: shell_text,
            reason,
        },
        variables: vec![("PATH".to_owned(), fallback_path(std::env::var_os("PATH")))],
    }
}

/// The fallback directories, then `own`'s entries that are not among them.
fn fallback_path(own: Option<OsString>) -> String {
    let mut entries: Vec<String> = FALLBACK_DIRECTORIES
        .iter()
        .map(|dir| (*dir).to_owned())
        .collect();
    for entry in own.map(|path| split_path(&path)).unwrap_or_default() {
        if !entries.contains(&entry) {
            entries.push(entry);
        }
    }
    entries.join(":")
}

/// What the shell's answer did to the environment in use; see [`after_resolution`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolution {
    /// Nothing was in use yet (git calls were waiting): the answer is the first environment.
    First,
    /// The answer is what was remembered: only where PATH came from changed.
    Confirmed,
    /// The answer differs from what was in use, which it replaced: anything read with git
    /// may read differently now.
    Changed,
    /// The shell could not be asked; the remembered environment stays in use.
    KeptRemembered,
}

/// The environment to start with, from what an earlier launch remembered: `None` when git
/// cannot be run in it (uninstalled or moved since), so that git calls wait for the shell's
/// answer instead of reporting git missing on a stale PATH.
#[must_use]
pub fn provisional(remembered: Remembered, manual: ManualPaths) -> Option<ToolEnvironment> {
    let environment = ToolEnvironment::build(
        ShellEnvironment {
            source: PathSource::Remembered {
                shell: remembered.shell,
                reason: None,
            },
            variables: remembered.variables,
        },
        manual,
    );
    environment.git.usable().then_some(environment)
}

/// The environment to use once the shell answered `fresh`, given the one in use (`None`
/// while git calls wait) and the paths chosen by hand. An answer equal to what is in use
/// keeps it and its tool checks; a failed answer keeps a remembered environment.
#[must_use]
pub fn after_resolution(
    current: Option<&ToolEnvironment>,
    fresh: ShellEnvironment,
    manual: ManualPaths,
) -> (ToolEnvironment, Resolution) {
    match (current, &fresh.source) {
        (Some(current), PathSource::LoginShell { .. }) if current.variables == fresh.variables => {
            (current.with_source(fresh.source), Resolution::Confirmed)
        }
        (Some(current), PathSource::Fallback { reason, .. }) => {
            if let PathSource::Remembered { shell, .. } = &current.source {
                let source = PathSource::Remembered {
                    shell: shell.clone(),
                    reason: Some(reason.clone()),
                };
                return (current.with_source(source), Resolution::KeptRemembered);
            }
            (ToolEnvironment::build(fresh, manual), Resolution::Changed)
        }
        (Some(_), _) => (ToolEnvironment::build(fresh, manual), Resolution::Changed),
        (None, _) => (ToolEnvironment::build(fresh, manual), Resolution::First),
    }
}

/// The process-wide environment, see the module comment.
enum Holder {
    /// No resolution: this process's own environment.
    Inherited,
    /// The shell is being asked; git calls wait for the answer.
    Resolving,
    Ready(Arc<ToolEnvironment>),
}

static HOLDER: Mutex<Holder> = Mutex::new(Holder::Inherited);
static INSTALLED: Condvar = Condvar::new();

/// How long a git call waits for a resolution in progress before it goes ahead with this
/// process's own environment: longer than the shell may take, plus the version checks.
const RESOLUTION_WAIT: Duration = Duration::from_secs(15);

fn holder() -> std::sync::MutexGuard<'static, Holder> {
    HOLDER
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Marks a resolution as started: from now on git calls wait until [`install`] is called.
/// Call it before anything can run git, then resolve on another thread.
pub fn begin_resolution() {
    let mut holder = holder();
    if matches!(*holder, Holder::Inherited) {
        *holder = Holder::Resolving;
    }
}

/// Makes `environment` the one every child process runs in, from now on.
pub fn install(environment: ToolEnvironment) {
    *holder() = Holder::Ready(Arc::new(environment));
    INSTALLED.notify_all();
}

/// Held by whoever builds a new environment from the one in use and installs it ([`settle`],
/// [`update`]): with a remembered environment in use, Settings can change a path while the
/// shell is still being asked, and neither may install over the other's change.
static WRITER: Mutex<()> = Mutex::new(());

fn writer() -> std::sync::MutexGuard<'static, ()> {
    WRITER
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The installed environment, without waiting for a resolution in progress.
fn peek() -> Option<Arc<ToolEnvironment>> {
    match &*holder() {
        Holder::Ready(environment) => Some(environment.clone()),
        Holder::Inherited | Holder::Resolving => None,
    }
}

/// Installs what the shell answered (see [`after_resolution`]), with the paths chosen by hand
/// as they are now: those of the environment in use, or `manual` (read at startup) when none
/// is in use yet.
pub fn settle(fresh: ShellEnvironment, manual: ManualPaths) -> Resolution {
    let _writer = writer();
    let current = peek();
    let manual = current
        .as_ref()
        .map_or(manual, |current| current.manual().clone());
    let (environment, resolution) = after_resolution(current.as_deref(), fresh, manual);
    install(environment);
    resolution
}

/// Installs the environment `change` makes of the one in use (this process's own when none
/// is), and returns what the page shows of it. Waits for the startup resolution first when
/// nothing is in use yet.
///
/// # Errors
/// Fails, installing nothing, when `change` does.
pub fn update<E>(
    change: impl FnOnce(&ToolEnvironment) -> Result<ToolEnvironment, E>,
) -> Result<ToolsReport, E> {
    // Outside the writer lock: the resolution that ends this wait takes it.
    let _ = current();
    let _writer = writer();
    let base = peek().map_or_else(ToolEnvironment::inherited, |current| (*current).clone());
    let environment = change(&base)?;
    let report = environment.report();
    install(environment);
    Ok(report)
}

/// The installed environment; `None` when none was ever asked for (tests, the examples),
/// which means this process's own. While a resolution is in progress, waits for it.
#[must_use]
pub fn current() -> Option<Arc<ToolEnvironment>> {
    let guard = holder();
    let (guard, _) = INSTALLED
        .wait_timeout_while(guard, RESOLUTION_WAIT, |holder| {
            matches!(holder, Holder::Resolving)
        })
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match &*guard {
        Holder::Ready(environment) => Some(environment.clone()),
        Holder::Inherited | Holder::Resolving => None,
    }
}

/// The programs the installed environment runs or was told to run (git and gh, found or
/// chosen by hand), without waiting for a resolution in progress: what a message about a
/// failed call may name.
#[must_use]
pub fn programs() -> Vec<String> {
    let Some(environment) = peek() else {
        return Vec::new();
    };
    let report = environment.report();
    [report.git, report.gh]
        .into_iter()
        .flat_map(|status| [status.path, status.manual_path])
        .flatten()
        .collect()
}

/// What the page shows: the installed environment, or this process's own.
#[must_use]
pub fn report() -> ToolsReport {
    current().map_or_else(
        || ToolEnvironment::inherited().report(),
        |environment| environment.report(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::scratch;

    /// Writes an executable script.
    fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
        crate::testing::write_executable(&dir.join(name), body)
    }

    fn path_of(values: &[(String, Option<String>)]) -> Option<&str> {
        values
            .iter()
            .find(|(name, _)| name == "PATH")
            .and_then(|(_, value)| value.as_deref())
    }

    #[test]
    fn the_probe_skips_whatever_startup_files_print() {
        let output = b"Last login: today\nwelcome _X_ not quite\n_M_/a/bin:/b/bin\n_M__M_bye\n";
        let values = parse_probe(output, "_M_", &["PATH", "UNSET"]).unwrap();
        assert_eq!(
            values[0],
            ("PATH".to_owned(), Some("/a/bin:/b/bin".to_owned()))
        );
        assert_eq!(values[1], ("UNSET".to_owned(), None));
        assert!(parse_probe(b"no markers at all\n", "_M_", &["PATH"]).is_none());
        assert!(parse_probe(b"_M_/a/bin\n", "_M_", &["PATH"]).is_none());
    }

    #[test]
    fn a_noisy_shell_still_gives_its_path() {
        let scratch = scratch();
        // Behaves like `sh -l -i -c <script>`: noise on both streams before and after.
        let shell = script(
            &scratch.path,
            "noisy-shell",
            "#!/bin/sh\necho 'Welcome to fake shell'\necho 'a warning' >&2\n\
             PATH=/fake/one:/usr/bin:/bin; export PATH\neval \"$4\"\necho 'logout noise'\n",
        );
        let values =
            ask_login_shell(&shell, &["PATH", "GITOOL_SURELY_UNSET"], SHELL_TIMEOUT).unwrap();
        assert_eq!(path_of(&values), Some("/fake/one:/usr/bin:/bin"));
        assert_eq!(values[1].1, None);
        let resolved = resolve_shell_environment(&shell, SHELL_TIMEOUT);
        assert_eq!(
            resolved.source,
            PathSource::LoginShell {
                shell: shell.display().to_string()
            }
        );
        assert_eq!(
            resolved.variables,
            vec![("PATH".to_owned(), "/fake/one:/usr/bin:/bin".to_owned())]
        );
    }

    #[test]
    fn an_answer_counts_even_if_the_shell_then_hangs() {
        let scratch = scratch();
        let shell = script(
            &scratch.path,
            "slow-logout",
            "#!/bin/sh\nPATH=/fake/two:/usr/bin; export PATH\neval \"$4\"\nsleep 5\n",
        );
        let started = Instant::now();
        let values = ask_login_shell(&shell, &["PATH"], SHELL_TIMEOUT).unwrap();
        assert_eq!(path_of(&values), Some("/fake/two:/usr/bin"));
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn a_shell_that_hangs_times_out_even_when_a_child_keeps_the_pipe_open() {
        let scratch = scratch();
        // `set -m` puts the background job in a process group of its own, so killing the
        // shell's group leaves it running with the shell's stdout open: the read cannot
        // be what ends the wait.
        let shell = script(
            &scratch.path,
            "stuck-shell",
            "#!/bin/sh\nset -m\nsleep 4 &\necho 'loading...'\nsleep 4\n",
        );
        let timeout = Duration::from_millis(400);
        let started = Instant::now();
        let error = ask_login_shell(&shell, &["PATH"], timeout).unwrap_err();
        let elapsed = started.elapsed();
        assert!(matches!(error, ShellError::TimedOut { .. }), "{error}");
        assert!(elapsed < Duration::from_secs(2), "took {elapsed:?}");
        let resolved = resolve_shell_environment(&shell, timeout);
        let PathSource::Fallback { reason, .. } = &resolved.source else {
            panic!("expected the fallback, got {:?}", resolved.source);
        };
        assert!(reason.contains("did not answer"), "{reason}");
    }

    #[test]
    fn a_missing_shell_falls_back_to_the_usual_directories() {
        let missing = Path::new("/nonexistent/gitool-test/shell");
        assert!(matches!(
            ask_login_shell(missing, &["PATH"], SHELL_TIMEOUT),
            Err(ShellError::Spawn { .. })
        ));
        let resolved = resolve_shell_environment(missing, SHELL_TIMEOUT);
        let PathSource::Fallback { shell, reason } = &resolved.source else {
            panic!("expected the fallback, got {:?}", resolved.source);
        };
        assert_eq!(shell, "/nonexistent/gitool-test/shell");
        assert!(reason.contains("could not start"), "{reason}");
        let path = &resolved.variables[0];
        assert_eq!(path.0, "PATH");
        assert!(path.1.starts_with("/opt/homebrew/bin:"), "{}", path.1);
        assert!(path.1.contains(":/usr/bin:"));
    }

    #[test]
    fn a_shell_that_ignores_the_command_is_no_answer() {
        let scratch = scratch();
        let shell = script(
            &scratch.path,
            "deaf-shell",
            "#!/bin/sh\necho 'hello'\nexit 3\n",
        );
        let error = ask_login_shell(&shell, &["PATH"], SHELL_TIMEOUT).unwrap_err();
        assert!(matches!(error, ShellError::NoAnswer { .. }), "{error}");
    }

    #[test]
    fn the_fallback_keeps_the_apps_own_entries_after_the_usual_ones() {
        let path = fallback_path(Some(OsString::from("/usr/bin:/custom/bin::/bin")));
        let entries: Vec<&str> = path.split(':').collect();
        assert_eq!(entries[0], "/opt/homebrew/bin");
        assert_eq!(entries.last(), Some(&"/custom/bin"));
        assert_eq!(
            entries.iter().filter(|entry| **entry == "/usr/bin").count(),
            1
        );
    }

    #[test]
    fn versions_are_read_from_the_first_line() {
        assert_eq!(
            parse_version(Tool::Git, "git version 2.54.0\n").as_deref(),
            Some("2.54.0")
        );
        assert_eq!(
            parse_version(Tool::Git, "git version 2.39.5 (Apple Git-154)\n").as_deref(),
            Some("2.39.5")
        );
        assert_eq!(
            parse_version(
                Tool::Gh,
                "gh version 2.83.0 (2025-11-04)\nhttps://github.com/cli\n"
            )
            .as_deref(),
            Some("2.83.0")
        );
        assert_eq!(parse_version(Tool::Git, "gh version 2.83.0"), None);
        assert_eq!(parse_version(Tool::Git, "git version unknown"), None);
        assert_eq!(parse_version(Tool::Gh, ""), None);
    }

    fn environment_with_path(path: &Path) -> ToolEnvironment {
        ToolEnvironment::build(
            ShellEnvironment {
                source: PathSource::LoginShell {
                    shell: "/bin/test".into(),
                },
                variables: vec![("PATH".into(), format!("{}:/usr/bin:/bin", path.display()))],
            },
            ManualPaths::default(),
        )
    }

    #[test]
    fn tools_are_looked_up_on_the_imported_path() {
        let scratch = scratch();
        let bin = scratch.path.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        // Not executable: skipped. The fake gh answers like the real one.
        std::fs::write(bin.join("git"), "#!/bin/sh\necho 'git version 0.0.1'\n").unwrap();
        script(
            &bin,
            "gh",
            "#!/bin/sh\necho 'gh version 9.8.7 (2099-01-01)'\n",
        );
        let environment = environment_with_path(&bin);
        let report = environment.report();
        assert_eq!(
            report.gh.path.as_deref(),
            Some(bin.join("gh").to_str().unwrap())
        );
        assert_eq!(report.gh.version.as_deref(), Some("9.8.7"));
        assert!(report.gh.usable());
        assert_ne!(
            report.git.path.as_deref(),
            Some(bin.join("git").to_str().unwrap()),
            "a file that is not executable is not a program"
        );
        assert_eq!(report.path_entries[0], bin.display().to_string());
        let mut command = Command::new("/usr/bin/true");
        environment.apply(&mut command);
        let set: Vec<_> = command.get_envs().collect();
        assert_eq!(set.len(), 1, "only PATH is set: {set:?}");
    }

    #[test]
    fn a_missing_gh_is_not_found_and_not_usable() {
        let scratch = scratch();
        let environment = ToolEnvironment::build(
            ShellEnvironment {
                source: PathSource::Inherited,
                variables: vec![("PATH".into(), scratch.path.display().to_string())],
            },
            ManualPaths::default(),
        );
        let report = environment.report();
        assert_eq!(report.gh.path, None);
        assert_eq!(report.gh.problem.as_deref(), Some("not found"));
        assert!(!report.git.usable());
        let refusal = environment.git_program().unwrap_err();
        assert!(refusal.contains("not found on PATH"), "{refusal}");
        assert!(refusal.contains("Settings"), "{refusal}");
    }

    #[test]
    fn a_path_chosen_by_hand_is_checked() {
        let scratch = scratch();
        let dir = &scratch.path;
        let environment = environment_with_path(dir);
        let refusal = |path: &Path| check_program(Tool::Git, path, &environment).unwrap_err();
        assert!(matches!(
            refusal(&dir.join("nothing")),
            ToolError::Missing(_)
        ));
        assert!(matches!(refusal(dir), ToolError::Folder(_)));
        std::fs::write(dir.join("plain"), "#!/bin/sh\necho 'git version 1.0.0'\n").unwrap();
        assert!(matches!(
            refusal(&dir.join("plain")),
            ToolError::NotExecutable(_)
        ));
        let impostor = script(dir, "impostor", "#!/bin/sh\necho 'hello'\n");
        let error = refusal(&impostor);
        assert!(matches!(error, ToolError::NotTheTool { .. }), "{error}");
        assert!(error.to_string().contains("does not report a git version"));
        let wrapper = script(dir, "my-git", "#!/bin/sh\necho 'git version 3.1.4'\n");
        assert_eq!(
            check_program(Tool::Git, &wrapper, &environment).unwrap(),
            "3.1.4"
        );

        let manual = environment.with_manual(ManualPaths {
            git: Some(wrapper.display().to_string()),
            gh: Some(dir.join("gone").display().to_string()),
        });
        assert_eq!(manual.git_program().unwrap(), wrapper.as_path());
        let report = manual.report();
        assert_eq!(report.git.manual_path, report.git.path);
        assert_eq!(report.gh.path, None);
        assert!(report.gh.problem.as_deref().unwrap().contains("no file"));
        // The variables stay those of the shell.
        assert_eq!(report.path_entries, environment.report().path_entries);
    }

    #[test]
    fn choosing_a_path_checks_it_and_none_goes_back_to_path() {
        let scratch = scratch();
        let dir = &scratch.path;
        let wrapper = script(dir, "git-wrapper", "#!/bin/sh\necho 'git version 7.0.0'\n");
        let base = environment_with_path(dir);
        assert!(matches!(
            choose_tool_path(&base, Tool::Git, Some("bin/git")),
            Err(ToolError::NotAbsolute(_))
        ));
        assert!(matches!(
            choose_tool_path(
                &base,
                Tool::Git,
                Some(&dir.join("nope").display().to_string())
            ),
            Err(ToolError::Missing(_))
        ));
        let (chosen, stored) =
            choose_tool_path(&base, Tool::Git, Some(&format!(" {} ", wrapper.display()))).unwrap();
        assert_eq!(stored.as_deref(), Some(wrapper.to_str().unwrap()));
        assert_eq!(chosen.report().git.version.as_deref(), Some("7.0.0"));
        let (automatic, stored) = choose_tool_path(&chosen, Tool::Git, None).unwrap();
        assert_eq!(stored, None);
        assert_eq!(automatic.report().git.manual_path, None);
        assert_ne!(automatic.report().git.version.as_deref(), Some("7.0.0"));
    }

    /// A folder holding a fake git that reports `version`, and a PATH of only that folder
    /// and an empty one beside it. Not a system folder in its place: none is sure to hold no
    /// git (`/bin` has none on macOS, but on a Linux system where `/bin` is a link to
    /// `/usr/bin` it has the real one).
    fn fake_git(parent: &Path, name: &str, version: &str) -> (PathBuf, String) {
        let bin = parent.join(name);
        std::fs::create_dir_all(&bin).unwrap();
        script(
            &bin,
            "git",
            &format!("#!/bin/sh\necho 'git version {version}'\n"),
        );
        let empty = parent.join(format!("{name}-nothing"));
        std::fs::create_dir_all(&empty).unwrap();
        let path = format!("{}:{}", bin.display(), empty.display());
        (bin.join("git"), path)
    }

    fn remembered(path: &str) -> Remembered {
        Remembered {
            shell: "/bin/test-shell".into(),
            variables: vec![("PATH".into(), path.into())],
        }
    }

    fn login_shell_answer(path: &str) -> ShellEnvironment {
        ShellEnvironment {
            source: PathSource::LoginShell {
                shell: "/bin/test-shell".into(),
            },
            variables: vec![("PATH".into(), path.into())],
        }
    }

    #[test]
    fn only_a_login_shells_answer_is_remembered() {
        let answer = login_shell_answer("/a/bin");
        assert_eq!(answer.to_remember(), Some(remembered("/a/bin")));
        let fallback = ShellEnvironment {
            source: PathSource::Fallback {
                shell: "/bin/test-shell".into(),
                reason: "timed out".into(),
            },
            variables: vec![("PATH".into(), "/usr/bin".into())],
        };
        assert_eq!(fallback.to_remember(), None);
    }

    #[test]
    fn a_remembered_path_is_started_with_only_when_git_runs_in_it() {
        let scratch = scratch();
        let (git, path) = fake_git(&scratch.path, "one", "1.0.0");
        let started = provisional(remembered(&path), ManualPaths::default()).unwrap();
        assert_eq!(
            started.source(),
            &PathSource::Remembered {
                shell: "/bin/test-shell".into(),
                reason: None
            }
        );
        assert_eq!(started.git_program().unwrap(), git.as_path());
        std::fs::remove_file(&git).unwrap();
        assert!(
            provisional(remembered(&path), ManualPaths::default()).is_none(),
            "git is gone from the remembered PATH: wait for the shell instead"
        );
    }

    #[test]
    fn the_shells_answer_confirms_replaces_or_keeps_what_is_in_use() {
        let scratch = scratch();
        let (git_one, one) = fake_git(&scratch.path, "one", "1.0.0");
        let (git_two, two) = fake_git(&scratch.path, "two", "2.0.0");
        let manual = ManualPaths {
            git: None,
            gh: Some("/nonexistent/gh".into()),
        };
        let in_use = provisional(remembered(&one), manual.clone()).unwrap();

        let (same, resolution) =
            after_resolution(Some(&in_use), login_shell_answer(&one), manual.clone());
        assert_eq!(resolution, Resolution::Confirmed);
        assert!(matches!(same.source(), PathSource::LoginShell { .. }));
        assert_eq!(same.git_program().unwrap(), git_one.as_path());

        let (other, resolution) =
            after_resolution(Some(&in_use), login_shell_answer(&two), manual.clone());
        assert_eq!(resolution, Resolution::Changed);
        assert_eq!(other.git_program().unwrap(), git_two.as_path());
        assert_eq!(other.report().git.version.as_deref(), Some("2.0.0"));
        assert_eq!(
            other.manual(),
            &manual,
            "the paths chosen by hand carry over"
        );

        let failed = ShellEnvironment {
            source: PathSource::Fallback {
                shell: "/usr/bin/false".into(),
                reason: "it did not answer".into(),
            },
            variables: vec![("PATH".into(), two.clone())],
        };
        let (kept, resolution) = after_resolution(Some(&in_use), failed.clone(), manual.clone());
        assert_eq!(resolution, Resolution::KeptRemembered);
        assert_eq!(
            kept.source(),
            &PathSource::Remembered {
                shell: "/bin/test-shell".into(),
                reason: Some("it did not answer".into())
            }
        );
        assert_eq!(kept.git_program().unwrap(), git_one.as_path());
        // Only a remembered environment is kept over the fallback.
        let (_, resolution) = after_resolution(Some(&other), failed.clone(), manual.clone());
        assert_eq!(resolution, Resolution::Changed);

        let (first, resolution) = after_resolution(None, login_shell_answer(&two), manual);
        assert_eq!(resolution, Resolution::First);
        assert_eq!(first.git_program().unwrap(), git_two.as_path());
        let (first, resolution) = after_resolution(None, failed, ManualPaths::default());
        assert_eq!(resolution, Resolution::First);
        assert!(matches!(first.source(), PathSource::Fallback { .. }));
    }
}
