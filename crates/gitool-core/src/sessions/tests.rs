//! Scanning and matching against synthetic agent folders and real (throwaway) git
//! repositories. Every record here is made up.

use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::json;

use super::parse::claude_project_folder;
use super::*;
use crate::store::Store;
use crate::testing::{git, path_text, repo_with_commit, scratch};

const NO_HOME: &str = "/nonexistent-home";

fn no_limits() -> ScanLimits {
    ScanLimits {
        duty: 1.0,
        ..ScanLimits::default()
    }
}

fn run(store: &mut Store, roots: &[SessionRoot]) -> ScanSummary {
    let summary = scan(store, roots, &no_limits(), &mut |_| {});
    assert_eq!(summary.error, None);
    summary
}

fn source(summary: &ScanSummary, source: SessionSource) -> &SourceScan {
    summary
        .sources
        .iter()
        .find(|entry| entry.source == source)
        .unwrap()
}

fn message(id: &str, cwd: &str, branch: &str, time: &str) -> String {
    json!({
        "parentUuid": null, "isSidechain": false, "userType": "external", "cwd": cwd,
        "sessionId": id, "version": "2.0.0", "gitBranch": branch, "type": "user",
        "message": {"role": "user", "content": "synthetic"}, "uuid": "u", "timestamp": time,
        "entrypoint": "cli"
    })
    .to_string()
}

/// A Claude Code configuration directory being written to.
struct ClaudeRoot {
    dir: PathBuf,
}

impl ClaudeRoot {
    fn new(dir: PathBuf) -> Self {
        std::fs::create_dir_all(dir.join("projects")).unwrap();
        Self { dir }
    }

    fn root(&self) -> SessionRoot {
        SessionRoot {
            source: SessionSource::ClaudeCode,
            path: path_text(&self.dir),
        }
    }

    fn transcript(&self, folder_cwd: &str, id: &str) -> PathBuf {
        let folder = self
            .dir
            .join("projects")
            .join(claude_project_folder(folder_cwd));
        std::fs::create_dir_all(&folder).unwrap();
        folder.join(format!("{id}.jsonl"))
    }

    /// Appends `lines` (each ended) to the transcript of `id` kept under `folder_cwd`.
    fn append(&self, folder_cwd: &str, id: &str, lines: &[String]) -> u64 {
        let path = self.transcript(folder_cwd, id);
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .unwrap();
        let mut written = 0;
        for line in lines {
            writeln!(file, "{line}").unwrap();
            written += line.len() as u64 + 1;
        }
        written
    }

    /// A session in `cwd` on `branch`, started at `time`.
    fn session(&self, id: &str, cwd: &str, branch: &str, time: &str) {
        self.append(cwd, id, &[message(id, cwd, branch, time)]);
    }
}

fn codex_head(id: &str, cwd: &str, branch: &str, extra: serde_json::Value) -> String {
    let mut payload = json!({
        "id": id, "session_id": id, "timestamp": "2026-11-20T10:00:00.000Z", "cwd": cwd,
        "originator": "codex_cli_rs", "cli_version": "0.1.0", "source": "cli",
        "base_instructions": {"text": "x".repeat(3000)},
        "git": {"commit_hash": "abc", "branch": branch, "repository_url": "https://example.invalid/r"}
    });
    if let (Some(payload), Some(extra)) = (payload.as_object_mut(), extra.as_object()) {
        for (key, value) in extra {
            payload.insert(key.clone(), value.clone());
        }
    }
    json!({"timestamp": "2026-11-20T10:00:00.100Z", "type": "session_meta", "payload": payload})
        .to_string()
}

fn write_rollout(path: &Path, lines: &[String], compressed: bool) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut text = String::new();
    for line in lines {
        text.push_str(line);
        text.push('\n');
    }
    if compressed {
        std::fs::write(path, zstd::encode_all(text.as_bytes(), 3).unwrap()).unwrap();
    } else {
        std::fs::write(path, text).unwrap();
    }
}

fn desktop_record(dir: &Path, uuid: &str, record: &serde_json::Value) -> PathBuf {
    let folder = dir.join("acct").join("org");
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join(format!("local_{uuid}.json"));
    std::fs::write(&path, record.to_string()).unwrap();
    path
}

fn count(store: &Store, sql: &str) -> i64 {
    store
        .connection()
        .query_row(sql, [], |row| row.get(0))
        .unwrap()
}

