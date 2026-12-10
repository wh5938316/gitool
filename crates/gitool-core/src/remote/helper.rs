//! The helper program (`gitool-helper`, `src/bin`): parses its arguments and, for `serve`,
//! takes the standard streams for the protocol, finds and locks its data folder, reads the
//! hello, starts the machine and serves one client on stdin and stdout until it leaves.
//! `daemon`, `connect` and `stop` (the resident helper and the ways to it) are in
//! [`super::resident`].
//!
//! Only [`run`] takes over the standard streams and only the program's `main` ends the process;
//! the steps in between are functions of their own, for tests.

use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::os::fd::AsFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use super::hub::Hub;
use super::limits::{self, Limits};
use super::message::{Welcome, codes};
use super::requests::{KINDS, TOPICS};
use super::server::{self, Ending, HelloError, Session};
use super::{HELPER_VERSION, MIN_SERVED, PROTOCOL, platform};
use crate::guard;
use crate::machine::{EnvironmentStart, Machine, MachineConfig, Served};
use crate::sessions::{self, ScanLimits, Schedule};
use crate::store::DATA_DIR_ENV;
use crate::tools;

/// How the helper ends.
pub mod exit {
    pub const OK: i32 = 0;
    /// The arguments are wrong.
    pub const USAGE: i32 = 2;
    /// The hello was refused (versions, or another helper uses the data folder).
    pub const REFUSED: i32 = 3;
    /// The client broke the protocol, or never spoke it.
    pub const PROTOCOL: i32 = 4;
    /// `connect`: no helper could be reached, or the one started did not become ready.
    pub const UNAVAILABLE: i32 = 69;
    /// Something failed outside any request (a panic, a thread, the machine).
    pub const SOFTWARE: i32 = 70;
    /// `stop`: the helper did not answer, or answered and did not stop in time.
    pub const STUCK: i32 = 75;
    /// The data folder is refused (another user's, open to others, or outside the temporary
    /// folder in offline mode), or the socket's place is (too long a path, something else in
    /// it).
    pub const CONFIG: i32 = 78;
}

/// The file only one helper at a time holds a lock on, in the data folder.
pub const LOCK_FILE: &str = "helper.lock";
/// The machine's random id, in the data folder.
pub const MACHINE_ID_FILE: &str = "machine-id";

pub const USAGE: &str = "usage: gitool-helper serve|daemon|connect|stop [--data-dir <dir>]\n       gitool-helper version";

/// What the helper was asked to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    /// Serve one client on stdin and stdout.
    Serve { data_dir: Option<PathBuf> },
    /// Stay, serving every client that connects to the socket in the data folder.
    Daemon { data_dir: Option<PathBuf> },
    /// Pass stdin to the resident helper and its answers to stdout, starting it when it is not
    /// there.
    Connect { data_dir: Option<PathBuf> },
    /// Ask the resident helper to stop, and wait for it.
    Stop { data_dir: Option<PathBuf> },
    /// Print one line of JSON: its version, the protocols it serves, the platform.
    Version,
}

/// Reads the arguments (without the program's name).
///
/// # Errors
/// The usage text, for anything else.
pub fn parse(arguments: impl IntoIterator<Item = OsString>) -> Result<Command, String> {
    let arguments: Vec<OsString> = arguments.into_iter().collect();
    let words: Vec<Option<&str>> = arguments.iter().map(|word| word.to_str()).collect();
    let data_dir = match words.as_slice() {
        [Some("version")] => return Ok(Command::Version),
        [Some(_)] => None,
        [Some(_), Some("--data-dir"), _] if !arguments[2].is_empty() => {
            Some(PathBuf::from(&arguments[2]))
        }
        _ => return Err(USAGE.to_owned()),
    };
    match words[0] {
        Some("serve") => Ok(Command::Serve { data_dir }),
        Some("daemon") => Ok(Command::Daemon { data_dir }),
        Some("connect") => Ok(Command::Connect { data_dir }),
        Some("stop") => Ok(Command::Stop { data_dir }),
        _ => Err(USAGE.to_owned()),
    }
}

/// The line `version` prints.
#[must_use]
pub fn version_line() -> String {
    serde_json::json!({
        "helper": HELPER_VERSION,
        "protocol": {"min": MIN_SERVED, "max": PROTOCOL},
        "platform": platform(),
    })
    .to_string()
}

