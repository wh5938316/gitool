//! How the app reaches a helper on another machine: the ssh command line, built here and only
//! here, from a target and a folder checked here; and what an ended connection says about why.
//!
//! A person names two things: the target (a host, maybe with a user: what they would type after
//! `ssh`) and the folder the helper is in. Everything else is fixed: the program
//! ([`SSH_PROGRAM`], the system's), its options ([`OPTIONS`]), `--`, the helper's file name
//! ([`HELPER_FILE`]) and what it is asked to do ([`HelperVerb`]). The arguments go to ssh as a
//! list, never through a local shell. ssh hands the remote command to the remote user's shell,
//! which parses it once more, so the folder is put in single quotes; a folder that holds a
//! quote, a backslash, `!` or a control character is refused, so that the quotes mean the same
//! to sh, bash, zsh, fish, csh and tcsh. A folder under the home folder is written relative to
//! it: sshd runs the command in the home folder, so nothing (`~`, `$HOME`) has to be expanded.
//!
//! The person's own ssh configuration and agent are used as they are; nothing here reads them.
//! Nothing here prints or logs a target, a folder or what ssh said: [`detail`] only goes to the
//! page with the link's state.

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Command;

use super::client::{Client, ClientError};
use super::limits;
use super::links::{Connector, LinkProblem, Trouble, app_name};
use super::listed::{MachineEntry, MachineFormProblem};
use super::message::{codes, reasons};
use crate::{guard, tools};

/// The ssh that runs: the system's, by its absolute path (not looked up on PATH).
pub const SSH_PROGRAM: &str = "/usr/bin/ssh";
/// The helper's file name, in its folder.
pub const HELPER_FILE: &str = "gitool-helper";
/// The helper's folder when none is given, as a person writes it. Provisional: where the helper
/// is installed is decided with installing it.
pub const DEFAULT_HELPER_DIR: &str = "~/.local/share/gitool-helper";
/// The longest target (a host name's longest, with room for a user).
pub const TARGET_MAX: usize = 253;
/// The longest helper folder, as written.
pub const HELPER_DIR_MAX: usize = 512;
/// The most characters of what ssh or the helper said that go to the page.
pub const DETAIL_MAX: usize = 300;

/// ssh's options, before `--`: these connections only, over the person's own configuration.
pub const OPTIONS: &[&str] = &[
    // No terminal, and no escape character: the protocol's bytes pass as they are.
    "-T",
    "-e",
    "none",
    // Never asks: a password, a passphrase or an unknown host key fails instead.
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    // A dead network ends ssh by itself, in about 45 seconds.
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    // Uses a shared connection that is there, but never becomes one that stays behind.
    "-o",
    "ControlMaster=no",
    // A RemoteCommand in the configuration would make the command below an error.
    "-o",
    "RemoteCommand=none",
    "-o",
    "RequestTTY=no",
    // Forwardings of the configuration do not come with every connection.
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "LogLevel=ERROR",
];

/// What the helper is asked to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelperVerb {
    /// Pass the bytes on to the resident helper, starting it when none runs.
    Connect,
}

impl HelperVerb {
    fn word(self) -> &'static str {
        match self {
            Self::Connect => "connect",
        }
    }
}

/// A checked target: what ssh is given as its destination.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshTarget(String);

impl SshTarget {
    /// Checks `text`: 1 to [`TARGET_MAX`] bytes of `A-Z a-z 0-9 . _ - : @`, at most one `@`
    /// with something on both sides, and no `-` first (ssh would read an option).
    ///
    /// # Errors
    /// What is wrong with it.
    pub fn parse(text: &str) -> Result<Self, MachineFormProblem> {
        if text.is_empty() {
            return Err(MachineFormProblem::Empty);
        }
        if text.len() > TARGET_MAX {
            return Err(MachineFormProblem::TooLong);
        }
        if text.starts_with('-') {
            return Err(MachineFormProblem::LeadingDash);
        }
        let allowed =
            |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '@');
        if !text.chars().all(allowed) {
            return Err(MachineFormProblem::Character);
        }
        match text.split('@').collect::<Vec<_>>().as_slice() {
            [_] => {}
            [_, host] if host.starts_with('-') => return Err(MachineFormProblem::LeadingDash),
            [user, host] if !user.is_empty() && !host.is_empty() => {}
            [_, _] => return Err(MachineFormProblem::Empty),
            _ => return Err(MachineFormProblem::TwoAts),
        }
        Ok(Self(text.to_owned()))
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// A checked helper folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HelperDir {
    /// Under the home folder: the rest after `~/`, without slashes around it.
    Home(String),
    /// An absolute folder, without a slash at the end.
    Absolute(String),
}

