//! Measures the session index.
//!
//! `scan <data-dir>`: scans the default roots (the agents' folders in `$HOME`, read only)
//! into a database in `<data-dir>`, twice, and prints counts and timings only: never a path,
//! an id, a title or anything a record says. Delete `<data-dir>` afterwards. Run it under
//! `/usr/bin/time -l` for the CPU it took.
//!
//! ```sh
//! cargo run --release -p gitool-core --example sessions -- scan /tmp/gitool-sessions-data
//! ```
//!
//! `match <data-dir> <repository>...`: scans the default roots the same way, registers the
//! repositories given, and prints for each how its sessions were placed, as counts only:
//! never a branch name, a path, a title or an id.
//!
//! `query <work-dir> [sessions] [repositories]`: writes that many synthetic Claude Code
//! transcripts (default 20000, over 40 repositories, one of them holding a quarter of
//! them) into `<work-dir>`, scans them, and times the query a branch list makes per
//! repository, counts only and with details.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use gitool_core::sessions::{
    self, RepositoryShape, ScanLimits, ScanSummary, SessionRoot, SessionSource, ShapeLocation,
};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("scan") if args.len() >= 2 => scan(Path::new(&args[1]), &args[2..]),
        Some("match") if args.len() >= 3 => place(Path::new(&args[1]), &args[2..]),
        Some("query") if args.len() >= 2 => query(
            Path::new(&args[1]),
            args.get(2).and_then(|n| n.parse().ok()).unwrap_or(20_000),
            args.get(3).and_then(|n| n.parse().ok()).unwrap_or(40),
        ),
        _ => {
            eprintln!(
                "usage: sessions scan <data-dir> [--duty <0.05..1>]\n       sessions match <data-dir> <repository>...\n       sessions query <work-dir> [sessions] [repositories]"
            );
            std::process::exit(2);
        }
    }
}

fn print_summary(label: &str, summary: &ScanSummary) {
    println!(
        "{label}: {:.0} ms, {} sessions new, {} in the index, error: {}",
        summary.duration_ms,
        summary.sessions_new,
        summary.sessions_total,
        summary
            .error
            .as_deref()
            .map_or("none", |_| "yes (not shown)")
    );
    for source in &summary.sources {
        let s = &source.skipped;
        println!(
            "  {:?}: roots {} (missing {}), files {} (read {}, unchanged {}, gone {}), bytes read {} ({:.1} MB), verified {}, sessions touched {}",
            source.source,
            source.roots,
            source.roots_missing,
            source.files,
            source.files_read,
            source.files_unchanged,
            source.files_gone,
            source.bytes_read,
            source.bytes_read as f64 / 1e6,
            source.bytes_verified,
            source.sessions_touched,
        );
        println!(
            "    skipped: bad lines {}, partial lines {}, oversized lines {}, foreign lines {}, sidechain lines {}, unrecognized files {}, unreadable files {}, empty files {}, child threads {}, records without session id {}, unknown deletions {}",
            s.bad_lines,
            s.partial_lines,
            s.oversized_lines,
            s.foreign_lines,
            s.sidechain_lines,
            s.unrecognized_files,
            s.unreadable_files,
            s.empty_files,
            s.child_threads,
            s.records_without_session_id,
            s.unknown_deletions
        );
    }
}

fn scan(data_dir: &Path, rest: &[String]) {
    let duty = rest
        .windows(2)
        .find(|pair| pair[0] == "--duty")
        .and_then(|pair| pair[1].parse().ok())
        .unwrap_or_else(|| ScanLimits::default().duty);
    let limits = ScanLimits {
        duty,
        ..ScanLimits::default()
    };
    // As the app's background indexer opens it.
    let mut store = sessions::open_for_scan(data_dir).expect("open the database");
    let home = sessions::home();
    let variable = |name: &str| std::env::var(name).ok();
    let roots = sessions::default_roots(&home, &variable);
    println!(
        "roots: {} (Claude Code {}, Desktop {}, Codex {}); duty {duty}",
        roots.len(),
        roots
            .iter()
            .filter(|r| r.source == SessionSource::ClaudeCode)
            .count(),
        roots
            .iter()
            .filter(|r| r.source == SessionSource::ClaudeDesktop)
            .count(),
        roots
            .iter()
            .filter(|r| r.source == SessionSource::Codex)
            .count(),
    );
    for label in ["first scan", "second scan"] {
        let mut updates = 0_u32;
        let summary = sessions::scan(&mut store, &roots, &limits, &mut |_| updates += 1);
        print_summary(label, &summary);
    }
    let size = std::fs::metadata(data_dir.join(gitool_core::store::DATABASE_FILE))
        .map(|m| m.len())
        .unwrap_or(0);
    println!("database: {:.1} MB (plus its WAL)", size as f64 / 1e6);
}

