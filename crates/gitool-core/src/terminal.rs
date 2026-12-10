//! The terminal a session started in a terminal is resumed in ("Open session"), chosen in
//! Settings, and how that terminal is given the session's resume command.
//!
//! The core writes the resume command into a script of its own, a `.command` file only its
//! owner can read or run, in a private folder of the system's temporary folder, and has macOS's
//! `open` give the script to the chosen terminal by the app's path: `open -a
//! /Applications/Warp.app <script>`. Opening a script is what each of these terminals does when
//! one is double-clicked in Finder. Not used: AppleScript (the Automation permission, and a
//! dictionary per terminal), any terminal's configuration folder (Warp's tab configs would
//! leave files behind there), URL schemes (Warp's runs no command; iTerm2's shows its own
//! dialog). What is known of each terminal, and from where:
//!
//! - Terminal (macOS's own): opens a `.command` file in a new window, running it in the login
//!   shell. Long-standing Finder behaviour; Apple's Terminal guide does not describe it.
//! - Warp: documented in "Files and links", section "Scripts" ("Warp can open `.command` and
//!   Unix Executable files from Finder directly", with the advice to `chmod +x` them). Read
//!   only in its source (warpdotdev/warp): the file must be executable by its owner and named
//!   `.command` (or `.sh` and the like); Warp opens a session in the script's folder and types
//!   the script's path into it once the shell has started, with no confirmation. Fixed in
//!   0.2026.05.14 ("Fixed 'open .command' file failing to launch", #10543); issue #9020 (a
//!   `.command` opened in its editor) is still open.
//! - iTerm2: read only in its source (`application:openFile:`): asks "OK to run …?" first
//!   (a person can turn that question off), then runs the script and exits.
//! - Ghostty: read only in its source (`AppDelegate.swift`): always asks "Allow Ghostty to
//!   execute …?" first.
//!
//! None of this was tried for real by a test: a test never brings a terminal up.
//!
//! On macOS only: elsewhere [`launch`] refuses before writing anything (see `opener`). The
//! rest (the choice, what is installed under a root, the plan, the script's text) is plain
//! logic and works the same everywhere.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::opener::{self, OpenError};
use crate::sessions::shell_quote;
use crate::store::{Store, StoreError};

/// A terminal a session can be resumed in. Closed: the page sends one of these, never a path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TerminalApp {
    /// macOS's own Terminal, the default.
    Terminal,
    Warp,
    Iterm,
    Ghostty,
}

impl TerminalApp {
    /// Every terminal, in the order Settings lists them.
    pub const ALL: [Self; 4] = [Self::Terminal, Self::Warp, Self::Iterm, Self::Ghostty];

    /// Its name, as the window says it.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Terminal => "Terminal",
            Self::Warp => "Warp",
            Self::Iterm => "iTerm2",
            Self::Ghostty => "Ghostty",
        }
    }

    /// Where the app is installed, from the root of the disk: where macOS keeps Terminal, and
    /// where each other app's installer and Homebrew cask put it.
    fn bundle(self) -> &'static str {
        match self {
            Self::Terminal => "System/Applications/Utilities/Terminal.app",
            Self::Warp => "Applications/Warp.app",
            Self::Iterm => "Applications/iTerm.app",
            Self::Ghostty => "Applications/Ghostty.app",
        }
    }

    /// How it is kept in the settings table.
    fn setting_value(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::Warp => "warp",
            Self::Iterm => "iterm",
            Self::Ghostty => "ghostty",
        }
    }

    fn from_setting(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|terminal| terminal.setting_value() == value)
    }
}

const SETTING: &str = "sessions.terminal";

/// The terminal chosen in Settings; Terminal when none was (or the stored value is unknown).
///
/// # Errors
/// Fails when SQLite cannot be read.
pub fn chosen(store: &Store) -> Result<TerminalApp, StoreError> {
    Ok(store
        .setting(SETTING)?
        .as_deref()
        .and_then(TerminalApp::from_setting)
        .unwrap_or(TerminalApp::Terminal))
}