/// Where the data lives: `--data-dir`, else `GITOOL_DATA_DIR`, else `data` next to the program
/// (so that the folder it was installed in holds everything of it).
///
/// # Errors
/// None of them is known.
pub fn data_dir(
    argument: Option<PathBuf>,
    environment: Option<OsString>,
    program: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(dir) = argument {
        return Ok(dir);
    }
    if let Some(dir) = environment.filter(|dir| !dir.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    program
        .and_then(Path::parent)
        .map(|folder| folder.join("data"))
        .ok_or_else(|| "where the helper is installed is not known".to_owned())
}

/// Creates the data folder when it is missing, readable by its owner only (a shared machine's
/// other users must not read the list of repositories, notes and session titles); a folder
/// above it that is missing is created as the user's folders are, not closed. One that exists
/// must be the user's own and closed to others ([`private_folder`]): it is refused otherwise,
/// never changed. In offline mode it must lie under the temporary folder.
///
/// # Errors
/// The words to say, for the folder refused or not created.
pub fn prepare_data_dir(dir: &Path) -> Result<(), String> {
    guard::check_data_dir(dir)?;
    if let Some(parent) = dir.parent().filter(|parent| !parent.as_os_str().is_empty()) {
        fs::create_dir_all(parent)
            .map_err(|error| format!("cannot create the folder above the data folder: {error}"))?;
    }
    match fs::DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(format!("cannot create the data folder: {error}")),
    }
    private_folder(dir)
}

/// Refuses a folder that is not the user's own, or that others may enter: the helper keeps its
/// data, its lock and (when resident) its socket there. Follows links, checking the folder they
/// lead to (a data folder on another disk is a fair choice).
///
/// # Errors
/// The words to say.
pub fn private_folder(dir: &Path) -> Result<(), String> {
    let metadata = fs::metadata(dir)
        .map_err(|error| format!("cannot read the data folder {}: {error}", dir.display()))?;
    if !metadata.is_dir() {
        return Err(format!("{} is not a folder", dir.display()));
    }
    if metadata.uid() != rustix::process::getuid().as_raw() {
        return Err(format!(
            "the data folder {} belongs to another user; choose another with --data-dir",
            dir.display()
        ));
    }
    let mode = metadata.mode() & 0o777;
    if mode & 0o077 != 0 {
        return Err(format!(
            "others may enter the data folder {} (mode {mode:04o}); make it 0700, or choose another with --data-dir",
            dir.display()
        ));
    }
    Ok(())
}

/// Locks the data folder for this helper; `None` when another one holds it. The lock lasts as
/// long as the file is open.
///
/// # Errors
/// The lock file cannot be opened.
pub fn lock(dir: &Path) -> io::Result<Option<File>> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(LOCK_FILE))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(error)) => Err(error),
    }
}

/// The machine's id, made up (16 random bytes, in hex) the first time and kept in the data
/// folder.
///
/// # Errors
/// It cannot be read, made up or kept.
pub fn machine_id(dir: &Path) -> io::Result<String> {
    let path = dir.join(MACHINE_ID_FILE);
    if let Ok(text) = fs::read_to_string(&path) {
        let id = text.trim();
        if id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Ok(id.to_owned());
        }
    }
    let mut random = [0_u8; 16];
    File::open("/dev/urandom")?.read_exact(&mut random)?;
    let id: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let partial = dir.join(format!("{MACHINE_ID_FILE}.{}", std::process::id()));
    fs::write(&partial, format!("{id}\n"))?;
    fs::rename(&partial, &path)?;
    Ok(id)
}

/// The login shell PATH is asked of: `$SHELL` when it is set and there, otherwise `/bin/sh`
/// (the app's own default, zsh, is often missing on a server).
#[must_use]
pub fn shell(variable: Option<OsString>) -> PathBuf {
    variable
        .filter(|shell| !shell.is_empty())
        .map(PathBuf::from)
        .filter(|shell| shell.is_absolute() && shell.exists())
        .unwrap_or_else(|| PathBuf::from("/bin/sh"))
}

/// How the machine starts. In offline mode the environment is the process's own and sessions
/// are scanned only when asked, whatever else is said: a helper under test never asks a real
/// login shell or reads a real person's records.
#[must_use]
pub fn machine_config(data_dir: PathBuf, offline: bool) -> MachineConfig {
    MachineConfig {
        data_dir,
        home: sessions::home(),
        schedule: if offline {
            Schedule::manual()
        } else {
            Schedule::standard()
        },
        scan_limits: ScanLimits::default(),
        environment: if offline {
            EnvironmentStart::Inherit
        } else {
            EnvironmentStart::Resolve {
                shell: shell(std::env::var_os("SHELL")),
                timeout: tools::SHELL_TIMEOUT,
                remember: true,
            }
        },
    }
}

/// The welcome this helper sends.
#[must_use]
pub fn welcome(protocol: u32, machine: String, window: u64) -> Welcome {
    Welcome {
        protocol,
        helper: HELPER_VERSION.to_owned(),
        platform: platform(),
        machine,
        offline: guard::active(),
        requests: KINDS.iter().map(|kind| (*kind).to_owned()).collect(),
        topics: TOPICS.iter().map(|topic| topic.name().to_owned()).collect(),
        limits: Limits::with_window(window),
    }
}