#[test]
fn a_scan_reads_every_source_and_counts_what_it_cannot_use() {
    let scratch = scratch();
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    let work = "/w/app";
    let written = claude.append(
        work,
        "s-a",
        &[
            json!({"type": "queue-operation", "operation": "enqueue", "sessionId": "s-a", "timestamp": "2026-11-20T09:59:00Z"}).to_string(),
            message("s-a", work, "feat/a", "2026-11-20T10:00:00Z"),
            "{not json".to_owned(),
            json!({"type": "custom-title", "customTitle": " Custom A ", "sessionId": "s-a"}).to_string(),
            json!({"type": "ai-title", "aiTitle": "AI A", "sessionId": "s-a"}).to_string(),
            message("s-a", work, "feat/a", "2026-11-20T10:05:00Z"),
            // Carried over from the session it was resumed from.
            message("s-old", "/w/elsewhere", "old", "2026-01-01T00:00:00Z"),
            json!({"type": "assistant", "isSidechain": true, "cwd": "/w/side", "sessionId": "s-a", "timestamp": "2026-11-20T10:06:00Z"}).to_string(),
        ],
    );
    // A last line still being written.
    let transcript = claude.transcript(work, "s-a");
    let partial = br#"{"type":"user","cwd":"/w/app","sessionId":"s-a","gitBra"#;
    std::fs::OpenOptions::new()
        .append(true)
        .open(&transcript)
        .unwrap()
        .write_all(partial)
        .unwrap();
    // A subagent: one level down, not a session of its own.
    let subagents = transcript.with_extension("").join("subagents");
    std::fs::create_dir_all(&subagents).unwrap();
    std::fs::write(
        subagents.join("agent-1.jsonl"),
        message("sub-1", "/w/sub", "x", "2026-11-20T10:00:00Z") + "\n",
    )
    .unwrap();
    // Empty, and not a session at all.
    std::fs::write(claude.transcript(work, "s-empty"), "").unwrap();
    let junk = "[1,2]\n{\"type\":\"file-history-snapshot\"}\n";
    std::fs::write(claude.transcript(work, "s-junk"), junk).unwrap();

    let desktop = scratch.path.join("desktop");
    desktop_record(
        &desktop,
        "d-1",
        &json!({"sessionId": "local_d-1", "cliSessionId": "s-a", "cwd": work, "title": "Desktop A",
                "createdAt": 1_700_000_000_000_i64, "lastActivityAt": 1_700_000_100_000_i64, "isArchived": false}),
    );
    desktop_record(
        &desktop,
        "d-2",
        &json!({"sessionId": "local_d-2", "cliSessionId": "s-desk-only", "cwd": "/w/app/wt", "branch": "feat/b",
                "title": "Only in Desktop", "createdAt": 1_700_000_000_000_i64, "lastActivityAt": 1_700_000_200_000_i64}),
    );
    desktop_record(
        &desktop,
        "d-3",
        &json!({"sessionId": "local_d-3", "cwd": work}),
    );
    std::fs::write(desktop.join("acct/org/deleted_d-9"), "1700000300000").unwrap();
    std::fs::write(desktop.join("acct/org/local_d-4.tmp"), "{}").unwrap();

    let codex = scratch.path.join("codex");
    let day = codex.join("sessions/2026/11/20");
    write_rollout(
        &day.join("rollout-2026-11-20T10-00-00-t-1.jsonl"),
        &[
            codex_head("t-1", work, "feat/a", json!({})),
            "{\"type\":\"event_msg\"}".into(),
        ],
        false,
    );
    write_rollout(
        &day.join("rollout-2026-11-20T11-00-00-t-2.jsonl.zst"),
        &[codex_head("t-2", "/w/app/wt", "feat/b", json!({}))],
        true,
    );
    write_rollout(
        &day.join("rollout-2026-11-20T12-00-00-t-3.jsonl.zst"),
        &[codex_head(
            "t-3",
            work,
            "feat/a",
            json!({"source": {"subagent": {"name": "x"}}, "parent_thread_id": "t-1", "thread_source": "subagent"}),
        )],
        true,
    );
    write_rollout(
        &codex.join("archived_sessions/rollout-2026-10-01T00-00-00-t-4.jsonl.zst"),
        &[codex_head("t-4", work, "main", json!({}))],
        true,
    );
    write_rollout(
        &day.join("rollout-bad.jsonl"),
        &["{\"type\":\"turn_context\"}".into()],
        false,
    );
    std::fs::write(day.join("rollout-corrupt.jsonl.zst"), b"not zstd at all").unwrap();
    let writing: &[u8] = b"{\"type\":\"session_meta\"";
    std::fs::write(day.join("rollout-writing.jsonl"), writing).unwrap();
    std::fs::write(
        codex.join("session_index.jsonl"),
        format!(
            "{}\n{}\nbroken\n",
            json!({"id": "t-1", "thread_name": "First name", "updated_at": "2026-11-20T10:00:00Z"}),
            json!({"id": "t-1", "thread_name": "Renamed", "updated_at": "2026-11-20T10:30:00Z"})
        ),
    )
    .unwrap();

    let roots = vec![
        claude.root(),
        SessionRoot {
            source: SessionSource::ClaudeDesktop,
            path: path_text(&desktop),
        },
        SessionRoot {
            source: SessionSource::Codex,
            path: path_text(&codex),
        },
        SessionRoot {
            source: SessionSource::Codex,
            path: path_text(&scratch.path.join("no-such-root")),
        },
    ];
    let mut store = Store::open_in_memory().unwrap();
    let summary = run(&mut store, &roots);

    let cc = source(&summary, SessionSource::ClaudeCode);
    assert_eq!(
        cc.files, 3,
        "three transcripts at the first level, the subagent not among them"
    );
    assert_eq!(cc.bytes_read, written + (partial.len() + junk.len()) as u64);
    assert_eq!(cc.skipped.bad_lines, 2, "the broken line and the array");
    assert_eq!(cc.skipped.partial_lines, 1);
    assert_eq!(cc.skipped.foreign_lines, 1);
    assert_eq!(cc.skipped.sidechain_lines, 1);
    assert_eq!(cc.skipped.empty_files, 1);
    assert_eq!(cc.skipped.unrecognized_files, 1);
    let desk = source(&summary, SessionSource::ClaudeDesktop);
    assert_eq!(
        desk.files, 4,
        "three records and a deletion marker; the .tmp is not a record"
    );
    assert_eq!(desk.skipped.records_without_session_id, 1);
    assert_eq!(desk.skipped.unknown_deletions, 1);
    let cx = source(&summary, SessionSource::Codex);
    assert_eq!((cx.roots, cx.roots_missing), (2, 1));
    assert_eq!(cx.files, 8);
    assert_eq!(cx.skipped.child_threads, 1);
    assert_eq!(cx.skipped.unrecognized_files, 1);
    assert_eq!(cx.skipped.unreadable_files, 1);
    assert_eq!(
        cx.skipped.empty_files, 1,
        "the rollout whose first line is not complete"
    );
    assert_eq!(cx.skipped.bad_lines, 1);
    // s-a, s-desk-only, t-1, t-2, t-4 (t-3 is a child thread, counted in neither).
    assert_eq!(summary.sessions_total, 5);
    assert_eq!(summary.sessions_new, 5);

    // Only the head of a compressed rollout was read, not the whole file.
    let place_count = count(&store, "SELECT COUNT(*) FROM session_places");
    assert_eq!(place_count, 7, "s-a, s-a (Desktop), s-desk-only, t-1..t-4");
    let (resume, custom, ai, desktop_title, entry): (String, String, String, String, String) = store
        .connection()
        .query_row(
            "SELECT resume_cwd, custom_title, ai_title, desktop_title, entrypoint FROM sessions WHERE session_id = 's-a'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .unwrap();
    assert_eq!(
        (
            resume.as_str(),
            custom.as_str(),
            ai.as_str(),
            desktop_title.as_str(),
            entry.as_str()
        ),
        (work, "Custom A", "AI A", "Desktop A", "cli")
    );
    let span: (i64, i64) = store
        .connection()
        .query_row(
            "SELECT first_at, last_at FROM session_places WHERE cwd = '/w/app' AND origin = 'record'
             AND session = (SELECT id FROM sessions WHERE session_id = 's-a')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        span,
        (1_795_168_800_000, 1_795_169_100_000),
        "carried-over lines left out"
    );
    let name: String = store
        .connection()
        .query_row(
            "SELECT name FROM codex_thread_names WHERE id = 't-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(name, "Renamed");
    assert_eq!(
        count(
            &store,
            "SELECT archived FROM sessions WHERE session_id = 't-4'"
        ),
        1
    );

    // Nothing changed: nothing is read again, except the rollout whose first line was not
    // complete, which is not recorded until it is.
    let again = run(&mut store, &roots);
    for entry in &again.sources {
        let codex = entry.source == SessionSource::Codex;
        let expected = if codex { writing.len() as u64 } else { 0 };
        assert_eq!(entry.bytes_read, expected, "{:?}", entry.source);
        assert_eq!(entry.files_read, u32::from(codex), "{:?}", entry.source);
    }
    assert_eq!(again.sessions_new, 0);
}

#[test]
fn a_second_scan_reads_only_what_was_added_and_starts_over_on_a_replaced_file() {
    let scratch = scratch();
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    let roots = vec![claude.root()];
    let mut store = Store::open_in_memory().unwrap();
    claude.session("s-1", "/w/r", "main", "2026-11-20T10:00:00Z");
    claude.session("s-2", "/w/r", "main", "2026-11-20T10:00:00Z");
    let path = claude.transcript("/w/r", "s-1");
    let half = br#"{"cwd":"/w/r","sessionId":"s-1","gitBranch":"feat/x","timestamp":"2026-11-20T11:00:00Z""#;
    std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(half)
        .unwrap();
    let first = run(&mut store, &roots);
    assert_eq!(
        source(&first, SessionSource::ClaudeCode)
            .skipped
            .partial_lines,
        1
    );

    // The half line is finished, a branch switch is appended.
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap();
    file.write_all(b"}\n").unwrap();
    let switched = message("s-1", "/w/r", "feat/y", "2026-11-20T12:00:00Z");
    writeln!(file, "{switched}").unwrap();
    drop(file);
    let second = run(&mut store, &roots);
    let stats = source(&second, SessionSource::ClaudeCode);
    assert_eq!(stats.files_read, 1);
    assert_eq!(stats.files_unchanged, 1);
    assert_eq!(
        stats.bytes_read,
        half.len() as u64 + 2 + switched.len() as u64 + 1
    );
    assert_eq!(stats.bytes_verified, 64);
    assert_eq!(stats.skipped.partial_lines, 0);
    let branches: Vec<String> = {
        let mut statement = store
            .connection()
            .prepare("SELECT branch FROM session_places WHERE session = (SELECT id FROM sessions WHERE session_id = 's-1') ORDER BY branch")
            .unwrap();
        statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    assert_eq!(branches, vec!["feat/x", "feat/y", "main"]);

    // Replaced by a file that starts differently: read again from the start.
    std::fs::write(
        &path,
        format!(
            "{}\n{}\n",
            json!({"type": "custom-title", "customTitle": "Rewritten", "sessionId": "s-1"}),
            message("s-1", "/w/r", "main", "2026-11-20T13:00:00Z")
        ),
    )
    .unwrap();
    let size = std::fs::metadata(&path).unwrap().len();
    let third = run(&mut store, &roots);
    assert_eq!(source(&third, SessionSource::ClaudeCode).bytes_read, size);
    // Shrunk: read again from the start too.
    let line = message("s-1", "/w/r", "main", "2026-11-20T14:00:00Z") + "\n";
    std::fs::write(&path, &line).unwrap();
    let fourth = run(&mut store, &roots);
    assert_eq!(
        source(&fourth, SessionSource::ClaudeCode).bytes_read,
        line.len() as u64
    );
    let last: i64 = count(
        &store,
        "SELECT last_active_at FROM sessions WHERE session_id = 's-1'",
    );
    assert_eq!(last, 1_795_183_200_000, "times only widen");
}

#[test]
fn records_that_disappear_keep_their_sessions_and_desktop_deletions_are_recognized() {
    let scratch = scratch();
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    claude.session("s-1", "/w/r", "main", "2026-11-20T10:00:00Z");
    claude.session("s-2", "/w/r", "main", "2026-11-20T10:00:00Z");
    let desktop = scratch.path.join("desktop");
    let record = desktop_record(
        &desktop,
        "d-2",
        &json!({"cliSessionId": "s-2", "cwd": "/w/r", "title": "T", "isArchived": true}),
    );
    let codex = scratch.path.join("codex");
    let plain = codex.join("sessions/2026/11/20/rollout-t-1.jsonl");
    write_rollout(
        &plain,
        &[codex_head("t-1", "/w/r", "main", json!({}))],
        false,
    );
    let roots = vec![
        claude.root(),
        SessionRoot {
            source: SessionSource::ClaudeDesktop,
            path: path_text(&desktop),
        },
        SessionRoot {
            source: SessionSource::Codex,
            path: path_text(&codex),
        },
    ];
    let mut store = Store::open_in_memory().unwrap();
    run(&mut store, &roots);

    std::fs::remove_file(claude.transcript("/w/r", "s-1")).unwrap();
    std::fs::remove_file(&record).unwrap();
    std::fs::write(record.with_file_name("deleted_d-2"), "1700000000000").unwrap();
    // Codex compresses an old rollout: the same thread under another name.
    let text = std::fs::read(&plain).unwrap();
    std::fs::write(
        plain.with_extension("jsonl.zst"),
        zstd::encode_all(text.as_slice(), 3).unwrap(),
    )
    .unwrap();
    std::fs::remove_file(&plain).unwrap();
    let summary = run(&mut store, &roots);
    assert_eq!(source(&summary, SessionSource::ClaudeCode).files_gone, 1);
    assert_eq!(source(&summary, SessionSource::ClaudeDesktop).files_gone, 1);
    assert_eq!(source(&summary, SessionSource::Codex).files_gone, 1);
    assert_eq!(summary.sessions_total, 3, "nothing is forgotten");
    let present = |store: &Store, id: &str| -> i64 {
        count(
            store,
            &format!(
                "SELECT EXISTS (SELECT 1 FROM session_files f JOIN sessions s ON s.id = f.session
                 WHERE s.session_id = '{id}' AND f.missing_since IS NULL)"
            ),
        )
    };
    assert_eq!(present(&store, "s-1"), 0);
    assert_eq!(present(&store, "s-2"), 1, "its transcript is still there");
    assert_eq!(present(&store, "t-1"), 1, "found again compressed");
    assert_eq!(
        count(
            &store,
            "SELECT desktop_deleted_at FROM sessions WHERE session_id = 's-2'"
        ),
        1_700_000_000_000
    );

    // A file that comes back is no longer missing.
    claude.session("s-1", "/w/r", "main", "2026-11-20T10:00:00Z");
    run(&mut store, &roots);
    assert_eq!(present(&store, "s-1"), 1);
}

/// A repository with every kind of location, and a nested one, for matching.
struct Layout {
    main: PathBuf,
    inside: PathBuf,
    outside: PathBuf,
    gone: PathBuf,
    nested: PathBuf,
}

fn layout(scratch: &crate::testing::Scratch) -> Layout {
    let main = repo_with_commit(scratch);
    for branch in ["feat/a", "feat/b", "feat/gone"] {
        git(&main, &["branch", branch]);
    }
    let inside = main.join(".claude/worktrees/wt");
    let outside = scratch.path.join("outside place");
    let gone = main.join(".claude/worktrees/gone");
    for (path, branch) in [
        (&inside, "feat/wt"),
        (&outside, "feat/out"),
        (&gone, "feat/old"),
    ] {
        git(
            &main,
            &["worktree", "add", "--quiet", "-b", branch, &path_text(path)],
        );
    }
    git(&main, &["worktree", "remove", &path_text(&gone)]);
    git(&main, &["branch", "-m", "feat/old", "feat/gone-renamed"]);
    let nested = main.join("vendor/lib");
    std::fs::create_dir_all(&nested).unwrap();
    git(&nested, &["init", "--quiet"]);
    Layout {
        main,
        inside,
        outside,
        gone,
        nested,
    }
}

fn shape_of(store: &Store, repository: i64, path: &Path) -> RepositoryShape {
    let others: Vec<String> = store
        .repositories()
        .unwrap()
        .into_iter()
        .filter(|record| record.id != repository)
        .map(|record| record.path)
        .collect();
    read_shape(repository, path, &others).unwrap()
}

fn titles_in(result: &RepositorySessions, group: &SessionGroup) -> Vec<String> {
    let mut titles: Vec<String> = group
        .entries
        .iter()
        .map(|entry| result.sessions[entry.session as usize].session_id.clone())
        .collect();
    titles.sort();
    titles
}

fn find<'a>(groups: &'a [SessionGroup], key: &str) -> &'a SessionGroup {
    groups
        .iter()
        .find(|group| group.key == key)
        .unwrap_or_else(|| {
            panic!(
                "no group {key} in {:?}",
                groups.iter().map(|g| &g.key).collect::<Vec<_>>()
            )
        })
}

