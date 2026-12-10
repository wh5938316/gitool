//! The resident helper as real processes: `connect` starting `daemon` in a session of its own,
//! clients coming and going while it stays, `stop` ending it over the protocol, and what it
//! refuses (a data folder others may enter, something else in the socket's place, a path too
//! long for a socket).
//!
//! Every test puts its helper away however it ends ([`Resident`]'s drop): `stop` first, then a
//! kill for a process whose arguments name this test's data folder, and only that one. In
//! offline mode a resident helper also leaves by itself once nobody was connected for a while,
//! and when its data folder (the test's temporary folder) is gone.

mod common;

use std::fs::File;
use std::io::Read as _;
use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use common::{PATIENCE, Place, place_with_data, text, wait_within};
use gitool_core::remote::client::{Client, ClientError};
use gitool_core::remote::helper::exit;
use gitool_core::remote::limits;
use gitool_core::remote::message::codes;
use gitool_core::remote::place::{Place as Paths, SOCKET_PATH_MAX};
use gitool_core::remote::requests;
use gitool_core::remote::resident::IDLE_EXIT_ENV;
use rustix::process::{Pid, Signal, kill_process};

/// One test's place, with its resident helper put away however the test ends.
struct Resident {
    place: Place,
}

/// A short data folder: the socket's path must fit.
fn resident() -> Resident {
    Resident {
        place: place_with_data(&["d"]),
    }
}

impl Drop for Resident {
    fn drop(&mut self) {
        // As a person would: over the protocol.
        if let Ok(mut stop) = self
            .place
            .helper(&["stop"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            let _ = wait_within(&mut stop, PATIENCE);
        }
        // Still there (stuck, or stopped by the test): this test's own, by its arguments.
        for pid in self.ours() {
            let _ = kill_process(Pid::from_raw(pid).unwrap(), Signal::KILL);
        }
        let deadline = Instant::now() + PATIENCE;
        while !self.ours().is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        if !std::thread::panicking() {
            assert!(self.ours().is_empty(), "a resident helper was left");
        }
    }
}

impl Resident {
    fn paths(&self) -> Paths {
        Paths::new(&self.place.data())
    }

    fn connect_command(&self) -> Command {
        self.place.helper(&["connect"])
    }

    fn connect_with(&self, command: Command) -> Client {
        let client = Client::spawn(command, "test", limits::WINDOW_DEFAULT).unwrap();
        assert!(
            client.welcome().offline,
            "the helper is not in offline mode"
        );
        client
    }

    fn connect(&self) -> Client {
        self.connect_with(self.connect_command())
    }

