//! Times the commit list on a synthetic repository of 20,000 commits, made with
//! `git fast-import` in the system's temporary folder and deleted afterwards:
//!
//!   cargo run --release -p gitool-core --example commits [-- <commits> [runs]]
//!
//! main has the commits in a line, `origin/main` (a remote-tracking ref, so "not pushed" has
//! something to be measured against) stops 1,000 before main's tip, and `feat/x` has 30 commits
//! of its own on main's tip. Every third commit ends with a `Co-authored-by` and a
//! `Signed-off-by` trailer, as agents' commits do. Prints the median of each call over the runs,
//! and the size of a page as the page receives it (JSON).
//!
//!   cargo run -p gitool-core --example commits -- --sample <dir>
//!
//! instead reads bench/make-commits-sample.mjs's sample in `<dir>` and checks what the commits
//! self-test will expect of it (order, marks, the merge, the first commit, the Latin-1 name,
//! co-authors and trailers, the pictures of its people as the sample's fake gh answers) against
//! the library, without a window. Read-only for the repository; the fake gh records the request
//! it is given, and the pictures are kept in a folder of the temporary folder, deleted after.

use std::collections::HashSet;
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

use gitool_core::avatars::{self, Avatars, CommitAvatar, CommitAvatarAsk};
use gitool_core::commits::{self, CommitPerson, CommitRange, PAGE_SIZE};
use gitool_core::diff::{self, DiffTarget};
use gitool_core::operations::Context;

fn git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .expect("git runs");
    assert!(output.status.success(), "git {args:?}");
    String::from_utf8_lossy(&output.stdout).into_owned()
}

/// The fast-import stream: `count` commits on main, each changing one line of one file.
fn stream(count: usize) -> Vec<u8> {
    let mut text = String::new();
    let commit = |text: &mut String,
                  reference: &str,
                  mark: usize,
                  from: Option<usize>,
                  n: usize| {
        let when = 1_600_000_000 + n * 60;
        let mut message = format!("Change number {n}\n\nA body line for commit {n}.\n");
        if n.is_multiple_of(3) {
            message.push_str(
                "\nCo-authored-by: Synthetic Partner <partner@example.invalid>\nSigned-off-by: Synthetic Author <author@example.invalid>\n",
            );
        }
        let content = format!("line {n}\n");
        let _ = write!(
            text,
            "commit {reference}\nmark :{mark}\nauthor Synthetic Author <author@example.invalid> {when} +0000\ncommitter Synthetic Author <author@example.invalid> {when} +0000\ndata {}\n{message}",
            message.len()
        );
        if let Some(from) = from {
            let _ = writeln!(text, "from :{from}");
        }
        let _ = write!(
            text,
            "M 100644 inline file-{}.txt\ndata {}\n{content}\n",
            n % 50,
            content.len()
        );
    };
    for n in 1..=count {
        commit(&mut text, "refs/heads/main", n, (n > 1).then(|| n - 1), n);
    }
    for k in 1..=30 {
        let mark = count + k;
        let from = if k == 1 { count } else { mark - 1 };
        commit(&mut text, "refs/heads/feat/x", mark, Some(from), count + k);
    }
    let _ = write!(
        text,
        "reset refs/remotes/origin/main\nfrom :{}\n\n",
        count.saturating_sub(1000).max(1)
    );
    text.into_bytes()
}

fn median(mut times: Vec<f64>) -> f64 {
    times.sort_by(f64::total_cmp);
    times[times.len() / 2]
}