fn log(line: &str) {
    super::log(line);
}

/// Runs `command`; the process's exit code. `serve` takes over the standard streams.
#[must_use]
pub fn run(command: Command) -> i32 {
    match command {
        Command::Version => {
            println!("{}", version_line());
            exit::OK
        }
        Command::Serve { data_dir } => serve(data_dir),
        Command::Daemon { data_dir } => super::resident::daemon(data_dir),
        Command::Connect { data_dir } => super::resident::connect(data_dir),
        Command::Stop { data_dir } => super::resident::stop(data_dir),
    }
}

/// Keeps stdin and stdout for the protocol (close-on-exec, so no child inherits them), then
/// points the process's own at `/dev/null` and at stderr.
pub(super) fn take_standard_streams() -> io::Result<(File, File)> {
    let input = File::from(io::stdin().as_fd().try_clone_to_owned()?);
    let output = File::from(io::stdout().as_fd().try_clone_to_owned()?);
    rustix::stdio::dup2_stdin(File::open("/dev/null")?)?;
    rustix::stdio::dup2_stdout(io::stderr())?;
    Ok((input, output))
}

fn serve(argument: Option<PathBuf>) -> i32 {
    let (mut input, mut output) = match take_standard_streams() {
        Ok(streams) => streams,
        Err(error) => {
            log(&format!("cannot take the standard streams: {error}"));
            return exit::SOFTWARE;
        }
    };
    let offline = guard::active();
    log(&format!(
        "{HELPER_VERSION} starts, protocol {MIN_SERVED} to {PROTOCOL}, offline {offline}"
    ));
    let program = std::env::current_exe().ok();
    let dir = match data_dir(argument, std::env::var_os(DATA_DIR_ENV), program.as_deref()) {
        Ok(dir) => dir,
        Err(error) => {
            log(&error);
            return exit::SOFTWARE;
        }
    };
    if let Err(error) = prepare_data_dir(&dir) {
        log(&error);
        return exit::CONFIG;
    }
    let lock = match lock(&dir) {
        Ok(lock) => lock,
        Err(error) => {
            log(&format!("cannot open the lock file: {error}"));
            return exit::SOFTWARE;
        }
    };

    let shaken = Arc::new(AtomicBool::new(false));
    let watching = Arc::clone(&shaken);
    let _ = std::thread::Builder::new()
        .name("gitool-helper handshake".into())
        .spawn(move || {
            std::thread::sleep(limits::HANDSHAKE);
            if !watching.load(Ordering::SeqCst) {
                log("no hello in time");
                std::process::exit(exit::PROTOCOL);
            }
        });

    let hello = match server::read_hello(&mut input) {
        Ok(hello) => hello,
        Err(HelloError::NotTheProtocol) => {
            log("the client does not speak the protocol");
            return exit::PROTOCOL;
        }
        Err(HelloError::Bad(why)) => {
            log("no hello");
            let _ = server::fail_handshake(&mut output, &why);
            return exit::PROTOCOL;
        }
    };
    if lock.is_none() {
        log(&format!("refused: {}", codes::BUSY_ELSEWHERE));
        let _ = server::refuse(&mut output, codes::BUSY_ELSEWHERE);
        return exit::REFUSED;
    }
    let agreed = match server::agree(&hello) {
        Ok(agreed) => agreed,
        Err(code) => {
            log(&format!("refused: {code}"));
            let _ = server::refuse(&mut output, code);
            return exit::REFUSED;
        }
    };
    let machine = machine_id(&dir).and_then(|id| {
        Machine::start(machine_config(dir.clone(), offline)).map(|machine| (id, machine))
    });
    let (id, machine) = match machine {
        Ok(started) => started,
        Err(error) => {
            log(&format!("the machine did not start: {error}"));
            let _ = server::fail_handshake(&mut output, "the machine did not start");
            return exit::SOFTWARE;
        }
    };
    let served = Served::new(machine);
    let hub = Hub::new(&served);
    if server::welcome(&mut output, welcome(agreed.protocol, id, agreed.window)).is_err() {
        return exit::OK;
    }
    shaken.store(true, Ordering::SeqCst);

    let ending = server::serve(input, output, agreed, &served, &hub, &Session::alone());
    drop(lock);
    match ending {
        Ending::Closed | Ending::WriterGone => {
            log("the client left");
            exit::OK
        }
        Ending::Farewell(reason) => {
            log(&format!("ended the connection ({reason})"));
            exit::OK
        }
        Ending::Fatal(_) => exit::PROTOCOL,
    }
}
