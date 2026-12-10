//! The resident helper and the two ways to it.
//!
//! - `daemon`: stays, serving every client that connects to `<data>/run/helper.sock`
//!   ([`super::daemon`] keeps the connections). It is in a session of its own with no
//!   terminal, its stdin is `/dev/null`, its stdout and stderr go to its log once it is ready,
//!   its folder is `/`. It leaves only when asked ([`requests::Shutdown`]), when its data folder
//!   is gone, or (offline only) when nobody was connected for a while. Signals are not handled:
//!   killed, it leaves nothing broken (the database is WAL, the other files are written whole
//!   and renamed; the socket and pid files are replaced by the next one).
//! - `connect`: what another computer runs over ssh. It passes stdin to the socket and the
//!   socket to stdout, byte for byte, never reading the protocol; when no helper answers it
//!   starts `daemon` and waits for it.
//! - `stop`: asks the resident helper to stop, over the protocol only (no signal), and waits for
//!   it to be gone.
//!
//! [`requests::Shutdown`]: super::requests::Shutdown

use std::fs::File;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use process_wrap::std::{ChildWrapper, CommandWrap, ProcessSession};

use super::client::{Client, ClientError};
use super::daemon::{Daemon, Settings};
use super::helper::{
    self, exit, lock, machine_config, machine_id, prepare_data_dir, private_folder,
};
use super::log::LogFile;
use super::message::{codes, reasons};
use super::place::{self, Place};
use super::{HELPER_VERSION, MIN_SERVED, PROTOCOL, limits, platform};
use crate::guard;
use crate::machine::{Machine, Served};
use crate::store::DATA_DIR_ENV;

/// Offline only (tests): how long, in milliseconds, a resident helper with nobody connected
/// stays, in place of [`limits::IDLE_EXIT_OFFLINE`]. Never read otherwise.
pub const IDLE_EXIT_ENV: &str = "GITOOL_HELPER_IDLE_EXIT_MS";

/// What a resident helper started by `connect` keeps of the environment: not the ssh
/// connection's (`SSH_*`: the agent socket dies with it, and the address is the other
/// computer's), not the terminal's or display's, and not the language (`LANG`, `LC_*`): it
/// outlives every connection, and git's words stay English for all of them.
const KEPT: [&str; 7] = [
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "PATH",
    "TMPDIR",
    guard::SELFTEST_ENV,
];

fn log(line: &str) {
    super::log(line);
}

/// The data folder, made absolute: `--data-dir`, else `GITOOL_DATA_DIR`, else `data` next to
/// the program.
fn data_folder(argument: Option<PathBuf>) -> Result<PathBuf, String> {
    let program = std::env::current_exe().ok();
    let dir = helper::data_dir(argument, std::env::var_os(DATA_DIR_ENV), program.as_deref())?;
    std::path::absolute(&dir).map_err(|error| format!("where the data folder is: {error}"))
}

/// The folder, checked (and created when missing), and its places, for `daemon` and `connect`.
fn prepared(argument: Option<PathBuf>) -> Result<Place, (i32, String)> {
    let dir = data_folder(argument).map_err(|error| (exit::SOFTWARE, error))?;
    let place = Place::new(&dir);
    // Before anything is made: a folder whose socket cannot fit is of no use.
    place.socket_fits().map_err(|error| (exit::CONFIG, error))?;
    prepare_data_dir(&dir).map_err(|error| (exit::CONFIG, error))?;
    place.check_run().map_err(|error| (exit::CONFIG, error))?;
    Ok(place)
}

/// Whether the data folder's lock is free now (no helper holds it).
fn lock_free(place: &Place) -> bool {
    matches!(lock(&place.data), Ok(Some(_)))
}

// ---------------------------------------------------------------------------------------------
// daemon