#[test]
fn sessions_land_on_branches_and_locations_by_longest_prefix_and_branch() {
    let scratch = scratch();
    let at = layout(&scratch);
    let main = path_text(&at.main);
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    let t = "2026-11-20T10:00:00Z";
    claude.session("in-main", &main, "feat/a", t);
    claude.session("in-wt", &path_text(&at.inside), "feat/wt", t);
    claude.session("in-wt-detached", &path_text(&at.inside), "HEAD", t);
    claude.session(
        "outside",
        &path_text(&at.outside.join("sub")),
        "feat/out",
        t,
    );
    claude.session("gone-wt", &path_text(&at.gone), "feat/gone", t);
    claude.session("butler", &main, "gitbutler/workspace", t);
    claude.session(
        "butler-wt",
        &path_text(&at.inside),
        "gitbutler/workspace",
        t,
    );
    claude.session("old-branch", &main, "feat/deleted", t);
    claude.session("nested", &path_text(&at.nested), "main", t);
    claude.session("unrelated", "/w/unrelated", "main", t);
    // Recorded through /var instead of /private/var (macOS's temporary folder).
    let alias = main.replacen("/private/var/", "/var/", 1);
    std::fs::create_dir_all(at.main.join("src")).unwrap();
    claude.session("alias", &format!("{alias}/src"), "feat/b", t);
    claude.append(
        &main,
        "two-branches",
        &[
            message("two-branches", &main, "feat/a", "2026-11-20T09:00:00Z"),
            message("two-branches", &main, "feat/b", "2026-11-20T11:00:00Z"),
        ],
    );
    let desktop = scratch.path.join("desktop");
    desktop_record(
        &desktop,
        "d-1",
        &json!({"cliSessionId": "desk-only", "cwd": main, "branch": "feat/a", "title": "From Desktop",
                "createdAt": 1_795_168_800_000_i64, "lastActivityAt": 1_795_168_900_000_i64}),
    );
    // Desktop thinks this one started elsewhere; its transcript says main.
    desktop_record(
        &desktop,
        "d-2",
        &json!({"cliSessionId": "in-main", "cwd": "/w/somewhere-else", "title": "Desktop title"}),
    );
    let codex = scratch.path.join("codex");
    write_rollout(
        &codex.join("sessions/2026/11/20/rollout-c.jsonl.zst"),
        &[codex_head("codex-1", &main, "feat/a", json!({}))],
        true,
    );
    write_rollout(
        &codex.join("sessions/2026/11/20/rollout-child.jsonl.zst"),
        &[codex_head(
            "codex-child",
            &main,
            "feat/a",
            json!({"parent_thread_id": "codex-1"}),
        )],
        true,
    );
    std::fs::write(
        codex.join("session_index.jsonl"),
        json!({"id": "codex-1", "thread_name": "Codex thread"}).to_string() + "\n",
    )
    .unwrap();

    let mut store = Store::open_in_memory().unwrap();
    let repo = crate::repository::add(&mut store, &at.main)
        .unwrap()
        .repository
        .id;
    let nested = crate::repository::add(&mut store, &at.nested)
        .unwrap()
        .repository
        .id;
    run(
        &mut store,
        &[
            claude.root(),
            SessionRoot {
                source: SessionSource::ClaudeDesktop,
                path: path_text(&desktop),
            },
            SessionRoot {
                source: SessionSource::Codex,
                path: path_text(&codex),
            },
        ],
    );
    let shape = shape_of(&store, repo, &at.main);
    let result = for_repository(&store, &shape, Path::new(NO_HOME), true).unwrap();

    let ids = |group: &SessionGroup| titles_in(&result, group);
    assert_eq!(
        ids(find(&result.branches, "feat/a")),
        vec!["codex-1", "desk-only", "in-main", "two-branches"]
    );
    assert_eq!(
        ids(find(&result.branches, "feat/b")),
        vec!["alias", "two-branches"]
    );
    assert_eq!(
        ids(find(&result.branches, "feat/wt")),
        vec!["in-wt", "in-wt-detached"]
    );
    assert_eq!(ids(find(&result.branches, "feat/out")), vec!["outside"]);
    assert_eq!(ids(find(&result.branches, "feat/gone")), vec!["gone-wt"]);
    assert_eq!(
        ids(find(&result.gone_branches, "feat/deleted")),
        vec!["old-branch"]
    );
    assert_eq!(result.gone_branches.len(), 1);
    assert_eq!(ids(&result.without_branch), vec!["butler", "butler-wt"]);
    assert_eq!(
        ids(find(&result.locations, &main)),
        vec![
            "alias",
            "butler",
            "codex-1",
            "desk-only",
            "in-main",
            "old-branch",
            "two-branches"
        ]
    );
    assert_eq!(
        ids(find(&result.locations, &path_text(&at.inside))),
        vec!["butler-wt", "in-wt", "in-wt-detached"]
    );
    assert_eq!(
        ids(find(&result.locations, &path_text(&at.outside))),
        vec!["outside"]
    );
    assert_eq!(
        result.locations.len(),
        3,
        "the removed worktree is no location any more"
    );
    assert_eq!(result.total, 12);
    for absent in ["nested", "unrelated", "codex-child"] {
        assert!(
            result.sessions.iter().all(|s| s.session_id != absent),
            "{absent}"
        );
    }

    // Each group keeps when the session was there.
    let two = find(&result.branches, "feat/b")
        .entries
        .iter()
        .find(|entry| result.sessions[entry.session as usize].session_id == "two-branches")
        .unwrap();
    assert_eq!(
        (two.first_at, two.last_at),
        (Some(1_795_172_400_000), Some(1_795_172_400_000))
    );

    let info = |id: &str| result.sessions.iter().find(|s| s.session_id == id).unwrap();
    assert_eq!(info("in-main").title.as_deref(), Some("Desktop title"));
    assert_eq!(info("in-main").source, SessionSource::ClaudeDesktop);
    assert_eq!(info("desk-only").title.as_deref(), Some("From Desktop"));
    assert_eq!(info("codex-1").title.as_deref(), Some("Codex thread"));
    assert_eq!(info("codex-1").source, SessionSource::Codex);
    assert_eq!(info("butler").source, SessionSource::ClaudeCode);
    assert_eq!(info("butler").title, None);
    let outside = info("outside");
    let outside_dir = path_text(&at.outside.join("sub"));
    assert_eq!(outside.directory, outside_dir);
    assert!(!outside.directory_exists);
    assert_eq!(
        outside.resume_command,
        format!(
            "cd {} && CLAUDE_CONFIG_DIR={} claude --resume outside",
            shell_quote(&outside_dir),
            claude.root().path
        )
    );
    assert!(outside.resume_command.contains("'"), "the space is quoted");
    assert_eq!(
        info("codex-1").resume_command,
        format!(
            "cd {main} && CODEX_HOME={} codex resume codex-1",
            path_text(&codex)
        )
    );

    // Counts only: the same numbers, nothing else.
    let counts = for_repository(&store, &shape, Path::new(NO_HOME), false).unwrap();
    assert!(counts.sessions.is_empty());
    assert_eq!(counts.total, result.total);
    assert_eq!(find(&counts.branches, "feat/a").count, 4);
    assert!(counts.branches.iter().all(|group| group.entries.is_empty()));

    // The nested repository has its own.
    let nested_shape = shape_of(&store, nested, &at.nested);
    let theirs = for_repository(&store, &nested_shape, Path::new(NO_HOME), true).unwrap();
    assert_eq!(theirs.total, 1);
    assert_eq!(theirs.sessions[0].session_id, "nested");
}

