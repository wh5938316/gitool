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
    Opening, RepositorySessions, ScanLimits, SessionBinding, SessionRoot, SessionSource,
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
    machine.inner.with_store(|_| Ok(())).unwrap();
    assert!(database(&machine).exists());
}

#[test]
fn the_two_settings_of_the_computer_in_front_are_kept_each_by_its_own_method() {
    let scratch = scratch();
    let machine = start(&scratch);
    assert_eq!(machine.terminal().unwrap(), TerminalApp::Terminal);
    machine.set_terminal(TerminalApp::Warp).unwrap();
    assert_eq!(machine.terminal().unwrap(), TerminalApp::Warp);
    let auto_check = || store::setting_in(machine.data_dir(), update::AUTO_CHECK_SETTING);
    assert_eq!(auto_check(), None);
    machine.set_auto_check(false).unwrap();
    assert_eq!(auto_check().as_deref(), Some("off"));
    machine.set_auto_check(true).unwrap();
    assert_eq!(auto_check(), None);
}

#[test]
fn the_list_of_other_machines_is_kept_as_one_setting_read_alike_at_start_and_later() {
    use crate::remote::listed::{self, MachineChangeError, MachineForm};
    let scratch = scratch();
    let machine = start(&scratch);
    assert_eq!(machine.other_machines().unwrap(), listed::Listed::default());
    let form = MachineForm {
        target: "me@alpha".into(),
        name: Some("alpha".into()),
        helper_dir: Some("/data/helper".into()),
    };
    let (added, now) = machine
        .update_other_machines(|list| listed::add(list, &form))
        .unwrap();
    assert_eq!(now.machines, std::slice::from_ref(&added));
    // As the app reads it later, and as the shell reads it at start (a connection of its own).
    assert_eq!(machine.other_machines().unwrap(), now);
    let at_start = || store::setting_in(machine.data_dir(), listed::MACHINES_SETTING);
    assert_eq!(listed::read(at_start().as_deref()), now);
    // A refused change writes nothing.
    let stored = at_start();
    let refused = machine.update_other_machines(|list| listed::add(list, &form));
    assert!(matches!(refused, Err(MachineChangeError::Form { .. })));
    assert_eq!(at_start(), stored);
    // A list a newer app wrote is not written over.
    let newer = r#"{"version":2,"machines":[{"id":"m-0123456789ab","more":true}]}"#;
    machine
        .inner
        .with_store(|store| {
            store
                .set_setting(listed::MACHINES_SETTING, Some(newer))
                .map_err(|error| error.to_string())
        })
        .unwrap();
    let over = machine.update_other_machines(|list| listed::remove(list, &added.id));
    assert!(
        matches!(over, Err(MachineChangeError::Store { .. })),
        "{over:?}"
    );
    assert_eq!(at_start().as_deref(), Some(newer));
    assert_eq!(machine.other_machines().unwrap().machines, []);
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
        .bookkeeping()
        .set_session_roots(Some(Vec::new()))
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

/// The JSON of `value` without what says when it was read or how long that took (`readAt`,
/// `gitMs`, `queryMs`), which differs between two readings of the same thing.
fn shape(value: &impl serde::Serialize) -> serde_json::Value {
    fn untimed(value: &mut serde_json::Value) {
        match value {
            serde_json::Value::Object(map) => {
                map.remove("gitMs");
                map.remove("readAt");
                map.remove("queryMs");
                map.values_mut().for_each(untimed);
            }
            serde_json::Value::Array(items) => items.iter_mut().for_each(untimed),
            _ => {}
        }
    }
    let mut value = serde_json::to_value(value).unwrap();
    untimed(&mut value);
    value
}

#[test]
fn what_a_machine_serves_is_what_it_reads() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    let served = Served::new(machine.clone());
    let reads = machine.reads();
    assert_eq!(served.ping("hi"), reads.ping("hi"));
    assert_eq!(served.data_dir(), machine.data_dir());

    let id = served.add_repository(&repo).unwrap().repository.id;
    write(&repo, "a.txt", "one\nchanged\n");
    write(&repo, "b.txt", "new\n");
    assert_eq!(
        shape(&served.repositories().unwrap()),
        shape(&reads.repositories().unwrap())
    );
    let overview = served.overview(id).unwrap();
    assert_eq!(shape(&overview), shape(&reads.overview(id).unwrap()));
    assert_eq!(
        served.last_fetched(id).unwrap(),
        reads.last_fetched(id).unwrap()
    );
    assert_eq!(
        shape(
            &served
                .refresh_pull_requests(id, RefreshReason::Manual)
                .unwrap()
        ),
        shape(
            &reads
                .refresh_pull_requests(id, RefreshReason::Manual)
                .unwrap()
        )
    );
    let no_asks: [CommitAvatarAsk; 0] = [];
    assert_eq!(
        shape(&served.commit_avatars(id, &no_asks).unwrap()),
        shape(&reads.commit_avatars(id, &no_asks).unwrap())
    );
    // The watcher takes up the list on a thread of its own: once it has, both read the same.
    eventually("the repository is watched", || {
        served.watch_status().repositories == 1
    });
    assert_eq!(reads.watch_status().repositories, 1);
    assert_eq!(shape(&served.tools_report()), shape(&reads.tools_report()));

    // The checkout, by its key; the reads are those of its folder.
    let key = overview.locations[0].location.path.clone();
    let checkout = served.checkout(id, &key).unwrap();
    assert_eq!(checkout.folder(), Path::new(&key));
    let folder = checkout.folder();
    assert_eq!(
        shape(&checkout.location_status().unwrap()),
        shape(&reads.location_status(folder).unwrap())
    );
    assert_eq!(
        shape(&checkout.uncommitted().unwrap()),
        shape(&reads.uncommitted(folder).unwrap())
    );
    git(&repo, &["add", "a.txt"]);
    assert_eq!(
        checkout.staged_lines("a.txt").unwrap(),
        reads.staged_lines(folder, "a.txt").unwrap()
    );
    for target in [
        DiffTarget::Unstaged,
        DiffTarget::Staged,
        DiffTarget::Uncommitted,
    ] {
        assert_eq!(
            shape(&checkout.changed_files(&target).unwrap()),
            shape(&reads.changed_files(folder, &target).unwrap())
        );
        assert_eq!(
            checkout.patch(&target, None, None).unwrap(),
            reads.patch(folder, &target, None, None).unwrap()
        );
        assert_eq!(
            checkout.diff_fingerprint(&target).unwrap(),
            reads.diff_fingerprint(folder, &target).unwrap()
        );
        let options = PatchStreamOptions {
            batch_bytes: 1,
            ..PatchStreamOptions::default()
        };
        let (mut served_batches, mut read_batches) = (Vec::new(), Vec::new());
        let served_summary = checkout
            .stream_patch(&target, options, |batch| {
                served_batches.push(batch.to_vec());
                true
            })
            .unwrap();
        let read_summary = reads
            .stream_patch(folder, &target, options, |batch| {
                read_batches.push(batch.to_vec());
                true
            })
            .unwrap();
        assert_eq!(served_batches, read_batches);
        assert_eq!(shape(&served_summary), shape(&read_summary));
    }

    // The repository's own folder, for its commits and the diffs between them.
    let history = served.repository_folder(id).unwrap();
    let branch = checkout.location_status().unwrap().branch.unwrap();
    let all = CommitRange::All {
        branch: branch.clone(),
    };
    let page = history.commit_page(&all, 0, 10).unwrap();
    assert_eq!(
        shape(&page),
        shape(&reads.commit_page(&repo, &all, 0, 10).unwrap())
    );
    let head = page.commits[0].id.clone();
    assert_eq!(
        shape(&history.commit_details(&head, Some(&branch)).unwrap()),
        shape(&reads.commit_details(&repo, &head, Some(&branch)).unwrap())
    );
    assert_eq!(
        history.commit_list_key(&branch, None).unwrap(),
        reads.commit_list_key(&repo, &branch, None).unwrap()
    );
    let commit = DiffTarget::Commit { id: head };
    assert_eq!(
        history.patch(&commit, None, None).unwrap(),
        reads.patch(&repo, &commit, None, None).unwrap()
    );

    // What it keeps, changed through it, is what the machine reads.
    assert_eq!(
        shape(&served.set_branch_note(id, &branch, "a note").unwrap()),
        shape(&reads.branch_notes(id).unwrap().first())
    );
    assert_eq!(
        shape(&served.branch_notes(id).unwrap()),
        shape(&reads.branch_notes(id).unwrap())
    );
    let roots = served.set_session_roots(Some(Vec::new())).unwrap();
    assert_eq!(shape(&roots), shape(&reads.session_roots().unwrap()));
    assert_eq!(shape(&served.session_roots().unwrap()), shape(&roots));
    let _ = served.scan_sessions();
    eventually("the scan", || served.scan_status().completed == 1);
    assert_eq!(shape(&served.scan_status()), shape(&reads.scan_status()));
    assert_eq!(
        shape(&served.session_counts(id).unwrap()),
        shape(&reads.session_counts(id).unwrap())
    );
    assert_eq!(
        shape(&served.session_list(id).unwrap()),
        shape(&reads.session_list(id).unwrap())
    );
    assert_eq!(
        served.bind_session(999, id, &branch).unwrap_err(),
        machine
            .bookkeeping()
            .bind_session(999, id, &branch)
            .unwrap_err()
    );
    assert_eq!(
        served.unbind_session(999).is_ok(),
        machine.bookkeeping().unbind_session(999).is_ok()
    );
    served.archive_repository(id).unwrap();
    assert!(reads.repositories().unwrap().is_empty());
    assert_eq!(
        shape(&served.archived_repositories().unwrap()),
        shape(&reads.archived_repositories().unwrap())
    );
    served.restore_repository(id).unwrap();
    assert_eq!(reads.repositories().unwrap().len(), 1);
    served.archive_repository(id).unwrap();
    served.delete_repository(id).unwrap();
    assert!(reads.archived_repositories().unwrap().is_empty());
}

