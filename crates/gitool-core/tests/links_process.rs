//! The app's links to a machine whose helper is a real process: `connect` starting the resident
//! helper of a test folder, as ssh would on another computer. Every kind the page may ask goes
//! there once; events come back naming the machine; a resident helper killed under the link is
//! reached again.
//!
//! Every helper is started through [`Place::helper`] (offline mode, an emptied environment), and
//! put away however the test ends ([`Resident`]'s drop): `stop` first, then a kill for a process
//! whose arguments name this test's data folder, and only that one.

mod common;

use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{PATIENCE, Place, place_with_data, text, wait_within};
use gitool_core::diff::DiffTarget;
use gitool_core::remote::client::Client;
use gitool_core::remote::limits;
use gitool_core::remote::links::{
    Connector, LinkProblem, LinkState, Links, Timing, Trouble, app_name,
};
use gitool_core::remote::listed::{Listed, MachineEntry};
use gitool_core::remote::page::{
    self, MachineAsk, MachineAt, MachineEvent, MachineFailureCode, MachineHappening,
    MachinePatchAsk, MachinePatchStreamAsk,
};
use rustix::process::{Pid, Signal, kill_process};
use serde_json::{Value, json};

/// Reaches the helper of a test's place as `connect`, as ssh would run it there.
struct ThroughPlace(Arc<Place>);

impl Connector for ThroughPlace {
    fn open(&self, _entry: &MachineEntry) -> Result<Client, Trouble> {
        let client = Client::spawn(
            self.0.helper(&["connect"]),
            &app_name(),
            limits::WINDOW_DEFAULT,
        )
        .map_err(|error| Trouble::of(&error, false))?;
        assert!(
            client.welcome().offline,
            "the helper is not in offline mode"
        );
        Ok(client)
    }
}

/// One test's place, with its resident helper put away however the test ends.
struct Resident {
    place: Arc<Place>,
}