#[test]
fn a_binding_made_by_hand_wins_until_undone() {
    let scratch = scratch();
    let at = layout(&scratch);
    let main = path_text(&at.main);
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    claude.session("mine", &main, "feat/a", "2026-11-20T10:00:00Z");
    claude.session("stray", "/w/unrelated", "main", "2026-11-20T10:00:00Z");
    let mut store = Store::open_in_memory().unwrap();
    let repo = crate::repository::add(&mut store, &at.main)
        .unwrap()
        .repository
        .id;
    let nested = crate::repository::add(&mut store, &at.nested)
        .unwrap()
        .repository
        .id;
    run(&mut store, &[claude.root()]);
    let key = |id: &str| {
        count(
            &store,
            &format!("SELECT id FROM sessions WHERE session_id = '{id}'"),
        )
    };
    let (mine, stray) = (key("mine"), key("stray"));
    let shape = shape_of(&store, repo, &at.main);
    let list = |store: &Store| for_repository(store, &shape, Path::new(NO_HOME), true).unwrap();

    bind(&store, stray, repo, "feat/b").unwrap();
    let result = list(&store);
    assert_eq!(
        titles_in(&result, find(&result.branches, "feat/b")),
        vec!["stray"]
    );
    let bound = result
        .sessions
        .iter()
        .find(|s| s.session_id == "stray")
        .unwrap();
    assert_eq!(
        bound.binding,
        Some(SessionBinding {
            repository_id: repo,
            branch: "feat/b".into()
        })
    );
    // Bound to a branch that does not exist: with the gone ones.
    bind(&store, mine, repo, "feat/nowhere").unwrap();
    let result = list(&store);
    assert_eq!(
        titles_in(&result, find(&result.gone_branches, "feat/nowhere")),
        vec!["mine"]
    );
    assert!(result.branches.iter().all(|group| group.key != "feat/a"));
    assert_eq!(
        titles_in(&result, find(&result.locations, &main)),
        vec!["mine"],
        "it still ran here"
    );
    // Bound to another repository: gone from this one.
    bind(&store, mine, nested, "main").unwrap();
    assert!(list(&store).sessions.iter().all(|s| s.session_id != "mine"));
    unbind(&store, mine).unwrap();
    let result = list(&store);
    assert_eq!(
        titles_in(&result, find(&result.branches, "feat/a")),
        vec!["mine"]
    );
    unbind(&store, mine).unwrap();

    assert!(matches!(
        bind(&store, 999_999, repo, "x"),
        Err(BindError::UnknownSession(_))
    ));
    assert!(matches!(
        bind(&store, mine, repo, " "),
        Err(BindError::NoBranch)
    ));
    assert!(bind(&store, mine, 999_999, "x").is_err());
}

