//! Tests of the protocol, the server and the client, in this process over pipes. Offline mode
//! is on (`cfg(test)`); the repositories are synthetic, in temporary folders.

use std::any::TypeId;
use std::collections::{BTreeMap, HashSet};
use std::io::{Cursor, PipeReader, PipeWriter, Read, Write, pipe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::client::{Client, ClientError, Event, Gone};
use super::frame::{self, Assembler, Frame, FrameError, Kind};
use super::helper;
use super::hub::{EventQueue, Hub, Queued, Subscriber};
use super::limits;
use super::message::{ToClient, ToHelper, Versions, codes, negotiate, reasons};
use super::requests::{self, Ask, Topic};
use super::server::{self, Ending, Permits, Session};
use super::{CLIENT_MAGIC, HELPER_MAGIC, PROTOCOL};
use crate::avatars::{self, CommitAvatar, CommitAvatarAnswer};
use crate::commits::CommitRange;
use crate::diff::DiffTarget;
use crate::github::RefreshReason;
use crate::machine::{EnvironmentStart, Machine, MachineConfig, Served};
use crate::sessions::{ScanLimits, Schedule, SessionRoot, SessionSource};
use crate::testing::{Scratch, git, path_text, repo_with_commit, scratch, write};

pub(super) const PATIENCE: Duration = Duration::from_secs(20);

pub(super) fn eventually(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + PATIENCE;
    while !done() {
        assert!(Instant::now() < deadline, "{what} did not happen in time");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A value as JSON, without the timings that differ from one read to the next.
fn shape(value: &impl serde::Serialize) -> Value {
    fn untimed(value: &mut Value) {
        match value {
            Value::Object(map) => {
                map.remove("gitMs");
                map.remove("readAt");
                map.remove("queryMs");
                map.values_mut().for_each(untimed);
            }
            Value::Array(items) => items.iter_mut().for_each(untimed),
            _ => {}
        }
    }
    let mut value = serde_json::to_value(value).unwrap();
    untimed(&mut value);
    value
}

pub(super) struct Setup {
    pub(super) scratch: Scratch,
    pub(super) machine: Machine,
    pub(super) served: Served,
    pub(super) hub: Hub,
}

pub(super) fn setup() -> Setup {
    let scratch = scratch();
    let machine = Machine::start(MachineConfig {
        data_dir: scratch.path.join("data"),
        home: scratch.path.join("home"),
        schedule: Schedule::manual(),
        scan_limits: ScanLimits::default(),
        environment: EnvironmentStart::Inherit,
    })
    .unwrap();
    let served = Served::new(machine.clone());
    let hub = Hub::new(&served);
    Setup {
        scratch,
        machine,
        served,
        hub,
    }
}

/// A registered clone of a synthetic repository (with a bare origin next to it).
fn registered(setup: &Setup) -> (i64, PathBuf) {
    let seed = repo_with_commit(&setup.scratch);
    let origin = setup.scratch.path.join("origin.git");
    let app = setup.scratch.path.join("app");
    git(
        &setup.scratch.path,
        &[
            "clone",
            "--quiet",
            "--bare",
            &path_text(&seed),
            &path_text(&origin),
        ],
    );
    git(
        &setup.scratch.path,
        &["clone", "--quiet", &path_text(&origin), &path_text(&app)],
    );
    git(&app, &["config", "maintenance.auto", "false"]);
    git(&app, &["config", "gc.auto", "0"]);
    let id = setup
        .machine
        .bookkeeping()
        .add_repository(&app)
        .unwrap()
        .repository
        .id;
    (id, app)
}

fn main_key(setup: &Setup, id: i64) -> String {
    setup.machine.reads().overview(id).unwrap().locations[0]
        .location
        .path
        .clone()
}

/// A server on pipes, after the same handshake the helper does: the client's ends of the pipes
/// and the server's thread.
fn serving(setup: &Setup) -> (PipeReader, PipeWriter, JoinHandle<Ending>) {
    serving_with(setup, Session::alone())
}

/// [`serving`], with `session`.
fn serving_with(setup: &Setup, session: Session) -> (PipeReader, PipeWriter, JoinHandle<Ending>) {
    let (client_reads, server_writes) = pipe().unwrap();
    let (server_reads, client_writes) = pipe().unwrap();
    let (served, hub) = (setup.served.clone(), setup.hub.clone());
    let server = std::thread::spawn(move || {
        let (mut reader, mut writer) = (server_reads, server_writes);
        let Ok(hello) = server::read_hello(&mut reader) else {
            return Ending::Closed;
        };
        let agreed = server::agree(&hello).unwrap();
        let welcome = helper::welcome(agreed.protocol, "0".repeat(32), agreed.window);
        server::welcome(&mut writer, welcome).unwrap();
        server::serve(reader, writer, agreed, &served, &hub, &session)
    });
    (client_reads, client_writes, server)
}

fn connect(setup: &Setup) -> (Client, JoinHandle<Ending>) {
    let (reader, writer, server) = serving(setup);
    let client = Client::connect(reader, writer, "test", limits::WINDOW_DEFAULT).unwrap();
    (client, server)
}

/// A client that writes and reads frames by hand.
struct Raw {
    frames: mpsc::Receiver<Frame>,
    writer: Option<PipeWriter>,
    server: JoinHandle<Ending>,
    assembler: Assembler,
}

fn by_hand(setup: &Setup, window: u64) -> Raw {
    by_hand_with(setup, window, Session::alone())
}

/// [`by_hand`], with `session`.
fn by_hand_with(setup: &Setup, window: u64, session: Session) -> Raw {
    let (mut reader, mut writer, server) = serving_with(setup, session);
    writer.write_all(&CLIENT_MAGIC).unwrap();
    let hello = json!({"t": "hello", "protocol": {"min": 1, "max": PROTOCOL}, "app": "test",
        "window": window});
    frame::write_all(
        &mut writer,
        &frame::frames(Kind::Json, 0, hello.to_string().as_bytes()),
    )
    .unwrap();
    frame::read_magic_strict(&mut reader, &HELPER_MAGIC).unwrap();
    let (sender, frames) = mpsc::channel();
    std::thread::spawn(move || {
        while let Ok(Some(frame)) = frame::read_frame(&mut reader) {
            if sender.send(frame).is_err() {
                break;
            }
        }
    });
    let mut raw = Raw {
        frames,
        writer: Some(writer),
        server,
        assembler: Assembler::new(limits::MESSAGE_TO_CLIENT, limits::CLIENT_BUFFERED),
    };
    let (id, welcome) = raw.message();
    assert_eq!((id, welcome["t"].as_str()), (0, Some("welcome")));
    raw
}

impl Raw {
    fn write(&mut self, bytes: &[u8]) {
        let writer = self.writer.as_mut().unwrap();
        let _ = writer.write_all(bytes);
        let _ = writer.flush();
    }

    fn send(&mut self, id: u32, message: &Value) {
        let frames = frame::frames(Kind::Json, id, message.to_string().as_bytes());
        self.write(&frames.concat());
    }

    fn request(&mut self, id: u32, ask: Value) {
        self.send(id, &json!({"t": "request", "ask": ask}));
    }

    fn frame(&mut self) -> Frame {
        self.frames.recv_timeout(PATIENCE).expect("a frame in time")
    }

    /// The next frame, unless none comes for `quiet`.
    fn within(&mut self, quiet: Duration) -> Option<Frame> {
        self.frames.recv_timeout(quiet).ok()
    }

    /// Waits until each of the streams `ids` sent exactly its first credit (a window of
    /// [`limits::WINDOW_MIN`]) of raw bytes, then that nothing more comes for a while.
    fn stalled(&mut self, ids: &[u32]) {
        let mut received: BTreeMap<u32, u64> = ids.iter().map(|id| (*id, 0)).collect();
        while received.values().any(|bytes| *bytes < limits::WINDOW_MIN) {
            let frame = self.frame();
            assert_eq!(
                frame.kind,
                Kind::Bytes,
                "a message before the window was used"
            );
            let bytes = received
                .get_mut(&frame.id)
                .expect("bytes of a stream asked for");
            *bytes += frame.payload.len() as u64;
            assert!(*bytes <= limits::WINDOW_MIN, "beyond the window");
        }
        assert!(
            self.within(Duration::from_millis(300)).is_none(),
            "beyond the window"
        );
    }

    /// The next whole JSON message; raw bytes on the way are a failure.
    fn message(&mut self) -> (u32, Value) {
        loop {
            let frame = self.frame();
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

    /// Ends what the server reads, as a resident helper's farewell does (it shuts the socket's
    /// reading side down); the client still reads.
    fn stop_reading(&mut self) {
        self.writer.take();
    }

    /// Closes the client's side; how the server ended.
    fn end(mut self) -> Ending {
        self.writer.take();
        self.server.join().unwrap()
    }
}

fn failure_code(message: &Value) -> (&str, &str) {
    (
        message["t"].as_str().unwrap_or_default(),
        message["code"].as_str().unwrap_or_default(),
    )
}

#[test]
fn frames_keep_their_format_and_limits() {
    let encoded = frame::encode(Kind::Bytes, true, 7, b"abc");
    assert_eq!(&encoded[..4], &9_u32.to_be_bytes());
    let read = frame::read_frame(&mut Cursor::new(&encoded))
        .unwrap()
        .unwrap();
    assert_eq!(
        read,
        Frame {
            kind: Kind::Bytes,
            end: true,
            id: 7,
            payload: b"abc".to_vec()
        }
    );
    // A whole frame payload passes; one byte more is refused before anything is read.
    let full = frame::encode(Kind::Json, false, 1, &vec![b'x'; limits::FRAME_PAYLOAD]);
    assert_eq!(
        frame::read_frame(&mut Cursor::new(&full))
            .unwrap()
            .unwrap()
            .payload
            .len(),
        limits::FRAME_PAYLOAD
    );
    let header = |length: u32, kind: u8, flags: u8| {
        let mut bytes = length.to_be_bytes().to_vec();
        bytes.extend([kind, flags, 0, 0, 0, 1]);
        bytes
    };
    let too_long = header((6 + limits::FRAME_PAYLOAD + 1) as u32, 1, 1);
    for (bytes, why) in [
        (too_long, "a frame longer than the limit"),
        (header(5, 1, 1), "a frame shorter than its header"),
        (header(6, 3, 1), "a frame of an unknown kind"),
        (header(6, 1, 2), "a frame with a reserved flag set"),
    ] {
        match frame::read_frame(&mut Cursor::new(bytes)) {
            Err(FrameError::Bad(said)) => assert_eq!(said, why),
            other => panic!("{other:?}"),
        }
    }
    // Ending between frames is clean; inside one it is not.
    assert!(
        frame::read_frame(&mut Cursor::new(Vec::new()))
            .unwrap()
            .is_none()
    );
    for cut in [2, 5, 11] {
        assert!(matches!(
            frame::read_frame(&mut Cursor::new(&encoded[..cut.min(encoded.len() - 1)])),
            Err(FrameError::Truncated)
        ));
    }
    // A long message is cut into frames, only the last marked.
    let long = vec![7_u8; limits::FRAME_PAYLOAD * 2 + 5];
    let frames = frame::frames(Kind::Json, 3, &long);
    assert_eq!(frames.len(), 3);
    let mut assembler = Assembler::new(long.len(), long.len());
    let mut whole = None;
    for (index, bytes) in frames.iter().enumerate() {
        let frame = frame::read_frame(&mut Cursor::new(bytes)).unwrap().unwrap();
        assert_eq!(frame.end, index == 2);
        whole = assembler.add(frame).unwrap();
    }
    assert_eq!(whole.unwrap(), long);
    assert_eq!(assembler.held(), 0);
    assert_eq!(frame::frames(Kind::Json, 1, &[]).len(), 1);
}

#[test]
fn messages_are_put_back_together_per_request_within_limits() {
    let piece = |id: u32, end: bool, payload: &[u8]| Frame {
        kind: Kind::Json,
        end,
        id,
        payload: payload.to_vec(),
    };
    let mut assembler = Assembler::new(10, 12);
    assert_eq!(assembler.add(piece(1, false, b"ab")).unwrap(), None);
    assert_eq!(assembler.add(piece(2, false, b"xy")).unwrap(), None);
    assert_eq!(
        assembler.add(piece(1, true, b"cd")).unwrap().unwrap(),
        b"abcd"
    );
    assert_eq!(assembler.held(), 2);
    assert_eq!(
        assembler.add(piece(2, true, b"z")).unwrap().unwrap(),
        b"xyz"
    );
    assert_eq!(assembler.held(), 0);
    assert!(assembler.add(piece(3, true, &[0; 11])).is_err());
    assert_eq!(assembler.add(piece(4, false, &[0; 8])).unwrap(), None);
    assert!(
        assembler.add(piece(5, false, &[0; 8])).is_err(),
        "over all held"
    );
}

/// Hands out one byte per read.
struct Dribble(Cursor<Vec<u8>>);

impl Read for Dribble {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let end = buffer.len().min(1);
        self.0.read(&mut buffer[..end])
    }
}

#[test]
fn the_client_puts_up_with_some_noise_before_the_first_bytes() {
    let mut noisy = b"Welcome!\nGITOO".to_vec();
    noisy.extend(HELPER_MAGIC);
    noisy.extend(b"after");
    let mut reader = Dribble(Cursor::new(noisy));
    assert_eq!(
        frame::read_magic_after_noise(&mut reader, &HELPER_MAGIC, 64).unwrap(),
        14
    );
    let mut rest = Vec::new();
    reader.0.read_to_end(&mut rest).unwrap();
    assert_eq!(rest, b"after");

    let mut at_the_limit = vec![b'x'; limits::PREAMBLE_NOISE];
    at_the_limit.extend(HELPER_MAGIC);
    assert_eq!(
        frame::read_magic_after_noise(
            &mut Cursor::new(&at_the_limit),
            &HELPER_MAGIC,
            limits::PREAMBLE_NOISE
        )
        .unwrap(),
        limits::PREAMBLE_NOISE
    );
    let mut over = vec![b'x'; limits::PREAMBLE_NOISE + 1];
    over.extend(HELPER_MAGIC);
    assert!(matches!(
        frame::read_magic_after_noise(
            &mut Cursor::new(&over),
            &HELPER_MAGIC,
            limits::PREAMBLE_NOISE
        ),
        Err(FrameError::Bad(_))
    ));
    // The helper's side has no patience at all.
    let mut late = b" ".to_vec();
    late.extend(CLIENT_MAGIC);
    assert!(frame::read_magic_strict(&mut Cursor::new(&late), &CLIENT_MAGIC).is_err());
    assert!(frame::read_magic_strict(&mut Cursor::new(CLIENT_MAGIC), &CLIENT_MAGIC).is_ok());
}

#[test]
fn both_sides_agree_on_a_version_or_say_which_is_too_old() {
    let range = |min, max| Versions { min, max };
    assert_eq!(negotiate(range(1, 1), range(1, 1)), Ok(1));
    assert_eq!(negotiate(range(1, 3), range(2, 2)), Ok(2));
    assert_eq!(negotiate(range(2, 4), range(1, 3)), Ok(3));
    assert_eq!(
        negotiate(range(3, 4), range(1, 2)),
        Err(codes::HELPER_TOO_OLD)
    );
    assert_eq!(negotiate(range(1, 1), range(2, 3)), Err(codes::APP_TOO_OLD));
    assert_eq!(negotiate(range(2, 1), range(1, 3)), Err(codes::APP_TOO_OLD));
}

#[test]
fn a_hello_the_helper_cannot_serve_is_refused_and_a_refusal_reaches_the_client() {
    let setup = setup();
    let (reader, writer, server) = {
        let (client_reads, helper_writes) = pipe().unwrap();
        let (helper_reads, client_writes) = pipe().unwrap();
        let server = std::thread::spawn(move || {
            let (mut reader, mut writer) = (helper_reads, helper_writes);
            let mut hello = server::read_hello(&mut reader).unwrap();
            hello.protocol = Versions { min: 99, max: 99 };
            let code = server::agree(&hello).unwrap_err();
            server::refuse(&mut writer, code).unwrap();
            Ending::Closed
        });
        (client_reads, client_writes, server)
    };
    match Client::connect(reader, writer, "test", limits::WINDOW_DEFAULT) {
        Err(ClientError::Refused(refusal)) => {
            assert_eq!(refusal.code, codes::HELPER_TOO_OLD);
            assert_eq!(refusal.protocol, server::served_versions());
        }
        other => panic!("{:?}", other.err()),
    }
    server.join().unwrap();
    drop(setup);
}

#[test]
fn a_broken_envelope_ends_the_connection_and_says_why() {
    let setup = setup();
    let cases: [(&[u8], &str); 5] = [
        (b"not json", codes::BAD_MESSAGE),
        (b"[1, 2]", codes::BAD_MESSAGE),
        (br#"{"no": "t"}"#, codes::BAD_MESSAGE),
        (br#"{"t": "shout"}"#, codes::BAD_MESSAGE),
        (
            br#"{"t": "hello", "protocol": {"min": 1, "max": 1}, "app": "x", "window": 1}"#,
            codes::BAD_MESSAGE,
        ),
    ];
    for (message, code) in cases {
        let mut raw = by_hand(&setup, limits::WINDOW_DEFAULT);
        raw.write(&frame::frames(Kind::Json, 1, message).concat());
        let (id, said) = raw.message();
        assert_eq!((id, failure_code(&said)), (0, ("fatal", code)));
        assert_eq!(raw.end(), Ending::Fatal(code));
    }
    // The client never sends raw bytes; a frame that breaks the format ends it too.
    let mut raw = by_hand(&setup, limits::WINDOW_DEFAULT);
    raw.write(&frame::encode(Kind::Bytes, true, 1, b"x"));
    assert_eq!(failure_code(&raw.message().1), ("fatal", codes::BAD_FRAME));
    assert_eq!(raw.end(), Ending::Fatal(codes::BAD_FRAME));
    let mut raw = by_hand(&setup, limits::WINDOW_DEFAULT);
    raw.write(&[0, 0, 0, 2, 1, 1]);
    assert_eq!(failure_code(&raw.message().1), ("fatal", codes::BAD_FRAME));
    assert_eq!(raw.end(), Ending::Fatal(codes::BAD_FRAME));
}

#[test]
fn a_request_not_understood_fails_alone_and_the_next_one_is_answered() {
    let setup = setup();
    let mut raw = by_hand(&setup, limits::WINDOW_DEFAULT);
    let outside = [
        "operationPreview",
        "operationPreviews",
        "operationRun",
        "operationRunNow",
        "operationCancel",
        "commit",
        "stage",
        "toolPathSet",
        "sessionOpening",
        "sessionFolder",
        "sessionOpen",
        "sessionOpenFolder",
        "pullRequestUrl",
        "terminalSet",
        "updateRestart",
        "updateAutoSet",
        "Ping",
        "",
    ];
    let mut id = 1;
    for kind in outside {
        raw.request(id, json!({"kind": kind}));
        let (answered, said) = raw.message();
        assert_eq!(
            (answered, failure_code(&said)),
            (id, ("failed", codes::UNKNOWN_REQUEST)),
            "{kind}"
        );
        id += 1;
    }
    for ask in [json!({}), json!({"kind": 3}), json!("ping")] {
        raw.request(id, ask);
        assert_eq!(
            failure_code(&raw.message().1),
            ("failed", codes::UNKNOWN_REQUEST)
        );
        id += 1;
    }
    // Parameters of the wrong type, an id of 0, an id under way.
    raw.request(id, json!({"kind": "overview", "repository": "one"}));
    let (_, said) = raw.message();
    assert_eq!(failure_code(&said), ("failed", codes::BAD_REQUEST));
    assert!(
        said["message"].as_str().unwrap().starts_with("overview: "),
        "{said}"
    );
    raw.request(0, json!({"kind": "ping", "message": "x"}));
    assert_eq!(raw.message().0, 0);
    raw.request(100, json!({"kind": "subscribe", "topic": "changes"}));
    raw.request(100, json!({"kind": "ping", "message": "x"}));
    assert_eq!(
        failure_code(&raw.message().1),
        ("failed", codes::DUPLICATE_ID)
    );
    raw.request(101, json!({"kind": "ping", "message": "still here"}));
    let (answered, said) = raw.message();
    assert_eq!(answered, 101);
    assert_eq!(said, json!({"t": "answer", "value": "pong: still here"}));
    raw.send(100, &json!({"t": "cancel"}));
    assert_eq!(raw.message(), (100, json!({"t": "cancelled"})));
    assert_eq!(raw.end(), Ending::Closed);
}

#[test]
fn every_parameter_is_kept_within_its_limit() {
    let read = |ask: Value| {
        requests::read(ask, PROTOCOL)
            .map(|_| ())
            .map_err(|(code, _)| code)
    };
    let text = |length: usize| "x".repeat(length);
    let ok = Ok(());
    let bad = Err(codes::BAD_REQUEST);
    assert_eq!(
        read(json!({"kind": "ping", "message": text(limits::TEXT)})),
        ok
    );
    assert_eq!(
        read(json!({"kind": "ping", "message": text(limits::TEXT + 1)})),
        bad
    );
    assert_eq!(read(json!({"kind": "ping", "message": "a\u{0}b"})), bad);
    let note = |length: usize| {
        json!({"kind": "setBranchNote", "repository": 1, "branch": "main",
            "description": text(length)})
    };
    assert_eq!(read(note(limits::NOTE)), ok);
    assert_eq!(read(note(limits::NOTE + 1)), bad);
    let roots = |count: usize| {
        let roots: Vec<Value> = (0..count)
            .map(|n| json!({"source": "claudeCode", "path": format!("/r/{n}")}))
            .collect();
        json!({"kind": "setSessionRoots", "roots": roots})
    };
    assert_eq!(read(roots(limits::ROOTS)), ok);
    assert_eq!(read(roots(limits::ROOTS + 1)), bad);
    assert_eq!(read(json!({"kind": "setSessionRoots", "roots": null})), ok);
    assert_eq!(
        read(json!({"kind": "setSessionRoots", "roots": [{"source": "codex", "path": "rel"}]})),
        bad
    );
    let avatars = |people: usize, commits: usize, email: usize| {
        let person = json!({"email": text(email), "commits": vec!["c"; commits]});
        json!({"kind": "commitAvatars", "repository": 1, "asks": vec![person; people]})
    };
    assert_eq!(read(avatars(limits::ASKS, 1, 3)), ok);
    assert_eq!(read(avatars(limits::ASKS + 1, 1, 3)), bad);
    assert_eq!(read(avatars(1, limits::ASK_COMMITS, 3)), ok);
    assert_eq!(read(avatars(1, limits::ASK_COMMITS + 1, 3)), bad);
    assert_eq!(read(avatars(1, 1, limits::EMAIL)), ok);
    assert_eq!(read(avatars(1, 1, limits::EMAIL + 1)), bad);
    let page = |skip: u32, count: u32| {
        json!({"kind": "commitPage", "repository": 1, "range": {"kind": "all", "branch": "main"},
            "skip": skip, "count": count})
    };
    assert_eq!(read(page(limits::SKIP, limits::COUNT)), ok);
    assert_eq!(read(page(0, limits::COUNT + 1)), bad);
    assert_eq!(read(page(limits::SKIP + 1, 1)), bad);
    for path in ["/etc/passwd", ":(top)x", ""] {
        assert_eq!(
            read(json!({"kind": "stagedLines", "repository": 1, "checkout": "/c", "path": path})),
            bad,
            "{path}"
        );
    }
    assert_eq!(
        read(json!({"kind": "stagedLines", "repository": 1, "checkout": "/c", "path": "a/b.txt"})),
        ok
    );
    assert_eq!(
        read(json!({"kind": "addRepository", "path": "relative"})),
        bad
    );
    assert_eq!(read(json!({"kind": "addRepository", "path": "/abs"})), ok);
    // A look into a folder: an absolute path within the limit, or none (the home folder).
    assert_eq!(read(json!({"kind": "folders", "path": null})), ok);
    assert_eq!(read(json!({"kind": "folders", "path": "/abs"})), ok);
    assert_eq!(read(json!({"kind": "folders", "path": "relative"})), bad);
    assert_eq!(read(json!({"kind": "folders", "path": ""})), bad);
    assert_eq!(
        read(json!({"kind": "folders", "path": format!("/{}", text(limits::TEXT))})),
        bad
    );
    // Where a diff is read: the working tree in a checkout, history in the repository.
    for kind in ["changedFiles", "patch", "patchStream", "diffFingerprint"] {
        let ask = |target: Value, checkout: Option<&str>| {
            json!({"kind": kind, "repository": 1, "checkout": checkout, "target": target,
                "batchBytes": 1, "maxFileBytes": null, "fingerprint": false})
        };
        let commit = json!({"kind": "commit", "id": "abc"});
        let unstaged = json!({"kind": "unstaged"});
        assert_eq!(read(ask(unstaged.clone(), Some("/c"))), ok, "{kind}");
        assert_eq!(read(ask(unstaged, None)), bad, "{kind}");
        assert_eq!(read(ask(commit.clone(), None)), ok, "{kind}");
        assert_eq!(read(ask(commit, Some("/c"))), bad, "{kind}");
    }
    // A stream's batches and files are kept within their limits, not refused.
    let Ok(Ask::PatchStream(stream)) = requests::read(
        json!({"kind": "patchStream", "repository": 1, "target": {"kind": "staged"},
            "checkout": "/c", "batchBytes": 1, "maxFileBytes": null, "fingerprint": true}),
        PROTOCOL,
    ) else {
        panic!("a stream")
    };
    let options = stream.options();
    assert_eq!(options.batch_bytes as u64, limits::BATCH_MIN);
    assert_eq!(options.max_file_bytes, Some(limits::BLOCK));
    assert!(options.fingerprint);
}

#[test]
fn what_is_served_over_the_wire_is_what_the_machine_reads() {
    let setup = setup();
    let (id, app) = registered(&setup);
    write(&app, "a.txt", "one\nchanged\n");
    write(&app, "b.txt", "new\n");
    git(&app, &["add", "b.txt"]);
    write(&app, "c.txt", "untracked\n");
    let (client, server) = connect(&setup);
    let reads = setup.machine.reads();
    let welcome = client.welcome();
    assert!(welcome.offline);
    assert_eq!(welcome.protocol, PROTOCOL);
    assert_eq!(welcome.requests, requests::KINDS);
    assert_eq!(welcome.topics, ["changes", "scanStatus", "records"]);
    assert_eq!(welcome.limits.window, limits::WINDOW_DEFAULT);
    macro_rules! same {
        ($request:expr, $direct:expr) => {
            assert_eq!(
                shape(&client.ask(&$request).unwrap()),
                shape(&$direct),
                "{}",
                stringify!($request)
            )
        };
    }
    use requests as r;
    assert_eq!(
        client
            .ask(&r::Ping {
                message: "hi".into()
            })
            .unwrap(),
        reads.ping("hi")
    );
    same!(r::Repositories {}, reads.repositories().unwrap());
    same!(
        r::ArchivedRepositories {},
        reads.archived_repositories().unwrap()
    );
    same!(
        r::BranchNotes { repository: id },
        reads.branch_notes(id).unwrap()
    );
    let overview = client.ask(&r::Overview { repository: id }).unwrap();
    assert_eq!(shape(&overview), shape(&reads.overview(id).unwrap()));
    same!(
        r::LastFetched { repository: id },
        reads.last_fetched(id).unwrap()
    );
    same!(
        r::PullRequests {
            repository: id,
            reason: RefreshReason::Manual
        },
        reads
            .refresh_pull_requests(id, RefreshReason::Manual)
            .unwrap()
    );
    same!(
        r::CommitAvatars {
            repository: id,
            asks: Vec::new()
        },
        reads.commit_avatars(id, &[]).unwrap()
    );
    eventually("the repository is watched", || {
        client.ask(&r::WatchStatus {}).unwrap().repositories == 1
    });
    same!(r::ToolsReport {}, reads.tools_report());
    client.ask(&r::Focused {}).unwrap();

    // In the main checkout, by its key.
    let key = overview.locations[0].location.path.clone();
    let folder = Path::new(&key);
    same!(
        r::LocationStatus {
            repository: id,
            checkout: key.clone()
        },
        reads.location_status(folder).unwrap()
    );
    same!(
        r::Uncommitted {
            repository: id,
            checkout: key.clone()
        },
        reads.uncommitted(folder).unwrap()
    );
    assert_eq!(
        client
            .ask_bytes(&r::StagedLines {
                repository: id,
                checkout: key.clone(),
                path: "b.txt".into()
            })
            .unwrap(),
        reads.staged_lines(folder, "b.txt").unwrap()
    );
    let head = reads
        .commit_page(
            &app,
            &CommitRange::All {
                branch: "main".into(),
            },
            0,
            1,
        )
        .unwrap()
        .commits[0]
        .id
        .clone();
    let in_checkout = [
        DiffTarget::Unstaged,
        DiffTarget::Staged,
        DiffTarget::Uncommitted,
    ];
    let between = [
        DiffTarget::Commit { id: head.clone() },
        DiffTarget::Branch {
            base: head.clone(),
            branch: "main".into(),
        },
    ];
    for (target, checkout, read_in) in in_checkout
        .iter()
        .map(|target| (target, Some(key.clone()), folder))
        .chain(between.iter().map(|target| (target, None, app.as_path())))
    {
        let target = target.clone();
        same!(
            r::ChangedFiles {
                repository: id,
                checkout: checkout.clone(),
                target: target.clone()
            },
            reads.changed_files(read_in, &target).unwrap()
        );
        assert_eq!(
            client
                .ask_bytes(&r::Patch {
                    repository: id,
                    checkout: checkout.clone(),
                    target: target.clone(),
                    path: None,
                    previous_path: None
                })
                .unwrap(),
            reads.patch(read_in, &target, None, None).unwrap()
        );
        assert_eq!(
            client
                .ask(&r::DiffFingerprint {
                    repository: id,
                    checkout: checkout.clone(),
                    target: target.clone()
                })
                .unwrap(),
            reads.diff_fingerprint(read_in, &target).unwrap()
        );
        let stream = r::PatchStream {
            repository: id,
            checkout,
            target: target.clone(),
            batch_bytes: 1,
            max_file_bytes: None,
            fingerprint: true,
        };
        let (mut blocks, mut block) = (Vec::new(), Vec::new());
        let summary = client
            .stream(&stream, |slice, end| {
                block.extend_from_slice(slice);
                if end {
                    blocks.push(std::mem::take(&mut block));
                }
                true
            })
            .unwrap()
            .unwrap();
        let mut direct = Vec::new();
        let direct_summary = reads
            .stream_patch(read_in, &target, stream.options(), |batch| {
                direct.push(batch.to_vec());
                true
            })
            .unwrap();
        assert_eq!(blocks, direct, "{target:?}");
        assert_eq!(shape(&summary), shape(&direct_summary));
    }

    // In the repository's folder.
    let all = CommitRange::All {
        branch: "main".into(),
    };
    same!(
        r::CommitPage {
            repository: id,
            range: all.clone(),
            skip: 0,
            count: 10
        },
        reads.commit_page(&app, &all, 0, 10).unwrap()
    );
    same!(
        r::CommitDetails {
            repository: id,
            commit: head.clone(),
            branch: Some("main".into())
        },
        reads.commit_details(&app, &head, Some("main")).unwrap()
    );
    assert_eq!(
        client
            .ask(&r::CommitListKey {
                repository: id,
                branch: "main".into(),
                base: None
            })
            .unwrap(),
        reads.commit_list_key(&app, "main", None).unwrap()
    );

    // What is kept, changed through the wire, is what the machine reads.
    let note = client
        .ask(&r::SetBranchNote {
            repository: id,
            branch: "main".into(),
            description: "a note".into(),
        })
        .unwrap();
    assert_eq!(
        shape(&note),
        shape(&reads.branch_notes(id).unwrap().first())
    );
    let roots = client
        .ask(&r::SetSessionRoots {
            roots: Some(Vec::new()),
        })
        .unwrap();
    assert_eq!(shape(&roots), shape(&reads.session_roots().unwrap()));
    same!(r::SessionRoots {}, reads.session_roots().unwrap());
    client.ask(&r::ScanSessions {}).unwrap();
    eventually("the scan", || {
        client.ask(&r::ScanStatus {}).unwrap().completed == 1
    });
    same!(r::ScanStatus {}, reads.scan_status());
    same!(
        r::SessionCounts { repository: id },
        reads.session_counts(id).unwrap()
    );
    same!(
        r::SessionList { repository: id },
        reads.session_list(id).unwrap()
    );
    let refused = |result: Result<(), ClientError>| match result {
        Err(ClientError::Failed(failure)) => {
            assert_eq!(failure.code, codes::CORE);
            failure.message
        }
        other => panic!("{other:?}"),
    };
    let bookkeeping = setup.machine.bookkeeping();
    assert_eq!(
        refused(client.ask(&r::BindSession {
            session: 999,
            repository: id,
            branch: "main".into()
        })),
        bookkeeping.bind_session(999, id, "main").unwrap_err()
    );
    assert_eq!(
        client.ask(&r::UnbindSession { session: 999 }).is_ok(),
        bookkeeping.unbind_session(999).is_ok()
    );

    // Registering, archiving, restoring and deleting another repository.
    let other = setup.scratch.path.join("other");
    std::fs::create_dir_all(&other).unwrap();
    git(&other, &["init", "--quiet"]);

    // Looking into folders: the home folder when none is named, any folder (not only those of
    // registered repositories), and why one cannot be looked at.
    std::fs::create_dir_all(setup.scratch.path.join("home/projects")).unwrap();
    let home = client.ask(&r::Folders { path: None }).unwrap();
    assert_eq!(home, setup.served.folders(None).unwrap());
    assert!(matches!(
        &home,
        crate::folders::FolderLook::Listed { path, folders, .. }
            if *path == path_text(&setup.scratch.path.join("home"))
                && folders.len() == 1 && folders[0].name == "projects"
    ));
    let scratch_path = path_text(&setup.scratch.path);
    let looked = client
        .ask(&r::Folders {
            path: Some(scratch_path.clone()),
        })
        .unwrap();
    assert_eq!(looked, setup.served.folders(Some(&scratch_path)).unwrap());
    let crate::folders::FolderLook::Listed { folders, .. } = &looked else {
        panic!("{looked:?}")
    };
    assert!(
        folders
            .iter()
            .any(|folder| folder.name == "other" && folder.repository)
    );
    let missing = path_text(&setup.scratch.path.join("missing"));
    assert_eq!(
        client
            .ask(&r::Folders {
                path: Some(missing.clone())
            })
            .unwrap(),
        crate::folders::FolderLook::Unreadable {
            path: missing,
            problem: crate::folders::FolderProblem::NotFound
        }
    );
    let added = client
        .ask(&r::AddRepository {
            path: path_text(&other),
        })
        .unwrap();
    let other_id = added.repository.id;
    assert_eq!(
        shape(&client.ask(&r::Repositories {}).unwrap()),
        shape(&reads.repositories().unwrap())
    );
    let archived = client
        .ask(&r::ArchiveRepository {
            repository: other_id,
        })
        .unwrap();
    assert!(archived.archived_at.is_some());
    same!(
        r::ArchivedRepositories {},
        reads.archived_repositories().unwrap()
    );
    client
        .ask(&r::RestoreRepository {
            repository: other_id,
        })
        .unwrap();
    client
        .ask(&r::ArchiveRepository {
            repository: other_id,
        })
        .unwrap();
    client
        .ask(&r::DeleteRepository {
            repository: other_id,
        })
        .unwrap();
    assert!(reads.archived_repositories().unwrap().is_empty());
    assert_eq!(
        refused(
            client
                .ask(&r::AddRepository {
                    path: path_text(&setup.scratch.path.join("missing"))
                })
                .map(|_| ())
        ),
        bookkeeping
            .add_repository(&setup.scratch.path.join("missing"))
            .unwrap_err()
    );

    assert_eq!(client.close(), None);
    assert_eq!(server.join().unwrap(), Ending::Closed);
}

#[test]
fn the_working_tree_is_read_only_by_its_key_and_history_only_by_the_repository() {
    let setup = setup();
    let (id, _app) = registered(&setup);
    let key = main_key(&setup, id);
    let (client, server) = connect(&setup);
    let patch = |checkout: Option<String>, target: DiffTarget| {
        client.ask_bytes(&requests::Patch {
            repository: id,
            checkout,
            target,
            path: None,
            previous_path: None,
        })
    };
    let failed = |result: Result<Vec<u8>, ClientError>| match result {
        Err(ClientError::Failed(failure)) => (failure.code, failure.message),
        other => panic!("{other:?}"),
    };
    assert!(patch(Some(key.clone()), DiffTarget::Unstaged).is_ok());
    let (code, message) = failed(patch(None, DiffTarget::Unstaged));
    assert_eq!(code, codes::BAD_REQUEST);
    assert_eq!(message, "patch: a diff of the working tree needs checkout");
    let (code, _) = failed(patch(
        Some(key.clone()),
        DiffTarget::Commit { id: "HEAD".into() },
    ));
    assert_eq!(code, codes::BAD_REQUEST);
    // A key is only ever what git lists, byte for byte.
    for other in [format!("{key}/"), format!("{key}/."), "app".to_owned()] {
        let (code, message) = failed(patch(Some(other.clone()), DiffTarget::Unstaged));
        assert_eq!(code, codes::CORE, "{other}");
        assert!(
            message.ends_with("is not a checkout of this repository"),
            "{message}"
        );
    }
    let (code, message) = failed(client.ask_bytes(&requests::StagedLines {
        repository: 999,
        checkout: key,
        path: "a".into(),
    }));
    assert_eq!(code, codes::CORE);
    assert_eq!(
        message,
        setup.machine.reads().last_fetched(999).unwrap_err()
    );
    drop(client);
    assert_eq!(server.join().unwrap(), Ending::Closed);
}

/// Many files not yet tracked, so the patch of the working tree is far longer than a window.
pub(super) fn many_files(app: &Path) -> usize {
    for n in 0..48 {
        write(
            app,
            &format!("f{n:02}.txt"),
            format!("{}\n", "x".repeat(16 * 1024)),
        );
    }
    48 * (16 * 1024 + 1)
}

pub(super) fn stream_ask(id: i64, key: &str) -> Value {
    json!({"kind": "patchStream", "repository": id, "checkout": key,
        "target": {"kind": "unstaged"}, "batchBytes": 65536, "maxFileBytes": null,
        "fingerprint": false})
}

#[test]
fn raw_bytes_go_no_further_than_the_credit_and_a_stream_waiting_for_it_can_be_stopped() {
    let setup = setup();
    let (id, app) = registered(&setup);
    let content = many_files(&app);
    let key = main_key(&setup, id);
    let mut raw = by_hand(&setup, limits::WINDOW_MIN);
    raw.request(1, stream_ask(id, &key));
    raw.stalled(&[1]);
    let mut received = limits::WINDOW_MIN as usize;
    raw.send(1, &json!({"t": "credit", "bytes": 1_u64 << 30}));
    let answer = loop {
        let frame = raw.frame();
        if frame.kind == Kind::Bytes {
            received += frame.payload.len();
            continue;
        }
        let whole = raw.assembler.add(frame).unwrap().unwrap();
        break serde_json::from_slice::<Value>(&whole).unwrap();
    };
    assert_eq!(answer["t"], "answer");
    assert_eq!(answer["value"]["complete"], true);
    assert_eq!(answer["value"]["bytes"].as_u64(), Some(received as u64));
    assert!(received > content);

    // Stopped while it waits for credit: git is stopped, and the request says so.
    raw.request(2, stream_ask(id, &key));
    raw.stalled(&[2]);
    raw.send(2, &json!({"t": "cancel"}));
    assert_eq!(raw.message(), (2, json!({"t": "cancelled"})));
    raw.request(3, json!({"kind": "ping", "message": "after"}));
    assert_eq!(raw.message().0, 3);
    assert_eq!(raw.end(), Ending::Closed);
}

#[test]
fn streams_waiting_for_credit_keep_no_one_else_from_an_answer_and_requests_are_counted() {
    let setup = setup();
    let (id, app) = registered(&setup);
    many_files(&app);
    let key = main_key(&setup, id);
    let mut raw = by_hand(&setup, limits::WINDOW_MIN);
    let streams: Vec<u32> = (1..=limits::STREAMS as u32).collect();
    for stream in &streams {
        raw.request(*stream, stream_ask(id, &key));
    }
    raw.stalled(&streams);
    raw.request(10, stream_ask(id, &key));
    assert_eq!(failure_code(&raw.message().1), ("failed", codes::BUSY));
    raw.request(11, json!({"kind": "ping", "message": "x"}));
    assert_eq!(raw.message().0, 11);
    for stream in streams {
        raw.send(stream, &json!({"t": "cancel"}));
        assert_eq!(raw.message(), (stream, json!({"t": "cancelled"})));
    }
    // Their places are free again.
    raw.request(12, stream_ask(id, &key));
    raw.stalled(&[12]);
    raw.send(12, &json!({"t": "cancel"}));
    assert_eq!(raw.message(), (12, json!({"t": "cancelled"})));
    // Requests under way, subscriptions among them, at most IN_FLIGHT.
    let first = 100;
    for n in 0..limits::IN_FLIGHT as u32 {
        raw.request(
            first + n,
            json!({"kind": "subscribe", "topic": "scanStatus"}),
        );
    }
    raw.request(500, json!({"kind": "ping", "message": "x"}));
    let (answered, said) = raw.message();
    assert_eq!(
        (answered, failure_code(&said)),
        (500, ("failed", codes::BUSY))
    );
    raw.send(first, &json!({"t": "cancel"}));
    assert_eq!(raw.message(), (first, json!({"t": "cancelled"})));
    raw.request(501, json!({"kind": "ping", "message": "x"}));
    assert_eq!(raw.message().0, 501);
    assert_eq!(raw.end(), Ending::Closed);
}

/// Bytes of one stream until `window` came, raw bytes only (a message first is a failure).
fn a_window(raw: &mut Raw, id: u32, window: u64) {
    let mut received = 0_u64;
    while received < window {
        let frame = raw.frame();
        assert_eq!(
            (frame.kind, frame.id),
            (Kind::Bytes, id),
            "a message before the window was used"
        );
        received += frame.payload.len() as u64;
    }
    assert_eq!(received, window, "beyond the window");
}

#[test]
fn an_id_is_free_again_as_soon_as_its_last_message_came() {
    let setup = setup();
    let (id, app) = registered(&setup);
    many_files(&app);
    let key = main_key(&setup, id);
    let mut raw = by_hand(&setup, limits::WINDOW_MIN);
    // The same id at once after the last message, every time with a whole window of its own:
    // the old request's credit was closed before that message went.
    for _ in 0..50 {
        raw.request(7, stream_ask(id, &key));
        a_window(&mut raw, 7, limits::WINDOW_MIN);
        raw.send(7, &json!({"t": "cancel"}));
        assert_eq!(raw.message(), (7, json!({"t": "cancelled"})));
    }
    raw.request(8, json!({"kind": "ping", "message": "after"}));
    assert_eq!(raw.message().0, 8);
    assert_eq!(raw.end(), Ending::Closed);
}

#[test]
fn a_request_waits_for_a_permit_and_one_waiting_for_credit_holds_none() {
    let setup = setup();
    let (id, app) = registered(&setup);
    many_files(&app);
    let key = main_key(&setup, id);
    let permits = Permits::new(1);
    let session = Session {
        permits: Arc::clone(&permits),
        ..Session::alone()
    };
    let mut raw = by_hand_with(&setup, limits::WINDOW_MIN, session);
    // Its one permit held elsewhere, a request waits for it.
    let held = permits.take();
    raw.request(1, json!({"kind": "ping", "message": "waits"}));
    assert!(
        raw.within(Duration::from_millis(300)).is_none(),
        "answered without a permit"
    );
    drop(held);
    assert_eq!(
        raw.message(),
        (1, json!({"t": "answer", "value": "pong: waits"}))
    );
    // A patch stream takes none.
    let held = permits.take();
    raw.request(2, stream_ask(id, &key));
    a_window(&mut raw, 2, limits::WINDOW_MIN);
    raw.send(2, &json!({"t": "cancel"}));
    assert_eq!(raw.message(), (2, json!({"t": "cancelled"})));
    drop(held);
    // A patch takes it to make its bytes, and gives it back to wait for credit.
    raw.request(
        3,
        json!({"kind": "patch", "repository": id, "checkout": key,
            "target": {"kind": "unstaged"}, "path": null, "previousPath": null}),
    );
    a_window(&mut raw, 3, limits::WINDOW_MIN);
    raw.request(4, json!({"kind": "ping", "message": "meanwhile"}));
    assert_eq!(
        raw.message(),
        (4, json!({"t": "answer", "value": "pong: meanwhile"}))
    );
    assert_eq!(permits.in_use(), 0);
    raw.send(3, &json!({"t": "cancel"}));
    assert_eq!(raw.message(), (3, json!({"t": "cancelled"})));
    assert_eq!(raw.end(), Ending::Closed);
}

#[test]
fn a_request_waiting_for_a_permit_stops_waiting_when_cancelled_or_its_connection_ends_or_is_ended()
{
    let setup = setup();
    let permits = Permits::new(1);
    let session = Session {
        permits: Arc::clone(&permits),
        ..Session::alone()
    };
    let held = permits.take();
    let mut raw = by_hand_with(&setup, limits::WINDOW_DEFAULT, session);
    raw.request(1, json!({"kind": "ping", "message": "waits"}));
    assert!(raw.within(Duration::from_millis(200)).is_none());
    // Cancelled while it waits: it says so at once, not once a permit comes.
    raw.send(1, &json!({"t": "cancel"}));
    assert_eq!(raw.message(), (1, json!({"t": "cancelled"})));
    // Its connection ending: the worker leaves at once (the end waits for workers, a while).
    raw.request(2, json!({"kind": "ping", "message": "waits too"}));
    assert!(raw.within(Duration::from_millis(200)).is_none());
    let ending = Instant::now();
    assert_eq!(raw.end(), Ending::Closed);
    assert!(
        ending.elapsed() < limits::EXIT_GRACE / 2,
        "the end waited {:?} for a worker waiting for a permit",
        ending.elapsed()
    );
    // Its connection being ended (a goodbye): the goodbye does not wait for the worker either.
    let session = Session {
        permits: Arc::clone(&permits),
        ..Session::alone()
    };
    let farewell = Arc::clone(&session.farewell);
    let mut raw = by_hand_with(&setup, limits::WINDOW_DEFAULT, session);
    raw.request(3, json!({"kind": "ping", "message": "waits as well"}));
    assert!(raw.within(Duration::from_millis(200)).is_none());
    let saying = Instant::now();
    farewell.say(reasons::STOPPING);
    raw.stop_reading();
    let (answered, said) = raw.message();
    assert_eq!(answered, 3);
    assert!(
        matches!(said["t"].as_str(), Some("cancelled" | "failed")),
        "{said}"
    );
    assert_eq!(
        raw.message(),
        (0, json!({"t": "goodbye", "reason": "stopping"}))
    );
    assert!(
        saying.elapsed() < limits::EXIT_GRACE / 2,
        "the goodbye waited {:?} for a worker waiting for a permit",
        saying.elapsed()
    );
    assert_eq!(raw.end(), Ending::Farewell(reasons::STOPPING));
    drop(held);
    assert_eq!(permits.in_use(), 0);
}

/// A client's writing side that fails once told to, as a socket does on Linux once the other
/// side stopped reading.
struct Failing {
    writer: PipeWriter,
    broken: Arc<std::sync::atomic::AtomicBool>,
}

impl Write for Failing {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.broken.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(std::io::ErrorKind::BrokenPipe.into());
        }
        self.writer.write(bytes)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.writer.flush()
    }
}

#[test]
fn a_goodbye_is_kept_when_writing_fails_before_it_is_read() {
    let (client_reads, helper_writes) = pipe().unwrap();
    let (helper_reads, client_writes) = pipe().unwrap();
    let (broke, broken) = mpsc::channel::<()>();
    let helper = std::thread::spawn(move || {
        let (mut reader, mut writer) = (helper_reads, helper_writes);
        server::read_hello(&mut reader).unwrap();
        play_welcome(&mut writer);
        // Writing to it fails first; then it says why and leaves.
        broken.recv().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let goodbye = br#"{"t":"goodbye","reason":"stopping"}"#;
        frame::write_all(&mut writer, &frame::frames(Kind::Json, 0, goodbye)).unwrap();
    });
    let breaking = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer = Failing {
        writer: client_writes,
        broken: Arc::clone(&breaking),
    };
    let client = Client::connect(client_reads, writer, "test", limits::WINDOW_MIN).unwrap();
    breaking.store(true, std::sync::atomic::Ordering::SeqCst);
    broke.send(()).unwrap();
    match client.ask(&requests::Ping {
        message: "x".into(),
    }) {
        Err(ClientError::Gone(gone)) => assert_eq!(gone.goodbye.as_deref(), Some("stopping")),
        other => panic!("{other:?}"),
    }
    helper.join().unwrap();
}

#[test]
fn a_connection_the_helper_ends_answers_stopping_and_says_goodbye_last() {
    let setup = setup();
    // Said before anything is read, as a farewell that comes while a request is on its way.
    let session = Session::alone();
    session.farewell.say(reasons::EVICTED);
    let mut raw = by_hand_with(&setup, limits::WINDOW_DEFAULT, session);
    raw.request(1, json!({"kind": "ping", "message": "late"}));
    let (answered, said) = raw.message();
    assert_eq!(
        (answered, failure_code(&said)),
        (1, ("failed", codes::STOPPING))
    );
    assert_eq!(
        raw.message(),
        (0, json!({"t": "goodbye", "reason": "evicted"}))
    );
    assert!(raw.within(Duration::from_millis(300)).is_none());
    assert_eq!(raw.end(), Ending::Farewell(reasons::EVICTED));

    // Asked to stop, the one connection of a process ends: the answer, then the goodbye.
    let mut raw = by_hand(&setup, limits::WINDOW_DEFAULT);
    raw.request(2, json!({"kind": "subscribe", "topic": "records"}));
    raw.request(3, json!({"kind": "shutdown"}));
    assert_eq!(raw.message(), (3, json!({"t": "answer", "value": null})));
    assert_eq!(
        raw.message(),
        (0, json!({"t": "goodbye", "reason": "stopping"}))
    );
    assert!(raw.within(Duration::from_millis(300)).is_none());
    assert_eq!(raw.end(), Ending::Farewell(reasons::STOPPING));

    // A client sees why: whatever it waits for ends with the reason.
    let (client, server) = connect(&setup);
    let mut subscription = client.subscribe(Topic::Records).unwrap();
    client.ask(&requests::Shutdown {}).unwrap();
    let ended = loop {
        match subscription.next(PATIENCE) {
            Ok(Some(_)) => {}
            Ok(None) => panic!("no end in time"),
            Err(error) => break error,
        }
    };
    let ClientError::Gone(gone) = ended else {
        panic!("{ended:?}");
    };
    assert_eq!(gone.goodbye.as_deref(), Some(reasons::STOPPING));
    drop(subscription);
    assert!(matches!(
        client.ask(&requests::Ping {
            message: "x".into()
        }),
        Err(ClientError::Gone(Gone {
            goodbye: Some(_),
            ..
        }))
    ));
    assert_eq!(server.join().unwrap(), Ending::Farewell(reasons::STOPPING));
}

#[test]
fn a_goodbye_with_a_reason_is_read_by_a_client_that_knew_it_without() {
    // The shape of a client of the step before: a goodbye without fields, never sent then.
    #[derive(serde::Deserialize, Debug, PartialEq)]
    #[serde(tag = "t", rename_all = "camelCase")]
    enum Before {
        Goodbye,
    }
    let sent = serde_json::to_string(&ToClient::Goodbye {
        reason: reasons::FOLDER_GONE.into(),
    })
    .unwrap();
    assert_eq!(sent, r#"{"t":"goodbye","reason":"folderGone"}"#);
    assert_eq!(
        serde_json::from_str::<Before>(&sent).unwrap(),
        Before::Goodbye
    );
    let later = r#"{"t":"goodbye","reason":"somethingNew"}"#;
    assert_eq!(
        serde_json::from_str::<ToClient>(later).unwrap(),
        ToClient::Goodbye {
            reason: "somethingNew".into()
        }
    );
}

#[test]
fn a_subscription_hears_the_watcher_and_the_indexer_until_cancelled() {
    let setup = setup();
    let (id, app) = registered(&setup);
    let (client, server) = connect(&setup);
    client
        .ask(&requests::SetSessionRoots {
            roots: Some(vec![SessionRoot {
                source: SessionSource::ClaudeCode,
                path: path_text(&setup.scratch.path.join("claude")),
            }]),
        })
        .unwrap();
    eventually("the repository is watched", || {
        client.ask(&requests::WatchStatus {}).unwrap().repositories == 1
    });
    let mut changes = client.subscribe(Topic::Changes).unwrap();
    let deadline = Instant::now() + PATIENCE;
    let mut attempt = 0;
    let batch = loop {
        assert!(Instant::now() < deadline, "no change was heard");
        attempt += 1;
        write(&app, "u.txt", format!("changed {attempt}\n"));
        if let Some(Event::Changes(batch)) = changes.next(Duration::from_secs(2)).unwrap() {
            break batch;
        }
    };
    assert_eq!(batch.repositories[0].repository_id, id);
    changes.cancel().unwrap();

    let mut scans = client.subscribe(Topic::ScanStatus).unwrap();
    client.ask(&requests::ScanSessions {}).unwrap();
    let deadline = Instant::now() + PATIENCE;
    loop {
        assert!(Instant::now() < deadline, "no scan was heard");
        if let Some(Event::ScanStatus(status)) = scans.next(Duration::from_secs(2)).unwrap()
            && status.completed >= 1
            && !status.running
        {
            break;
        }
    }
    scans.cancel().unwrap();
    client
        .ask(&requests::Ping {
            message: "x".into(),
        })
        .unwrap();
    drop(client);
    assert_eq!(server.join().unwrap(), Ending::Closed);
}

#[test]
fn a_stream_stopped_by_its_reader_ends_without_a_summary_and_the_connection_goes_on() {
    let setup = setup();
    let (id, app) = registered(&setup);
    many_files(&app);
    let key = main_key(&setup, id);
    let (client, server) = connect(&setup);
    let mut slices = 0;
    let stopped = client
        .stream(
            &requests::PatchStream {
                repository: id,
                checkout: Some(key),
                target: DiffTarget::Unstaged,
                batch_bytes: 65536,
                max_file_bytes: None,
                fingerprint: false,
            },
            |_, _| {
                slices += 1;
                false
            },
        )
        .unwrap();
    assert_eq!((stopped, slices), (None, 1));
    assert_eq!(
        client
            .ask(&requests::Ping {
                message: "on".into()
            })
            .unwrap(),
        "pong: on"
    );
    drop(client);
    assert_eq!(server.join().unwrap(), Ending::Closed);
}

struct Collect(Mutex<EventQueue>);

impl Subscriber for Collect {
    fn offer(&self, event: &str) {
        self.0.lock().unwrap().push(event.to_owned());
    }
}

#[test]
fn the_hub_hands_each_event_to_every_subscriber_and_a_full_queue_says_it_lost_some() {
    let mut queue = EventQueue::new(limits::EVENT_QUEUE);
    for n in 0..300 {
        queue.push(n.to_string());
    }
    assert_eq!(queue.len(), 300 - limits::EVENT_QUEUE + 1);
    assert_eq!(queue.pop(), Some(Queued::Lost));
    assert_eq!(queue.pop(), Some(Queued::Event("256".into())));

    let hub = Hub::detached();
    let (one, two) = (
        Arc::new(Collect(Mutex::new(EventQueue::new(4)))),
        Arc::new(Collect(Mutex::new(EventQueue::new(4)))),
    );
    let first = hub.subscribe(Topic::Changes, one.clone());
    let _second = hub.subscribe(Topic::Changes, two.clone());
    let _elsewhere = hub.subscribe(
        Topic::ScanStatus,
        Arc::new(Collect(Mutex::new(EventQueue::new(4)))),
    );
    hub.publish(Topic::Changes, &json!({"n": 1}));
    drop(first);
    hub.publish(Topic::Changes, &json!({"n": 2}));
    let taken = |collect: &Collect| {
        let mut queue = collect.0.lock().unwrap();
        std::iter::from_fn(|| queue.pop()).collect::<Vec<_>>()
    };
    assert_eq!(taken(&one), [Queued::Event(r#"{"n":1}"#.into())]);
    assert_eq!(
        taken(&two),
        [
            Queued::Event(r#"{"n":1}"#.into()),
            Queued::Event(r#"{"n":2}"#.into())
        ]
    );
}

/// A helper played by hand: `script` gets its ends of the pipes after the client's hello.
fn played(
    script: impl FnOnce(&mut PipeReader, &mut PipeWriter) + Send + 'static,
) -> Result<Client, ClientError> {
    let (client_reads, helper_writes) = pipe().unwrap();
    let (helper_reads, client_writes) = pipe().unwrap();
    std::thread::spawn(move || {
        let (mut reader, mut writer) = (helper_reads, helper_writes);
        server::read_hello(&mut reader).unwrap();
        script(&mut reader, &mut writer);
    });
    Client::connect(client_reads, client_writes, "test", limits::WINDOW_MIN)
}

fn play_welcome(writer: &mut PipeWriter) {
    let welcome = helper::welcome(PROTOCOL, "0".repeat(32), limits::WINDOW_MIN);
    server::welcome(writer, welcome).unwrap();
}

/// The id of the next request the client sends.
fn next_request(reader: &mut PipeReader) -> u32 {
    loop {
        let frame = frame::read_frame(reader).unwrap().unwrap();
        if matches!(
            serde_json::from_slice::<ToHelper>(&frame.payload),
            Ok(ToHelper::Request { .. })
        ) {
            return frame.id;
        }
    }
}

#[test]
fn a_helper_that_breaks_the_protocol_or_goes_away_ends_every_request() {
    // Noise before its first bytes: counted, up to the limit.
    let client = played(|_, writer| {
        writer.write_all(&[b'#'; 1000]).unwrap();
        play_welcome(writer);
        std::thread::sleep(Duration::from_secs(1));
    })
    .unwrap();
    assert_eq!(client.noise(), 1000);
    let too_noisy = played(|_, writer| {
        let _ = writer.write_all(&vec![b'#'; limits::PREAMBLE_NOISE + 64]);
    });
    assert_eq!(
        too_noisy.err(),
        Some(ClientError::Protocol(codes::BAD_PREAMBLE.into()))
    );

    // Gone in the middle of a request.
    let client = played(|reader, writer| {
        play_welcome(writer);
        next_request(reader);
    })
    .unwrap();
    assert!(matches!(
        client.ask(&requests::Repositories {}),
        Err(ClientError::Gone(_))
    ));
    assert!(matches!(
        client.ask(&requests::Repositories {}),
        Err(ClientError::Gone(_))
    ));

    // Raw bytes beyond the credit, or for no request.
    let client = played(|reader, writer| {
        play_welcome(writer);
        let id = next_request(reader);
        let over = vec![0_u8; limits::WINDOW_MIN as usize + 1];
        let _ = frame::write_all(writer, &[frame::encode(Kind::Bytes, true, id, &over)]);
        std::thread::sleep(Duration::from_secs(1));
    })
    .unwrap();
    let staged = requests::StagedLines {
        repository: 1,
        checkout: "/c".into(),
        path: "a".into(),
    };
    assert_eq!(
        client.ask_bytes(&staged).err(),
        Some(ClientError::Protocol("raw bytes beyond the credit".into()))
    );
    let client = played(|reader, writer| {
        play_welcome(writer);
        let id = next_request(reader);
        let _ = frame::write_all(writer, &[frame::encode(Kind::Bytes, true, id + 77, b"x")]);
        std::thread::sleep(Duration::from_secs(1));
    })
    .unwrap();
    assert_eq!(
        client.ask_bytes(&staged).err(),
        Some(ClientError::Protocol("raw bytes for no request".into()))
    );
}

#[test]
fn pictures_from_another_machine_are_checked_again() {
    let picture = |login: &str, url: String| CommitAvatarAnswer {
        email: format!("{login}@example.invalid"),
        avatar: CommitAvatar::Picture {
            login: login.into(),
            url,
        },
    };
    let fine = format!("https://{}/u/1?v=4", avatars::AVATAR_HOST);
    let answers = vec![
        picture("one", fine.clone()),
        picture("two", avatars::synthetic_picture("two")),
        picture("three", avatars::synthetic_picture("someone else")),
        picture("four", "https://example.invalid/a.png".into()),
        picture("five", "javascript:alert(1)".into()),
    ];
    let client = played(move |reader, writer| {
        play_welcome(writer);
        let id = next_request(reader);
        let answer = json!({"t": "answer", "value": answers});
        let _ = frame::write_all(
            writer,
            &frame::frames(Kind::Json, id, answer.to_string().as_bytes()),
        );
        std::thread::sleep(Duration::from_secs(1));
    })
    .unwrap();
    let vetted = client
        .ask(&requests::CommitAvatars {
            repository: 1,
            asks: Vec::new(),
        })
        .unwrap();
    let kept: Vec<bool> = vetted
        .iter()
        .map(|answer| matches!(answer.avatar, CommitAvatar::Picture { .. }))
        .collect();
    assert_eq!(kept, [true, true, false, false, false]);
}

#[test]
fn a_look_into_a_folder_from_another_machine_is_checked_again() {
    let answer_with = |value: Value| {
        played(move |reader, writer| {
            play_welcome(writer);
            let id = next_request(reader);
            let answer = json!({"t": "answer", "value": value});
            let _ = frame::write_all(
                writer,
                &frame::frames(Kind::Json, id, answer.to_string().as_bytes()),
            );
            std::thread::sleep(Duration::from_secs(1));
        })
        .unwrap()
        .ask(&requests::Folders { path: None })
    };
    let listing = |folders: Value| {
        json!({"kind": "listed", "path": "/home/someone", "parent": "/home", "repository": false,
            "folders": folders, "truncated": false})
    };
    let fine = answer_with(listing(json!([{"name": "project", "repository": true}])));
    assert!(fine.is_ok(), "{fine:?}");
    let bad = Err(ClientError::Protocol(codes::BAD_MESSAGE.into()));
    for folders in [
        json!([{"name": ".hidden", "repository": false}]),
        json!([{"name": "a/b", "repository": false}]),
        json!([{"name": "x".repeat(limits::FOLDER_NAME + 1), "repository": false}]),
        json!(vec![
            json!({"name": "a", "repository": false});
            limits::FOLDERS + 1
        ]),
    ] {
        assert_eq!(answer_with(listing(folders)), bad);
    }
    assert_eq!(
        answer_with(json!({"kind": "unreadable", "path": "relative", "problem": "other"})),
        bad
    );
    assert_eq!(
        answer_with(json!({"kind": "unreadable", "path": "/gone", "problem": "somethingNew"})),
        bad
    );
}

/// The shapes another computer reads: every parameter's and answer's TypeScript declaration,
/// with everything they use, and each kind as the list writes it.
fn shapes_text() -> String {
    struct Visit {
        config: ts_rs::Config,
        seen: HashSet<TypeId>,
        declared: BTreeMap<String, String>,
    }
    impl ts_rs::TypeVisitor for Visit {
        fn visit<T: ts_rs::TS + 'static + ?Sized>(&mut self) {
            if !self.seen.insert(TypeId::of::<T>()) {
                return;
            }
            if T::output_path().is_some() {
                let declaration = without_comments(&T::decl(&self.config));
                self.declared.insert(T::ident(&self.config), declaration);
            }
            T::visit_dependencies(self);
            T::visit_generics(self);
        }
    }
    let mut visit = Visit {
        config: ts_rs::Config::new(),
        seen: HashSet::new(),
        declared: BTreeMap::new(),
    };
    requests::visit_shapes(&mut visit);
    requests::visit_event_shapes(&mut visit);
    // `stringify!` spaces tokens as the compiler sees fit: only the tokens count.
    let mut text = requests::SHAPES_TEXT
        .iter()
        .map(|line| line.split_whitespace().collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    for (name, declaration) in &visit.declared {
        text.push_str(&format!("\n{name}: {declaration}"));
    }
    text
}

/// A declaration without its doc comments (`/** … */`) and with its spaces made single: what a
/// type says of itself is not its shape.
fn without_comments(declaration: &str) -> String {
    let mut rest = declaration;
    let mut kept = String::new();
    while let Some(start) = rest.find("/**") {
        kept.push_str(&rest[..start]);
        rest = rest[start..]
            .find("*/")
            .map_or("", |end| &rest[start + end + 2..]);
    }
    kept.push_str(rest);
    kept.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// FNV-1a, 64 bits: the same on every platform and release.
fn fingerprint(text: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// The fingerprint of the shapes each protocol version serves, newest last. When the test below
/// fails, a shape another computer reads changed: if it only added (a request, a field of an
/// answer), add a line with the next version and raise `PROTOCOL`; if it changed or took
/// away something, or added a value to an enum in an answer, raise `MIN_SERVED` too (see
/// `super::PROTOCOL`).
const SHAPES: &[(u32, &str)] = &[(1, "1d67231ef72263ec")];

#[test]
fn the_shapes_another_computer_reads_are_those_of_the_protocol_version() {
    let text = shapes_text();
    assert!(text.contains("RepositoryOverview: "), "{text}");
    assert!(text.contains("CommitAvatarAsk: "), "{text}");
    assert!(text.contains("ChangeBatch: "), "{text}");
    assert!(text.contains("RecordsChanged: "), "{text}");
    assert!(text.contains("Topic: "), "{text}");
    let (version, expected) = SHAPES.last().unwrap();
    assert_eq!(*version, PROTOCOL);
    assert_eq!(
        fingerprint(&text),
        *expected,
        "the shapes changed; see SHAPES. They are now:\n{text}"
    );
}

/// A small, seeded random source (xorshift64), so that a failure can be run again.
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, bound: usize) -> usize {
        (self.next() % bound as u64) as usize
    }
}

fn seeds() -> Vec<Vec<u8>> {
    let messages = [
        json!({"t": "request", "ask": {"kind": "ping", "message": "x"}}),
        json!({"t": "request", "ask": {"kind": "overview", "repository": 1}}),
        json!({"t": "request", "ask": {"kind": "subscribe", "topic": "changes"}}),
        json!({"t": "request", "ask": {"kind": "patch", "repository": 1, "checkout": "/c",
            "target": {"kind": "unstaged"}, "path": "a", "previousPath": null}}),
        json!({"t": "credit", "bytes": 10}),
        json!({"t": "cancel"}),
    ];
    messages
        .iter()
        .enumerate()
        .map(|(id, message)| {
            frame::frames(Kind::Json, id as u32 + 1, message.to_string().as_bytes()).concat()
        })
        .collect()
}

fn mutated(random: &mut Random, seeds: &[Vec<u8>]) -> Vec<u8> {
    let mut bytes = if random.below(4) == 0 {
        (0..random.below(64)).map(|_| random.next() as u8).collect()
    } else {
        let mut joined = Vec::new();
        for _ in 0..=random.below(3) {
            joined.extend_from_slice(&seeds[random.below(seeds.len())]);
        }
        joined
    };
    for _ in 0..random.below(4) {
        if bytes.is_empty() {
            break;
        }
        let at = random.below(bytes.len());
        match random.below(3) {
            0 => bytes[at] = random.next() as u8,
            1 => bytes.truncate(at),
            _ => bytes.insert(at, random.next() as u8),
        }
    }
    bytes
}

#[test]
fn random_and_broken_input_never_panics_and_stays_within_the_limits() {
    let seeds = seeds();
    let mut random = Random(0x9e37_79b9_7f4a_7c15);
    for _ in 0..5_000 {
        let bytes = mutated(&mut random, &seeds);
        let mut reader = Cursor::new(&bytes);
        let mut assembler = Assembler::new(256, 512);
        while let Ok(Some(frame)) = frame::read_frame(&mut reader) {
            let Ok(Some(whole)) = assembler.add(frame) else {
                continue;
            };
            assert!(assembler.held() <= 512);
            if let Ok(ToHelper::Request { ask }) = serde_json::from_slice(&whole) {
                let _ = requests::read(ask, PROTOCOL);
            }
        }
    }
    // And through a server, a connection each.
    let setup = setup();
    for _ in 0..200 {
        let (mut reader, mut writer, server) = serving(&setup);
        let drained = std::thread::spawn(move || {
            let mut sink = Vec::new();
            let _ = reader.read_to_end(&mut sink);
        });
        writer.write_all(&CLIENT_MAGIC).unwrap();
        let hello = json!({"t": "hello", "protocol": {"min": 1, "max": 1}, "app": "x",
            "window": 1});
        frame::write_all(
            &mut writer,
            &frame::frames(Kind::Json, 0, hello.to_string().as_bytes()),
        )
        .unwrap();
        let _ = writer.write_all(&mutated(&mut random, &seeds));
        drop(writer);
        let ending = server.join().unwrap();
        assert!(
            matches!(ending, Ending::Closed | Ending::Fatal(_)),
            "{ending:?}"
        );
        drained.join().unwrap();
    }
}

#[test]
fn the_helper_finds_locks_and_names_its_data_folder() {
    let scratch = scratch();
    let program = scratch.path.join("bin").join("gitool-helper");
    let named = |argument: Option<&str>, environment: Option<&str>| {
        helper::data_dir(
            argument.map(PathBuf::from),
            environment.map(Into::into),
            Some(&program),
        )
        .unwrap()
    };
    assert_eq!(named(Some("/a"), Some("/b")), PathBuf::from("/a"));
    assert_eq!(named(None, Some("/b")), PathBuf::from("/b"));
    assert_eq!(named(None, Some("")), scratch.path.join("bin").join("data"));
    assert_eq!(named(None, None), scratch.path.join("bin").join("data"));
    assert!(helper::data_dir(None, None, None).is_err());

    let data = scratch.path.join("install").join("data");
    helper::prepare_data_dir(&data).unwrap();
    use std::os::unix::fs::PermissionsExt as _;
    let mode = std::fs::metadata(&data).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o700);
    let held = helper::lock(&data).unwrap();
    assert!(held.is_some());
    assert!(
        helper::lock(&data).unwrap().is_none(),
        "one helper at a time"
    );
    drop(held);
    // Another test's child may hold a copy of the descriptor for a moment (between its fork and
    // its exec), and with it the lock.
    eventually("the lock is free again", || {
        helper::lock(&data).unwrap().is_some()
    });
    let id = helper::machine_id(&data).unwrap();
    assert_eq!(id.len(), 32);
    assert!(id.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert_eq!(helper::machine_id(&data).unwrap(), id);

    assert_eq!(helper::shell(None), PathBuf::from("/bin/sh"));
    assert_eq!(
        helper::shell(Some("/no/such/shell".into())),
        PathBuf::from("/bin/sh")
    );
    assert_eq!(helper::shell(Some("sh".into())), PathBuf::from("/bin/sh"));
    assert_eq!(
        helper::shell(Some("/bin/sh".into())),
        PathBuf::from("/bin/sh")
    );
    let offline = helper::machine_config(data.clone(), true);
    assert!(matches!(offline.environment, EnvironmentStart::Inherit));
    assert_eq!(offline.schedule, Schedule::manual());
    let online = helper::machine_config(data, false);
    assert!(matches!(
        online.environment,
        EnvironmentStart::Resolve { remember: true, .. }
    ));
    assert_eq!(online.schedule, Schedule::standard());
}

#[test]
fn the_helper_reads_its_arguments_and_says_its_version() {
    use helper::Command;
    let parse = |words: &[&str]| helper::parse(words.iter().map(Into::into));
    assert_eq!(parse(&["version"]), Ok(Command::Version));
    assert_eq!(parse(&["serve"]), Ok(Command::Serve { data_dir: None }));
    assert_eq!(
        parse(&["serve", "--data-dir", "/d"]),
        Ok(Command::Serve {
            data_dir: Some("/d".into())
        })
    );
    assert_eq!(parse(&["daemon"]), Ok(Command::Daemon { data_dir: None }));
    assert_eq!(
        parse(&["connect", "--data-dir", "/d"]),
        Ok(Command::Connect {
            data_dir: Some("/d".into())
        })
    );
    assert_eq!(parse(&["stop"]), Ok(Command::Stop { data_dir: None }));
    for wrong in [
        &[][..],
        &["serve", "--data-dir"],
        &["serve", "--data-dir", ""],
        &["run"],
        &["run", "--data-dir", "/d"],
        &["serve", "x"],
        &["version", "--data-dir", "/d"],
        &["stop", "now"],
    ] {
        assert_eq!(parse(wrong), Err(helper::USAGE.to_owned()), "{wrong:?}");
    }
    let line: Value = serde_json::from_str(&helper::version_line()).unwrap();
    assert_eq!(line["helper"], super::HELPER_VERSION);
    assert_eq!(
        line["protocol"],
        json!({"min": super::MIN_SERVED, "max": PROTOCOL})
    );
    assert_eq!(line["platform"], super::platform());
}