/// Real records through the matcher, reported as counts.
fn place(data_dir: &Path, repositories: &[String]) {
    let mut store = sessions::open_for_scan(data_dir).expect("open the database");
    let home = sessions::home();
    let variable = |name: &str| std::env::var(name).ok();
    let roots = sessions::default_roots(&home, &variable);
    let limits = ScanLimits {
        duty: 1.0,
        ..ScanLimits::default()
    };
    let summary = sessions::scan(&mut store, &roots, &limits, &mut |_| {});
    println!(
        "scan: {:.0} ms, {} sessions in the index",
        summary.duration_ms, summary.sessions_total
    );
    let mut ids = Vec::new();
    let mut refused = 0;
    for path in repositories {
        // Folders that are not repositories are counted, never named.
        match gitool_core::repository::add(&mut store, Path::new(path)) {
            Ok(added)
                if !ids
                    .iter()
                    .any(|known: &gitool_core::repository::Repository| {
                        known.id == added.repository.id
                    }) =>
            {
                ids.push(added.repository);
            }
            Ok(_) => {}
            Err(_) => refused += 1,
        }
    }
    println!(
        "{} repositories registered, {refused} folders that are not one",
        ids.len()
    );
    let mut totals = [0_u32; 6];
    for (number, repository) in ids.iter().enumerate() {
        let others: Vec<String> = ids
            .iter()
            .filter(|other| other.id != repository.id)
            .map(|other| other.path.clone())
            .collect();
        let Ok(shape) = sessions::read_shape(repository.id, Path::new(&repository.path), &others)
        else {
            println!("repository {number}: git could not read it");
            continue;
        };
        let begun = Instant::now();
        let counts = sessions::for_repository(&store, &shape, &home, false).unwrap();
        let counts_ms = begun.elapsed().as_secs_f64() * 1000.0;
        let begun = Instant::now();
        let list = sessions::for_repository(&store, &shape, &home, true).unwrap();
        let list_ms = begun.elapsed().as_secs_f64() * 1000.0;
        let count = |test: &dyn Fn(&sessions::SessionInfo) -> bool| {
            list.sessions.iter().filter(|session| test(session)).count()
        };
        let in_groups = |groups: &[sessions::SessionGroup]| -> u32 {
            groups.iter().map(|group| group.count).sum()
        };
        println!(
            "repository {number}: {} sessions (Claude Code {}, Desktop {}, Codex {}); {} branch groups holding {} entries, {} gone-branch groups holding {}, {} location groups holding {}, {} without a branch; untitled {}, directory gone {}, record gone {}, deleted in app {}, bound 0; git {:.1} ms, counts {:.2} ms, details {:.2} ms",
            list.total,
            count(&|s| s.source == SessionSource::ClaudeCode),
            count(&|s| s.source == SessionSource::ClaudeDesktop),
            count(&|s| s.source == SessionSource::Codex),
            list.branches.len(),
            in_groups(&list.branches),
            list.gone_branches.len(),
            in_groups(&list.gone_branches),
            list.locations.len(),
            in_groups(&list.locations),
            list.without_branch.count,
            count(&|s| s.title.is_none()),
            count(&|s| !s.directory_exists),
            count(&|s| s.record_missing),
            count(&|s| s.deleted_in_app),
            shape.git_ms,
            counts_ms,
            list_ms,
        );
        assert_eq!(counts.total, list.total);
        for (total, value) in totals.iter_mut().zip([
            list.total,
            in_groups(&list.branches),
            in_groups(&list.gone_branches),
            list.without_branch.count,
            u32::try_from(count(&|s| s.title.is_none())).unwrap_or(0),
            u32::try_from(count(&|s| !s.directory_exists)).unwrap_or(0),
        ]) {
            *total += value;
        }
    }
    println!(
        "all repositories: {} sessions placed, {} branch entries, {} gone-branch entries, {} without a branch, {} untitled, {} whose directory is gone",
        totals[0], totals[1], totals[2], totals[3], totals[4], totals[5]
    );
}

