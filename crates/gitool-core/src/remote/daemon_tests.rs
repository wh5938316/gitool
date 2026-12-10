//! A resident helper's connections, in this process: each test hands the daemon one end of a
//! socket pair and speaks the protocol on the other.

use std::io::Write;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::client::{Client, ClientError, Event, Gone};
use super::daemon::{Daemon, Settings};
use super::frame::{self, Assembler, Frame, Kind};
use super::limits;
use super::message::{codes, reasons};
use super::requests::{self, Topic};
use super::server::Permits;
use super::tests::{PATIENCE, eventually, many_files, stream_ask};
use super::{CLIENT_MAGIC, HELPER_MAGIC, PROTOCOL};
use crate::machine::{
    EnvironmentStart, Machine, MachineConfig, RecordKind, RecordsChanged, Served,
};
use crate::sessions::{ScanLimits, Schedule};
use crate::testing::{Scratch, repo_with_commit, scratch};
use crate::watch::ChangeBatch;

struct Place {
    scratch: Scratch,
    machine: Machine,
    daemon: Daemon,
}

/// Settings for a test: no leaving when idle, no folder watched, short waits.
fn quiet() -> Settings {
    Settings {
        idle_exit: None,
        watch: None,
        check_every: Duration::from_millis(20),
        ..Settings::for_mode(true, None)
    }
}

fn start(settings: Settings) -> Place {
    let scratch = scratch();
    let machine = Machine::start(MachineConfig {
        data_dir: scratch.path.join("data"),
        home: scratch.path.join("home"),
        schedule: Schedule::manual(),
        scan_limits: ScanLimits::default(),
        environment: EnvironmentStart::Inherit,
    })
    .unwrap();
    let daemon = Daemon::start(Served::new(machine.clone()), "0".repeat(32), settings);
    Place {
        scratch,
        machine,
        daemon,
    }
}

impl Place {
    fn client(&self) -> Result<Client, ClientError> {
        let (ours, theirs) = UnixStream::pair().unwrap();
        self.daemon.admit(theirs);
        Client::connect(
            ours.try_clone().unwrap(),
            Half(ours),
            "test",
            limits::WINDOW_DEFAULT,
        )
    }

    fn registered(&self) -> (i64, PathBuf) {
        let repo = repo_with_commit(&self.scratch);
        let id = self
            .machine
            .bookkeeping()
            .add_repository(&repo)
            .unwrap()
            .repository
            .id;
        (id, repo)
    }

    fn key(&self, id: i64) -> String {
        self.machine.reads().overview(id).unwrap().locations[0]
            .location
            .path
            .clone()
    }
}

/// The writing half of a client's socket: dropped, it shuts writing down, so that the helper
/// reads the end (the reader's copy of the socket keeps it open).
struct Half(UnixStream);

impl Write for Half {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.write(bytes)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

impl Drop for Half {
    fn drop(&mut self) {
        let _ = self.0.shutdown(std::net::Shutdown::Write);
    }
}

/// A client on a socket that writes and reads frames by hand; it reads nothing after the
/// welcome until asked to ([`Hand::read`]).
struct Hand {
    stream: UnixStream,
    frames: Option<mpsc::Receiver<Frame>>,
    assembler: Assembler,
}

impl Hand {
    /// Connects and says hello; the first message back.
    fn connect(daemon: &Daemon, window: u64) -> (Self, Value) {
        let (ours, theirs) = UnixStream::pair().unwrap();
        daemon.admit(theirs);
        ours.set_read_timeout(Some(PATIENCE)).unwrap();
        let mut hand = Self {
            stream: ours,
            frames: None,
            assembler: Assembler::new(limits::MESSAGE_TO_CLIENT, limits::CLIENT_BUFFERED),
        };
        hand.write(&CLIENT_MAGIC);
        let hello = json!({"t": "hello", "protocol": {"min": 1, "max": PROTOCOL},
            "app": "test", "window": window});
        hand.write(&frame::frames(Kind::Json, 0, hello.to_string().as_bytes()).concat());
        frame::read_magic_strict(&mut hand.stream, &HELPER_MAGIC).unwrap();
        let first = loop {
            let frame = frame::read_frame(&mut hand.stream).unwrap().unwrap();
            if let Some(whole) = hand.assembler.add(frame).unwrap() {
                break serde_json::from_slice(&whole).unwrap();
            }
        };
        (hand, first)
    }