    /// Runs the helper with `arguments` and no input: its exit code and what it said.
    fn run(&self, arguments: &[&str]) -> (Option<i32>, String) {
        let mut child = self
            .place
            .helper(arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let reading = std::thread::spawn(move || {
            let mut said = String::new();
            let _ = stderr.read_to_string(&mut said);
            said
        });
        let status = wait_within(&mut child, PATIENCE * 2).expect("the helper did not end");
        (status.code(), reading.join().unwrap())
    }

    fn pid(&self) -> i32 {
        let pid = self.paths().read_pid().expect("a pid file");
        i32::try_from(pid).unwrap()
    }

    /// Whether no helper holds the data folder.
    fn lock_free(&self) -> bool {
        File::options()
            .write(true)
            .open(self.paths().lock)
            .map_or(true, |file| file.try_lock().is_ok())
    }

    /// The processes whose arguments say they are this test's resident helper.
    fn ours(&self) -> Vec<i32> {
        let wanted = format!("daemon --data-dir {}", text(&self.place.data()));
        let listed = Command::new("/bin/ps")
            .args(["-A", "-ww", "-o", "pid=,args="])
            .output()
            .unwrap();
        String::from_utf8_lossy(&listed.stdout)
            .lines()
            .filter(|line| line.trim_end().ends_with(&wanted))
            .filter_map(|line| line.split_whitespace().next()?.parse().ok())
            .collect()
    }

    /// Sends `signal` to this test's resident helper `pid`, once its arguments say it is.
    fn signal(&self, pid: i32, signal: Signal) {
        assert!(
            self.ours().contains(&pid),
            "{pid} is not this test's helper"
        );
        kill_process(Pid::from_raw(pid).unwrap(), signal).unwrap();
    }

    fn eventually(&self, what: &str, done: impl Fn() -> bool) {
        let deadline = Instant::now() + PATIENCE;
        while !done() {
            assert!(Instant::now() < deadline, "{what}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

fn ping(client: &Client, message: &str) {
    let answer = client
        .ask(&requests::Ping {
            message: message.into(),
        })
        .unwrap();
    assert_eq!(answer, format!("pong: {message}"));
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

fn private_folders(paths: &Paths) {
    std::fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(&paths.run)
        .unwrap();
}

#[test]
fn connect_starts_a_resident_helper_that_stays_after_its_clients_and_stop_ends_it() {
    let it = resident();
    let paths = it.paths();
    let first = it.connect();
    ping(&first, "one");
    let pid = it.pid();
    assert_eq!(it.ours(), vec![pid]);
    let machine = first.welcome().machine.clone();
    assert_eq!(mode(&paths.run), 0o700);
    assert_eq!(mode(&paths.socket), 0o600);
    assert_eq!(mode(&paths.pid), 0o600);

    // Closing its input ends `connect` as soon as the helper reads the end and closes (it shuts
    // writing down), not after its own wait.
    let closing = Instant::now();
    let status = first.close().expect("connect's status");
    assert_eq!(status.code(), Some(0));
    assert!(
        closing.elapsed() < Duration::from_secs(5),
        "connect took {:?} to end",
        closing.elapsed()
    );
    assert_eq!(it.ours(), vec![pid], "the resident helper stays");

    let second = it.connect();
    assert_eq!(second.welcome().machine, machine);
    assert_eq!(it.pid(), pid);
    ping(&second, "two");
    drop(second);

    let (code, said) = it.run(&["stop"]);
    assert_eq!(code, Some(exit::OK), "{said}");
    assert!(said.contains("stopped"), "{said}");
    assert!(it.lock_free(), "stop waits until the helper is gone");
    assert!(!paths.socket.exists());
    assert!(!paths.pid.exists());
    it.eventually("the stopped helper is still there", || it.ours().is_empty());
    let (code, said) = it.run(&["stop"]);
    assert_eq!(code, Some(exit::OK), "{said}");
    assert!(said.contains("no helper is running"), "{said}");
}

#[test]
fn two_connects_at_once_reach_one_resident_helper() {
    let it = resident();
    let (one, two) = std::thread::scope(|scope| {
        let one = scope.spawn(|| it.connect());
        let two = scope.spawn(|| it.connect());
        (one.join().unwrap(), two.join().unwrap())
    });
    assert_eq!(one.welcome().machine, two.welcome().machine);
    ping(&one, "one");
    ping(&two, "two");
    // A helper started by the one that lost the race found the folder held and left.
    it.eventually("more than one resident helper", || it.ours().len() == 1);
    assert_eq!(it.ours(), vec![it.pid()]);
}

#[test]
fn a_resident_helper_killed_leaves_its_client_gone_and_the_next_connect_starts_another() {
    let it = resident();
    let paths = it.paths();
    let client = it.connect();
    let machine = client.welcome().machine.clone();
    let pid = it.pid();
    it.signal(pid, Signal::KILL);
    let deadline = Instant::now() + PATIENCE;
    let gone = loop {
        match client.ask(&requests::Ping {
            message: "anyone".into(),
        }) {
            Err(ClientError::Gone(gone)) => break gone,
            other => assert!(Instant::now() < deadline, "{other:?}"),
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(gone.goodbye, None, "a killed helper says nothing");
    assert!(
        std::fs::symlink_metadata(&paths.socket).is_ok(),
        "the killed helper's socket is left behind"
    );

    let next = it.connect();
    ping(&next, "again");
    assert_ne!(it.pid(), pid);
    assert_eq!(
        next.welcome().machine,
        machine,
        "the same data, the same machine"
    );
}

#[test]
fn an_old_socket_is_replaced_and_anything_else_in_its_place_is_refused_and_left() {
    let it = resident();
    let paths = it.paths();
    private_folders(&paths);
    drop(UnixListener::bind(&paths.socket).unwrap());
    let client = it.connect();
    ping(&client, "over an old socket");
    drop(client);
    assert_eq!(it.run(&["stop"]).0, Some(exit::OK));

    std::fs::write(&paths.socket, "mine").unwrap();
    let (code, said) = it.run(&["connect"]);
    assert_eq!(code, Some(exit::CONFIG), "{said}");
    assert!(said.contains("not a socket"), "{said}");
    assert_eq!(std::fs::read_to_string(&paths.socket).unwrap(), "mine");
    assert!(it.ours().is_empty());
}

#[test]
fn a_data_folder_or_run_folder_others_may_enter_is_refused_and_left_as_it_is() {
    let it = resident();
    let paths = it.paths();
    std::fs::create_dir(&paths.data).unwrap();
    std::fs::set_permissions(&paths.data, std::fs::Permissions::from_mode(0o755)).unwrap();
    for command in ["connect", "daemon", "stop"] {
        let (code, said) = it.run(&[command]);
        assert_eq!(code, Some(exit::CONFIG), "{command}: {said}");
    }
    assert_eq!(mode(&paths.data), 0o755);
    assert!(!paths.lock.exists() && !paths.run.exists());

    std::fs::set_permissions(&paths.data, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::create_dir(&paths.run).unwrap();
    std::fs::set_permissions(&paths.run, std::fs::Permissions::from_mode(0o755)).unwrap();
    for command in ["connect", "daemon", "stop"] {
        let (code, said) = it.run(&[command]);
        assert_eq!(code, Some(exit::CONFIG), "{command}: {said}");
    }
    assert_eq!(mode(&paths.run), 0o755);
    assert!(it.ours().is_empty());
}

#[test]
fn a_socket_path_too_long_for_the_system_is_refused() {
    let long = "a".repeat(SOCKET_PATH_MAX);
    let it = Resident {
        place: place_with_data(&[&long]),
    };
    for command in ["stop", "connect", "daemon"] {
        let (code, said) = it.run(&[command]);
        assert_eq!(code, Some(exit::CONFIG), "{command}: {said}");
        assert!(said.contains("bytes"), "{command}: {said}");
    }
    assert!(!it.place.data().exists(), "nothing was made for it");
    assert!(it.ours().is_empty());
}

#[test]
fn a_resident_helper_nobody_uses_leaves_by_itself_in_offline_mode() {
    let it = resident();
    let paths = it.paths();
    let mut command = it.connect_command();
    command.env(IDLE_EXIT_ENV, "300");
    let client = it.connect_with(command);
    let pid = it.pid();
    drop(client);
    it.eventually("the helper nobody used stayed", || {
        !it.ours().contains(&pid)
    });
    let log = std::fs::read_to_string(&paths.log).unwrap();
    assert!(log.contains("stopped (idle)"), "{log}");
    assert!(!paths.socket.exists() && !paths.pid.exists());
}

#[test]
fn a_resident_helper_whose_data_folder_is_gone_leaves() {
    let it = resident();
    let client = it.connect();
    let pid = it.pid();
    drop(client);
    std::fs::remove_dir_all(it.place.data()).unwrap();
    it.eventually("the helper stayed without its folder", || {
        !it.ours().contains(&pid)
    });
}

#[test]
fn a_resident_helper_keeps_a_log_of_its_own_and_no_terminal() {
    let it = resident();
    let paths = it.paths();
    let repo = it.place.repository("work");
    let mut command = it.connect_command();
    // What an ssh session would hand down; the resident helper outlives it.
    command
        .env("SSH_CONNECTION", "192.0.2.1 50000 192.0.2.2 22")
        .env("LANG", "C.UTF-8");
    let client = it.connect_with(command);
    let added = client
        .ask(&requests::AddRepository { path: text(&repo) })
        .unwrap();
    assert!(added.repository.id > 0);
    let pid = it.pid();

    let shown = Command::new("/bin/ps")
        .args(["-o", "tty=,pgid=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    let shown = String::from_utf8_lossy(&shown.stdout).into_owned();
    let words: Vec<&str> = shown.split_whitespace().collect();
    assert!(matches!(words[0], "?" | "??"), "a terminal: {shown}");
    assert_eq!(words[1], pid.to_string(), "not a group of its own: {shown}");

    #[cfg(target_os = "linux")]
    {
        let proc = Path::new("/proc").join(pid.to_string());
        let target = |fd: &str| std::fs::read_link(proc.join("fd").join(fd)).unwrap();
        assert_eq!(target("0"), Path::new("/dev/null"));
        assert_eq!(target("1"), paths.log);
        assert_eq!(target("2"), paths.log);
        let environ = std::fs::read(proc.join("environ")).unwrap();
        let names: Vec<String> = environ
            .split(|byte| *byte == 0)
            .filter_map(|pair| {
                let pair = String::from_utf8_lossy(pair);
                Some(pair.split_once('=')?.0.to_owned())
            })
            .collect();
        assert!(names.contains(&"GITOOL_SELFTEST".to_owned()), "{names:?}");
        for dropped in ["SSH_CONNECTION", "LANG", "GITOOL_DATA_DIR"] {
            assert!(!names.contains(&dropped.to_owned()), "{names:?}");
        }
    }

    drop(client);
    assert_eq!(it.run(&["stop"]).0, Some(exit::OK));
    assert_eq!(mode(&paths.log), 0o600);
    let log = std::fs::read_to_string(&paths.log).unwrap();
    for said in [
        "starts resident",
        "ready",
        "connection 1 from test",
        "stopped (stopping)",
    ] {
        assert!(log.contains(said), "{said}: {log}");
    }
    for line in log.lines() {
        let (time, rest) = line.split_at(20);
        assert!(time.ends_with('Z') && time.as_bytes()[10] == b'T', "{line}");
        assert!(rest.starts_with(" gitool-helper: "), "{line}");
    }
    assert!(!log.contains(&text(&repo)), "{log}");
    assert!(!log.contains("192.0.2.1"), "{log}");
}

#[test]
fn stop_with_nothing_running_is_fine_and_a_helper_that_does_not_answer_is_left_alone() {
    let it = resident();
    let (code, said) = it.run(&["stop"]);
    assert_eq!(code, Some(exit::OK), "{said}");
    assert!(said.contains("no helper is running"), "{said}");
    assert!(!it.place.data().exists(), "stop makes no folder");

    let client = it.connect();
    let pid = it.pid();
    drop(client);
    it.signal(pid, Signal::STOP);
    let started = Instant::now();
    let (code, said) = it.run(&["stop"]);
    let took = started.elapsed();
    it.signal(pid, Signal::CONT);
    assert_eq!(code, Some(exit::STUCK), "{said}");
    assert!(said.contains("did not answer"), "{said}");
    assert!(took < Duration::from_secs(15), "{took:?}");
    assert!(it.ours().contains(&pid), "nothing was done to it");
    let again = it.connect();
    ping(&again, "still here");
    assert_eq!(it.pid(), pid);
}

#[test]
fn a_helper_serving_on_its_streams_and_a_resident_one_never_share_a_data_folder() {
    let it = resident();
    let client = it.connect();
    match Client::spawn(it.place.helper(&["serve"]), "test", limits::WINDOW_DEFAULT) {
        Err(ClientError::Refused(refusal)) => assert_eq!(refusal.code, codes::BUSY_ELSEWHERE),
        other => panic!("{:?}", other.map(|client| client.welcome().clone())),
    }
    ping(&client, "still mine");
    drop(client);
    assert_eq!(it.run(&["stop"]).0, Some(exit::OK));

    // The other way: `connect` waits for a helper that cannot start, then says so.
    let serving = it.place.client(limits::WINDOW_DEFAULT);
    let (code, said) = it.run(&["connect"]);
    assert_eq!(code, Some(exit::UNAVAILABLE), "{said}");
    assert!(said.contains("did not take connections"), "{said}");
    ping(&serving, "mine still");
    assert!(it.ours().is_empty());
}