impl HelperDir {
    /// Checks `text` (`None` or empty: [`DEFAULT_HELPER_DIR`]): `~/…` or `/…`, at most
    /// [`HELPER_DIR_MAX`] bytes, a folder below the home folder or the root, no `..`, and none
    /// of `'`, `\`, `!` or a control character.
    ///
    /// # Errors
    /// What is wrong with it.
    pub fn parse(text: Option<&str>) -> Result<Self, MachineFormProblem> {
        let text = match text {
            Some(text) if !text.is_empty() => text,
            _ => DEFAULT_HELPER_DIR,
        };
        if text.len() > HELPER_DIR_MAX {
            return Err(MachineFormProblem::TooLong);
        }
        if text
            .chars()
            .any(|c| matches!(c, '\'' | '\\' | '!') || c.is_control())
        {
            return Err(MachineFormProblem::Character);
        }
        let (home, rest) = if text == "~" {
            (true, "")
        } else if let Some(rest) = text.strip_prefix("~/") {
            (true, rest)
        } else if let Some(rest) = text.strip_prefix('/') {
            (false, rest)
        } else {
            return Err(MachineFormProblem::NotAbsolute);
        };
        let rest = rest.trim_matches('/');
        if rest.is_empty() {
            return Err(MachineFormProblem::NoFolder);
        }
        if rest.split('/').any(|step| step == "..") {
            return Err(MachineFormProblem::ParentStep);
        }
        Ok(if home {
            Self::Home(rest.to_owned())
        } else {
            Self::Absolute(format!("/{rest}"))
        })
    }

    /// As a person writes it: `~/…` or `/…`.
    #[must_use]
    pub fn written(&self) -> String {
        match self {
            Self::Home(rest) => format!("~/{rest}"),
            Self::Absolute(path) => path.clone(),
        }
    }

    /// The helper's path as the remote shell is given it: relative to the home folder (where
    /// sshd runs the command, `./…`) or absolute; always with a slash, so never looked up on
    /// PATH.
    fn program(&self) -> String {
        match self {
            // `./`: a path that starts with `-` would be an option to a script's interpreter.
            Self::Home(rest) => format!("./{rest}/{HELPER_FILE}"),
            Self::Absolute(path) => format!("{path}/{HELPER_FILE}"),
        }
    }
}

/// The command the remote shell runs: the helper's path in single quotes, then the verb. Its
/// first byte is always `'`, so ssh can never read it as an option.
#[must_use]
pub fn remote_command(dir: &HelperDir, verb: HelperVerb) -> String {
    format!("'{}' {}", dir.program(), verb.word())
}

/// ssh's arguments, after the program: [`OPTIONS`], `--`, the target, the remote command.
#[must_use]
pub fn ssh_arguments(target: &SshTarget, dir: &HelperDir, verb: HelperVerb) -> Vec<OsString> {
    let mut arguments: Vec<OsString> = OPTIONS.iter().map(OsString::from).collect();
    arguments.push("--".into());
    arguments.push(target.as_str().into());
    arguments.push(remote_command(dir, verb).into());
    arguments
}

/// Reaches a machine's helper over ssh. Never in offline mode (tests, self-tests): there it
/// starts nothing at all.
pub struct SshConnector {
    program: PathBuf,
}

impl Default for SshConnector {
    fn default() -> Self {
        Self {
            program: PathBuf::from(SSH_PROGRAM),
        }
    }
}

impl SshConnector {
    #[cfg(test)]
    fn with_program(program: &std::path::Path) -> Self {
        Self {
            program: program.to_path_buf(),
        }
    }