/// Synthetic repositories at made-up paths under `/synthetic`: nothing needs to exist, git
/// is not asked. Sessions sit in the main checkout, in a worktree inside it (one per ten
/// sessions), or outside every repository.
fn query(work: &Path, count: usize, repositories: usize) {
    let claude = work.join("claude");
    let projects = claude.join("projects");
    if work.exists() {
        std::fs::remove_dir_all(work).expect("clear the work dir");
    }
    std::fs::create_dir_all(&projects).unwrap();
    let repo_path = |index: usize| format!("/synthetic/repo-{index}");
    let started = Instant::now();
    for session in 0..count {
        // A quarter in repository 0, the rest spread out; one in twenty in no repository.
        let repository = if session % 4 == 0 {
            0
        } else {
            session % repositories
        };
        let base = if session % 20 == 19 {
            format!("/synthetic/elsewhere/{session}")
        } else if session % 7 == 3 {
            format!(
                "{}/.claude/worktrees/wt-{}",
                repo_path(repository),
                (session / 7) % 7
            )
        } else {
            repo_path(repository)
        };
        let id = format!("00000000-0000-4000-8000-{session:012}");
        let folder = projects.join(base.replace(|c: char| !c.is_ascii_alphanumeric(), "-"));
        std::fs::create_dir_all(&folder).unwrap();
        let mut file = std::fs::File::create(folder.join(format!("{id}.jsonl"))).unwrap();
        for (line, branch) in [
            (0, format!("feat/t-{}", session % 50)),
            (1, format!("feat/t-{}", (session + 1) % 50)),
        ]
        .into_iter()
        .take(1 + session % 2)
        {
            writeln!(
                file,
                r#"{{"type":"user","cwd":"{base}","sessionId":"{id}","gitBranch":"{branch}","timestamp":"2026-11-{:02}T10:{:02}:00Z","message":{{"role":"user","content":"synthetic"}}}}"#,
                1 + session % 28,
                line
            )
            .unwrap();
        }
        writeln!(
            file,
            r#"{{"type":"custom-title","customTitle":"Synthetic {session}","sessionId":"{id}"}}"#
        )
        .unwrap();
    }
    println!(
        "wrote {count} transcripts in {:.0} ms",
        started.elapsed().as_secs_f64() * 1000.0
    );
    let data = work.join("data");
    let mut store = sessions::open_for_scan(&data).unwrap();
    let roots = vec![SessionRoot {
        source: SessionSource::ClaudeCode,
        path: claude.to_string_lossy().into_owned(),
    }];
    let limits = ScanLimits {
        duty: 1.0,
        ..ScanLimits::default()
    };
    let summary = sessions::scan(&mut store, &roots, &limits, &mut |_| {});
    print_summary("scan", &summary);
    let summary = sessions::scan(&mut store, &roots, &limits, &mut |_| {});
    print_summary("rescan", &summary);

    let others: Vec<String> = (0..repositories).map(repo_path).collect();
    let home = PathBuf::from("/nonexistent-home");
    for repository in [0, 1] {
        let path = repo_path(repository);
        let shape = RepositoryShape {
            repository_id: 1,
            locations: std::iter::once(ShapeLocation {
                path: path.clone(),
                normalized: path.clone(),
                is_main: true,
                branch: Some("main".into()),
            })
            .chain((0..7).map(|wt| {
                let wt_path = format!("{path}/.claude/worktrees/wt-{wt}");
                ShapeLocation {
                    path: wt_path.clone(),
                    normalized: wt_path,
                    is_main: false,
                    branch: Some(format!("wt-{wt}")),
                }
            }))
            .collect(),
            branches: (0..50).map(|t| format!("feat/t-{t}")).collect(),
            others: others.iter().filter(|o| **o != path).cloned().collect(),
            git_ms: 0.0,
        };
        for detailed in [false, true] {
            let mut times = Vec::new();
            let mut result = None;
            for _ in 0..20 {
                let begun = Instant::now();
                result = Some(sessions::for_repository(&store, &shape, &home, detailed).unwrap());
                times.push(begun.elapsed().as_secs_f64() * 1000.0);
            }
            times.sort_by(f64::total_cmp);
            let result = result.unwrap();
            let json = serde_json::to_vec(&result).unwrap().len();
            println!(
                "repository {repository}: {} sessions, {} branches, {} locations; {}: median {:.2} ms, max {:.2} ms, JSON {:.0} kB",
                result.total,
                result.branches.len() + result.gone_branches.len(),
                result.locations.len(),
                if detailed { "detailed" } else { "counts" },
                times[times.len() / 2],
                times[times.len() - 1],
                json as f64 / 1000.0
            );
        }
    }
}