    /// From now on, reads whatever comes.
    fn read(&mut self) {
        let mut reader = self.stream.try_clone().unwrap();
        reader.set_read_timeout(None).unwrap();
        let (sender, frames) = mpsc::channel();
        std::thread::spawn(move || {
            while let Ok(Some(frame)) = frame::read_frame(&mut reader) {
                if sender.send(frame).is_err() {
                    break;
                }
            }
        });
        self.frames = Some(frames);
    }

    fn frame(&mut self, within: Duration) -> Option<Frame> {
        self.frames
            .as_ref()
            .expect("reading")
            .recv_timeout(within)
            .ok()
    }

    fn write(&mut self, bytes: &[u8]) {
        let _ = self.stream.write_all(bytes);
    }

    fn request(&mut self, id: u32, ask: &Value) {
        let message = json!({"t": "request", "ask": ask});
        self.write(&frame::frames(Kind::Json, id, message.to_string().as_bytes()).concat());
    }

    fn message(&mut self) -> (u32, Value) {
        loop {
            let frame = self.frame(PATIENCE).expect("a frame in time");
            assert_eq!(
                frame.kind,
                Kind::Json,
                "raw bytes where a message was expected"
            );
            let id = frame.id;
            if let Some(whole) = self.assembler.add(frame).unwrap() {
                return (id, serde_json::from_slice(&whole).unwrap());
            }
        }
    }