/// Runs the resident helper; its exit code.
#[must_use]
pub fn daemon(argument: Option<PathBuf>) -> i32 {
    // Already so when `connect` started it; made so when started some other way.
    let _ = rustix::process::setsid();
    let _ = std::env::set_current_dir("/");
    if let Ok(null) = File::open("/dev/null") {
        let _ = rustix::stdio::dup2_stdin(&null);
    }
    let _ = rustix::stdio::dup2_stdout(io::stderr());
    let offline = guard::active();
    let pid = std::process::id();
    log(&format!(
        "{HELPER_VERSION} starts resident, protocol {MIN_SERVED} to {PROTOCOL}, offline {offline}, pid {pid}, {}",
        platform()
    ));
    let place = match prepared(argument) {
        Ok(place) => place,
        Err((code, error)) => {
            log(&error);
            return code;
        }
    };
    if let Err(error) = place.prepare_run() {
        log(&error);
        return exit::CONFIG;
    }
    let held = match lock(&place.data) {
        Ok(Some(held)) => held,
        Ok(None) => {
            log("another helper uses this data folder");
            return exit::REFUSED;
        }
        Err(error) => {
            log(&format!("cannot open the lock file: {error}"));
            return exit::SOFTWARE;
        }
    };
    if let Err(error) = place.clear_stale_socket() {
        log(&error);
        return exit::CONFIG;
    }
    if let Err(error) = place.write_pid(pid) {
        log(&format!("cannot write the pid file: {error}"));
        return exit::SOFTWARE;
    }
    let started = machine_id(&place.data).and_then(|id| {
        Machine::start(machine_config(place.data.clone(), offline)).map(|machine| (id, machine))
    });
    let (id, machine) = match started {
        Ok(started) => started,
        Err(error) => {
            log(&format!("the machine did not start: {error}"));
            place.remove_run_files();
            return exit::SOFTWARE;
        }
    };
    // From here on stdout and stderr are the log: `connect`'s pipe, which told it why a start
    // failed, is let go before anyone can connect.
    match LogFile::open(&place.log, limits::LOG_BYTES, true) {
        Ok(file) => super::log::install(file),
        Err(error) => {
            log(&format!("cannot open the log: {error}"));
            place.remove_run_files();
            return exit::SOFTWARE;
        }
    }
    log(&format!(
        "{HELPER_VERSION} starts resident, protocol {MIN_SERVED} to {PROTOCOL}, offline {offline}, pid {pid}, {}",
        platform()
    ));
    let listener = match place.listen() {
        Ok(listener) => listener,
        Err(error) => {
            log(&format!("cannot listen on the socket: {error}"));
            place.remove_run_files();
            return exit::SOFTWARE;
        }
    };
    let settings = Settings {
        idle_exit: idle_exit(offline),
        ..Settings::standard(Some(place.lock.clone()))
    };
    let resident = Daemon::start(Served::new(machine), id, settings);
    let taking = resident.clone();
    let accepting = std::thread::Builder::new()
        .name("gitool-helper accept".into())
        .spawn(move || {
            for stream in listener.incoming() {
                match stream {
                    Ok(stream) => match place::same_user(&stream) {
                        Ok(()) => taking.admit(stream),
                        Err(why) => {
                            log(&why);
                            let _ = stream.shutdown(Shutdown::Both);
                        }
                    },
                    // Out of descriptors, for one: wait a little rather than spin.
                    Err(_) => std::thread::sleep(Duration::from_millis(100)),
                }
            }
        });
    if accepting.is_err() {
        log("cannot start taking connections");
        place.remove_run_files();
        return exit::SOFTWARE;
    }
    log("ready");

    let reason = resident.wait();
    // Gone with the folder, the files are not there, or not this helper's any more.
    if reason != reasons::FOLDER_GONE {
        place.remove_run_files();
    }
    let drained = resident.drain(limits::STOP_DRAIN);
    log(&format!(
        "stopped ({reason}){}",
        if drained {
            ""
        } else {
            ", some connections cut off"
        }
    ));
    drop(held);
    exit::OK
}

/// How long to stay with nobody connected: offline only, [`IDLE_EXIT_ENV`] when it is set.
fn idle_exit(offline: bool) -> Option<Duration> {
    if !offline {
        return None;
    }
    let asked = std::env::var(IDLE_EXIT_ENV)
        .ok()
        .and_then(|text| text.parse::<u64>().ok())
        .map(Duration::from_millis);
    Some(asked.unwrap_or(limits::IDLE_EXIT_OFFLINE))
}

// ---------------------------------------------------------------------------------------------
// connect

/// What a started helper said on stderr before its log took over: the end of it.
#[derive(Clone, Default)]
struct Said(Arc<Mutex<Vec<u8>>>);

impl Said {
    const KEPT: usize = 8 * 1024;