impl Drop for Resident {
    fn drop(&mut self) {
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
    /// A short data folder: the socket's path must fit.
    fn new() -> Self {
        Self {
            place: Arc::new(place_with_data(&["d"])),
        }
    }

    /// This test's resident helpers, by their arguments.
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
}

fn eventually(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + PATIENCE;
    while !done() {
        assert!(Instant::now() < deadline, "{what} did not happen in time");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn timing() -> Timing {
    Timing {
        backoff: vec![Duration::from_millis(200)],
        stable: Duration::from_secs(60),
        heartbeat: Duration::from_secs(1),
        heartbeat_patience: Duration::from_secs(10),
        focus_gap: Duration::from_millis(100),
    }
}

fn alpha() -> MachineEntry {
    MachineEntry {
        id: "m-0123456789ab".into(),
        name: "alpha".into(),
        target: "alpha".into(),
        helper_dir: None,
    }
}

fn state(links: &Links) -> LinkState {
    links.list().machines[0].state.clone()
}

fn connected_at(links: &Links) -> Option<MachineAt> {
    match state(links) {
        LinkState::Connected { helper, .. } => Some(MachineAt {
            machine: alpha().id,
            helper: helper.identity,
        }),
        _ => None,
    }
}

type Events = Arc<Mutex<Vec<MachineEvent>>>;

fn listening(links: &Links) -> Events {
    let events: Events = Arc::default();
    let sink = Arc::clone(&events);
    links.listen(move |event| sink.lock().unwrap().push(event));
    events
}

#[test]
#[allow(clippy::too_many_lines)] // One request of each kind, in order.
fn every_kind_the_page_may_ask_reaches_the_resident_helper_and_events_name_the_machine() {
    let resident = Resident::new();
    let place = Arc::clone(&resident.place);
    let repo = place.repository("work");
    let links = Links::start(
        Listed {
            machines: vec![alpha()],
            skipped: 0,
        },
        Arc::new(ThroughPlace(Arc::clone(&place))),
        timing(),
    );
    let events = listening(&links);
    eventually("connected", || connected_at(&links).is_some());
    let at = connected_at(&links).unwrap();
    assert_eq!(at.helper.len(), 32);
    let client = links.client(&at).unwrap();
    let ask = |ask: MachineAsk| page::answer(&client, ask);
    let mut asked = Vec::new();
    let mut note = |kind: &str| asked.push(kind.to_owned());

    // The records of the machine.
    let added = ask(MachineAsk::AddRepository { path: text(&repo) }).unwrap();
    note("addRepository");
    let id = added["repository"]["id"].as_i64().unwrap();
    let listed = ask(MachineAsk::Repositories).unwrap();
    note("repositories");
    assert_eq!(listed.as_array().unwrap().len(), 1);
    // Its folders: the repository's folder is marked, the home folder is the helper's.
    let beside = ask(MachineAsk::Folders {
        path: Some(text(repo.parent().unwrap())),
    })
    .unwrap();
    note("folders");
    assert_eq!(beside["kind"], "listed");
    assert!(
        beside["folders"]
            .as_array()
            .unwrap()
            .contains(&json!({"name": "work", "repository": true})),
        "{beside}"
    );
    assert_eq!(
        ask(MachineAsk::Folders { path: None }).unwrap()["kind"],
        "listed"
    );
    eventually("the records event", || {
        events.lock().unwrap().iter().any(|event| {
            event.machine == at.machine
                && event.helper.as_deref() == Some(at.helper.as_str())
                && matches!(event.happening, MachineHappening::Records { .. })
        })
    });
    let overview = ask(MachineAsk::Overview { repository: id }).unwrap();
    note("overview");
    let key = overview["locations"][0]["location"]["path"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        ask(MachineAsk::LastFetched { repository: id }).unwrap(),
        Value::Null
    );
    note("lastFetched");
    ask(MachineAsk::PullRequests {
        repository: id,
        reason: gitool_core::github::RefreshReason::Opened,
    })
    .unwrap();
    note("pullRequests");
    assert_eq!(
        ask(MachineAsk::CommitAvatars {
            repository: id,
            asks: Vec::new(),
        })
        .unwrap(),
        json!([])
    );
    note("commitAvatars");
    let note_set = ask(MachineAsk::SetBranchNote {
        repository: id,
        branch: "main".into(),
        description: "remote note".into(),
    })
    .unwrap();
    note("setBranchNote");
    assert_eq!(note_set["description"], "remote note");
    let notes = ask(MachineAsk::BranchNotes { repository: id }).unwrap();
    note("branchNotes");
    assert_eq!(notes[0]["description"], "remote note");

    // History, by the repository.
    let commits = ask(MachineAsk::CommitPage {
        repository: id,
        range: gitool_core::commits::CommitRange::All {
            branch: "main".into(),
        },
        skip: 0,
        count: 10,
    })
    .unwrap();
    note("commitPage");
    let commit = commits["commits"][0]["id"].as_str().unwrap().to_owned();
    assert!(
        ask(MachineAsk::CommitListKey {
            repository: id,
            branch: "main".into(),
            base: None,
        })
        .unwrap()
        .is_string()
    );
    note("commitListKey");
    let details = ask(MachineAsk::CommitDetails {
        repository: id,
        commit: commit.clone(),
        branch: Some("main".into()),
    })
    .unwrap();
    note("commitDetails");
    assert_eq!(details["summary"]["id"], commit.as_str());

    // The working tree, by its key; a change there comes back as an event of the machine.
    std::fs::write(repo.join("a.txt"), "one\ntwo\nthree\n").unwrap();
    eventually("the changes event", || {
        events.lock().unwrap().iter().any(|event| {
            event.machine == at.machine
                && matches!(&event.happening, MachineHappening::Changes { batch } if !batch.repositories.is_empty())
        })
    });
    let status = ask(MachineAsk::LocationStatus {
        repository: id,
        checkout: key.clone(),
    })
    .unwrap();
    note("locationStatus");
    assert!(status.is_object());
    let uncommitted = ask(MachineAsk::Uncommitted {
        repository: id,
        checkout: key.clone(),
    })
    .unwrap();
    note("uncommitted");
    assert!(uncommitted.to_string().contains("a.txt"));
    let files = ask(MachineAsk::ChangedFiles {
        repository: id,
        checkout: Some(key.clone()),
        target: DiffTarget::Uncommitted,
    })
    .unwrap();
    note("changedFiles");
    assert_eq!(files.as_array().unwrap().len(), 1);
    assert!(
        ask(MachineAsk::DiffFingerprint {
            repository: id,
            checkout: Some(key.clone()),
            target: DiffTarget::Uncommitted,
        })
        .unwrap()
        .is_string()
    );
    note("diffFingerprint");
    let patch = page::patch(
        &client,
        MachinePatchAsk {
            repository: id,
            checkout: Some(key.clone()),
            target: DiffTarget::Uncommitted,
            path: Some("a.txt".into()),
            previous_path: None,
        },
    )
    .unwrap();
    note("patch");
    assert!(String::from_utf8_lossy(&patch).contains("+three"));
    let mut batches = Vec::new();
    let summary = page::patch_batches(
        &client,
        MachinePatchStreamAsk {
            repository: id,
            checkout: Some(key.clone()),
            target: DiffTarget::Uncommitted,
            max_file_bytes: None,
            fingerprint: true,
        },
        |batch| {
            batches.push(batch);
            true
        },
    )
    .unwrap();
    note("patchStream");
    assert_eq!((summary.files, batches.len()), (1, 1));
    // How the page knows the stream has all arrived.
    assert_eq!(summary.batches as usize, batches.len());
    assert_eq!(batches[0], patch);
    // A diff between commits has no checkout: asking with one is refused, as the helper says.
    let refused = page::answer(
        &client,
        MachineAsk::ChangedFiles {
            repository: id,
            checkout: Some(key.clone()),
            target: DiffTarget::Commit { id: commit },
        },
    )
    .unwrap_err();
    assert_eq!(refused.code, MachineFailureCode::Failed);
    assert!(refused.message.is_some());

    // Sessions and the machine's own state.
    for (kind, request) in [
        ("sessionRoots", MachineAsk::SessionRoots),
        (
            "setSessionRoots",
            MachineAsk::SetSessionRoots {
                roots: Some(Vec::new()),
            },
        ),
        ("scanSessions", MachineAsk::ScanSessions),
        ("scanStatus", MachineAsk::ScanStatus),
        ("watchStatus", MachineAsk::WatchStatus),
        ("toolsReport", MachineAsk::ToolsReport),
        (
            "sessionCounts",
            MachineAsk::SessionCounts { repository: id },
        ),
        ("sessionList", MachineAsk::SessionList { repository: id }),
        ("unbindSession", MachineAsk::UnbindSession { session: 1 }),
    ] {
        ask(request).unwrap_or_else(|failure| panic!("{kind}: {failure:?}"));
        note(kind);
    }
    // No session to bind on a synthetic machine without any: the core's refusal comes back.
    let bind = ask(MachineAsk::BindSession {
        session: 1,
        repository: id,
        branch: "main".into(),
    });
    note("bindSession");
    if let Err(failure) = bind {
        assert_eq!(failure.code, MachineFailureCode::Failed);
    }

    // Archived, restored, archived and deleted.
    ask(MachineAsk::ArchiveRepository { repository: id }).unwrap();
    note("archiveRepository");
    assert_eq!(
        ask(MachineAsk::ArchivedRepositories)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    note("archivedRepositories");
    ask(MachineAsk::RestoreRepository { repository: id }).unwrap();
    note("restoreRepository");
    ask(MachineAsk::ArchiveRepository { repository: id }).unwrap();
    ask(MachineAsk::DeleteRepository { repository: id }).unwrap();
    note("deleteRepository");
    assert_eq!(ask(MachineAsk::Repositories).unwrap(), json!([]));

    asked.sort();
    asked.dedup();
    let mut expected: Vec<String> = gitool_core::remote::requests::KINDS
        .iter()
        .filter(|kind| !page::NOT_FOR_THE_PAGE.contains(kind))
        .map(|kind| (*kind).to_owned())
        .collect();
    expected.sort();
    assert_eq!(asked, expected);
    assert_eq!(asked.len(), 32);

    links.close_all();
    assert_eq!(
        links.client(&at).err().map(|failure| failure.code),
        Some(MachineFailureCode::Down)
    );
    drop(links);
    drop(resident);
}

#[test]
fn a_resident_helper_killed_under_the_link_is_lost_and_reached_again() {
    let resident = Resident::new();
    let place = Arc::clone(&resident.place);
    let links = Links::start(
        Listed {
            machines: vec![alpha()],
            skipped: 0,
        },
        Arc::new(ThroughPlace(place)),
        timing(),
    );
    let events = listening(&links);
    eventually("connected", || connected_at(&links).is_some());
    let first = connected_at(&links).unwrap();
    let pids = resident.ours();
    assert_eq!(pids.len(), 1, "one resident helper");
    kill_process(Pid::from_raw(pids[0]).unwrap(), Signal::KILL).unwrap();
    eventually("connected again", || {
        resident.ours().first().is_some_and(|pid| *pid != pids[0]) && connected_at(&links).is_some()
    });
    // The same helper (its identity is its data folder's), reached through a new process.
    assert_eq!(connected_at(&links).unwrap(), first);
    let problems: Vec<LinkProblem> = events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|event| match &event.happening {
            MachineHappening::Status { status } => match &status.state {
                LinkState::Down { problem, .. } => Some(*problem),
                _ => None,
            },
            _ => None,
        })
        .collect();
    assert!(
        problems.first().is_some_and(|problem| problem.retries()),
        "{problems:?}"
    );
    let client = links.client(&first).unwrap();
    assert_eq!(
        page::answer(&client, MachineAsk::Repositories).unwrap(),
        json!([])
    );
    drop(client);
    links.close_all();
    drop(links);
    drop(resident);
}