#[test]
fn the_folder_to_open_is_the_one_the_list_shows_while_it_is_there() {
    let scratch = scratch();
    let at = layout(&scratch);
    let main = path_text(&at.main);
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    std::fs::create_dir_all(at.main.join("src")).unwrap();
    claude.session(
        "in-src",
        &format!("{main}/src"),
        "feat/a",
        "2026-11-20T10:00:00Z",
    );
    claude.session(
        "gone-wt",
        &path_text(&at.gone),
        "feat/gone",
        "2026-11-20T10:00:00Z",
    );
    let desktop = scratch.path.join("desktop");
    desktop_record(
        &desktop,
        "d-1",
        &json!({"cliSessionId": "desk-only", "cwd": path_text(&at.inside), "title": "Desktop"}),
    );
    let mut store = Store::open_in_memory().unwrap();
    let repo = crate::repository::add(&mut store, &at.main)
        .unwrap()
        .repository
        .id;
    run(
        &mut store,
        &[
            claude.root(),
            SessionRoot {
                source: SessionSource::ClaudeDesktop,
                path: path_text(&desktop),
            },
        ],
    );
    let shape = shape_of(&store, repo, &at.main);
    let result = for_repository(&store, &shape, Path::new(NO_HOME), true).unwrap();
    let info = |id: &str| result.sessions.iter().find(|s| s.session_id == id).unwrap();

    for id in ["in-src", "desk-only"] {
        assert_eq!(
            session_folder(&store, info(id).key).unwrap(),
            info(id).directory,
            "{id}"
        );
    }
    let gone = info("gone-wt");
    assert!(!gone.directory_exists);
    assert!(matches!(
        session_folder(&store, gone.key),
        Err(FolderError::Gone(dir)) if dir == gone.directory
    ));
    assert!(matches!(
        session_folder(&store, 999_999),
        Err(FolderError::UnknownSession(999_999))
    ));
    // A folder taken away after the list was read is refused when it is asked for.
    std::fs::remove_dir(at.main.join("src")).unwrap();
    assert!(matches!(
        session_folder(&store, info("in-src").key),
        Err(FolderError::Gone(_))
    ));
}

