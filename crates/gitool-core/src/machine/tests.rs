//! A machine started with the process's own environment ([`EnvironmentStart::Inherit`]): the
//! startup that asks the login shell installs a process-wide environment, which no test may do
//! (its order is tested in `environment` with steps that only record).

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use super::*;
use crate::operations::{Operation, Outcome, RunEvent};
use crate::sessions::{self, ScanLimits};
use crate::testing::{Scratch, git, path_text, repo_with_commit, scratch, write};
use crate::update::RunningOperation;

/// How long anything the watcher does in the background may take to show.
const PATIENCE: Duration = Duration::from_secs(20);

fn start(scratch: &Scratch) -> Machine {
    Machine::start(MachineConfig {
        data_dir: scratch.path.join("data"),
        home: scratch.path.join("home"),
        schedule: Schedule::manual(),
        scan_limits: ScanLimits::default(),
        environment: EnvironmentStart::Inherit,
    })
    .unwrap()
}

fn database(machine: &Machine) -> PathBuf {
    machine.data_dir().join(store::DATABASE_FILE)
}

/// Waits until `done` holds, at most [`PATIENCE`].
fn eventually(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + PATIENCE;
    while !done() {
        assert!(Instant::now() < deadline, "{what} did not happen in time");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn the_app_schedule_is_the_one_it_always_had() {
    assert_eq!(
        Schedule::standard(),
        Schedule {
            first_after: Some(Duration::from_secs(3)),
            every: Some(Duration::from_secs(600)),
            on_focus: Some(Duration::from_secs(30)),
        }
    );
}

#[test]
fn only_one_machine_of_a_process_resolves_the_environment() {
    let flag = AtomicBool::new(false);
    assert!(claim(&flag));
    assert!(!claim(&flag));
}

#[test]
fn a_machine_that_needs_no_database_leaves_none_behind() {
    let scratch = scratch();
    let machine = start(&scratch);
    // The watcher started and was told the (empty) list without opening the database.
    assert_eq!(machine.reads().watch_status().repositories, 0);
    let _ = machine.reads().scan_status();
    machine.focused();
    assert!(!database(&machine).exists());
    // The first use creates it.
    machine.with_store(|_| Ok(())).unwrap();
    assert!(database(&machine).exists());
}

#[test]
fn the_watcher_follows_the_list_of_repositories() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    let added = machine.bookkeeping().add_repository(&repo).unwrap();
    let id = added.repository.id;
    let watched = |count: u32| machine.reads().watch_status().repositories == count;
    eventually("watching the added repository", || watched(1));
    machine.bookkeeping().archive_repository(id).unwrap();
    eventually("leaving the archived repository", || watched(0));
    machine.bookkeeping().restore_repository(id).unwrap();
    eventually("watching the restored repository", || watched(1));
    machine.bookkeeping().archive_repository(id).unwrap();
    machine.bookkeeping().delete_repository(id).unwrap();
    eventually("leaving the deleted repository", || watched(0));
    assert!(machine.reads().overview(id).is_err());
}

#[test]
fn the_watchers_reports_go_to_the_one_listener_set_last() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    machine.bookkeeping().add_repository(&repo).unwrap();
    eventually("watching the repository", || {
        machine.reads().watch_status().repositories == 1
    });
    let (first, first_heard) = mpsc::channel();
    machine.listen_changes(move |batch| {
        let _ = first.send(batch);
    });
    let (second, second_heard) = mpsc::channel();
    machine.listen_changes(move |batch| {
        let _ = second.send(batch);
    });
    // What came before the second listener was set is the first one's to hear.
    while first_heard.try_recv().is_ok() {}
    // The watcher may count the repository before its folders are registered (inotify does it
    // one directory at a time): a write it missed is written again.
    let deadline = Instant::now() + PATIENCE;
    let mut attempt = 0;
    let batch = loop {
        attempt += 1;
        write(&repo, "a.txt", format!("changed {attempt}\n"));
        if let Ok(batch) = second_heard.recv_timeout(Duration::from_secs(2)) {
            break batch;
        }
        assert!(Instant::now() < deadline, "the change was not reported");
    };
    assert_eq!(batch.repositories.len(), 1);
    assert!(!batch.environment);
    assert!(first_heard.try_recv().is_err());
}

#[test]
fn a_listener_set_after_the_environment_changed_hears_of_it_at_once() {
    let scratch = scratch();
    let machine = start(&scratch);
    let (before, before_heard) = mpsc::channel();
    machine.listen_changes(move |batch| {
        let _ = before.send(batch);
    });
    machine.inner.environment_changed();
    assert!(before_heard.try_recv().unwrap().environment);
    let (after, after_heard) = mpsc::channel();
    machine.listen_changes(move |batch| {
        let _ = after.send(batch);
    });
    assert!(after_heard.try_recv().unwrap().environment);
    machine.inner.environment_changed();
    assert!(after_heard.try_recv().unwrap().environment);
    assert!(before_heard.try_recv().is_err());
}

