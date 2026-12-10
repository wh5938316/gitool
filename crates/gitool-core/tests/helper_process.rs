//! The helper program itself, started as a child process, serving one client on its standard
//! streams (`serve`): what only a real process shows (its standard streams, its exit codes, its
//! lock, being killed). How the helper is started, and in what environment: `common`. The
//! resident helper: `daemon_process.rs`.

mod common;

use std::io::{Cursor, Read, Write};
use std::os::unix::process::ExitStatusExt as _;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use common::{PATIENCE, Place, place, text};
use gitool_core::remote::client::{ClientError, Event};
use gitool_core::remote::frame::{self, Kind};
use gitool_core::remote::message::{ToClient, codes};
use gitool_core::remote::requests::{self, Topic};
use gitool_core::remote::{CLIENT_MAGIC, HELPER_MAGIC, PROTOCOL, limits};

/// A helper on raw pipes, killed if a test leaves it running.
struct Raw(Child);

impl Drop for Raw {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Raw {
    fn start(place: &Place) -> Self {
        Self(
            place
                .helper(&["serve"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        )
    }

    /// Writes `bytes`, closes stdin, and waits for the helper to end: how, and all it wrote.
    fn feed(mut self, bytes: &[u8]) -> (ExitStatus, Vec<u8>) {
        let mut input = self.0.stdin.take().unwrap();
        let _ = input.write_all(bytes);
        drop(input);
        let mut output = self.0.stdout.take().unwrap();
        let reading = std::thread::spawn(move || {
            let mut written = Vec::new();
            let _ = output.read_to_end(&mut written);
            written
        });
        let deadline = Instant::now() + PATIENCE;
        let status = loop {
            if let Some(status) = self.0.try_wait().unwrap() {
                break status;
            }
            assert!(Instant::now() < deadline, "the helper did not end");
            std::thread::sleep(Duration::from_millis(20));
        };
        (status, reading.join().unwrap())
    }
}

fn hello() -> Vec<u8> {
    let hello = serde_json::json!({"t": "hello", "protocol": {"min": 1, "max": PROTOCOL},
        "app": "test", "window": limits::WINDOW_DEFAULT});
    let mut bytes = CLIENT_MAGIC.to_vec();
    bytes.extend(frame::frames(Kind::Json, 0, hello.to_string().as_bytes()).concat());
    bytes
}

/// What a helper wrote: its first bytes, then whole messages, nothing else.
fn messages(written: &[u8]) -> Vec<ToClient> {
    assert!(written.starts_with(&HELPER_MAGIC), "{written:?}");
    let mut reader = Cursor::new(&written[HELPER_MAGIC.len()..]);
    let mut messages = Vec::new();
    while let Some(frame) = frame::read_frame(&mut reader).unwrap() {
        assert!(frame.end && frame.kind == Kind::Json);
        messages.push(serde_json::from_slice(&frame.payload).unwrap());
    }
    messages
}

#[test]
fn version_prints_one_line_of_json() {
    let place = place();
    let output = place.helper(&["version"]).output().unwrap();
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    assert_eq!(text.lines().count(), 1);
    let line: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(line["helper"], env!("CARGO_PKG_VERSION"));
    assert_eq!(line["protocol"]["max"], PROTOCOL);
    assert!(!place.data().exists(), "version touches no file");
    let wrong = place.helper(&["serve", "--data-dir"]).output().unwrap();
    assert_eq!(wrong.status.code(), Some(2));
    assert!(wrong.stdout.is_empty());
}

#[test]
fn a_helper_serves_one_client_and_leaves_when_its_input_closes() {
    let place = place();
    let repo = place.repository("work");
    std::fs::write(repo.join("a.txt"), "one\nchanged\n").unwrap();
    std::fs::write(repo.join("b.txt"), "new\n").unwrap();
    let client = place.client(limits::WINDOW_DEFAULT);
    assert_eq!(
        client.noise(),
        0,
        "nothing came before the helper's first bytes"
    );
    let welcome = client.welcome();
    assert_eq!(welcome.protocol, PROTOCOL);
    assert_eq!(welcome.machine.len(), 32);
    use std::os::unix::fs::PermissionsExt as _;
    let mode = std::fs::metadata(place.data())
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o700);

    assert!(client.ask(&requests::Repositories {}).unwrap().is_empty());
    let added = client
        .ask(&requests::AddRepository { path: text(&repo) })
        .unwrap();
    let id = added.repository.id;
    let overview = client.ask(&requests::Overview { repository: id }).unwrap();
    let key = overview.locations[0].location.path.clone();
    let uncommitted = client
        .ask(&requests::Uncommitted {
            repository: id,
            checkout: key.clone(),
        })
        .unwrap();
    assert_eq!(uncommitted.files.len(), 2);
    let mut streamed = Vec::new();
    let summary = client
        .stream(
            &requests::PatchStream {
                repository: id,
                checkout: Some(key),
                target: gitool_core::diff::DiffTarget::Uncommitted,
                batch_bytes: 1,
                max_file_bytes: None,
                fingerprint: false,
            },
            |slice, _| {
                streamed.extend_from_slice(slice);
                true
            },
        )
        .unwrap()
        .unwrap();
    assert!(summary.complete);
    assert_eq!(summary.files, 2);
    assert!(String::from_utf8_lossy(&streamed).contains("+changed"));

    let mut changes = client.subscribe(Topic::Changes).unwrap();
    let deadline = Instant::now() + PATIENCE;
    let mut attempt = 0;
    loop {
        assert!(Instant::now() < deadline, "no change was heard");
        attempt += 1;
        std::fs::write(repo.join("c.txt"), format!("{attempt}\n")).unwrap();
        if let Some(Event::Changes(batch)) = changes.next(Duration::from_secs(2)).unwrap() {
            assert_eq!(batch.repositories[0].repository_id, id);
            break;
        }
    }
    changes.cancel().unwrap();

    let stderr = client.stderr();
    let started = Instant::now();
    let status = client.close().expect("the helper's status");
    assert_eq!(status.code(), Some(0));
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(stderr.contains("gitool-helper: "), "{stderr}");
    assert!(stderr.contains("offline true"), "{stderr}");
}

#[test]
fn a_second_helper_on_the_same_data_is_refused_and_the_first_goes_on() {
    let place = place();
    let first = place.client(limits::WINDOW_DEFAULT);
    let (status, written) = Raw::start(&place).feed(&hello());
    assert_eq!(status.code(), Some(3));
    match messages(&written).as_slice() {
        [ToClient::Refuse(refusal)] => assert_eq!(refusal.code, codes::BUSY_ELSEWHERE),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        first
            .ask(&requests::Ping {
                message: "still".into()
            })
            .unwrap(),
        "pong: still"
    );
    assert_eq!(first.close().and_then(|status| status.code()), Some(0));
}

#[test]
fn bytes_that_are_not_the_protocol_end_a_helper_with_a_protocol_error() {
    let place = place();
    let (status, written) = Raw::start(&place).feed(b"hello there\n");
    assert_eq!(status.code(), Some(4));
    assert!(written.is_empty(), "nothing is answered to a stranger");

    let mut bytes = hello();
    bytes.extend([0xff, 0xff, 0xff, 0xff, 1, 1, 0, 0, 0, 1]);
    let (status, written) = Raw::start(&place).feed(&bytes);
    assert_eq!(status.code(), Some(4));
    match messages(&written).as_slice() {
        [ToClient::Welcome(welcome), ToClient::Fatal(fatal)] => {
            assert!(welcome.offline);
            assert_eq!(fatal.code, codes::BAD_FRAME);
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_helper_killed_in_the_middle_of_a_stream_leaves_its_client_with_why() {
    let place = place();
    let repo = place.repository("work");
    for n in 0..48 {
        std::fs::write(repo.join(format!("f{n:02}.txt")), "x".repeat(16 * 1024)).unwrap();
    }
    let client = place.client(limits::WINDOW_MIN);
    let id = client
        .ask(&requests::AddRepository { path: text(&repo) })
        .unwrap()
        .repository
        .id;
    let key = client
        .ask(&requests::Overview { repository: id })
        .unwrap()
        .locations[0]
        .location
        .path
        .clone();
    let helper = client.helper_id().unwrap();
    let mut killed = false;
    let result = client.stream(
        &requests::PatchStream {
            repository: id,
            checkout: Some(key),
            target: gitool_core::diff::DiffTarget::Unstaged,
            batch_bytes: 65536,
            max_file_bytes: None,
            fingerprint: false,
        },
        |_, _| {
            if !killed {
                killed = true;
                let status = Command::new("kill")
                    .args(["-9", &helper.to_string()])
                    .status()
                    .unwrap();
                assert!(status.success());
            }
            true
        },
    );
    let Err(ClientError::Gone(gone)) = result else {
        panic!("{result:?}");
    };
    assert_eq!(gone.status.and_then(|status| status.signal()), Some(9));
    assert!(gone.stderr.contains("gitool-helper: "), "{}", gone.stderr);
    assert!(matches!(
        client.ask(&requests::Repositories {}),
        Err(ClientError::Gone(_))
    ));
}

/// Linux only, where a process's descriptors can be read in `/proc`: stdin and stdout belong to
/// the protocol, so the helper points its own at `/dev/null` and at its stderr (macOS has no
/// such place to look; the code is the same there).
#[cfg(target_os = "linux")]
#[test]
fn the_helper_keeps_its_own_standard_streams_away_from_the_protocol() {
    let place = place();
    let client = place.client(limits::WINDOW_DEFAULT);
    let helper = client.helper_id().unwrap();
    let target = |fd: u32| std::fs::read_link(format!("/proc/{helper}/fd/{fd}")).unwrap();
    assert_eq!(target(0), std::path::Path::new("/dev/null"));
    assert_eq!(target(1), target(2));
    assert_eq!(client.close().and_then(|status| status.code()), Some(0));
}