#[test]
fn a_served_checkout_is_named_by_its_path_exactly_as_git_lists_it() {
    let scratch = scratch();
    let machine = start(&scratch);
    let served = Served::new(machine.clone());
    let (id, app) = registered_clone(&scratch, &machine);
    let keys = |id: i64| -> Vec<String> {
        served
            .overview(id)
            .unwrap()
            .locations
            .iter()
            .map(|location| location.location.path.clone())
            .collect()
    };
    let main = keys(id)[0].clone();
    assert!(served.checkout(id, &main).is_ok());

    let linked = scratch.path.join("linked");
    git(
        &app,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feat/linked",
            &path_text(&linked),
        ],
    );
    let listed = keys(id);
    assert_eq!(listed.len(), 2, "{listed:?}");
    let linked_key = listed[1].clone();
    let checkout = served.checkout(id, &linked_key).unwrap();
    assert_eq!(
        checkout.location_status().unwrap().branch.as_deref(),
        Some("feat/linked")
    );

    // Never by another name for the same folder, or a folder of another repository.
    let alias = scratch.path.join("alias");
    std::os::unix::fs::symlink(&linked_key, &alias).unwrap();
    let other = scratch.path.join("other");
    std::fs::create_dir_all(&other).unwrap();
    git(&other, &["init", "--quiet"]);
    let other_id = served.add_repository(&other).unwrap().repository.id;
    let other_key = keys(other_id)[0].clone();
    assert!(served.checkout(other_id, &other_key).is_ok());
    for (key, named) in [
        (path_text(&alias), "alias".to_owned()),
        (format!("{linked_key}/"), "linked".to_owned()),
        ("linked".to_owned(), "linked".to_owned()),
        (other_key.clone(), "other".to_owned()),
        (String::new(), String::new()),
        ("/".to_owned(), "/".to_owned()),
    ] {
        assert_eq!(
            served.checkout(id, &key).unwrap_err(),
            format!("{named} is not a checkout of this repository"),
            "{key:?}"
        );
    }

    // A worktree whose folder is gone is listed, but has nothing to read.
    std::fs::remove_dir_all(&linked).unwrap();
    assert_eq!(
        served.checkout(id, &linked_key).unwrap_err(),
        "linked has no working tree"
    );

    // A bare repository: its commits are read in its folder, it has no checkout to read.
    let origin = scratch.path.join("origin.git");
    let bare = served.add_repository(&origin).unwrap().repository.id;
    let bare_key = keys(bare)[0].clone();
    assert_eq!(
        served.checkout(bare, &bare_key).unwrap_err(),
        "origin.git has no working tree"
    );
    let head = git(&origin, &["symbolic-ref", "--short", "HEAD"]);
    let page = served
        .repository_folder(bare)
        .unwrap()
        .commit_page(
            &CommitRange::All {
                branch: head.trim().to_owned(),
            },
            0,
            10,
        )
        .unwrap();
    assert_eq!(page.commits.len(), 1);

    // An archived repository is refused as every read by id refuses it.
    machine.bookkeeping().archive_repository(id).unwrap();
    assert_eq!(served.checkout(id, &main).unwrap_err(), "app is archived");
    assert_eq!(served.repository_folder(id).unwrap_err(), "app is archived");
    assert_eq!(
        served.checkout(id, &main).unwrap_err(),
        reads_refusal(&machine, id)
    );
}