/// Chooses the terminal. One that is not installed is taken too: it may be installed later,
/// and opening says it is not until then.
///
/// # Errors
/// Fails when SQLite cannot be written.
pub fn choose(store: &Store, terminal: TerminalApp) -> Result<(), StoreError> {
    store.set_setting(SETTING, Some(terminal.setting_value()))
}

/// Which terminals are installed, and where each was looked for.
#[derive(Debug, Clone)]
pub struct Installed {
    apps: Vec<(TerminalApp, PathBuf, bool)>,
}

impl Installed {
    /// Looks at each terminal's place under `root` (`/` for the real disk): installed when its
    /// bundle has an `Info.plist`. Reads only those few paths, when asked (Settings, "Open
    /// session"), never at startup.
    #[must_use]
    pub fn look(root: &Path) -> Self {
        Self {
            apps: TerminalApp::ALL
                .into_iter()
                .map(|terminal| {
                    let path = root.join(terminal.bundle());
                    let found = path.join("Contents").join("Info.plist").is_file();
                    (terminal, path, found)
                })
                .collect(),
        }
    }

    /// What a self-test is told, whatever this machine has: Terminal, Warp and iTerm2
    /// installed, Ghostty not, each in its usual place.
    #[must_use]
    pub fn synthetic() -> Self {
        Self {
            apps: TerminalApp::ALL
                .into_iter()
                .map(|terminal| {
                    let path = Path::new("/").join(terminal.bundle());
                    (terminal, path, terminal != TerminalApp::Ghostty)
                })
                .collect(),
        }
    }

    fn get(&self, terminal: TerminalApp) -> (&Path, bool) {
        self.apps
            .iter()
            .find(|(app, _, _)| *app == terminal)
            .map_or((Path::new(""), false), |(_, path, found)| {
                (path.as_path(), *found)
            })
    }
}

/// One terminal in Settings' list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TerminalOption {
    pub terminal: TerminalApp,
    pub name: String,
    /// Where it was looked for.
    pub path: String,
    pub installed: bool,
}

/// The chosen terminal and the ones there are, as Settings shows them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TerminalChoice {
    pub chosen: TerminalApp,
    pub terminals: Vec<TerminalOption>,
}

/// The chosen terminal, and every terminal with whether it is installed.
///
/// # Errors
/// Fails when SQLite cannot be read.
pub fn choice(store: &Store, installed: &Installed) -> Result<TerminalChoice, StoreError> {
    Ok(TerminalChoice {
        chosen: chosen(store)?,
        terminals: TerminalApp::ALL
            .into_iter()
            .map(|terminal| {
                let (path, found) = installed.get(terminal);
                TerminalOption {
                    terminal,
                    name: terminal.name().to_owned(),
                    path: path.display().to_string(),
                    installed: found,
                }
            })
            .collect(),
    })
}

/// Why a session could not be handed to a terminal. Short, and never with the session's
/// folder, id or command: the page puts it after "Could not open in a terminal: " in the
/// status pill, which cuts long text.
#[derive(Debug, thiserror::Error)]
pub enum TerminalError {
    #[error("{0} is not installed; pick another in Settings")]
    NotInstalled(&'static str),
    #[error("could not write the script for the terminal: {0}")]
    Script(io::Error),
    #[error(transparent)]
    Open(#[from] OpenError),
    /// Offline mode (tests and self-tests) brings no terminal up and writes no script.
    #[error("nothing is opened in a test")]
    Offline,
}

/// A session's resume command and the installed terminal it goes to. Made only by [`plan`],
/// from the command the core built (`sessions::Opening::Terminal`) and a terminal found
/// installed, so nothing else can be run or opened through [`launch`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalLaunch {
    terminal: TerminalApp,
    app: PathBuf,
    command: String,
}

impl TerminalLaunch {
    #[must_use]
    pub fn terminal(&self) -> TerminalApp {
        self.terminal
    }

    /// The resume command the terminal runs (in the person's interactive shell).
    #[must_use]
    pub fn command(&self) -> &str {
        &self.command
    }