#[test]
fn the_resume_directory_is_where_claude_code_keeps_the_transcript() {
    let scratch = scratch();
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    // Started in /w/a, moved to /w/b: the transcript was moved to /w/b's folder.
    claude.append(
        "/w/b",
        "moved",
        &[
            message("moved", "/w/a", "main", "2026-11-20T10:00:00Z"),
            json!({"type": "relocated", "relocatedCwd": "/w/b", "sessionId": "moved"}).to_string(),
            message("moved", "/w/c", "main", "2026-11-20T10:01:00Z"),
        ],
    );
    // A folder name nobody can reproduce (Claude Code shortens long ones): the first one.
    claude.append(
        "/w/zzz",
        "odd",
        &[message("odd", "/w/d", "main", "2026-11-20T10:00:00Z")],
    );
    let mut store = Store::open_in_memory().unwrap();
    run(&mut store, &[claude.root()]);
    let resume = |id: &str| -> String {
        store
            .connection()
            .query_row(
                "SELECT resume_cwd FROM sessions WHERE session_id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(resume("moved"), "/w/b");
    assert_eq!(resume("odd"), "/w/d");
}

#[test]
fn a_branch_without_commits_yet_is_not_gone() {
    let scratch = scratch();
    let repo_dir = scratch.path.join("new");
    std::fs::create_dir_all(&repo_dir).unwrap();
    git(&repo_dir, &["init", "--quiet"]);
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    claude.session("s-1", &path_text(&repo_dir), "main", "2026-11-20T10:00:00Z");
    let mut store = Store::open_in_memory().unwrap();
    let repo = crate::repository::add(&mut store, &repo_dir)
        .unwrap()
        .repository
        .id;
    run(&mut store, &[claude.root()]);
    let shape = shape_of(&store, repo, &repo_dir);
    let result = for_repository(&store, &shape, Path::new(NO_HOME), false).unwrap();
    assert_eq!(find(&result.branches, "main").count, 1);
    assert!(result.gone_branches.is_empty());
}

#[test]
fn the_default_configuration_directory_needs_no_variable() {
    let scratch = scratch();
    let home = scratch.path.join("home");
    let claude = ClaudeRoot::new(home.join(".claude"));
    let repo_dir = scratch.path.join("r");
    std::fs::create_dir_all(&repo_dir).unwrap();
    git(&repo_dir, &["init", "--quiet"]);
    git(
        &repo_dir,
        &["commit", "--quiet", "--allow-empty", "-m", "x"],
    );
    let repo_dir = repo_dir.canonicalize().unwrap();
    claude.session("s-1", &path_text(&repo_dir), "main", "2026-11-20T10:00:00Z");
    let mut store = Store::open_in_memory().unwrap();
    let repo = crate::repository::add(&mut store, &repo_dir)
        .unwrap()
        .repository
        .id;
    run(&mut store, &[claude.root()]);
    let shape = shape_of(&store, repo, &repo_dir);
    let result = for_repository(&store, &shape, &home, true).unwrap();
    assert_eq!(
        result.sessions[0].resume_command,
        format!("cd {} && claude --resume s-1", path_text(&repo_dir))
    );
    assert!(result.sessions[0].directory_exists);
}

#[test]
fn open_session_goes_by_where_the_session_was_started() {
    let scratch = scratch();
    let home = scratch.path.join("home");
    let default = ClaudeRoot::new(home.join(".claude"));
    let second = ClaudeRoot::new(scratch.path.join("claude-second"));
    let repo_dir = scratch.path.join("r");
    std::fs::create_dir_all(&repo_dir).unwrap();
    git(&repo_dir, &["init", "--quiet"]);
    git(
        &repo_dir,
        &["commit", "--quiet", "--allow-empty", "-m", "x"],
    );
    let repo_dir = repo_dir.canonicalize().unwrap();
    let cwd = path_text(&repo_dir);
    let t = "2026-11-20T10:00:00Z";
    let uuid = |n: u32| format!("00000000-0000-4000-8000-{n:012}");
    // Started in a terminal: in ~/.claude, in a second configuration folder, in a folder that
    // is removed below, one whose transcript is deleted below, and one whose id is not a UUID.
    // Each resumes in a terminal, the second folder's too (its command names the folder).
    default.session(&uuid(1), &cwd, "main", t);
    second.session(&uuid(8), &cwd, "main", t);
    let doomed = repo_dir.join("doomed");
    std::fs::create_dir_all(&doomed).unwrap();
    default.session(&uuid(9), &path_text(&doomed), "main", t);
    default.session(&uuid(10), &cwd, "main", t);
    default.session("cli-not-a-uuid", &cwd, "main", t);
    // Started in Desktop: its transcript in ~/.claude, and one never found.
    default.session(&uuid(5), &cwd, "main", t);
    let desktop = scratch.path.join("desktop");
    desktop_record(
        &desktop,
        "d-5",
        &json!({"sessionId": "local_d-5", "cliSessionId": uuid(5), "cwd": cwd, "title": "From Desktop"}),
    );
    desktop_record(
        &desktop,
        "d-4",
        &json!({"sessionId": "local_d-4", "cliSessionId": uuid(4), "cwd": cwd, "title": "Desktop only"}),
    );
    // Started in Desktop, but its transcript is in a second configuration folder.
    second.append(
        &cwd,
        &uuid(2),
        &[
            json!({"type": "user", "cwd": cwd, "sessionId": uuid(2), "gitBranch": "main",
                 "timestamp": t, "entrypoint": "claude-desktop"})
            .to_string(),
        ],
    );
    // Started in Desktop: its id is not a UUID; and one whose transcript is deleted below.
    default.append(
        &cwd,
        "not-a-uuid",
        &[
            json!({"type": "user", "cwd": cwd, "sessionId": "not-a-uuid", "gitBranch": "main",
                 "timestamp": t, "entrypoint": "claude-desktop"})
            .to_string(),
        ],
    );
    default.append(
        &cwd,
        &uuid(3),
        &[
            json!({"type": "user", "cwd": cwd, "sessionId": uuid(3), "gitBranch": "main",
                 "timestamp": t, "entrypoint": "claude-desktop"})
            .to_string(),
        ],
    );
    // Codex, in ~/.codex and in another CODEX_HOME; and one whose id is not a UUID.
    let codex = home.join(".codex");
    write_rollout(
        &codex.join("sessions/2026/11/20/rollout-a.jsonl"),
        &[codex_head(&uuid(6), &cwd, "main", json!({}))],
        false,
    );
    write_rollout(
        &codex.join("sessions/2026/11/20/rollout-b.jsonl"),
        &[codex_head("t-not-a-uuid", &cwd, "main", json!({}))],
        false,
    );
    let codex_second = scratch.path.join("codex-second");
    write_rollout(
        &codex_second.join("sessions/2026/11/20/rollout-c.jsonl"),
        &[codex_head(&uuid(7), &cwd, "main", json!({}))],
        false,
    );
    let roots = [
        default.root(),
        second.root(),
        SessionRoot {
            source: SessionSource::ClaudeDesktop,
            path: path_text(&desktop),
        },
        SessionRoot {
            source: SessionSource::Codex,
            path: path_text(&codex),
        },
        SessionRoot {
            source: SessionSource::Codex,
            path: path_text(&codex_second),
        },
    ];
    let mut store = Store::open_in_memory().unwrap();
    let repo = crate::repository::add(&mut store, &repo_dir)
        .unwrap()
        .repository
        .id;
    run(&mut store, &roots);
    std::fs::remove_file(default.transcript(&cwd, &uuid(3))).unwrap();
    std::fs::remove_file(default.transcript(&cwd, &uuid(10))).unwrap();
    run(&mut store, &roots);
    std::fs::remove_dir(&doomed).unwrap();

    let shape = shape_of(&store, repo, &repo_dir);
    let result = for_repository(&store, &shape, &home, true).unwrap();
    let info = |id: &str| result.sessions.iter().find(|s| s.session_id == id).unwrap();
    let ids = [
        uuid(1),
        uuid(2),
        "not-a-uuid".to_owned(),
        uuid(3),
        uuid(4),
        uuid(5),
        uuid(6),
        "t-not-a-uuid".to_owned(),
        uuid(7),
        uuid(8),
        uuid(9),
        uuid(10),
        "cli-not-a-uuid".to_owned(),
    ];
    let opens: Vec<(String, SessionSource, Option<OpenWith>)> = ids
        .iter()
        .map(|id| (id.clone(), info(id).source, info(id).opens_with))
        .collect();
    let desktop_app = Some(OpenWith::ClaudeDesktop);
    let terminal = Some(OpenWith::Terminal);
    assert_eq!(
        opens,
        vec![
            (uuid(1), SessionSource::ClaudeCode, terminal),
            (uuid(2), SessionSource::ClaudeDesktop, None),
            ("not-a-uuid".to_owned(), SessionSource::ClaudeDesktop, None),
            (uuid(3), SessionSource::ClaudeDesktop, desktop_app),
            (uuid(4), SessionSource::ClaudeDesktop, desktop_app),
            (uuid(5), SessionSource::ClaudeDesktop, desktop_app),
            (uuid(6), SessionSource::Codex, Some(OpenWith::CodexApp)),
            ("t-not-a-uuid".to_owned(), SessionSource::Codex, None),
            (uuid(7), SessionSource::Codex, None),
            (uuid(8), SessionSource::ClaudeCode, terminal),
            // Its folder is gone and its record is: still offered, greyed out, and refused.
            (uuid(9), SessionSource::ClaudeCode, terminal),
            (uuid(10), SessionSource::ClaudeCode, terminal),
            ("cli-not-a-uuid".to_owned(), SessionSource::ClaudeCode, None),
        ]
    );
    assert!(!info(&uuid(9)).directory_exists);
    assert!(info(&uuid(10)).record_missing);
    assert!(info(&uuid(3)).record_missing);
    assert!(info(&uuid(2)).resume_command.contains("CLAUDE_CONFIG_DIR="));
    assert!(!info(&uuid(4)).resume_command.contains("CLAUDE_CONFIG_DIR="));
    assert!(info(&uuid(7)).resume_command.contains("CODEX_HOME="));
    assert!(!info(&uuid(6)).resume_command.contains("CODEX_HOME="));

    let key = |id: &str| info(id).key;
    let link = |id: &str| match opening(&store, key(id), &home).unwrap() {
        Opening::App(link) => (link.app(), link.as_str().to_owned()),
        other @ Opening::Terminal { .. } => panic!("{id}: {other:?}"),
    };
    // A terminal runs the very command the row shows.
    for n in [1, 8] {
        let opened = opening(&store, key(&uuid(n)), &home).unwrap();
        assert_eq!(opened.opens_with(), OpenWith::Terminal);
        assert_eq!(
            opened,
            Opening::Terminal {
                command: info(&uuid(n)).resume_command.clone()
            },
            "{n}"
        );
    }
    assert!(info(&uuid(8)).resume_command.contains("CLAUDE_CONFIG_DIR="));
    assert!(!info(&uuid(1)).resume_command.contains("CLAUDE_CONFIG_DIR="));
    for n in [4, 5] {
        assert_eq!(
            link(&uuid(n)),
            (
                OpenWith::ClaudeDesktop,
                format!("claude://resume?session={}", uuid(n))
            )
        );
    }
    assert_eq!(
        link(&uuid(6)),
        (OpenWith::CodexApp, format!("codex://threads/{}", uuid(6)))
    );
    let refused = |id: &str| opening(&store, key(id), &home).unwrap_err();
    assert!(matches!(refused(&uuid(9)), OpeningError::FolderGone));
    assert_eq!(
        refused(&uuid(9)).to_string(),
        "the session's folder is gone"
    );
    assert!(matches!(refused(&uuid(10)), OpeningError::RecordGone));
    assert!(matches!(refused("cli-not-a-uuid"), OpeningError::NotAUuid));
    for id in [uuid(2), uuid(7)] {
        assert!(
            matches!(refused(&id), OpeningError::OtherConfigFolder),
            "{id}"
        );
    }
    for id in ["not-a-uuid", "t-not-a-uuid"] {
        assert!(matches!(refused(id), OpeningError::NotAUuid), "{id}");
    }
    assert!(matches!(refused(&uuid(3)), OpeningError::RecordGone));
    assert!(matches!(
        opening(&store, 999_999, &home),
        Err(OpeningError::UnknownSession(999_999))
    ));
    // The default folders are the home folder's: under another home, they are other ones.
    for n in [5, 6] {
        assert!(
            matches!(
                opening(&store, key(&uuid(n)), Path::new(NO_HOME)),
                Err(OpeningError::OtherConfigFolder)
            ),
            "{n}"
        );
    }
}

#[test]
fn the_indexer_scans_when_asked_and_reports() {
    let scratch = scratch();
    let claude = ClaudeRoot::new(scratch.path.join("claude"));
    claude.session("s-1", "/w/r", "main", "2026-11-20T10:00:00Z");
    let data = scratch.path.join("data");
    let store = Store::open(&data).unwrap();
    set_roots(&store, Some(vec![claude.root()])).unwrap();
    drop(store);
    let indexer = SessionIndexer::start(
        data.clone(),
        PathBuf::from(NO_HOME),
        Schedule::manual(),
        no_limits(),
    )
    .unwrap();
    let (sink, heard) = std::sync::mpsc::channel::<ScanStatus>();
    indexer.set_listener(move |status| {
        let _ = sink.send(status.clone());
    });
    // Manual: focus does nothing, and nothing runs by itself.
    indexer.focused();
    std::thread::sleep(std::time::Duration::from_millis(50));
    assert_eq!(indexer.status().completed, 0);
    let asked = indexer.request();
    assert!(asked.pending);
    assert!(indexer.wait_idle(std::time::Duration::from_secs(20)));
    let status = indexer.status();
    assert_eq!(status.completed, 1);
    assert!(!status.running && !status.pending);
    let last = status.last.unwrap();
    assert_eq!(last.error, None);
    assert_eq!(last.sessions_total, 1);
    // The listener hears of the end after the state says so (the scan's thread notifies it
    // once the state is set and `wait_idle` woken), so its report is waited for, by its count.
    // The listener heard the scan run, and the last it heard says nothing runs: after the end
    // only `request`'s own report can be queued (sent before `request` returned, so already
    // here), and the scan's thread sends nothing more until asked again.
    let mut heard_running = false;
    let end = loop {
        let report = heard
            .recv_timeout(std::time::Duration::from_secs(20))
            .expect("the end of the scan is reported");
        heard_running |= report.running;
        if report.completed == 1 {
            break report;
        }
    };
    assert!(heard_running);
    assert!(!end.running && !end.pending);
    assert!(heard.try_iter().all(|report| !report.running));
}

#[test]
fn focus_scans_only_once_the_gap_has_passed_counting_from_the_start() {
    let scratch = scratch();
    let data = scratch.path.join("data");
    let store = Store::open(&data).unwrap();
    set_roots(&store, Some(Vec::new())).unwrap();
    drop(store);
    let gap = std::time::Duration::from_millis(300);
    let indexer = SessionIndexer::start(
        data,
        PathBuf::from(NO_HOME),
        Schedule {
            first_after: Some(std::time::Duration::from_secs(3600)),
            every: None,
            on_focus: Some(gap),
        },
        no_limits(),
    )
    .unwrap();
    // The window gains focus as it opens: too soon after the start.
    indexer.focused();
    assert!(!indexer.status().pending);
    std::thread::sleep(gap + std::time::Duration::from_millis(50));
    indexer.focused();
    assert!(indexer.wait_idle(std::time::Duration::from_secs(20)));
    assert_eq!(indexer.status().completed, 1);
    // And again only after another gap.
    indexer.focused();
    assert!(indexer.wait_idle(std::time::Duration::from_secs(20)));
    assert_eq!(indexer.status().completed, 1);
}
