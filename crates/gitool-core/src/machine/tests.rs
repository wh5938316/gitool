//! A machine started with the process's own environment ([`EnvironmentStart::Inherit`]): the
//! startup that asks the login shell installs a process-wide environment, which no test may do
//! (its order is tested in `environment` with steps that only record).

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use super::*;
use crate::avatars::CommitAvatarAsk;
use crate::commits::CommitRange;
use crate::diff::{DiffTarget, PatchStreamOptions};
use crate::github::RefreshReason;
use crate::operations::{Operation, Outcome, RunEvent};
use crate::sessions::{
    self, Opening, RepositorySessions, ScanLimits, SessionBinding, SessionRoot, SessionSource,
};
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

#[test]
fn every_read_by_id_refuses_an_archived_or_missing_repository_in_the_same_words() {
    let scratch = scratch();
    let machine = start(&scratch);
    let (id, app) = registered_clone(&scratch, &machine);
    // A preview taken while the repository could still be asked about.
    let preview = machine
        .operations()
        .preview(id, &Operation::Fetch, None)
        .unwrap();
    let refusals = |machine: &Machine| {
        let reads = machine.reads();
        let operations = machine.operations();
        let no_asks: [CommitAvatarAsk; 0] = [];
        [
            reads.last_fetched(id).map(|_| ()),
            reads
                .refresh_pull_requests(id, RefreshReason::Manual)
                .map(|_| ()),
            reads.pull_request_url(id, 1).map(|_| ()),
            reads.commit_avatars(id, &no_asks).map(|_| ()),
            operations.previews(id, &[Operation::Fetch]).map(|_| ()),
            operations.preview(id, &Operation::Fetch, None).map(|_| ()),
            operations
                .run(
                    id,
                    1,
                    &preview.operation,
                    &preview.expected,
                    None,
                    &mut |_| {},
                )
                .map(|_| ()),
            operations
                .run_now(id, &app, &Operation::Stage { files: Vec::new() })
                .map(|_| ()),
        ]
        .into_iter()
        .map(|answer| answer.unwrap_err())
        .collect::<Vec<_>>()
    };
    let empty = RepositorySessions::empty(id);

    machine.bookkeeping().archive_repository(id).unwrap();
    assert!(
        refusals(&machine)
            .iter()
            .all(|refusal| refusal == "app is archived"),
        "{:?}",
        refusals(&machine)
    );
    assert_eq!(machine.reads().session_counts(id).unwrap(), empty);
    assert_eq!(machine.reads().session_list(id).unwrap(), empty);

    machine.bookkeeping().restore_repository(id).unwrap();
    std::fs::rename(&app, scratch.path.join("moved")).unwrap();
    assert!(
        refusals(&machine)
            .iter()
            .all(|refusal| refusal == "app is missing"),
        "{:?}",
        refusals(&machine)
    );
    assert_eq!(machine.reads().session_counts(id).unwrap(), empty);
    assert_eq!(machine.reads().session_list(id).unwrap(), empty);

    // Not registered at all: the database says so, sessions included.
    assert!(machine.reads().session_counts(id + 100).is_err());
    assert!(machine.reads().last_fetched(id + 100).is_err());
    // None of it ran anything, nor left the gate entered.
    assert!(machine.hold_operations().is_ok());
    assert!(locked(&machine.inner.runs).is_empty());
}

#[test]
fn the_lists_of_repositories_follow_archiving() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    assert!(machine.reads().repositories().unwrap().is_empty());
    let id = machine
        .bookkeeping()
        .add_repository(&repo)
        .unwrap()
        .repository
        .id;
    let ids = |list: Result<Vec<crate::repository::Repository>, String>| {
        list.unwrap()
            .into_iter()
            .map(|repo| repo.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(machine.reads().repositories()), [id]);
    assert!(ids(machine.reads().archived_repositories()).is_empty());
    machine.bookkeeping().archive_repository(id).unwrap();
    assert!(ids(machine.reads().repositories()).is_empty());
    assert_eq!(ids(machine.reads().archived_repositories()), [id]);
}