    fn command(&self, target: &SshTarget, dir: &HelperDir) -> Command {
        let mut command = Command::new(&self.program);
        command.args(ssh_arguments(target, dir, HelperVerb::Connect));
        command
    }
}

impl Connector for SshConnector {
    fn open(&self, entry: &MachineEntry) -> Result<Client, Trouble> {
        if guard::active() {
            return Err(Trouble::new(LinkProblem::Offline));
        }
        // Checked again: the list is read from the database, which anything may have written.
        let (Ok(target), Ok(dir)) = (
            SshTarget::parse(&entry.target),
            HelperDir::parse(entry.helper_dir.as_deref()),
        ) else {
            return Err(Trouble::new(LinkProblem::Other));
        };
        if !self.program.is_file() {
            return Err(Trouble::new(LinkProblem::SshMissing));
        }
        let mut command = self.command(&target, &dir);
        // The login shell's PATH, as git and gh get it: a ProxyCommand of the person's ssh
        // configuration may name a program only it finds.
        if let Some(environment) = tools::current() {
            environment.apply(&mut command);
        }
        Client::spawn(command, &app_name(), limits::WINDOW_DEFAULT)
            .map_err(|error| Trouble::of(&error, false))
    }
}

/// How a connection ended (or never began), as far as this side can tell.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ending {
    /// The helper had welcomed this side.
    pub welcomed: bool,
    /// The started process's exit code (ssh's, which is the remote command's or 255).
    pub exit: Option<i32>,
    /// The end of what the started process wrote to stderr (untrusted text).
    pub stderr: String,
    /// The helper refused the connection with this code.
    pub refusal: Option<String>,
    /// The helper said goodbye with this reason.
    pub goodbye: Option<String>,
    /// The heartbeat went unanswered.
    pub heartbeat: bool,
    /// The protocol was broken.
    pub protocol: bool,
}

impl Ending {
    /// What `error` says, after a welcome or not.
    #[must_use]
    pub fn of(error: &ClientError, welcomed: bool) -> Self {
        let mut ending = Self {
            welcomed,
            ..Self::default()
        };
        match error {
            ClientError::Gone(gone) => {
                ending.exit = gone.status.and_then(|status| status.code());
                ending.stderr.clone_from(&gone.stderr);
                ending.goodbye.clone_from(&gone.goodbye);
            }
            ClientError::Refused(refusal) => ending.refusal = Some(refusal.code.clone()),
            ClientError::Protocol(_) => ending.protocol = true,
            ClientError::Unsent(said) => ending.stderr.clone_from(said),
            // A request failed, not the connection: whatever follows says more.
            ClientError::Failed(_) | ClientError::Cancelled => {}
        }
        ending
    }
}

/// Why a connection ended or never began.
#[must_use]
pub fn classify(ending: &Ending) -> LinkProblem {
    if ending.heartbeat {
        return LinkProblem::NoHeartbeat;
    }
    if ending.protocol {
        return LinkProblem::Protocol;
    }
    if let Some(code) = ending.refusal.as_deref() {
        return match code {
            codes::HELPER_TOO_OLD => LinkProblem::HelperTooOld,
            codes::APP_TOO_OLD => LinkProblem::AppTooOld,
            codes::BUSY_ELSEWHERE | codes::TOO_MANY_CONNECTIONS => LinkProblem::Busy,
            codes::STOPPING => LinkProblem::Stopping,
            _ => LinkProblem::Other,
        };
    }
    if let Some(reason) = ending.goodbye.as_deref() {
        return match reason {
            reasons::STOPPING | reasons::IDLE => LinkProblem::Stopping,
            reasons::EVICTED => LinkProblem::Evicted,
            reasons::FOLDER_GONE => LinkProblem::FolderGone,
            _ => LinkProblem::Lost,
        };
    }
    if ending.welcomed {
        // Whatever the relay's exit code: `connect` may end with 0 when the resident helper
        // went away under it.
        return LinkProblem::Lost;
    }
    if ending.stderr.contains("Exec format error") {
        return LinkProblem::HelperNotRunnable;
    }
    match ending.exit {
        // ssh's own failures (`man ssh`: "255 if an error occurred").
        Some(255) => ssh_failure(&ending.stderr),
        Some(127) => LinkProblem::HelperMissing,
        Some(126) => LinkProblem::HelperNotRunnable,
        Some(69 | 0) => LinkProblem::HelperUnavailable,
        Some(78) => LinkProblem::HelperRefused,
        _ => LinkProblem::Other,
    }
}