    fn listen(&self, mut from: impl Read + Send + 'static) {
        let said = self.clone();
        let _ = std::thread::Builder::new()
            .name("gitool-helper start".into())
            .spawn(move || {
                let mut buffer = [0_u8; 1024];
                while let Ok(read) = from.read(&mut buffer) {
                    if read == 0 {
                        break;
                    }
                    let mut kept = said.0.lock().unwrap_or_else(PoisonError::into_inner);
                    kept.extend_from_slice(&buffer[..read]);
                    let over = kept.len().saturating_sub(Self::KEPT);
                    kept.drain(..over);
                }
            });
    }

    fn pass_on(&self) {
        let kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = io::stderr().write_all(&kept);
    }
}

/// Starts `daemon` for `place`: in a session of its own, in `/`, with stdin and stdout on
/// `/dev/null`, stderr on a pipe whose words are kept, and only [`KEPT`] of the environment.
fn start_daemon(place: &Place, said: &Said) -> io::Result<Box<dyn ChildWrapper>> {
    let program = std::env::current_exe()?;
    let mut command = Command::new(program);
    command
        .arg("daemon")
        .arg("--data-dir")
        .arg(&place.data)
        .env_clear()
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    for name in KEPT {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    if guard::active()
        && let Some(value) = std::env::var_os(IDLE_EXIT_ENV)
    {
        command.env(IDLE_EXIT_ENV, value);
    }
    let mut wrapped = CommandWrap::from(command);
    wrapped.wrap(ProcessSession);
    let mut child = wrapped.spawn()?;
    if let Some(errors) = child.stderr().take() {
        said.listen(errors);
    }
    Ok(child)
}

/// Waits for the helper `child` started to take connections, starting another while the data
/// folder is free and the first one could not take it (it was held by one leaving).
fn start_and_connect(place: &Place) -> Result<UnixStream, i32> {
    let said = Said::default();
    let mut child = start_daemon(place, &said).map_err(|error| {
        log(&format!("cannot start the resident helper: {error}"));
        exit::SOFTWARE
    })?;
    let mut starts = 1;
    let deadline = Instant::now() + limits::START_WAIT;
    let mut pause = Duration::from_millis(25);
    loop {
        if let Ok(stream) = UnixStream::connect(&place.socket) {
            // Reaped when it ends while this one runs; adopted by init after.
            let _ = std::thread::Builder::new()
                .name("gitool-helper reap".into())
                .spawn(move || {
                    let _ = child.wait();
                });
            return Ok(stream);
        }
        match child.try_wait() {
            Ok(Some(status)) if status.code() == Some(exit::REFUSED) => {
                // Another helper holds the data folder: one starting (wait for it), or one
                // leaving (start again once it is gone).
                if starts < limits::START_TRIES && lock_free(place) {
                    starts += 1;
                    child = start_daemon(place, &said).map_err(|error| {
                        log(&format!("cannot start the resident helper: {error}"));
                        exit::SOFTWARE
                    })?;
                }
            }
            Ok(Some(status)) => {
                said.pass_on();
                log(&format!("the resident helper did not start ({status})"));
                return Err(if status.code() == Some(exit::CONFIG) {
                    exit::CONFIG
                } else {
                    exit::UNAVAILABLE
                });
            }
            Ok(None) | Err(_) => {}
        }
        if Instant::now() >= deadline {
            said.pass_on();
            log("the resident helper did not take connections in time");
            return Err(exit::UNAVAILABLE);
        }
        std::thread::sleep(pause);
        pause = (pause * 2).min(Duration::from_millis(200));
    }
}

/// Runs `connect`; its exit code.
#[must_use]
pub fn connect(argument: Option<PathBuf>) -> i32 {
    let (input, output) = match helper::take_standard_streams() {
        Ok(streams) => streams,
        Err(error) => {
            log(&format!("cannot take the standard streams: {error}"));
            return exit::SOFTWARE;
        }
    };
    let place = match prepared(argument) {
        Ok(place) => place,
        Err((code, error)) => {
            log(&error);
            return code;
        }
    };
    let stream = match UnixStream::connect(&place.socket) {
        Ok(stream) => stream,
        Err(_) => match start_and_connect(&place) {
            Ok(stream) => stream,
            Err(code) => return code,
        },
    };
    pump(input, output, &stream)
}

/// Passes `input` to `stream` and `stream` to `output`, untouched. When input ends, writing is
/// shut down (the helper reads the end) and what the helper still sends is passed on, for a
/// while; when the helper closes, this ends.
fn pump(mut input: File, mut output: File, stream: &UnixStream) -> i32 {
    let Ok(mut writing) = stream.try_clone() else {
        log("cannot copy the socket");
        return exit::SOFTWARE;
    };
    let started = std::thread::Builder::new()
        .name("gitool-helper input".into())
        .spawn(move || {
            let mut buffer = vec![0_u8; 64 * 1024];
            loop {
                match input.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => {
                        if writing.write_all(&buffer[..read]).is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = writing.shutdown(Shutdown::Write);
            std::thread::sleep(limits::PUMP_LINGER);
            std::process::exit(exit::OK);
        });
    if started.is_err() {
        log("cannot start passing input on");
        return exit::SOFTWARE;
    }
    let mut reading = stream;
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        match reading.read(&mut buffer) {
            Ok(0) | Err(_) => return exit::OK,
            Ok(read) => {
                if output.write_all(&buffer[..read]).is_err() {
                    let _ = stream.shutdown(Shutdown::Both);
                    return exit::OK;
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// stop

/// Runs `stop`; its exit code. Nothing running is not a failure.
#[must_use]
pub fn stop(argument: Option<PathBuf>) -> i32 {
    let dir = match data_folder(argument) {
        Ok(dir) => dir,
        Err(error) => {
            log(&error);
            return exit::SOFTWARE;
        }
    };
    let place = Place::new(&dir);
    if let Err(error) = guard::check_data_dir(&dir).and_then(|()| place.socket_fits()) {
        log(&error);
        return exit::CONFIG;
    }
    if !dir.exists() {
        log("no helper is running (there is no data folder)");
        return exit::OK;
    }
    let checked = private_folder(&dir).and_then(|()| place.check_run());
    if let Err(error) = checked {
        log(&error);
        return exit::CONFIG;
    }
    let Ok(stream) = UnixStream::connect(&place.socket) else {
        log("no helper is running");
        return exit::OK;
    };
    match ask_to_stop(stream) {
        Asked::Answered | Asked::Stopping => {}
        Asked::Busy(code) => {
            log(&format!("the helper refused ({code})"));
            return exit::UNAVAILABLE;
        }
        Asked::NoAnswer(why) => {
            log(&format!(
                "the helper did not answer ({why}); it may be stuck: nothing was done to it"
            ));
            return exit::STUCK;
        }
    }
    let deadline = Instant::now() + limits::STOP_WAIT;
    while !lock_free(&place) {
        if Instant::now() >= deadline {
            log("the helper answered but did not stop in time");
            return exit::STUCK;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    log("stopped");
    exit::OK
}

enum Asked {
    Answered,
    /// It was stopping already.
    Stopping,
    Busy(String),
    NoAnswer(String),
}

fn ask_to_stop(stream: UnixStream) -> Asked {
    // Reads that wait longer fail, and the client with them.
    let _ = stream.set_read_timeout(Some(limits::STOP_ANSWER));
    let _ = stream.set_write_timeout(Some(limits::STOP_ANSWER));
    let client = match Client::over_socket(stream, "gitool-helper stop", limits::WINDOW_MIN) {
        Ok(client) => client,
        Err(ClientError::Refused(refusal)) if refusal.code == codes::STOPPING => {
            return Asked::Stopping;
        }
        Err(ClientError::Refused(refusal)) => return Asked::Busy(refusal.code),
        Err(error) => return Asked::NoAnswer(error.to_string()),
    };
    match client.ask(&super::requests::Shutdown {}) {
        Ok(()) => Asked::Answered,
        // Another `stop` came first.
        Err(ClientError::Gone(gone)) if gone.goodbye.as_deref() == Some(reasons::STOPPING) => {
            Asked::Stopping
        }
        Err(ClientError::Failed(failure)) if failure.code == codes::STOPPING => Asked::Stopping,
        Err(error) => Asked::NoAnswer(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_offline_may_a_helper_nobody_uses_leave() {
        assert_eq!(idle_exit(false), None);
        assert!(idle_exit(true).is_some());
        assert!(!KEPT.iter().any(|name| name.starts_with("LC_")
            || name.starts_with("SSH_")
            || ["LANG", "DISPLAY", "TERM"].contains(name)));
    }
}