#[test]
fn the_scan_status_goes_to_the_one_listener_set_last() {
    let scratch = scratch();
    let machine = start(&scratch);
    // Nothing of the default roots (under the scratch home anyway) is read.
    machine
        .with_store(|store| sessions::set_roots(store, Some(Vec::new())).map_err(|e| e.to_string()))
        .unwrap();
    let (first, first_heard) = mpsc::channel();
    machine.listen_scan_status(move |status| {
        let _ = first.send(status.clone());
    });
    let (second, second_heard) = mpsc::channel();
    machine.listen_scan_status(move |status| {
        let _ = second.send(status.clone());
    });
    assert!(machine.reads().scan_sessions().pending);
    eventually("the scan", || machine.reads().scan_status().completed == 1);
    // The indexer's thread may report the scan running before `scan_sessions` reports it
    // pending: the pending one is among what was heard, not necessarily first.
    let heard: Vec<ScanStatus> = second_heard.try_iter().collect();
    assert!(heard.iter().any(|status| status.pending), "{heard:?}");
    assert!(first_heard.try_recv().is_err());
}

/// A repository cloned from a bare one beside it, registered in `machine`.
fn registered_clone(scratch: &Scratch, machine: &Machine) -> (i64, PathBuf) {
    let seed = repo_with_commit(scratch);
    let origin = scratch.path.join("origin.git");
    git(
        &scratch.path,
        &[
            "clone",
            "--quiet",
            "--bare",
            &path_text(&seed),
            &path_text(&origin),
        ],
    );
    let app = scratch.path.join("app");
    git(
        &scratch.path,
        &["clone", "--quiet", &path_text(&origin), &path_text(&app)],
    );
    let id = machine
        .bookkeeping()
        .add_repository(&app)
        .unwrap()
        .repository
        .id;
    (id, app)
}

#[test]
fn a_run_holds_the_gate_and_can_be_stopped_while_it_lasts() {
    let scratch = scratch();
    let machine = start(&scratch);
    let (id, _) = registered_clone(&scratch, &machine);
    let preview = machine
        .operations()
        .preview(id, &Operation::Fetch, None)
        .unwrap();
    assert!(preview.available(), "{:?}", preview.blockers);
    let mut events = 0;
    let mut held_during = Vec::new();
    let mut known_during = false;
    let result = machine
        .operations()
        .run(
            id,
            7,
            &preview.operation,
            &preview.expected,
            None,
            &mut |_: RunEvent| {
                events += 1;
                held_during = machine.hold_operations().err().unwrap_or_default();
                known_during = locked(&machine.inner.runs).contains_key(&7);
            },
        )
        .unwrap();
    assert_eq!(result.outcome, Outcome::Done, "{result:?}");
    assert!(events > 0);
    assert_eq!(held_during, [RunningOperation::Fetch]);
    assert!(known_during);
    // Over: nothing holds the gate, nothing is left to stop.
    assert!(machine.hold_operations().is_ok());
    assert!(locked(&machine.inner.runs).is_empty());
    machine.operations().cancel(7);
}

#[test]
fn nothing_runs_in_a_repository_that_is_archived_missing_or_not_the_folders() {
    let scratch = scratch();
    let machine = start(&scratch);
    let (id, app) = registered_clone(&scratch, &machine);
    // A folder that is no checkout of the repository.
    let elsewhere = scratch.path.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    git(&elsewhere, &["init", "--quiet"]);
    let commit = Operation::Commit {
        message: Some("x".into()),
    };
    let refused = machine
        .operations()
        .preview(id, &commit, Some(&elsewhere))
        .unwrap_err();
    assert!(
        refused.contains("is not a checkout of this repository"),
        "{refused}"
    );
    // Archived, then missing.
    machine.bookkeeping().archive_repository(id).unwrap();
    assert_eq!(
        machine
            .operations()
            .previews(id, &[Operation::Fetch])
            .unwrap_err(),
        "app is archived"
    );
    assert_eq!(
        machine.reads().last_fetched(id).unwrap_err(),
        "app is archived"
    );
    machine.bookkeeping().restore_repository(id).unwrap();
    std::fs::rename(&app, scratch.path.join("moved")).unwrap();
    assert_eq!(
        machine
            .operations()
            .run_now(id, Path::new(&app), &Operation::Stage { files: Vec::new() })
            .unwrap_err(),
        "app is missing"
    );
    assert_eq!(
        machine.reads().pull_request_url(id, 1).unwrap_err(),
        "app is missing"
    );
    // None of the refusals left the gate entered.
    assert!(machine.hold_operations().is_ok());
}

#[test]
fn a_restart_stops_and_starts_watching_only_while_it_holds_the_operations() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    machine.bookkeeping().add_repository(&repo).unwrap();
    eventually("watching the repository", || {
        machine.reads().watch_status().repositories == 1
    });
    let held = machine.hold_operations().unwrap();
    held.stop_watching();
    assert_eq!(machine.reads().watch_status().repositories, 0);
    held.start_watching();
    drop(held);
    eventually("watching again", || {
        machine.reads().watch_status().repositories == 1
    });
}