/// Which of ssh's failures `stderr` tells of. OpenSSH's messages are not translated.
fn ssh_failure(stderr: &str) -> LinkProblem {
    if stderr.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        LinkProblem::HostKeyChanged
    } else if stderr.contains("Host key verification failed") {
        LinkProblem::HostKeyUnknown
    } else if stderr.contains("Permission denied") {
        LinkProblem::AuthFailed
    } else if [
        "Could not resolve hostname",
        "Connection refused",
        "Connection timed out",
        "Operation timed out",
        "No route to host",
        "Network is unreachable",
    ]
    .iter()
    .any(|said| stderr.contains(said))
    {
        LinkProblem::Unreachable
    } else {
        LinkProblem::SshFailed
    }
}

/// The last line of `stderr` with anything in it, without control characters, at most
/// [`DETAIL_MAX`] characters: shown to the person as plain text, never logged.
#[must_use]
pub fn detail(stderr: &str) -> Option<String> {
    let line = stderr.lines().rev().find(|line| !line.trim().is_empty())?;
    let clean: String = line
        .chars()
        .filter(|c| !c.is_control())
        .take(DETAIL_MAX)
        .collect();
    let clean = clean.trim().to_owned();
    (!clean.is_empty()).then_some(clean)
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::process::Command;

    use super::*;
    use crate::remote::client::Gone;
    use crate::remote::message::Refusal;
    use crate::testing::{scratch, write_executable};

    #[test]
    fn a_target_is_a_host_with_maybe_a_user_and_nothing_a_shell_or_ssh_would_read_otherwise() {
        for good in [
            "alpha",
            "alpha-host",
            "me@alpha",
            "me.two@alpha.example",
            "192.0.2.4",
            "fe80::1",
            "a_b",
        ] {
            assert_eq!(SshTarget::parse(good).unwrap().as_str(), good, "{good}");
        }
        let long = "a".repeat(TARGET_MAX + 1);
        for (bad, problem) in [
            ("", MachineFormProblem::Empty),
            (long.as_str(), MachineFormProblem::TooLong),
            ("-oProxyCommand=x", MachineFormProblem::LeadingDash),
            ("-alpha", MachineFormProblem::LeadingDash),
            ("me@-oProxyCommand", MachineFormProblem::LeadingDash),
            ("me@-x", MachineFormProblem::LeadingDash),
            ("alpha host", MachineFormProblem::Character),
            ("alpha;id", MachineFormProblem::Character),
            ("alpha`id`", MachineFormProblem::Character),
            ("$(id)", MachineFormProblem::Character),
            ("alpha\nid", MachineFormProblem::Character),
            ("a'b", MachineFormProblem::Character),
            ("ssh://alpha", MachineFormProblem::Character),
            ("a@b@c", MachineFormProblem::TwoAts),
            ("@alpha", MachineFormProblem::Empty),
            ("me@", MachineFormProblem::Empty),
            ("älpha", MachineFormProblem::Character),
        ] {
            assert_eq!(SshTarget::parse(bad), Err(problem), "{bad:?}");
        }
    }

    #[test]
    fn a_helper_folder_is_under_home_or_absolute_and_quoted_once_for_any_shell() {
        let default = HelperDir::parse(None).unwrap();
        assert_eq!(
            default,
            HelperDir::Home(".local/share/gitool-helper".into())
        );
        assert_eq!(HelperDir::parse(Some("")).unwrap(), default);
        assert_eq!(default.written(), DEFAULT_HELPER_DIR);
        for (written, dir) in [
            ("~/tools/", HelperDir::Home("tools".into())),
            ("~//tools", HelperDir::Home("tools".into())),
            (
                "/data/tools/x/",
                HelperDir::Absolute("/data/tools/x".into()),
            ),
            (
                "/data/with space",
                HelperDir::Absolute("/data/with space".into()),
            ),
            (
                "/data/$HOME;`id`",
                HelperDir::Absolute("/data/$HOME;`id`".into()),
            ),
            ("/数据/助手", HelperDir::Absolute("/数据/助手".into())),
            ("~/-x", HelperDir::Home("-x".into())),
        ] {
            assert_eq!(HelperDir::parse(Some(written)).unwrap(), dir, "{written:?}");
        }
        let long = format!("/{}", "a".repeat(HELPER_DIR_MAX));
        for (bad, problem) in [
            ("~", MachineFormProblem::NoFolder),
            ("~/", MachineFormProblem::NoFolder),
            ("/", MachineFormProblem::NoFolder),
            ("tools", MachineFormProblem::NotAbsolute),
            ("./tools", MachineFormProblem::NotAbsolute),
            ("~other/tools", MachineFormProblem::NotAbsolute),
            ("$HOME/tools", MachineFormProblem::NotAbsolute),
            ("/data/../etc", MachineFormProblem::ParentStep),
            ("~/..", MachineFormProblem::ParentStep),
            ("/data/it's", MachineFormProblem::Character),
            ("/data/back\\slash", MachineFormProblem::Character),
            ("/data/bang!", MachineFormProblem::Character),
            ("/data/new\nline", MachineFormProblem::Character),
            ("/data/tab\there", MachineFormProblem::Character),
            ("/data/nul\0", MachineFormProblem::Character),
            (long.as_str(), MachineFormProblem::TooLong),
        ] {
            assert_eq!(HelperDir::parse(Some(bad)), Err(problem), "{bad:?}");
        }
    }

    #[test]
    fn the_command_line_has_fixed_options_then_the_target_and_one_quoted_command() {
        let target = SshTarget::parse("me@alpha").unwrap();
        let dir = HelperDir::parse(Some("/data/with space")).unwrap();
        let arguments = ssh_arguments(&target, &dir, HelperVerb::Connect);
        let words: Vec<&str> = arguments
            .iter()
            .map(|word| word.to_str().unwrap())
            .collect();
        let end = words.iter().position(|word| *word == "--").unwrap();
        assert_eq!(&words[..end], OPTIONS);
        assert_eq!(
            &words[end + 1..],
            ["me@alpha", "'/data/with space/gitool-helper' connect"]
        );
        // Every option before `--` is one of ours, and each `-o` has its value.
        assert!(words[..end].iter().filter(|word| **word == "-o").count() * 2 <= end);
        assert!(OPTIONS.contains(&"BatchMode=yes"));
        // The command never starts like an option, whatever the folder.
        for written in [None, Some("/-x"), Some("~/-x"), Some("/data")] {
            let dir = HelperDir::parse(written).unwrap();
            assert!(remote_command(&dir, HelperVerb::Connect).starts_with('\''));
        }
        assert_eq!(
            remote_command(&HelperDir::parse(None).unwrap(), HelperVerb::Connect),
            "'./.local/share/gitool-helper/gitool-helper' connect"
        );
    }

    /// Runs the remote command as a remote shell would (`<shell> -c <command>`, in a home
    /// folder), with a fake helper that writes its arguments down.
    fn run_in(shell: &Path, home: &Path, dir: &HelperDir) -> Option<String> {
        let output = Command::new(shell)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", home)
            .current_dir(home)
            .arg("-c")
            .arg(remote_command(dir, HelperVerb::Connect))
            .output()
            .unwrap();
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    #[test]
    fn every_shell_at_hand_runs_the_helper_in_its_folder_with_just_the_verb() {
        let scratch = scratch();
        let home = scratch.path.join("home");
        let folders = [
            "~/.local/share/gitool-helper",
            "~/with space/$HOME/`id`;x",
            "~/数据",
            "~/-x",
        ];
        let absolute = format!("{}/abs $x", scratch.path.display());
        let fake = "#!/bin/sh\nfor a in \"$@\"; do printf '[%s]' \"$a\"; done\n";
        let mut dirs = Vec::new();
        for written in folders.iter().copied().chain([absolute.as_str()]) {
            let dir = HelperDir::parse(Some(written)).unwrap();
            let on_disk = match &dir {
                HelperDir::Home(rest) => home.join(rest),
                HelperDir::Absolute(path) => Path::new(path).to_path_buf(),
            };
            write_executable(&on_disk.join(HELPER_FILE), fake);
            dirs.push(dir);
        }
        let shells = ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/csh", "/bin/tcsh"]
            .into_iter()
            .map(Path::new)
            .chain(
                [
                    "/opt/homebrew/bin/fish",
                    "/usr/local/bin/fish",
                    "/usr/bin/fish",
                ]
                .into_iter()
                .map(Path::new),
            )
            .filter(|shell| shell.is_file());
        let mut ran = 0;
        for shell in shells {
            for dir in &dirs {
                assert_eq!(
                    run_in(shell, &home, dir).as_deref(),
                    Some("[connect]"),
                    "{} with {dir:?}",
                    shell.display()
                );
            }
            ran += 1;
        }
        assert!(ran >= 1, "no shell to run the command with");
    }

    #[test]
    fn an_ending_says_why_in_the_order_that_matters() {
        let gone = |code: Option<i32>, stderr: &str, goodbye: Option<&str>| {
            ClientError::Gone(Gone {
                status: code.map(exit_status),
                stderr: stderr.to_owned(),
                goodbye: goodbye.map(str::to_owned),
            })
        };
        let cases = [
            (
                gone(
                    Some(255),
                    "ssh: Could not resolve hostname alpha: nodename nor servname provided",
                    None,
                ),
                false,
                LinkProblem::Unreachable,
            ),
            (
                gone(
                    Some(255),
                    "ssh: connect to host alpha port 22: Connection refused",
                    None,
                ),
                false,
                LinkProblem::Unreachable,
            ),
            (
                gone(
                    Some(255),
                    "ssh: connect to host alpha port 22: Operation timed out",
                    None,
                ),
                false,
                LinkProblem::Unreachable,
            ),
            (
                gone(Some(255), "Host key verification failed.", None),
                false,
                LinkProblem::HostKeyUnknown,
            ),
            (
                gone(
                    Some(255),
                    "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.",
                    None,
                ),
                false,
                LinkProblem::HostKeyChanged,
            ),
            (
                gone(Some(255), "me@alpha: Permission denied (publickey).", None),
                false,
                LinkProblem::AuthFailed,
            ),
            (
                gone(
                    Some(255),
                    "kex_exchange_identification: read: Connection reset by peer",
                    None,
                ),
                false,
                LinkProblem::SshFailed,
            ),
            (
                gone(
                    Some(127),
                    "sh: 1: .local/share/gitool-helper/gitool-helper: not found",
                    None,
                ),
                false,
                LinkProblem::HelperMissing,
            ),
            (
                gone(Some(126), "Permission denied", None),
                false,
                LinkProblem::HelperNotRunnable,
            ),
            (
                gone(
                    Some(2),
                    "cannot execute binary file: Exec format error",
                    None,
                ),
                false,
                LinkProblem::HelperNotRunnable,
            ),
            (
                gone(Some(69), "", None),
                false,
                LinkProblem::HelperUnavailable,
            ),
            (
                gone(Some(0), "", None),
                false,
                LinkProblem::HelperUnavailable,
            ),
            (
                gone(
                    Some(78),
                    "gitool-helper: others may enter the data folder",
                    None,
                ),
                false,
                LinkProblem::HelperRefused,
            ),
            (gone(Some(1), "", None), false, LinkProblem::Other),
            (gone(None, "", None), false, LinkProblem::Other),
            // After a welcome: whatever the exit code, the connection was lost…
            (gone(Some(0), "", None), true, LinkProblem::Lost),
            (
                gone(Some(255), "Permission denied", None),
                true,
                LinkProblem::Lost,
            ),
            // …unless the helper said why.
            (
                gone(Some(0), "", Some(reasons::EVICTED)),
                true,
                LinkProblem::Evicted,
            ),
            (
                gone(Some(0), "", Some(reasons::STOPPING)),
                true,
                LinkProblem::Stopping,
            ),
            (
                gone(Some(0), "", Some(reasons::IDLE)),
                true,
                LinkProblem::Stopping,
            ),
            (
                gone(Some(0), "", Some(reasons::FOLDER_GONE)),
                true,
                LinkProblem::FolderGone,
            ),
            (gone(Some(0), "", Some("later")), true, LinkProblem::Lost),
            (
                ClientError::Protocol(codes::BAD_FRAME.into()),
                true,
                LinkProblem::Protocol,
            ),
            (
                ClientError::Unsent("the helper did not start".into()),
                false,
                LinkProblem::Other,
            ),
        ];
        for (error, welcomed, problem) in cases {
            assert_eq!(
                classify(&Ending::of(&error, welcomed)),
                problem,
                "{error:?}"
            );
        }
        for (code, problem) in [
            (codes::HELPER_TOO_OLD, LinkProblem::HelperTooOld),
            (codes::APP_TOO_OLD, LinkProblem::AppTooOld),
            (codes::BUSY_ELSEWHERE, LinkProblem::Busy),
            (codes::TOO_MANY_CONNECTIONS, LinkProblem::Busy),
            (codes::STOPPING, LinkProblem::Stopping),
            ("somethingNew", LinkProblem::Other),
        ] {
            let refused = ClientError::Refused(Refusal {
                code: code.into(),
                helper: "0.0.0".into(),
                protocol: crate::remote::message::Versions { min: 1, max: 1 },
            });
            assert_eq!(classify(&Ending::of(&refused, false)), problem, "{code}");
        }
        let heartbeat = Ending {
            welcomed: true,
            heartbeat: true,
            ..Ending::default()
        };
        assert_eq!(classify(&heartbeat), LinkProblem::NoHeartbeat);
    }

    fn exit_status(code: i32) -> std::process::ExitStatus {
        use std::os::unix::process::ExitStatusExt as _;
        std::process::ExitStatus::from_raw(code << 8)
    }

    #[test]
    fn offline_the_ssh_connector_starts_nothing() {
        let scratch = scratch();
        let trace = scratch.path.join("ran");
        let fake = write_executable(
            &scratch.path.join("ssh"),
            format!("#!/bin/sh\ntouch '{}'\n", trace.display()),
        );
        let entry = MachineEntry {
            id: "m-0123456789ab".into(),
            name: "alpha".into(),
            target: "alpha".into(),
            helper_dir: None,
        };
        assert!(guard::active());
        let opened = SshConnector::with_program(&fake).open(&entry);
        assert_eq!(opened.err(), Some(Trouble::new(LinkProblem::Offline)));
        // The fake runs (so the trace would be there had the connector started it).
        let ran = Command::new(&fake).status().unwrap();
        assert!(ran.success() && trace.exists());
        std::fs::remove_file(&trace).unwrap();
        let opened = SshConnector::with_program(&fake).open(&entry);
        assert!(opened.is_err());
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(!trace.exists(), "the connector started ssh in offline mode");
        // The command it would run: the fixed program and arguments, nothing else.
        let connector = SshConnector::default();
        let command = connector.command(
            &SshTarget::parse("alpha").unwrap(),
            &HelperDir::parse(None).unwrap(),
        );
        assert_eq!(command.get_program(), SSH_PROGRAM);
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            ssh_arguments(
                &SshTarget::parse("alpha").unwrap(),
                &HelperDir::parse(None).unwrap(),
                HelperVerb::Connect
            )
        );
        assert_eq!(command.get_envs().count(), 0);
    }

    #[test]
    fn a_detail_is_the_last_line_said_clean_and_short() {
        assert_eq!(detail(""), None);
        assert_eq!(detail("\n  \n"), None);
        assert_eq!(
            detail("first\nsecond \u{1b}[31mred\u{7}\n\n").as_deref(),
            Some("second [31mred")
        );
        let long = "x".repeat(DETAIL_MAX * 2);
        assert_eq!(detail(&long).unwrap().chars().count(), DETAIL_MAX);
    }
}