#[test]
fn a_note_is_kept_until_it_is_emptied() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    let id = machine
        .bookkeeping()
        .add_repository(&repo)
        .unwrap()
        .repository
        .id;
    let saved = machine
        .bookkeeping()
        .set_branch_note(id, "feat/x", "first line\nsecond")
        .unwrap()
        .expect("a note");
    assert_eq!(saved.description, "first line\nsecond");
    assert_eq!(machine.reads().branch_notes(id).unwrap(), [saved]);
    assert_eq!(
        machine
            .bookkeeping()
            .set_branch_note(id, "feat/x", "")
            .unwrap(),
        None
    );
    assert!(machine.reads().branch_notes(id).unwrap().is_empty());
}

#[test]
fn the_session_roots_chosen_are_kept_and_a_relative_one_is_refused() {
    let scratch = scratch();
    let machine = start(&scratch);
    let claude = scratch.path.join("records");
    std::fs::create_dir_all(&claude).unwrap();
    let chosen = SessionRoot {
        source: SessionSource::ClaudeCode,
        path: path_text(&claude),
    };
    let roots = machine
        .bookkeeping()
        .set_session_roots(Some(vec![chosen.clone()]))
        .unwrap();
    assert!(roots.custom);
    assert_eq!(roots.roots.len(), 1);
    assert_eq!(roots.roots[0].path, chosen.path);
    assert!(roots.roots[0].exists);
    assert_eq!(machine.reads().session_roots().unwrap(), roots);
    // Refused, changing nothing.
    let relative = SessionRoot {
        source: SessionSource::ClaudeCode,
        path: "records".into(),
    };
    assert!(
        machine
            .bookkeeping()
            .set_session_roots(Some(vec![relative]))
            .is_err()
    );
    assert_eq!(machine.reads().session_roots().unwrap(), roots);
    // Going back to the defaults (`None`) is left out: they include what the agents'
    // variables of this process name, which may be a real person's folders.
}

/// A Claude Code session started from a terminal in `cwd`, as Claude Code keeps it under
/// `config` (`projects/<the folder named after cwd>/<id>.jsonl`). Made up, like every record
/// in these tests.
fn claude_session(config: &Path, id: &str, cwd: &str, branch: &str) {
    let folder: String = cwd
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let line = serde_json::json!({
        "parentUuid": null, "isSidechain": false, "userType": "external", "cwd": cwd,
        "sessionId": id, "version": "2.0.0", "gitBranch": branch, "type": "user",
        "message": {"role": "user", "content": "synthetic"}, "uuid": "u",
        "timestamp": "2026-11-20T10:00:00Z", "entrypoint": "cli"
    });
    write(
        &config.join("projects").join(folder),
        &format!("{id}.jsonl"),
        format!("{line}\n"),
    );
}