/// How a read by id refuses the repository now.
fn reads_refusal(machine: &Machine, id: i64) -> String {
    machine.reads().last_fetched(id).unwrap_err()
}

/// Writes `value` as JSON text, reads it back as `T` and writes that again: the text must be the
/// same, as another computer reads what a machine serves.
fn reads_back<T: serde::Serialize + serde::de::DeserializeOwned>(value: &T) {
    let written = serde_json::to_string(value).unwrap();
    let read: T =
        serde_json::from_str(&written).unwrap_or_else(|error| panic!("{error}: {written}"));
    assert_eq!(serde_json::to_string(&read).unwrap(), written);
}

#[test]
fn every_answer_a_machine_serves_reads_back_as_it_was_written() {
    use crate::avatars::CommitAvatarAnswer;
    use crate::branch::MergedBy;
    use crate::commits::{CommitDetails, CommitPage, PushTargetKind};
    use crate::diff::{ChangedFile, PatchStreamSummary};
    use crate::github::RepositoryPullRequests;
    use crate::repository::{AddOutcome, Added, Repository, RepositoryOverview};
    use crate::sessions::{OpenWith, ScanStatus, SessionRoots};
    use crate::staging::{Uncommitted, WholeReason};
    use crate::status::LocationStatus;
    use crate::store::BranchNote;
    use crate::tools::{PathSource, ToolsReport};
    use crate::watch::{
        ChangeBatch, IndexOnly, NamedPath, PathKind, RepositoryChange, WatchProblem, WatchStatus,
    };
    use std::os::unix::fs::PermissionsExt as _;

    let scratch = scratch();
    let machine = start(&scratch);
    let served = Served::new(machine.clone());
    let (id, app) = registered_clone(&scratch, &machine);
    // A branch of its own whose commit names a co-author and another trailer, a worktree, and
    // changes of every kind in the main checkout.
    write(&app, "b.txt", "b\n");
    write(&app, "c.txt", "c\n");
    git(&app, &["add", "--all"]);
    git(
        &app,
        &["commit", "--quiet", "--message", "chore: two files"],
    );
    git(&app, &["switch", "--quiet", "--create", "feat/a"]);
    write(&app, "a.txt", "one\ntwo\nthree\n");
    git(
        &app,
        &[
            "commit",
            "--quiet",
            "--all",
            "--message",
            "feat(core)!: a change\n\nThe *body*, with [a link](https://example.com).\n\n\
             Co-authored-by: Ada <ada@example.com>\nSigned-off-by: Bob <bob@example.com>",
        ],
    );
    git(
        &app,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feat/b",
            &path_text(&scratch.path.join("linked")),
        ],
    );
    write(&app, "a.txt", "one\ntwo\nthree\nfour\n");
    git(&app, &["add", "a.txt"]);
    write(&app, "a.txt", "zero\none\ntwo\nthree\nfour\n");
    std::fs::set_permissions(app.join("b.txt"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::remove_file(app.join("c.txt")).unwrap();
    write(&app, "bin.dat", [0_u8, 1, 2, 0, 255]);
    write(&app, "u.txt", "untracked\n");
    git(&app, &["branch", "--quiet", "merged-one", "main"]);

    let config = scratch.path.join("home/.claude");
    claude_session(
        &config,
        "00000000-0000-4000-8000-00000000000b",
        &path_text(&app),
        "feat/a",
    );
    let roots: SessionRoots = served
        .set_session_roots(Some(vec![SessionRoot {
            source: SessionSource::ClaudeCode,
            path: path_text(&config),
        }]))
        .unwrap();
    reads_back(&roots);
    reads_back::<ScanStatus>(&served.scan_sessions());
    eventually("the scan", || served.scan_status().completed == 1);
    reads_back::<ScanStatus>(&served.scan_status());

    // By id.
    reads_back::<Vec<Repository>>(&served.repositories().unwrap());
    let overview: RepositoryOverview = served.overview(id).unwrap();
    assert!(overview.base.is_some() && overview.locations.len() == 2);
    reads_back(&overview);
    reads_back::<Option<BranchNote>>(&served.set_branch_note(id, "feat/a", "a\nnote").unwrap());
    reads_back::<Vec<BranchNote>>(&served.branch_notes(id).unwrap());
    reads_back::<Option<i64>>(&served.last_fetched(id).unwrap());
    reads_back::<RepositoryPullRequests>(
        &served
            .refresh_pull_requests(id, RefreshReason::Manual)
            .unwrap(),
    );
    let head = git(&app, &["rev-parse", "HEAD"]).trim().to_owned();
    reads_back::<Vec<CommitAvatarAnswer>>(
        &served
            .commit_avatars(
                id,
                &[CommitAvatarAsk {
                    email: "ada@example.com".into(),
                    commits: vec![head.clone()],
                }],
            )
            .unwrap(),
    );
    let sessions = served.session_list(id).unwrap();
    assert_eq!(sessions.total, 1, "{sessions:?}");
    reads_back(&sessions);
    reads_back(&served.session_counts(id).unwrap());
    reads_back::<ToolsReport>(&served.tools_report());
    eventually("watching the repository", || {
        served.watch_status().repositories == 1
    });
    reads_back::<WatchStatus>(&served.watch_status());

    // In the checkout, and in the repository's folder.
    let key = overview.locations[0].location.path.clone();
    let checkout = served.checkout(id, &key).unwrap();
    let status: LocationStatus = checkout.location_status().unwrap();
    assert!(
        !status.staged.is_empty() && !status.unstaged.is_empty() && !status.untracked.is_empty()
    );
    reads_back(&status);
    let uncommitted: Uncommitted = checkout.uncommitted().unwrap();
    assert!(uncommitted.files.len() >= 5, "{uncommitted:?}");
    reads_back(&uncommitted);
    for target in [
        DiffTarget::Unstaged,
        DiffTarget::Staged,
        DiffTarget::Uncommitted,
    ] {
        reads_back::<Vec<ChangedFile>>(&checkout.changed_files(&target).unwrap());
        let summary: PatchStreamSummary = checkout
            .stream_patch(
                &target,
                PatchStreamOptions {
                    batch_bytes: 1,
                    max_file_bytes: Some(1),
                    fingerprint: true,
                },
                |_| true,
            )
            .unwrap();
        assert!(!summary.truncated.is_empty(), "{summary:?}");
        reads_back(&summary);
    }
    let history = served.repository_folder(id).unwrap();
    let base = overview.base.as_ref().unwrap().ref_name.clone();
    for range in [
        CommitRange::Own {
            branch: "feat/a".into(),
            base: base.clone(),
        },
        CommitRange::Shared {
            branch: "feat/a".into(),
            base: base.clone(),
        },
        CommitRange::All {
            branch: "feat/a".into(),
        },
    ] {
        reads_back::<CommitPage>(&history.commit_page(&range, 0, 10).unwrap());
    }
    let details: CommitDetails = history.commit_details(&head, Some("feat/a")).unwrap();
    assert!(!details.summary.co_authors.is_empty() && !details.trailers.is_empty());
    reads_back(&details);

    // Registering: each way it can go.
    reads_back::<Added>(&served.add_repository(&app).unwrap());
    let other = scratch.path.join("other");
    std::fs::create_dir_all(&other).unwrap();
    git(&other, &["init", "--quiet"]);
    let added = served.add_repository(&other).unwrap();
    reads_back(&added);
    served.archive_repository(added.repository.id).unwrap();
    reads_back::<Vec<Repository>>(&served.archived_repositories().unwrap());
    let restored = served.add_repository(&other).unwrap();
    assert_eq!(restored.outcome, AddOutcome::Restored);
    reads_back(&restored);

    // What the watcher reports.
    let (sink, heard) = mpsc::channel();
    served.listen_changes(move |batch| {
        let _ = sink.send(batch);
    });
    let deadline = Instant::now() + PATIENCE;
    let mut attempt = 0;
    let batch = loop {
        attempt += 1;
        write(&app, "u.txt", format!("changed {attempt}\n"));
        if let Ok(batch) = heard.recv_timeout(Duration::from_secs(2)) {
            break batch;
        }
        assert!(Instant::now() < deadline, "the change was not reported");
    };
    reads_back::<ChangeBatch>(&batch);
    reads_back(&ChangeBatch {
        repositories: vec![RepositoryChange {
            repository_id: id,
            repository_path: path_text(&app),
            refs: true,
            locations: vec![key.clone()],
            index_only: vec![IndexOnly {
                location: key.clone(),
                stamp: "0123abcd".into(),
            }],
        }],
        list: true,
        environment: true,
    });
    reads_back(&WatchProblem {
        message: "too many folders".into(),
        paths: [
            PathKind::Repository,
            PathKind::Checkout,
            PathKind::Folder,
            PathKind::Program,
        ]
        .into_iter()
        .map(|kind| NamedPath {
            path: key.clone(),
            kind,
        })
        .collect(),
    });

    // Every value of the enums the answers above may not have held.
    for reason in [
        WholeReason::Untracked,
        WholeReason::Added,
        WholeReason::Deleted,
        WholeReason::Binary,
        WholeReason::ModeOnly,
        WholeReason::Symlink,
        WholeReason::Submodule,
        WholeReason::TypeChanged,
        WholeReason::Unreproducible,
        WholeReason::TooComplex,
        WholeReason::Conflicted,
    ] {
        reads_back(&reason);
    }
    for source in [
        PathSource::LoginShell {
            shell: "/bin/sh".into(),
        },
        PathSource::Remembered {
            shell: "/bin/sh".into(),
            reason: Some("slow".into()),
        },
        PathSource::Remembered {
            shell: "/bin/sh".into(),
            reason: None,
        },
        PathSource::Fallback {
            shell: "/bin/sh".into(),
            reason: "no answer".into(),
        },
        PathSource::Inherited,
    ] {
        reads_back(&source);
    }
    for opens in [
        OpenWith::ClaudeDesktop,
        OpenWith::CodexApp,
        OpenWith::Terminal,
    ] {
        reads_back(&opens);
    }
    for kind in [
        PushTargetKind::Upstream,
        PushTargetKind::Remote,
        PushTargetKind::AnyRemote,
    ] {
        reads_back(&kind);
    }
    for outcome in [
        AddOutcome::Added,
        AddOutcome::AlreadyRegistered,
        AddOutcome::Restored,
    ] {
        reads_back(&outcome);
    }
    for merged in [MergedBy::Base, MergedBy::PullRequest] {
        reads_back(&merged);
    }
    for source in [
        SessionSource::ClaudeCode,
        SessionSource::ClaudeDesktop,
        SessionSource::Codex,
    ] {
        reads_back(&source);
    }
}

#[test]
fn a_checkout_reads_only_the_working_tree_and_the_repository_folder_only_history() {
    let scratch = scratch();
    let repo = repo_with_commit(&scratch);
    let machine = start(&scratch);
    let served = Served::new(machine);
    let id = served.add_repository(&repo).unwrap().repository.id;
    let key = served.overview(id).unwrap().locations[0]
        .location
        .path
        .clone();
    let checkout = served.checkout(id, &key).unwrap();
    let history = served.repository_folder(id).unwrap();
    // The same folder here, and still each refuses the other kind of diff.
    assert_eq!(checkout.folder(), history.folder());
    let head = git(&repo, &["rev-parse", "HEAD"]).trim().to_owned();
    let between = [
        DiffTarget::Commit { id: head.clone() },
        DiffTarget::Branch {
            base: head,
            branch: "main".into(),
        },
    ];
    let of_work_tree = [
        DiffTarget::Unstaged,
        DiffTarget::Staged,
        DiffTarget::Uncommitted,
    ];
    let in_checkout = "a diff between commits is read in the repository's folder";
    let in_folder = "a diff of the working tree is read in a checkout";
    for target in &between {
        assert!(history.patch(target, None, None).is_ok());
        assert_eq!(checkout.patch(target, None, None).unwrap_err(), in_checkout);
        assert_eq!(checkout.changed_files(target).unwrap_err(), in_checkout);
        assert_eq!(checkout.diff_fingerprint(target).unwrap_err(), in_checkout);
        let streamed = checkout.stream_patch(target, PatchStreamOptions::default(), |_| true);
        assert_eq!(streamed.unwrap_err(), in_checkout);
    }
    for target in &of_work_tree {
        assert!(checkout.patch(target, None, None).is_ok());
        assert_eq!(history.patch(target, None, None).unwrap_err(), in_folder);
        assert_eq!(history.changed_files(target).unwrap_err(), in_folder);
        assert_eq!(history.diff_fingerprint(target).unwrap_err(), in_folder);
        let streamed = history.stream_patch(target, PatchStreamOptions::default(), |_| true);
        assert_eq!(streamed.unwrap_err(), in_folder);
    }
}