fn time<T>(runs: usize, mut work: impl FnMut() -> T) -> (f64, T) {
    let mut times = Vec::new();
    let mut last = None;
    for _ in 0..runs {
        let started = Instant::now();
        last = Some(work());
        times.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    (median(times), last.expect("at least one run"))
}

/// The ids of a JSON array of strings.
fn ids(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .expect("an array")
        .iter()
        .map(|id| id.as_str().expect("an id").to_owned())
        .collect()
}

/// Checks bench/make-commits-sample.mjs's manifest against what the library reads.
fn check_sample(dir: &Path) {
    let text = std::fs::read_to_string(dir.join("manifest.json")).expect("the manifest");
    let manifest: serde_json::Value = serde_json::from_str(&text).expect("JSON");
    let app = Path::new(manifest["app"].as_str().expect("app")).to_owned();
    let base = manifest["baseRef"].as_str().expect("baseRef").to_owned();
    let mut failed = Vec::new();
    let mut expect = |what: &str, held: bool| {
        println!("{} {what}", if held { "ok  " } else { "FAIL" });
        if !held {
            failed.push(what.to_owned());
        }
    };
    for name in ["ledger", "follows", "noUpstream", "shapes"] {
        let part = &manifest[name];
        let branch = part["branch"].as_str().expect("branch").to_owned();
        let range = CommitRange::Own {
            branch: branch.clone(),
            base: base.clone(),
        };
        let page = commits::page(&app, &range, 0, PAGE_SIZE).expect("a page");
        let shown: Vec<String> = page.commits.iter().map(|c| c.id.clone()).collect();
        expect(
            &format!("{branch}: newest first"),
            shown == ids(&part["own"]),
        );
        let pushed = ids(&part["pushed"]);
        expect(
            &format!("{branch}: not pushed is what a push would send"),
            page.commits
                .iter()
                .all(|c| c.unpushed == !pushed.contains(&c.id)),
        );
    }
    let ledger = &manifest["ledger"];
    let merge = ledger["merge"].as_str().expect("merge");
    let range = CommitRange::Own {
        branch: "feat/ledger".into(),
        base: base.clone(),
    };
    let page = commits::page(&app, &range, 0, PAGE_SIZE).expect("a page");
    expect(
        "only the merge is a merge",
        page.commits.iter().all(|c| c.merge == (c.id == merge)),
    );
    let latin = ledger["latin"].as_str().expect("latin");
    expect(
        "the Latin-1 name is read with a replacement",
        page.commits
            .iter()
            .any(|c| c.id == latin && c.author.name.contains('\u{fffd}')),
    );
    let paths = |id: &str| {
        let mut files: Vec<String> =
            diff::list_changes(&app, &DiffTarget::Commit { id: id.into() })
                .expect("changes")
                .into_iter()
                .map(|file| file.path)
                .collect();
        files.sort();
        files
    };
    expect(
        "the merge against its first parent",
        paths(merge) == ["rates.txt"],
    );
    let first = manifest["first"].as_str().expect("first");
    expect(
        "the first commit against nothing",
        paths(first) == ["README.md", "ledger.txt"],
    );
    let details =
        commits::details(&app, ledger["paragraphs"].as_str().expect("id"), None).expect("details");
    expect(
        "the whole message",
        details.message.trim_end() == ledger["message"].as_str().expect("message"),
    );
    let all = CommitRange::All {
        branch: "main".into(),
    };
    let head = commits::page(&app, &all, 0, PAGE_SIZE).expect("main's first page");
    let count = usize::try_from(manifest["mainCount"].as_u64().expect("count")).expect("count");
    let tail = commits::page(&app, &all, 100, PAGE_SIZE).expect("main's last page");
    expect(
        "main from its tip to the first commit, nothing not pushed",
        head.commits[0].id == manifest["mainTip"].as_str().expect("tip")
            && head.has_more
            && !tail.has_more
            && 100 + tail.commits.len() == count
            && tail.commits.last().map(|c| c.id.as_str()) == Some(first)
            && head
                .commits
                .iter()
                .chain(&tail.commits)
                .all(|c| !c.unpushed),
    );
    let empty = CommitRange::Own {
        branch: "feat/empty".into(),
        base,
    };
    expect(
        "feat/empty has none of its own",
        commits::page(&app, &empty, 0, PAGE_SIZE)
            .expect("a page")
            .commits
            .is_empty(),
    );
    let shapes = &manifest["shapes"];
    let range = CommitRange::Own {
        branch: shapes["branch"].as_str().expect("branch").to_owned(),
        base: manifest["baseRef"].as_str().expect("baseRef").to_owned(),
    };
    let rows = commits::page(&app, &range, 0, PAGE_SIZE)
        .expect("a page")
        .commits;
    let row = |key: &str| {
        let id = shapes[key].as_str().expect("an id");
        rows.iter().find(|c| c.id == id).expect("its row").clone()
    };
    expect(
        "a row's preview leaves the trailers out; trailers alone preview as nothing",
        row("feat").body_preview.starts_with("Amounts were floats")
            && !row("feat").body_preview.contains("Co-authored-by")
            && row("docs").body_preview.is_empty()
            && !row("docs").body_cut,
    );
    let read = |key: &str| {
        commits::details(&app, shapes[key].as_str().expect("an id"), None).expect("details")
    };
    let person = |name: &str, email: &str| CommitPerson {
        name: name.into(),
        email: email.into(),
        avatar_url: None,
    };
    let grace = person("Grace Hopper", "grace@example.invalid");
    let agent = person("Claude Opus 5.5", "noreply@anthropic.com");
    let keys = |details: &commits::CommitDetails| -> Vec<String> {
        details.trailers.iter().map(|t| t.key.clone()).collect()
    };
    let feat = read("feat");
    expect(
        "the feature's co-authors, its other trailers, and a body without them",
        feat.summary.co_authors == [grace.clone(), agent.clone()]
            && keys(&feat) == ["Refs", "Signed-off-by"]
            && feat.body.starts_with("Amounts were floats")
            && feat
                .body
                .ends_with("![a chart](https://example.com/chart.png)")
            && feat.message.trim_end()
                == shapes["featMessage"].as_str().expect("message").trim_end(),
    );
    let fix = read("fix");
    expect(
        "the fix's four co-authors",
        fix.summary.co_authors
            == [
                person("张三", "zhang@example.invalid"),
                grace.clone(),
                person("Edsger Dijkstra", "edsger@example.invalid"),
                agent,
            ]
            && keys(&fix) == ["Reviewed-by"],
    );
    let docs = read("docs");
    expect(
        "a subject and a co-author only",
        docs.body.is_empty() && docs.trailers.is_empty() && docs.summary.co_authors == [grace],
    );
    let slow = read("slow");
    expect(
        "the body that is slow to read, whole",
        !slow.message_cut && slow.body == shapes["slowBody"].as_str().expect("body"),
    );
    check_pictures(&manifest, &app, &rows, &mut expect);
    assert!(failed.is_empty(), "failed: {failed:?}");
    println!("the sample is what the self-test expects");
}

/// The pictures of feat/message-shapes' people (none of its commits pushed), asked as the page
/// asks: each person with the commit on screen that names them.
fn check_pictures(
    manifest: &serde_json::Value,
    app: &Path,
    rows: &[commits::CommitSummary],
    expect: &mut impl FnMut(&str, bool),
) {
    let github = &manifest["github"];
    let gh_dir = PathBuf::from(manifest["ghDir"].as_str().expect("ghDir"));
    let requests = || {
        std::fs::read_to_string(gh_dir.join("graphql.in"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect::<Vec<String>>()
    };
    let before = requests().len();
    let mut asks: Vec<CommitAvatarAsk> = Vec::new();
    for row in rows {
        for person in std::iter::once(&row.author).chain(&row.co_authors) {
            if !asks.iter().any(|ask| ask.email == person.email) {
                asks.push(CommitAvatarAsk {
                    email: person.email.clone(),
                    commits: vec![row.id.clone()],
                });
            }
        }
    }
    let data = std::env::temp_dir().join(format!("gitool-avatars-check-{}", std::process::id()));
    let context = Context {
        gh: Some(PathBuf::from(manifest["gh"].as_str().expect("gh"))),
        ..Context::default()
    };
    let answers = Avatars::new(&data).lookup(&context, app, &asks);
    let _ = std::fs::remove_dir_all(&data);
    let avatar = |email: &str| {
        answers
            .iter()
            .find(|answer| answer.email == email)
            .map(|answer| answer.avatar.clone())
    };
    let accounts = github["accounts"].as_object().expect("accounts");
    expect(
        "GitHub's account for each person it has one for, found through main's commits",
        accounts.iter().all(|(email, login)| {
            matches!(avatar(email), Some(CommitAvatar::Picture { login: found, url })
                if Some(found.as_str()) == login.as_str() && url.starts_with("data:image/svg+xml,"))
        }),
    );
    let listed = |key: &str| -> Vec<String> {
        github[key]
            .as_array()
            .expect("a list")
            .iter()
            .map(|email| email.as_str().expect("an address").to_owned())
            .collect()
    };
    let shown: HashSet<String> = asks.iter().map(|ask| ask.email.clone()).collect();
    expect(
        "no account for those GitHub has none for",
        listed("noAccount")
            .iter()
            .all(|email| avatar(email) == Some(CommitAvatar::Unknown)),
    );
    expect(
        "nothing asked about those no pushed commit names",
        listed("neverAsked")
            .iter()
            .filter(|email| shown.contains(*email))
            .all(|email| avatar(email) == Some(CommitAvatar::NotAsked)),
    );
    let sent = requests();
    expect(
        "one request to GitHub, with no address in it",
        sent.len() == before + 1 && sent.iter().all(|request| !request.contains('@')),
    );
}

fn main() {
    gitool_core::guard::enable();
    let mut args = std::env::args().skip(1);
    if let Some(flag) = std::env::args().nth(1)
        && flag == "--sample"
    {
        let dir = std::env::args()
            .nth(2)
            .expect("usage: commits --sample <dir>");
        check_sample(Path::new(&dir));
        return;
    }
    let count: usize = args.next().map_or(20_000, |n| n.parse().expect("a number"));
    let runs: usize = args.next().map_or(7, |n| n.parse().expect("a number"));
    let folder = std::env::temp_dir().join(format!("gitool-commits-bench-{}", std::process::id()));
    std::fs::create_dir_all(&folder).expect("a temporary folder");
    let repo = folder.canonicalize().expect("its path");
    git(&repo, &["init", "--quiet", "--initial-branch=main"]);
    git(
        &repo,
        &["remote", "add", "origin", "/nonexistent/origin.git"],
    );

    let started = Instant::now();
    let mut importer = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(&repo)
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .spawn()
        .expect("git fast-import runs");
    importer
        .stdin
        .take()
        .expect("stdin")
        .write_all(&stream(count))
        .expect("the stream goes in");
    assert!(importer.wait().expect("it ends").success());
    let total: usize = git(&repo, &["rev-list", "--count", "--all"])
        .trim()
        .parse()
        .unwrap();
    println!(
        "{total} commits made in {:.0} ms (main {count}, feat/x 30 more; origin/main 1,000 behind main)",
        started.elapsed().as_secs_f64() * 1000.0
    );

    let main = CommitRange::All {
        branch: "main".into(),
    };
    let (first_ms, first) = time(runs, || commits::page(&repo, &main, 0, PAGE_SIZE).unwrap());
    let json = serde_json::to_string(&first).unwrap();
    println!(
        "first page of main: {first_ms:.1} ms, {} commits, {} unpushed, {} bytes of JSON, more: {}",
        first.commits.len(),
        first
            .commits
            .iter()
            .filter(|commit| commit.unpushed)
            .count(),
        json.len(),
        first.has_more
    );
    let deep = u32::try_from(count).unwrap() - PAGE_SIZE;
    let (deep_ms, last) = time(runs, || {
        commits::page(&repo, &main, deep, PAGE_SIZE).unwrap()
    });
    println!(
        "last page of main (skip {deep}): {deep_ms:.1} ms, {} commits, more: {}",
        last.commits.len(),
        last.has_more
    );
    let own = CommitRange::Own {
        branch: "feat/x".into(),
        base: "refs/heads/main".into(),
    };
    let (own_ms, mine) = time(runs, || commits::page(&repo, &own, 0, PAGE_SIZE).unwrap());
    println!(
        "feat/x's own commits: {own_ms:.1} ms, {} commits",
        mine.commits.len()
    );
    let shared = CommitRange::Shared {
        branch: "feat/x".into(),
        base: "refs/heads/main".into(),
    };
    let (shared_ms, _) = time(runs, || {
        commits::page(&repo, &shared, 0, PAGE_SIZE).unwrap()
    });
    println!("feat/x's shared history, first page: {shared_ms:.1} ms");
    let (key_ms, _) = time(runs, || {
        commits::list_key(&repo, "feat/x", Some("refs/heads/main")).unwrap()
    });
    println!("list key: {key_ms:.1} ms");
    let tip = first.commits[0].id.clone();
    let (details_ms, _) = time(runs, || {
        commits::details(&repo, &tip, Some("main")).unwrap()
    });
    println!("one commit's details: {details_ms:.1} ms");
    let nobody: HashSet<String> = HashSet::from(["nobody@example.invalid".to_owned()]);
    let (scan_ms, _) = time(runs, || {
        avatars::scan(
            &Context::default(),
            &repo,
            "origin",
            &nobody,
            &HashSet::new(),
        )
        .unwrap()
    });
    println!(
        "looking through origin's newest {} commits for a person no commit names: {scan_ms:.1} ms",
        avatars::SCAN_COMMITS
    );
    let target = DiffTarget::Commit { id: tip };
    let (files_ms, files) = time(runs, || diff::list_changes(&repo, &target).unwrap());
    println!(
        "one commit's changed files: {files_ms:.1} ms ({} files)",
        files.len()
    );

    std::fs::remove_dir_all(&folder).expect("the temporary folder goes");
}