#[test]
fn a_session_is_found_by_its_key_only_and_can_be_placed_by_hand() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    git(&repo, &["branch", "feat/b"]);
    let machine = start(&scratch);
    let id = machine
        .bookkeeping()
        .add_repository(&repo)
        .unwrap()
        .repository
        .id;
    let branch = machine
        .reads()
        .location_status(&repo)
        .unwrap()
        .branch
        .unwrap();
    // Under the machine's own home, so the default configuration folder: the resume command
    // needs no variable.
    let config = scratch.path.join("home/.claude");
    let uuid = "00000000-0000-4000-8000-00000000000a";
    claude_session(&config, uuid, &path_text(&repo), &branch);
    machine
        .bookkeeping()
        .set_session_roots(Some(vec![SessionRoot {
            source: SessionSource::ClaudeCode,
            path: path_text(&config),
        }]))
        .unwrap();
    let _ = machine.reads().scan_sessions();
    eventually("the scan", || machine.reads().scan_status().completed == 1);

    let list = machine.reads().session_list(id).unwrap();
    assert_eq!(list.total, 1, "{list:?}");
    let session = &list.sessions[0];
    assert_eq!(session.session_id, uuid);
    assert_eq!(machine.reads().session_counts(id).unwrap().total, 1);

    // The folder and where it opens come from the session's row, by its key.
    assert_eq!(
        machine.reads().session_folder(session.key).unwrap(),
        session.directory
    );
    match machine.reads().session_opening(session.key).unwrap() {
        Opening::Terminal { command } => {
            assert_eq!(command, session.resume_command);
            assert!(command.contains(uuid), "{command}");
        }
        Opening::App(link) => panic!("a terminal session opened as {}", link.as_str()),
    }
    let unknown = session.key + 1000;
    let no_such = format!("no indexed session has key {unknown}");
    assert_eq!(
        machine.reads().session_folder(unknown).unwrap_err(),
        no_such
    );
    assert_eq!(
        machine.reads().session_opening(unknown).unwrap_err(),
        no_such
    );

    // Placed by hand on another branch, then let go.
    machine
        .bookkeeping()
        .bind_session(session.key, id, "feat/b")
        .unwrap();
    let bound = machine.reads().session_list(id).unwrap();
    assert_eq!(
        bound.sessions[0].binding,
        Some(SessionBinding {
            repository_id: id,
            branch: "feat/b".into()
        })
    );
    assert!(
        bound
            .branches
            .iter()
            .any(|group| group.key == "feat/b" && group.count == 1),
        "{:?}",
        bound.branches
    );
    machine.bookkeeping().unbind_session(session.key).unwrap();
    assert_eq!(
        machine.reads().session_list(id).unwrap().sessions[0].binding,
        None
    );
    assert!(
        machine
            .bookkeeping()
            .bind_session(unknown, id, "feat/b")
            .is_err()
    );
    assert!(
        machine
            .bookkeeping()
            .bind_session(session.key, id, " ")
            .is_err()
    );
}

#[test]
fn a_checkout_is_read_by_its_folder_and_a_patch_comes_as_bytes() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    let reads = machine.reads();
    write(&repo, "a.txt", "one\nchanged\n");
    let status = reads.location_status(&repo).unwrap();
    assert_eq!(status.unstaged.len(), 1);
    let branch = status.branch.unwrap();
    assert_eq!(reads.uncommitted(&repo).unwrap().files.len(), 1);
    let unstaged = DiffTarget::Unstaged;
    assert_eq!(reads.changed_files(&repo, &unstaged).unwrap().len(), 1);
    let patch = reads.patch(&repo, &unstaged, Some("a.txt"), None).unwrap();
    assert!(String::from_utf8_lossy(&patch).contains("+changed"));
    let mut streamed = Vec::new();
    let summary = reads
        .stream_patch(&repo, &unstaged, PatchStreamOptions::default(), |batch| {
            streamed.extend_from_slice(batch);
            true
        })
        .unwrap();
    assert!(String::from_utf8_lossy(&streamed).contains("+changed"));
    assert_eq!(summary.files, 1);
    assert!(!reads.diff_fingerprint(&repo, &unstaged).unwrap().is_empty());
    let page = reads
        .commit_page(
            &repo,
            &CommitRange::All {
                branch: branch.clone(),
            },
            0,
            10,
        )
        .unwrap();
    assert_eq!(page.commits.len(), 1);
    let head = &page.commits[0].id;
    assert_eq!(
        &reads.commit_details(&repo, head, None).unwrap().summary.id,
        head
    );
    assert!(
        !reads
            .commit_list_key(&repo, &branch, None)
            .unwrap()
            .is_empty()
    );
    // A folder that is no checkout: git's words, as text.
    let elsewhere = scratch.path.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    assert!(!reads.location_status(&elsewhere).unwrap_err().is_empty());
    assert!(reads.staged_lines(&elsewhere, "a.txt").is_err());
    assert_eq!(reads.ping("hi"), "pong: hi");
}