    /// Every message until the helper closes the connection (or nothing comes for `quiet`).
    fn rest(&mut self, quiet: Duration) -> Vec<(u32, Value)> {
        let mut messages = Vec::new();
        while let Some(frame) = self.frame(quiet) {
            if frame.kind == Kind::Bytes {
                continue;
            }
            let id = frame.id;
            if let Some(whole) = self.assembler.add(frame).unwrap() {
                messages.push((id, serde_json::from_slice(&whole).unwrap()));
            }
        }
        messages
    }
}

/// The reason a client was told when its connection ended, from whatever it waited on.
fn goodbye_of(error: ClientError) -> Option<String> {
    match error {
        ClientError::Gone(Gone { goodbye, .. }) => goodbye,
        other => panic!("{other:?}"),
    }
}

fn ended_with(client: &Client) -> Option<String> {
    let deadline = Instant::now() + PATIENCE;
    loop {
        match client.ask(&requests::Ping {
            message: "x".into(),
        }) {
            Ok(_) => assert!(Instant::now() < deadline, "the connection did not end"),
            Err(error) => return goodbye_of(error),
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn every_connection_hears_every_change_and_a_slow_one_loses_only_its_own() {
    let place = start(quiet());
    let (id, _) = place.registered();
    let fast = place.client().unwrap();
    let other = place.client().unwrap();
    let mut heard = fast.subscribe(Topic::Records).unwrap();
    let mut also = other.subscribe(Topic::Records).unwrap();
    let mut changes = fast.subscribe(Topic::Changes).unwrap();
    let (mut slow, _) = Hand::connect(&place.daemon, limits::WINDOW_DEFAULT);
    slow.request(1, &json!({"kind": "subscribe", "topic": "records"}));

    // A change made through the machine reaches each, saying only which kind.
    place
        .machine
        .bookkeeping()
        .set_branch_note(id, "main", "a note")
        .unwrap();
    let notes = Event::Records(RecordsChanged {
        kind: RecordKind::Notes,
    });
    assert_eq!(heard.next(PATIENCE).unwrap(), Some(notes.clone()));
    assert_eq!(also.next(PATIENCE).unwrap(), Some(notes));
    place
        .daemon
        .hub()
        .publish(Topic::Changes, &ChangeBatch::default());
    assert_eq!(
        changes.next(PATIENCE).unwrap(),
        Some(Event::Changes(ChangeBatch::default()))
    );

    // One that reads nothing fills its own queue and is told it lost some; the one that reads
    // hears every event (published a part at a time, each within its queue).
    let (parts, part) = (40, 100);
    for _ in 0..parts {
        for _ in 0..part {
            place.daemon.hub().publish(
                Topic::Records,
                &RecordsChanged {
                    kind: RecordKind::Repositories,
                },
            );
        }
        for _ in 0..part {
            assert!(matches!(
                heard.next(PATIENCE).unwrap(),
                Some(Event::Records(_))
            ));
        }
    }
    assert_eq!(heard.next(Duration::from_millis(200)).unwrap(), None);
    slow.read();
    let events = slow.rest(Duration::from_millis(500));
    assert!(
        events
            .iter()
            .any(|(id, message)| *id == 1 && *message == json!({"t": "event", "lost": true})),
        "the slow connection was not told it lost events"
    );
    slow.request(2, &json!({"kind": "ping", "message": "awake"}));
    assert_eq!(
        slow.message(),
        (2, json!({"t": "answer", "value": "pong: awake"}))
    );
}

#[test]
fn records_say_which_kind_changed_and_a_kind_not_known_reads_as_other() {
    let place = start(quiet());
    let (sender, received) = mpsc::channel();
    place
        .machine
        .listen_records(move |change| sender.send(change.kind).unwrap());
    let bookkeeping = place.machine.bookkeeping();
    let (id, _) = place.registered();
    bookkeeping.set_branch_note(id, "main", "n").unwrap();
    bookkeeping.unbind_session(12345).unwrap();
    bookkeeping.set_session_roots(Some(Vec::new())).unwrap();
    bookkeeping.archive_repository(id).unwrap();
    bookkeeping.restore_repository(id).unwrap();
    bookkeeping.archive_repository(id).unwrap();
    bookkeeping.delete_repository(id).unwrap();
    // A change refused changes nothing and says nothing.
    assert!(bookkeeping.archive_repository(id).is_err());
    assert!(bookkeeping.bind_session(12345, id, "main").is_err());
    let kinds: Vec<RecordKind> = received.try_iter().collect();
    use RecordKind::{Bindings, Notes, Repositories, SessionRoots};
    assert_eq!(
        kinds,
        [
            Repositories,
            Notes,
            Bindings,
            SessionRoots,
            Repositories,
            Repositories,
            Repositories,
            Repositories
        ]
    );

    let read = |text: &str| serde_json::from_str::<RecordsChanged>(text).unwrap().kind;
    assert_eq!(read(r#"{"kind":"sessionRoots"}"#), SessionRoots);
    assert_eq!(read(r#"{"kind":"somethingLater"}"#), RecordKind::Other);
    assert_eq!(
        serde_json::to_string(&RecordsChanged { kind: Notes }).unwrap(),
        r#"{"kind":"notes"}"#
    );
}

#[test]
fn a_connection_beyond_the_limit_takes_the_place_of_a_quiet_one_or_is_refused() {
    let place = start(Settings {
        connections: 2,
        quiet_before_evict: Duration::from_millis(400),
        ..quiet()
    });
    let first = place.client().unwrap();
    let second = place.client().unwrap();
    // Neither was quiet long enough.
    match place.client() {
        Err(ClientError::Refused(refusal)) => {
            assert_eq!(refusal.code, codes::TOO_MANY_CONNECTIONS);
        }
        other => panic!("{:?}", other.map(|_| ())),
    }
    std::thread::sleep(Duration::from_millis(500));
    second
        .ask(&requests::Ping {
            message: "here".into(),
        })
        .unwrap();
    // The first has been quiet the longest: it makes room.
    let third = place.client().unwrap();
    assert_eq!(ended_with(&first).as_deref(), Some(reasons::EVICTED));
    eventually("the first is gone", || place.daemon.connections() == 2);
    for client in [&second, &third] {
        assert_eq!(
            client
                .ask(&requests::Ping {
                    message: "on".into()
                })
                .unwrap(),
            "pong: on"
        );
    }
}

#[test]
fn permits_hold_the_requests_answered_at_once_and_a_stream_waiting_holds_none() {
    let permits = Permits::new(2);
    let (one, two) = (permits.take(), permits.take());
    assert_eq!(permits.in_use(), 2);
    let waiting = std::sync::Arc::clone(&permits);
    let (sender, taken) = mpsc::channel();
    let third = std::thread::spawn(move || {
        let permit = waiting.take();
        sender.send(()).unwrap();
        drop(permit);
    });
    assert!(taken.recv_timeout(Duration::from_millis(200)).is_err());
    drop(one);
    taken.recv_timeout(PATIENCE).unwrap();
    third.join().unwrap();
    drop(two);
    assert_eq!(permits.in_use(), 0);

    // Over the wire: streams waiting for credit, on two connections, hold no permit.
    let place = start(quiet());
    let (id, repo) = place.registered();
    many_files(&repo);
    let key = place.key(id);
    let mut hands: Vec<Hand> = (0..2)
        .map(|_| {
            let (mut hand, _) = Hand::connect(&place.daemon, limits::WINDOW_MIN);
            hand.read();
            hand
        })
        .collect();
    for hand in &mut hands {
        for stream in 1..=limits::STREAMS as u32 {
            hand.request(stream, &stream_ask(id, &key));
        }
    }
    for hand in &mut hands {
        let mut received = 0;
        while received < limits::WINDOW_MIN * limits::STREAMS as u64 {
            let frame = hand.frame(PATIENCE).expect("bytes in time");
            assert_eq!(frame.kind, Kind::Bytes);
            received += frame.payload.len() as u64;
        }
    }
    eventually("no permit is held", || place.daemon.permits_in_use() == 0);
    for hand in &mut hands {
        hand.request(50, &json!({"kind": "ping", "message": "x"}));
        assert_eq!(hand.message().0, 50);
    }
}

#[test]
fn a_client_that_takes_nothing_is_closed_and_everything_it_held_is_given_back() {
    /// Asks for more than a socket holds, and reads nothing.
    fn flood(place: &Place) -> Hand {
        let (id, repo) = place.registered();
        many_files(&repo);
        let key = place.key(id);
        let (mut stuck, welcome) = Hand::connect(&place.daemon, limits::WINDOW_MAX);
        assert_eq!(welcome["t"], "welcome");
        // Its own writing gives up once the helper stops reading (its answers wait to be
        // written), and then it writes nothing more: a frame cut short stays unfinished.
        stuck
            .stream
            .set_write_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        let mut asks = vec![stream_ask(id, &key)];
        let long = "x".repeat(4000);
        asks.extend((0..200).map(|_| json!({"kind": "ping", "message": long})));
        for (id, ask) in (1..).zip(asks) {
            let message = json!({"t": "request", "ask": ask});
            let frames = frame::frames(Kind::Json, id, message.to_string().as_bytes()).concat();
            if stuck.stream.write_all(&frames).is_err() {
                break;
            }
        }
        stuck
    }
    // The check itself: with the usual time, it is still there a second later.
    let patient = start(quiet());
    let _waiting = flood(&patient);
    std::thread::sleep(Duration::from_secs(1));
    assert_eq!(patient.daemon.connections(), 1);
    patient.daemon.stop(reasons::STOPPING);

    let place = start(Settings {
        write_stall: Duration::from_millis(300),
        ..quiet()
    });
    let _stuck = flood(&place);
    // Once the socket is full, writing waits, and then gives up.
    eventually("the stuck connection is closed", || {
        place.daemon.connections() == 0
    });
    assert_eq!(place.daemon.permits_in_use(), 0);
    // Others are served as before.
    let other = place.client().unwrap();
    assert_eq!(
        other
            .ask(&requests::Ping {
                message: "fine".into()
            })
            .unwrap(),
        "pong: fine"
    );
}

#[test]
fn stopping_tells_every_connection_why_last_and_takes_no_new_one() {
    let place = start(quiet());
    let watching = place.client().unwrap();
    let mut subscription = watching.subscribe(Topic::Records).unwrap();
    let (mut asking, _) = Hand::connect(&place.daemon, limits::WINDOW_DEFAULT);
    asking.read();
    asking.request(1, &json!({"kind": "subscribe", "topic": "scanStatus"}));
    asking.request(2, &json!({"kind": "shutdown"}));
    assert_eq!(place.daemon.wait(), reasons::STOPPING);
    let rest = asking.rest(PATIENCE);
    assert_eq!(
        rest.first(),
        Some(&(2, json!({"t": "answer", "value": null})))
    );
    assert_eq!(
        rest.last(),
        Some(&(0, json!({"t": "goodbye", "reason": "stopping"})))
    );
    let ended = loop {
        match subscription.next(PATIENCE) {
            Ok(Some(_)) => {}
            Ok(None) => panic!("no end in time"),
            Err(error) => break error,
        }
    };
    assert_eq!(goodbye_of(ended).as_deref(), Some(reasons::STOPPING));
    drop(subscription);
    match place.client() {
        Err(ClientError::Refused(refusal)) => assert_eq!(refusal.code, codes::STOPPING),
        other => panic!("{:?}", other.map(|_| ())),
    }
    assert!(place.daemon.drain(PATIENCE));
    assert_eq!(place.daemon.connections(), 0);
    // A second reason does not replace the first.
    place.daemon.stop(reasons::IDLE);
    assert_eq!(place.daemon.wait(), reasons::STOPPING);
}

#[test]
fn a_handshake_that_does_not_come_in_time_is_closed_and_handshakes_are_counted() {
    let place = start(Settings {
        handshake: Duration::from_millis(300),
        handshakes: 2,
        ..quiet()
    });
    let mut silent: Vec<UnixStream> = Vec::new();
    for _ in 0..3 {
        let (ours, theirs) = UnixStream::pair().unwrap();
        // Before: macOS refuses socket options once the other side shut the socket down.
        ours.set_read_timeout(Some(PATIENCE)).unwrap();
        place.daemon.admit(theirs);
        silent.push(ours);
    }
    use std::io::Read as _;
    // The third was closed at once, the first two once their time was up: all read an end.
    for stream in &mut silent {
        let mut byte = [0_u8; 1];
        let read = stream.read(&mut byte);
        assert!(matches!(read, Ok(0)), "{read:?}");
    }
    eventually("the handshakes are over", || {
        place.daemon.drain(Duration::ZERO)
    });
    assert!(place.client().is_ok());
}

#[test]
fn offline_a_helper_nobody_uses_leaves_and_otherwise_never() {
    assert_eq!(
        Settings::for_mode(true, None).idle_exit,
        Some(limits::IDLE_EXIT_OFFLINE)
    );
    assert_eq!(Settings::for_mode(false, None).idle_exit, None);

    let idle = Duration::from_millis(300);
    let place = start(Settings {
        idle_exit: Some(idle),
        ..quiet()
    });
    let client = place.client().unwrap();
    let (sender, stopped) = mpsc::channel();
    let daemon = place.daemon.clone();
    std::thread::spawn(move || sender.send(daemon.wait()).unwrap());
    // Connected, it stays.
    assert!(stopped.recv_timeout(idle * 3).is_err());
    drop(client);
    assert_eq!(stopped.recv_timeout(PATIENCE).unwrap(), reasons::IDLE);
}

#[test]
fn a_helper_whose_data_folder_is_gone_says_so_and_stops() {
    let scratch = scratch();
    let folder = scratch.path.join("data");
    std::fs::create_dir_all(&folder).unwrap();
    let lock = folder.join("helper.lock");
    std::fs::write(&lock, "").unwrap();
    let place = start(Settings {
        watch: Some(lock.clone()),
        ..quiet()
    });
    let client = place.client().unwrap();
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!(place.daemon.wait(), reasons::FOLDER_GONE);
    assert_eq!(ended_with(&client).as_deref(), Some(reasons::FOLDER_GONE));

    // Another file under the same name is not the same folder.
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(&lock, "").unwrap();
    let place = start(Settings {
        watch: Some(lock.clone()),
        ..quiet()
    });
    let moved = scratch.path.join("moved");
    std::fs::rename(&folder, &moved).unwrap();
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(&lock, "").unwrap();
    assert_eq!(place.daemon.wait(), reasons::FOLDER_GONE);
}

#[test]
fn a_data_folder_must_be_the_users_own_and_closed_to_others() {
    use std::os::unix::fs::PermissionsExt as _;
    let scratch = scratch();
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;

    // Created: only the last folder is closed.
    let data = scratch.path.join("above").join("data");
    super::helper::prepare_data_dir(&data).unwrap();
    assert_eq!(mode(&data), 0o700);
    let plain = scratch.path.join("plain");
    std::fs::create_dir(&plain).unwrap();
    assert_eq!(mode(data.parent().unwrap()), mode(&plain));
    // Found: taken as it is when closed, refused and left alone when not.
    super::helper::prepare_data_dir(&data).unwrap();
    std::fs::set_permissions(&data, std::fs::Permissions::from_mode(0o750)).unwrap();
    let refused = super::helper::prepare_data_dir(&data).unwrap_err();
    assert!(refused.contains("0750"), "{refused}");
    assert_eq!(mode(&data), 0o750);
    // A link to a closed folder is that folder.
    std::fs::set_permissions(&data, std::fs::Permissions::from_mode(0o700)).unwrap();
    let link = scratch.path.join("link");
    std::os::unix::fs::symlink(&data, &link).unwrap();
    super::helper::prepare_data_dir(&link).unwrap();
    // Another user's: only root can make one (the Linux server runs the tests as root).
    if rustix::process::getuid().is_root() {
        let theirs = scratch.path.join("theirs");
        std::fs::create_dir(&theirs).unwrap();
        std::fs::set_permissions(&theirs, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::os::unix::fs::chown(&theirs, Some(65534), Some(65534)).unwrap();
        let refused = super::helper::prepare_data_dir(&theirs).unwrap_err();
        assert!(refused.contains("another user"), "{refused}");
    }
    // A file is not a folder.
    let file = scratch.path.join("file");
    std::fs::write(&file, "").unwrap();
    assert!(super::helper::prepare_data_dir(&file).is_err());
    // Offline, nothing outside the temporary folder, and nothing is created there.
    let outside = PathBuf::from("/gitool-test-not-temporary/data");
    let refused = super::helper::prepare_data_dir(&outside).unwrap_err();
    assert!(refused.contains("temporary"), "{refused}");
    assert!(!outside.exists());
    for climbing in [
        scratch.path.join("..").join("..").join("data"),
        scratch
            .path
            .join("none")
            .join("..")
            .join("..")
            .join("..")
            .join("data"),
        PathBuf::from("relative-data"),
    ] {
        assert!(
            super::helper::prepare_data_dir(&climbing).is_err(),
            "{}",
            climbing.display()
        );
    }
}

#[test]
fn a_client_gives_up_on_a_helper_that_never_answers() {
    let started = Instant::now();
    let mut silent = std::process::Command::new("/bin/sleep");
    silent.arg("30");
    let result = Client::spawn_within(
        silent,
        "test",
        limits::WINDOW_DEFAULT,
        Duration::from_millis(300),
    );
    assert!(
        matches!(result, Err(ClientError::Gone(_))),
        "{:?}",
        result.map(|_| ())
    );
    assert!(started.elapsed() < Duration::from_secs(10));
}