    /// The app `open` is given, by its path.
    #[must_use]
    pub fn app(&self) -> &Path {
        &self.app
    }
}

/// What resuming `command` in the chosen terminal takes. Refused when that terminal is not
/// installed: another one is never used in its place.
///
/// # Errors
/// Fails when the chosen terminal is not installed.
pub fn plan(
    chosen: TerminalApp,
    installed: &Installed,
    command: String,
) -> Result<TerminalLaunch, TerminalError> {
    let (app, found) = installed.get(chosen);
    if !found {
        return Err(TerminalError::NotInstalled(chosen.name()));
    }
    Ok(TerminalLaunch {
        terminal: chosen,
        app: app.to_owned(),
        command,
    })
}

/// The folder the scripts are written to: `gitool-resume` in the system's temporary folder
/// (on macOS one per user, `$TMPDIR`), never in a repository. Kept: scripts delete themselves.
#[must_use]
pub fn scripts_dir() -> PathBuf {
    std::env::temp_dir().join("gitool-resume")
}

/// A script nobody ran within this long is deleted the next time a session is opened in a
/// terminal: iTerm2 and Ghostty ask before running one, and their question may wait a while.
const STALE_AFTER: Duration = Duration::from_secs(60 * 60);

const SCRIPT_PREFIX: &str = "resume-";
const SCRIPT_SUFFIX: &str = ".command";

/// Has the terminal of `launch` resume the session: writes the script to `dir` and gives it to
/// the terminal with `open -a <app> <script>`. Scripts left unrun from earlier opens (older
/// than [`STALE_AFTER`]) are deleted first; the one just handed over is not: the terminal
/// runs it after `open` returns, and it deletes itself. Returns once `open` has handed it
/// over, not when the session shows. In offline mode (`cargo test`, self-tests) it refuses
/// before writing anything, and so it does off macOS, where there is no `open` to hand the
/// script over with (`OpenError::Unsupported`).
///
/// # Errors
/// Fails in offline mode, off macOS, when the script cannot be written, or when `open` fails.
pub fn launch(launch: &TerminalLaunch, dir: &Path) -> Result<(), TerminalError> {
    if crate::guard::active() {
        return Err(TerminalError::Offline);
    }
    opener::macos_only()?;
    sweep(dir, SystemTime::now());
    let script = write_script(dir, &launch.command).map_err(TerminalError::Script)?;
    opener::open_in_terminal(&launch.app, &script).map_err(|error| {
        // Not handed over: nothing will run it.
        let _ = fs::remove_file(&script);
        TerminalError::Open(error)
    })
}

/// The script's text. It deletes itself first, so that nothing of the session stays behind
/// once it runs, then replaces itself with the person's own shell, interactive (`-i`, so it
/// reads their rc files), running the resume command: `claude` is then found as when they
/// type it, through the PATH their rc files set up, an alias or a function. Through
/// `$SHELL` (the terminal sets it to the login shell), zsh when it is not set.
fn script_text(script: &Path, command: &str) -> String {
    format!(
        "#!/bin/sh\n\
         # Written by gitool to resume one agent session; it deletes itself as it starts.\n\
         rm -f -- {}\n\
         exec \"${{SHELL:-/bin/zsh}}\" -i -c {}\n",
        shell_quote(&script.to_string_lossy()),
        shell_quote(command),
    )
}

/// Makes `dir` if it is not there, and checks it is a folder (not a link to one) only its
/// owner can enter. Setting its permissions fails unless this user owns it.
fn prepare(dir: &Path) -> io::Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let metadata = fs::symlink_metadata(dir)?;
    if !metadata.file_type().is_dir() {
        return Err(io::Error::other("its folder is not a folder"));
    }
    if metadata.permissions().mode() & 0o777 != 0o700 {
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Writes the script for `command` to a new file in `dir`, readable, writable and runnable by
/// its owner only (Warp runs a script only when its owner may), under a random name: no
/// session's id or folder is in it.
fn write_script(dir: &Path, command: &str) -> io::Result<PathBuf> {
    prepare(dir)?;
    for _ in 0..8 {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u128(
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map_or(0, |since| since.as_nanos()),
        );
        let path = dir.join(format!(
            "{SCRIPT_PREFIX}{:016x}{SCRIPT_SUFFIX}",
            hasher.finish()
        ));
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o700)
            .open(&path);
        match file {
            Ok(mut file) => {
                file.write_all(script_text(&path, command).as_bytes())?;
                return Ok(path);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::other("no free name for it"))
}

/// Deletes the scripts in `dir` last changed more than [`STALE_AFTER`] before `now`: ones a
/// terminal never ran (its question was turned down, or it was not running). Anything else in
/// the folder is left alone; what cannot be read or deleted is skipped.
fn sweep(dir: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !(name.starts_with(SCRIPT_PREFIX) && name.ends_with(SCRIPT_SUFFIX)) {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .is_ok_and(|changed| {
                now.duration_since(changed)
                    .is_ok_and(|age| age > STALE_AFTER)
            });
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "macos")]
    use std::process::{Command, Stdio};
    #[cfg(target_os = "macos")]
    use std::time::Instant;

    use super::*;
    use crate::sessions::{Resumer, resume_command};
    use crate::testing::scratch;

    const ID: &str = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

    fn bundle(root: &Path, terminal: TerminalApp, with_plist: bool) {
        let contents = root.join(terminal.bundle()).join("Contents");
        fs::create_dir_all(&contents).unwrap();
        if with_plist {
            fs::write(contents.join("Info.plist"), "<plist/>").unwrap();
        }
    }

    #[test]
    fn terminals_are_found_in_their_places_under_the_root() {
        let scratch = scratch();
        bundle(&scratch.path, TerminalApp::Terminal, true);
        bundle(&scratch.path, TerminalApp::Warp, true);
        // A folder with the name but no bundle in it is not an app.
        bundle(&scratch.path, TerminalApp::Ghostty, false);
        let installed = Installed::look(&scratch.path);
        let store = Store::open_in_memory().unwrap();
        let listed = choice(&store, &installed).unwrap();
        assert_eq!(listed.chosen, TerminalApp::Terminal);
        assert_eq!(
            listed
                .terminals
                .iter()
                .map(|option| (option.name.as_str(), option.installed))
                .collect::<Vec<_>>(),
            vec![
                ("Terminal", true),
                ("Warp", true),
                ("iTerm2", false),
                ("Ghostty", false),
            ]
        );
        assert_eq!(
            listed.terminals[1].path,
            scratch
                .path
                .join("Applications/Warp.app")
                .display()
                .to_string()
        );
    }

    #[test]
    fn a_self_test_is_told_a_fixed_list() {
        let installed = Installed::synthetic();
        let found: Vec<_> = TerminalApp::ALL
            .into_iter()
            .map(|terminal| installed.get(terminal))
            .map(|(path, found)| (path.display().to_string(), found))
            .collect();
        assert_eq!(
            found,
            vec![
                (
                    "/System/Applications/Utilities/Terminal.app".to_owned(),
                    true
                ),
                ("/Applications/Warp.app".to_owned(), true),
                ("/Applications/iTerm.app".to_owned(), true),
                ("/Applications/Ghostty.app".to_owned(), false),
            ]
        );
    }

    #[test]
    fn the_choice_is_kept_and_an_unknown_value_means_terminal() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(chosen(&store).unwrap(), TerminalApp::Terminal);
        for terminal in TerminalApp::ALL {
            choose(&store, terminal).unwrap();
            assert_eq!(chosen(&store).unwrap(), terminal);
        }
        store.set_setting(SETTING, Some("kitty")).unwrap();
        assert_eq!(chosen(&store).unwrap(), TerminalApp::Terminal);
    }

    #[test]
    fn a_terminal_that_is_not_installed_is_refused_and_none_is_used_instead() {
        let installed = Installed::synthetic();
        let refused = plan(TerminalApp::Ghostty, &installed, "true".into()).unwrap_err();
        assert!(matches!(refused, TerminalError::NotInstalled("Ghostty")));
        assert_eq!(
            refused.to_string(),
            "Ghostty is not installed; pick another in Settings"
        );
        let planned = plan(TerminalApp::Warp, &installed, "true".into()).unwrap();
        assert_eq!(planned.terminal(), TerminalApp::Warp);
        assert_eq!(planned.app(), Path::new("/Applications/Warp.app"));
    }

    #[test]
    fn launching_is_refused_in_a_test_before_anything_is_written() {
        let scratch = scratch();
        let dir = scratch.path.join("scripts");
        let planned = plan(
            TerminalApp::Terminal,
            &Installed::synthetic(),
            "true".into(),
        )
        .unwrap();
        assert!(matches!(
            launch(&planned, &dir),
            Err(TerminalError::Offline)
        ));
        assert!(!dir.exists());
    }

    #[test]
    fn the_script_is_private_has_no_session_in_its_name_and_old_ones_are_swept() {
        let scratch = scratch();
        let dir = scratch.path.join("scripts");
        let command = resume_command(Resumer::Claude, ID, "/w/app", None);
        let script = write_script(&dir, &command).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&script), 0o700);
        let name = script.file_name().unwrap().to_string_lossy().into_owned();
        assert!(
            name.starts_with("resume-") && name.ends_with(".command"),
            "{name}"
        );
        assert!(!name.contains(ID) && !name.contains("app"), "{name}");
        let text = fs::read_to_string(&script).unwrap();
        assert!(text.starts_with("#!/bin/sh\n"), "{text}");
        assert!(
            text.contains(&format!("rm -f -- {}\n", script.display())),
            "{text}"
        );
        assert!(
            text.contains(&format!(
                "exec \"${{SHELL:-/bin/zsh}}\" -i -c 'cd /w/app && claude --resume {ID}'\n"
            )),
            "{text}"
        );
        // A second script gets a name of its own.
        let other = write_script(&dir, &command).unwrap();
        assert_ne!(other, script);

        // Old enough: swept; fresh, and what is not a script: kept.
        let old = fs::File::options().write(true).open(&script).unwrap();
        old.set_modified(SystemTime::now() - Duration::from_secs(2 * 60 * 60))
            .unwrap();
        fs::write(dir.join("notes.txt"), "kept").unwrap();
        sweep(&dir, SystemTime::now());
        assert!(!script.exists());
        assert!(other.exists());
        assert!(dir.join("notes.txt").exists());
    }

    #[test]
    fn a_folder_that_is_a_link_or_too_open_is_not_written_through() {
        let scratch = scratch();
        let elsewhere = scratch.path.join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        let link = scratch.path.join("link");
        std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
        assert!(write_script(&link, "true").is_err());
        assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);

        // A folder of ours that others could enter is closed first.
        let open = scratch.path.join("open");
        fs::create_dir(&open).unwrap();
        fs::set_permissions(&open, fs::Permissions::from_mode(0o755)).unwrap();
        write_script(&open, "true").unwrap();
        assert_eq!(
            fs::metadata(&open).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }

    // Running the script as a terminal would, from here to the end, is tried on macOS only:
    // the script hands over to zsh, the shell a Mac starts terminals in, which need not be
    // installed elsewhere (the Linux machine these tests also run on has none), and terminals
    // are only opened on macOS anyway (`launch` refuses elsewhere). What the script says is
    // checked everywhere, above.

    /// A made-up `claude` that writes down where it ran, its arguments and
    /// `CLAUDE_CONFIG_DIR`, next to itself.
    #[cfg(target_os = "macos")]
    fn fake_claude(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            path,
            "#!/bin/sh\n\
             out=\"$(dirname \"$0\")/seen\"\n\
             pwd -P > \"$out\"\n\
             for argument in \"$@\"; do printf 'arg=%s\\n' \"$argument\" >> \"$out\"; done\n\
             printf 'CLAUDE_CONFIG_DIR=%s\\n' \"${CLAUDE_CONFIG_DIR-unset}\" >> \"$out\"\n",
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// Runs `script` by its path, as a terminal does, in an environment made
    /// from nothing: the home folder and `ZDOTDIR` are made up, so no one's own rc files are
    /// read and no real `claude` is found; `PATH` is `bin` (where a made-up `claude` may be)
    /// and the system's folders; `SHELL` is zsh, as on a Mac by default. Waits at most 30 s.
    #[cfg(target_os = "macos")]
    fn run_as_a_terminal_would(script: &Path, home: &Path, bin: &Path) {
        let mut child = Command::new(script)
            .env_clear()
            .env("HOME", home)
            .env("ZDOTDIR", home)
            .env("SHELL", "/bin/zsh")
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .current_dir(home)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                let mut stderr = String::new();
                std::io::Read::read_to_string(child.stderr.as_mut().unwrap(), &mut stderr).unwrap();
                assert!(status.success(), "{status}: {stderr}");
                return;
            }
            if Instant::now() > until {
                let _ = child.kill();
                panic!("the script did not end");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[cfg(target_os = "macos")]
    fn seen(bin: &Path) -> Vec<String> {
        fs::read_to_string(bin.join("seen"))
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_script_resumes_the_session_where_it_ran_and_deletes_itself() {
        let scratch = scratch();
        let home = scratch.path.join("home");
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join(".zshrc"), "").unwrap();
        let bin = scratch.path.join("bin");
        fake_claude(&bin.join("claude"));
        let scripts = scratch.path.join("scripts");
        let config = scratch.path.join("second config's folder");
        for name in [
            "plain",
            "a folder with spaces",
            "it's \"quoted\"",
            "目录 ünïcode",
            "$HOME `x` \\ ;&|",
        ] {
            let folder = scratch.path.join(name);
            fs::create_dir_all(&folder).unwrap();
            for config_root in [None, Some(config.to_string_lossy().into_owned())] {
                let command = resume_command(
                    Resumer::Claude,
                    ID,
                    &folder.to_string_lossy(),
                    config_root.as_deref(),
                );
                let script = write_script(&scripts, &command).unwrap();
                run_as_a_terminal_would(&script, &home, &bin);
                assert_eq!(
                    seen(&bin),
                    vec![
                        folder.canonicalize().unwrap().display().to_string(),
                        "arg=--resume".to_owned(),
                        format!("arg={ID}"),
                        format!(
                            "CLAUDE_CONFIG_DIR={}",
                            config_root.as_deref().unwrap_or("unset")
                        ),
                    ],
                    "{name} {config_root:?}"
                );
                assert!(!script.exists(), "{name}: the script is still there");
                fs::remove_file(bin.join("seen")).unwrap();
            }
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn claude_is_found_as_the_persons_shell_finds_it_through_an_alias() {
        let scratch = scratch();
        let home = scratch.path.join("home");
        fs::create_dir_all(&home).unwrap();
        // No `claude` on PATH: only the alias in the rc file finds it. Its value is shell
        // text in turn (the path has a space), as a person would write it.
        let aliased = scratch.path.join("agent tools/claude-real");
        fake_claude(&aliased);
        let value = shell_quote(&aliased.to_string_lossy()).into_owned();
        fs::write(
            home.join(".zshrc"),
            format!("alias claude={}\n", shell_quote(&value)),
        )
        .unwrap();
        let empty_bin = scratch.path.join("bin");
        fs::create_dir_all(&empty_bin).unwrap();
        let folder = scratch.path.join("work");
        fs::create_dir_all(&folder).unwrap();
        let command = resume_command(Resumer::Claude, ID, &folder.to_string_lossy(), None);
        let script = write_script(&scratch.path.join("scripts"), &command).unwrap();
        run_as_a_terminal_would(&script, &home, &empty_bin);
        let tools = aliased.parent().unwrap();
        assert_eq!(
            seen(tools),
            vec![
                folder.canonicalize().unwrap().display().to_string(),
                "arg=--resume".to_owned(),
                format!("arg={ID}"),
                "CLAUDE_CONFIG_DIR=unset".to_owned(),
            ]
        );
        assert!(!script.exists());
    }
}
