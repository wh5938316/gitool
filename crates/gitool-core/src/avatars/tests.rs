use std::ffi::OsStr;
use std::process::{Command, Stdio};

use super::*;
use crate::testing::{Scratch, git, git_with, path_text, scratch, write};

const OWNER: &str = "acme";
const NAME: &str = "tool";

fn github() -> GitHubRepository {
    GitHubRepository {
        owner: OWNER.into(),
        name: NAME.into(),
    }
}

fn picture_of(id: u32) -> String {
    format!("https://{AVATAR_HOST}/u/{id}?s=64&v=4")
}

/// One person of a commit as GitHub's answer has them: with an account or without one.
fn node(email: &str, account: Option<(&str, u32)>) -> serde_json::Value {
    serde_json::json!({
        "email": email,
        "user": account.map(|(login, id)| serde_json::json!({
            "login": login,
            "avatarUrl": picture_of(id),
        })),
    })
}

fn commit_answer(people: &[serde_json::Value]) -> serde_json::Value {
    serde_json::json!({ "authors": { "nodes": people } })
}

const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C: &str = "cccccccccccccccccccccccccccccccccccccccc";

#[test]
fn the_request_names_the_repository_and_commits_and_never_an_address() {
    let body = request(&github(), &[A, B]);
    let value: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        value["variables"],
        serde_json::json!({ "owner": OWNER, "name": NAME })
    );
    let query = value["query"].as_str().unwrap();
    assert!(
        query.starts_with(
            "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){"
        )
    );
    for id in [A, B] {
        assert!(
            query.contains(&format!(
                "c{id}:object(oid:\"{id}\"){{...on Commit{{authors(first:21){{nodes{{email user{{login avatarUrl(size:64)}}}}}}}}}}"
            )),
            "{query}"
        );
    }
    // Only the query and its two variables: nothing that is or holds an address.
    assert_eq!(value.as_object().unwrap().len(), 2);
    assert!(!body.contains('@'), "{body}");
}

#[test]
fn answers_are_read_by_address_whatever_github_leaves_out() {
    let answer = serde_json::json!({
        "data": { "repository": {
            format!("c{A}"): commit_answer(&[
                node("Ada@Example.Invalid", Some(("ada-l", 1001))),
                node("edsger@example.invalid", None),
                serde_json::json!({ "email": "odd@example.invalid", "user": { "login": "odd", "avatarUrl": "https://example.com/odd.png" } }),
                serde_json::json!({ "email": "bad-login@example.invalid", "user": { "login": "no spaces", "avatarUrl": picture_of(5) } }),
                serde_json::json!({ "email": "not an address", "user": null }),
                serde_json::json!({ "user": null }),
            ]),
            format!("c{B}"): null,
        }},
    });
    let found = parse_answer(&answer.to_string(), &[A, B, C]).unwrap();
    assert_eq!(
        found[A],
        Some(vec![
            (
                "ada@example.invalid".to_owned(),
                Seen::Account {
                    login: "ada-l".into(),
                    url: picture_of(1001),
                }
            ),
            ("edsger@example.invalid".to_owned(), Seen::NoAccount),
            ("odd@example.invalid".to_owned(), Seen::NoAccount),
            ("bad-login@example.invalid".to_owned(), Seen::NoAccount),
        ])
    );
    // GitHub has no such commit, and one left out of the answer: nothing learnt from either.
    assert_eq!(found[B], None);
    assert_eq!(found[C], None);
}

#[test]
fn a_commit_an_error_names_teaches_nothing() {
    let answer = serde_json::json!({
        "data": { "repository": {
            format!("c{A}"): commit_answer(&[node("ada@example.invalid", Some(("ada-l", 1001)))]),
            format!("c{B}"): commit_answer(&[node("grace@example.invalid", None)]),
        }},
        "errors": [{ "type": "FORBIDDEN", "path": ["repository", format!("c{B}"), "authors"], "message": "no" }],
    });
    let found = parse_answer(&answer.to_string(), &[A, B]).unwrap();
    assert!(found[A].is_some());
    assert_eq!(
        found[B], None,
        "the person may lack their account only for the error"
    );
}

#[test]
fn an_answer_without_a_repository_or_json_is_a_failure() {
    for text in [
        "",
        "not json",
        "[]",
        "{}",
        r#"{"data": null, "errors": [{"message": "Could not resolve to a Repository"}]}"#,
        r#"{"data": {"repository": null}}"#,
        // What is left of an answer cut short (`process` keeps the end of the output).
        r#"ll}}]}}}}}"#,
    ] {
        assert!(parse_answer(text, &[A]).is_err(), "{text}");
    }
    let refused = parse_answer(
        r#"{"data": {"repository": null}, "errors": [{"message": "Could not resolve to a Repository with the name 'acme/tool'."}]}"#,
        &[A],
    )
    .unwrap_err();
    assert!(refused.contains("Could not resolve"), "{refused}");
    // A repository with nothing for the commits asked: nothing learnt, not a failure.
    let empty = parse_answer(r#"{"data": {"repository": {}}}"#, &[A]).unwrap();
    assert_eq!(empty[A], None);
    // An object that is not a commit (a tree) has no people.
    let tree = parse_answer(
        &format!(r#"{{"data": {{"repository": {{"c{A}": {{}}}}}}}}"#),
        &[A],
    )
    .unwrap();
    assert_eq!(tree[A], None);
}

#[test]
fn only_https_pictures_on_githubs_avatar_host_are_drawn() {
    for url in [
        "https://avatars.githubusercontent.com/u/1001?v=4",
        "https://avatars.githubusercontent.com/u/1001?s=64&v=4",
        "https://avatars.githubusercontent.com/in/15368?v=4",
    ] {
        assert_eq!(allowed_picture(url), Some(url), "{url}");
    }
    for url in [
        "http://avatars.githubusercontent.com/u/1001?v=4",
        "https://avatars.githubusercontent.com",
        "https://avatars.githubusercontent.com?v=4",
        "https://AVATARS.githubusercontent.com/u/1",
        "https://avatars.githubusercontent.com.evil.example/u/1",
        "https://evil.example/avatars.githubusercontent.com/u/1",
        "https://someone@avatars.githubusercontent.com/u/1",
        "https://avatars.githubusercontent.com:443/u/1",
        "https://avatars.githubusercontent.com/u/e?email=ada%40example.invalid&s=64",
        "https://avatars.githubusercontent.com/u/e?email=ada@example.invalid",
        "https://avatars.githubusercontent.com/u/e?EMAIL=x",
        "https://avatars.githubusercontent.com/u/1#x",
        "https://avatars.githubusercontent.com/u/1 x",
        "https://avatars.githubusercontent.com/u/1\"onerror=",
        "https://avatars.githubusercontent.com/u/ü",
        "https://github.com/ada.png",
        "data:image/png;base64,AAAA",
        "javascript:alert(1)",
        "",
    ] {
        assert_eq!(allowed_picture(url), None, "{url}");
    }
    assert_eq!(AVATAR_HOST, "avatars.githubusercontent.com");
}

#[test]
fn a_synthetic_picture_is_a_data_address_of_its_own() {
    let one = synthetic_picture("ada-l");
    assert!(one.starts_with("data:image/svg+xml,%3Csvg"), "{one}");
    assert_eq!(one, synthetic_picture("ada-l"));
    assert!(!one.contains(['#', '<', '>', '"', ' ']), "{one}");
    assert!(!one.contains("http:") || one.contains("http://www.w3.org/2000/svg"));
    let colours: HashSet<String> = ["ada-l", "grace-h", "claude", "x", "y", "z"]
        .iter()
        .map(|login| synthetic_picture(login))
        .collect();
    assert!(colours.len() > 1);
}

#[test]
fn addresses_and_commit_ids_are_made_sound_before_use() {
    assert_eq!(
        address_key(" Ada@Example.Invalid "),
        Some("ada@example.invalid".into())
    );
    for bad in ["", "ada", "a b@example.invalid", "a\n@x", &"a@".repeat(150)] {
        assert_eq!(address_key(bad), None, "{bad}");
    }
    assert_eq!(commit_id(A), Some(A));
    assert_eq!(commit_id(&"a".repeat(64)), Some("a".repeat(64).as_str()));
    for bad in [
        "",
        "abc",
        &A.to_uppercase(),
        &format!("{}\")", &A[..38]),
        "--all",
    ] {
        assert_eq!(commit_id(bad), None, "{bad}");
    }
    let asked = wanted(&[CommitAvatarAsk {
        email: "Ada@example.invalid".into(),
        commits: vec![
            "HEAD".into(),
            A.into(),
            "--output=/tmp/x".into(),
            B.into(),
            C.into(),
            A.into(),
            B.into(),
            C.into(),
        ],
    }]);
    assert_eq!(asked[0].key.as_deref(), Some("ada@example.invalid"));
    assert_eq!(asked[0].commits, [A, B, C, A, B]);
}

// The file.

fn entry(login: Option<&str>, id: u32, asked_at: i64) -> Entry {
    Entry {
        login: login.map(str::to_owned),
        url: login.map(|_| picture_of(id)),
        asked_at,
    }
}

fn write_file(dir: &Path, people: &[(&str, Entry)]) {
    let file = CacheFile {
        version: VERSION,
        people: people
            .iter()
            .map(|(key, entry)| ((*key).to_owned(), entry.clone()))
            .collect(),
    };
    std::fs::write(dir.join(CACHE_FILE), serde_json::to_string(&file).unwrap()).unwrap();
}

const DAY: i64 = 24 * 60 * 60;

#[test]
fn entries_last_as_long_as_they_should() {
    let now = 1_800_000_000;
    let known = entry(Some("ada-l"), 1, now - 6 * DAY);
    assert!(known.fresh(now) && known.kept(now));
    let older = entry(Some("ada-l"), 1, now - 8 * DAY);
    assert!(
        !older.fresh(now) && older.kept(now),
        "stands in when asking fails"
    );
    assert!(!entry(Some("ada-l"), 1, now - 31 * DAY).kept(now));
    let unknown = entry(None, 0, now - DAY / 2);
    assert!(unknown.fresh(now));
    assert!(!entry(None, 0, now - 2 * DAY).kept(now));
    // What each gives the page.
    assert!(matches!(
        answer(Some(&older), now),
        CommitAvatar::Picture { .. }
    ));
    assert_eq!(answer(Some(&unknown), now), CommitAvatar::Unknown);
    assert_eq!(
        answer(Some(&entry(None, 0, now - 2 * DAY)), now),
        CommitAvatar::NotAsked
    );
    assert_eq!(answer(None, now), CommitAvatar::NotAsked);
}

#[test]
fn the_file_keeps_only_sound_entries_and_reads_damage_as_empty() {
    let scratch = scratch();
    let dir = &scratch.path;
    let now = now_secs();
    write_file(
        dir,
        &[
            ("ada@example.invalid", entry(Some("ada-l"), 1, now - DAY)),
            ("edsger@example.invalid", entry(None, 0, now - 60)),
            ("old@example.invalid", entry(None, 0, now - 3 * DAY)),
            ("Upper@example.invalid", entry(None, 0, now)),
            (
                "elsewhere@example.invalid",
                Entry {
                    login: Some("x".into()),
                    url: Some("https://example.com/x.png".into()),
                    asked_at: now,
                },
            ),
            (
                "half@example.invalid",
                Entry {
                    login: Some("x".into()),
                    url: None,
                    asked_at: now,
                },
            ),
            ("future@example.invalid", entry(None, 0, now + 10 * DAY)),
        ],
    );
    let read = read_file(&dir.join(CACHE_FILE), now);
    let mut keys: Vec<&str> = read.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["ada@example.invalid", "edsger@example.invalid"]);

    for damage in [
        &b""[..],
        b"{",
        b"\xff\xfe",
        b"{\"version\": 2, \"people\": {}}",
        b"{\"version\": 1}",
        b"[]",
    ] {
        std::fs::write(dir.join(CACHE_FILE), damage).unwrap();
        assert!(read_file(&dir.join(CACHE_FILE), now).is_empty());
    }
    // Damaged, it is written whole again with the next answer.
    let avatars = Avatars::new(dir);
    let mut learnt = HashMap::new();
    learnt.insert(
        "grace@example.invalid".to_owned(),
        entry(Some("grace-h"), 2, now),
    );
    avatars.save(learnt, now);
    let again = read_file(&dir.join(CACHE_FILE), now);
    assert_eq!(again.len(), 1);
    assert!(again.contains_key("grace@example.invalid"));
    // No temporary file is left behind.
    let names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        names.iter().all(|name| !name.ends_with(".tmp")),
        "{names:?}"
    );
}

#[test]
fn two_processes_writing_keep_each_others_entries() {
    let scratch = scratch();
    let now = now_secs();
    let first = Avatars::new(&scratch.path);
    let second = Avatars::new(&scratch.path);
    first.save(
        HashMap::from([(
            "ada@example.invalid".to_owned(),
            entry(Some("ada-l"), 1, now),
        )]),
        now,
    );
    second.save(
        HashMap::from([("grace@example.invalid".to_owned(), entry(None, 0, now))]),
        now,
    );
    // The newer of two entries for one address wins, whichever process wrote last.
    first.save(
        HashMap::from([(
            "grace@example.invalid".to_owned(),
            entry(Some("grace-h"), 2, now - 60),
        )]),
        now,
    );
    let read = read_file(&scratch.path.join(CACHE_FILE), now);
    assert_eq!(read.len(), 2);
    assert_eq!(read["ada@example.invalid"].login.as_deref(), Some("ada-l"));
    assert_eq!(read["grace@example.invalid"].login, None);
}

#[test]
fn the_file_keeps_the_most_recently_asked() {
    let mut people: HashMap<String, Entry> = (0..MOST_ENTRIES + 100)
        .map(|n| {
            (
                format!("p{n}@example.invalid"),
                entry(None, 0, 1_800_000_000 - i64::try_from(n).unwrap()),
            )
        })
        .collect();
    prune(&mut people, 1_800_000_000);
    assert_eq!(people.len(), MOST_ENTRIES);
    assert!(people.contains_key("p0@example.invalid"));
    assert!(people.contains_key(&format!("p{}@example.invalid", MOST_ENTRIES - 1)));
    assert!(!people.contains_key(&format!("p{MOST_ENTRIES}@example.invalid")));
}

// Asking, with a fake gh.

/// A fake gh under the scratch folder: records its arguments and what it got on stdin, and
/// answers `api graphql` from `commits/<id>.json` (null for a commit without one), or prints
/// `out` when there is one; exits with `code` (0 without).
struct FakeGh {
    dir: PathBuf,
    program: PathBuf,
}

impl FakeGh {
    fn new(scratch: &Scratch) -> Self {
        let dir = scratch.path.join("fake-gh");
        std::fs::create_dir_all(dir.join("commits")).unwrap();
        let program = dir.join("gh");
        std::fs::write(
            &program,
            r#"#!/bin/sh
dir="$(cd "$(dirname "$0")" && pwd)"
{ for a in "$@"; do printf '%s\0' "$a"; done; printf '\n'; } >> "$dir/calls"
body="$(cat)"
printf '%s\n' "$body" >> "$dir/requests"
if [ -f "$dir/out" ]; then cat "$dir/out"; exit "$(cat "$dir/code" 2>/dev/null || echo 0)"; fi
printf '{"data":{"repository":{'
sep=""
for oid in $(printf '%s' "$body" | grep -oE 'c[0-9a-f]{40}:' | sed -e 's/^c//' -e 's/:$//' | sort -u); do
  if [ -f "$dir/commits/$oid.json" ]; then answer="$(cat "$dir/commits/$oid.json")"; else answer=null; fi
  printf '%s"c%s":%s' "$sep" "$oid" "$answer"
  sep=","
done
printf '}}}\n'
exit "$(cat "$dir/code" 2>/dev/null || echo 0)"
"#,
        )
        .unwrap();
        let mut permissions = std::fs::metadata(&program).unwrap().permissions();
        std::os::unix::fs::PermissionsExt::set_mode(&mut permissions, 0o755);
        std::fs::set_permissions(&program, permissions).unwrap();
        Self { dir, program }
    }

    fn knows(&self, commit: &str, people: &[serde_json::Value]) {
        std::fs::write(
            self.dir.join("commits").join(format!("{commit}.json")),
            commit_answer(people).to_string(),
        )
        .unwrap();
    }

    fn calls(&self) -> Vec<Vec<String>> {
        std::fs::read_to_string(self.dir.join("calls"))
            .unwrap_or_default()
            .lines()
            .map(|line| {
                line.split('\0')
                    .filter(|arg| !arg.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .collect()
    }

    fn requests(&self) -> Vec<serde_json::Value> {
        std::fs::read_to_string(self.dir.join("requests"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    /// The commits each request asked about.
    fn asked(&self) -> Vec<Vec<String>> {
        self.requests()
            .iter()
            .map(|request| {
                let query = request["query"].as_str().unwrap();
                let mut ids: Vec<String> = query
                    .split("object(oid:\"")
                    .skip(1)
                    .map(|rest| rest[..40].to_owned())
                    .collect();
                ids.sort();
                ids
            })
            .collect()
    }

    fn context(&self) -> Context {
        Context {
            gh: Some(self.program.clone()),
            ..Context::default()
        }
    }
}

/// Commits everything with an author of its own and `message`; returns the commit.
fn commit_by(repo: &Path, name: &str, email: &str, message: &str) -> String {
    write(repo, "file.txt", message);
    git(repo, &["add", "--all"]);
    git_with(
        repo,
        &[
            ("GIT_AUTHOR_NAME", OsStr::new(name)),
            ("GIT_AUTHOR_EMAIL", OsStr::new(email)),
        ],
        &["commit", "--quiet", "--message", message],
    );
    git(repo, &["rev-parse", "HEAD"]).trim().to_owned()
}

const AGENT: &str = "Claude <noreply@anthropic.com>";

struct Sample {
    app: PathBuf,
    /// Pushed (on origin/main), newest last.
    ada: String,
    grace: String,
    edsger: String,
    /// Not pushed: by Ada, with 张三 as co-author.
    local: String,
}

/// `app`, whose origin is named as acme/tool on github.com (its pushes go to a local bare
/// repository): three commits pushed (Ada's; Grace's with the agent as co-author; Edsger's),
/// then one of Ada's with a co-author no pushed commit names, not pushed.
fn github_sample(scratch: &Scratch) -> Sample {
    let origin = scratch.path.join("origin.git");
    git(
        &scratch.path,
        &["init", "--quiet", "--bare", &path_text(&origin)],
    );
    let app = scratch.path.join("app");
    std::fs::create_dir_all(&app).unwrap();
    git(&app, &["init", "--quiet"]);
    git(&app, &["config", "maintenance.auto", "false"]);
    git(&app, &["config", "gc.auto", "0"]);
    git(&app, &["remote", "add", "origin", &path_text(&origin)]);
    let ada = commit_by(&app, "Ada Lovelace", "ada@example.invalid", "One");
    let grace = commit_by(
        &app,
        "Grace Hopper",
        "grace@example.invalid",
        &format!("Two\n\nCo-authored-by: {AGENT}"),
    );
    let edsger = commit_by(&app, "Edsger Dijkstra", "edsger@example.invalid", "Three");
    git(&app, &["push", "--quiet", "-u", "origin", "main"]);
    git(
        &app,
        &[
            "remote",
            "set-url",
            "origin",
            "https://github.com/acme/tool.git",
        ],
    );
    git(
        &app,
        &["remote", "set-url", "--push", "origin", &path_text(&origin)],
    );
    let local = commit_by(
        &app,
        "Ada Lovelace",
        "ada@example.invalid",
        "Four\n\nCo-authored-by: 张三 <zhang@example.invalid>",
    );
    Sample {
        app,
        ada,
        grace,
        edsger,
        local,
    }
}

fn ask(email: &str, commits: &[&str]) -> CommitAvatarAsk {
    CommitAvatarAsk {
        email: email.into(),
        commits: commits.iter().map(|id| (*id).to_owned()).collect(),
    }
}

fn by_address(answers: &[CommitAvatarAnswer]) -> HashMap<String, CommitAvatar> {
    answers
        .iter()
        .map(|answer| (answer.email.clone(), answer.avatar.clone()))
        .collect()
}

/// Every file under `.git` with its size and modification time.
fn git_files(repo: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
    fn walk(folder: &Path, into: &mut BTreeMap<PathBuf, (u64, SystemTime)>) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let entry = entry.unwrap();
            let metadata = entry.metadata().unwrap();
            if metadata.is_dir() {
                walk(&entry.path(), into);
            } else {
                into.insert(entry.path(), (metadata.len(), metadata.modified().unwrap()));
            }
        }
    }
    let mut files = BTreeMap::new();
    walk(&repo.join(".git"), &mut files);
    files
}

fn is_picture(avatar: &CommitAvatar, wanted: &str) -> bool {
    matches!(avatar, CommitAvatar::Picture { login, url }
        if login == wanted && url.starts_with("data:image/svg+xml,"))
}

#[test]
fn people_are_asked_about_by_pushed_commit_and_kept_by_address() {
    let scratch = scratch();
    let sample = github_sample(&scratch);
    let gh = FakeGh::new(&scratch);
    gh.knows(
        &sample.ada,
        &[node("ada@example.invalid", Some(("ada-l", 1001)))],
    );
    gh.knows(
        &sample.grace,
        &[
            node("grace@example.invalid", Some(("grace-h", 1002))),
            node("noreply@anthropic.com", Some(("claude", 1003))),
        ],
    );
    gh.knows(&sample.edsger, &[node("edsger@example.invalid", None)]);
    let data = scratch.path.join("data");
    let avatars = Avatars::new(&data);
    let before = git_files(&sample.app);
    let asks = [
        // Named only by a commit not pushed: found through a pushed one of theirs.
        ask("Ada@Example.Invalid", &[&sample.local]),
        ask("grace@example.invalid", &[&sample.grace]),
        // The agent goes the same way.
        ask("noreply@anthropic.com", &[&sample.grace]),
        // GitHub has no account for this address.
        ask("edsger@example.invalid", &[]),
        // No pushed commit names them: GitHub cannot be asked.
        ask("zhang@example.invalid", &[&sample.local]),
        ask("not an address", &[&sample.ada]),
    ];
    let answers = by_address(&avatars.lookup(&gh.context(), &sample.app, &asks));
    assert!(
        is_picture(&answers["Ada@Example.Invalid"], "ada-l"),
        "{answers:?}"
    );
    assert!(is_picture(&answers["grace@example.invalid"], "grace-h"));
    assert!(is_picture(&answers["noreply@anthropic.com"], "claude"));
    assert_eq!(answers["edsger@example.invalid"], CommitAvatar::Unknown);
    assert_eq!(answers["zhang@example.invalid"], CommitAvatar::NotAsked);
    assert_eq!(answers["not an address"], CommitAvatar::NotAsked);

    // One request, for the three pushed commits, holding no address.
    let calls = gh.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert_eq!(
        calls[0],
        [
            "api",
            "graphql",
            "--hostname=github.com",
            "--method=POST",
            "--input=-"
        ]
    );
    let mut pushed = vec![
        sample.ada.clone(),
        sample.grace.clone(),
        sample.edsger.clone(),
    ];
    pushed.sort();
    assert_eq!(gh.asked(), [pushed]);
    let request = std::fs::read_to_string(gh.dir.join("requests")).unwrap();
    assert!(!request.contains('@'), "{request}");
    assert!(!request.contains(&sample.local));

    // Asked again: answered from what was kept, without gh; the one nothing names is looked for
    // again only once the remote moves.
    let again = by_address(&avatars.lookup(&gh.context(), &sample.app, &asks));
    assert_eq!(again, answers);
    assert_eq!(gh.calls().len(), 1);
    {
        let state = locked(&avatars.state);
        let looked: Vec<&str> = state.looked.keys().map(|(_, key)| key.as_str()).collect();
        assert_eq!(looked, ["zhang@example.invalid"]);
    }

    // Another process (or the next launch) reads them from the file.
    let next = Avatars::new(&data);
    let read = by_address(&next.lookup(
        &gh.context(),
        &sample.app,
        &[
            ask("ada@example.invalid", &[]),
            ask("edsger@example.invalid", &[]),
        ],
    ));
    assert!(is_picture(&read["ada@example.invalid"], "ada-l"));
    assert_eq!(read["edsger@example.invalid"], CommitAvatar::Unknown);
    assert_eq!(gh.calls().len(), 1);
    let file = std::fs::read_to_string(data.join(CACHE_FILE)).unwrap();
    assert!(file.contains("ada-l") && !file.contains("data:"), "{file}");

    // Asking only read the repository.
    assert_eq!(git_files(&sample.app), before);
}

#[test]
fn commits_go_to_github_in_batches() {
    let scratch = scratch();
    let sample = github_sample(&scratch);
    // 120 more pushed commits, each by someone else.
    let mut stream = String::new();
    let mut emails = Vec::new();
    for n in 0..120 {
        let email = format!("p{n}@example.invalid");
        let message = format!("Change {n}\n");
        let _ = write!(
            stream,
            "commit refs/remotes/origin/main\nauthor P{n} <{email}> {} +0000\ncommitter P{n} <{email}> {} +0000\ndata {}\n{message}",
            1_700_000_000 + n,
            1_700_000_000 + n,
            message.len()
        );
        if n == 0 {
            let _ = writeln!(stream, "from {}", sample.edsger);
        }
        stream.push('\n');
        emails.push(email);
    }
    let mut importer = Command::new("git")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .arg("-C")
        .arg(&sample.app)
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    importer
        .stdin
        .take()
        .unwrap()
        .write_all(stream.as_bytes())
        .unwrap();
    assert!(importer.wait().unwrap().success());
    let ids: Vec<String> = git(
        &sample.app,
        &["rev-list", "--max-count=120", "refs/remotes/origin/main"],
    )
    .lines()
    .map(str::to_owned)
    .collect();
    let gh = FakeGh::new(&scratch);
    let asks: Vec<CommitAvatarAsk> = ids
        .iter()
        .enumerate()
        .map(|(n, id)| ask(&format!("p{}@example.invalid", 119 - n), &[id]))
        .collect();
    for (n, id) in ids.iter().enumerate() {
        gh.knows(
            id,
            &[node(
                &format!("p{}@example.invalid", 119 - n),
                Some((&format!("p{n}"), 2000 + u32::try_from(n).unwrap())),
            )],
        );
    }
    let answers =
        Avatars::new(&scratch.path.join("data")).lookup(&gh.context(), &sample.app, &asks);
    assert!(
        answers
            .iter()
            .all(|answer| matches!(answer.avatar, CommitAvatar::Picture { .. }))
    );
    let sizes: Vec<usize> = gh.asked().iter().map(Vec::len).collect();
    assert_eq!(sizes, [50, 50, 20]);
    assert!(
        gh.requests()
            .iter()
            .all(|request| !request.to_string().contains('@'))
    );
    assert_eq!(emails.len(), 120);
}

#[test]
fn a_repository_not_on_github_never_runs_gh() {
    let scratch = scratch();
    let sample = github_sample(&scratch);
    git(
        &sample.app,
        &[
            "remote",
            "set-url",
            "origin",
            &path_text(&scratch.path.join("origin.git")),
        ],
    );
    let gh = FakeGh::new(&scratch);
    let answers = Avatars::new(&scratch.path.join("data")).lookup(
        &gh.context(),
        &sample.app,
        &[ask("ada@example.invalid", &[&sample.ada])],
    );
    assert_eq!(answers[0].avatar, CommitAvatar::NotAsked);
    assert!(gh.calls().is_empty());
}

#[test]
fn when_gh_fails_nothing_is_kept_and_it_is_not_run_again_for_a_while() {
    for (code, out) in [
        ("1", "error connecting to api.github.com\n"),
        // Not logged in.
        ("4", ""),
        // An answer too long to be kept whole: only its end is read.
        (
            "0",
            &format!(
                "{{\"data\":{{\"repository\":{{\"c{A}\":{}}}}}}}",
                "x".repeat(300 * 1024)
            ),
        ),
    ] {
        let scratch = scratch();
        let sample = github_sample(&scratch);
        let gh = FakeGh::new(&scratch);
        std::fs::write(gh.dir.join("out"), out).unwrap();
        std::fs::write(gh.dir.join("code"), code).unwrap();
        let data = scratch.path.join("data");
        let avatars = Avatars::new(&data);
        let asks = [ask("ada@example.invalid", &[&sample.ada])];
        let answers = avatars.lookup(&gh.context(), &sample.app, &asks);
        assert_eq!(answers[0].avatar, CommitAvatar::NotAsked, "exit {code}");
        assert_eq!(gh.calls().len(), 1);
        assert!(!data.join(CACHE_FILE).exists());
        let again = avatars.lookup(&gh.context(), &sample.app, &asks);
        assert_eq!(again[0].avatar, CommitAvatar::NotAsked);
        assert_eq!(gh.calls().len(), 1, "cooling down after exit {code}");
    }
}

#[test]
fn a_kept_picture_stands_in_when_asking_again_fails() {
    let scratch = scratch();
    let sample = github_sample(&scratch);
    let gh = FakeGh::new(&scratch);
    std::fs::write(gh.dir.join("out"), "").unwrap();
    std::fs::write(gh.dir.join("code"), "1").unwrap();
    let data = scratch.path.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let now = now_secs();
    write_file(
        &data,
        &[(
            "ada@example.invalid",
            entry(Some("ada-l"), 1001, now - 10 * DAY),
        )],
    );
    let answers = Avatars::new(&data).lookup(
        &gh.context(),
        &sample.app,
        &[ask("ada@example.invalid", &[&sample.ada])],
    );
    assert_eq!(gh.calls().len(), 1, "no longer fresh: asked again");
    assert!(is_picture(&answers[0].avatar, "ada-l"));
}

#[test]
fn a_commit_github_does_not_have_is_not_asked_about_again() {
    let scratch = scratch();
    let sample = github_sample(&scratch);
    let gh = FakeGh::new(&scratch);
    // No answer file for Ada's commit: GitHub answers null for it.
    let avatars = Avatars::new(&scratch.path.join("data"));
    let asks = [ask("ada@example.invalid", &[&sample.ada])];
    assert_eq!(
        avatars.lookup(&gh.context(), &sample.app, &asks)[0].avatar,
        CommitAvatar::NotAsked
    );
    assert_eq!(gh.asked(), [vec![sample.ada.clone()]]);
    assert_eq!(
        avatars.lookup(&gh.context(), &sample.app, &asks)[0].avatar,
        CommitAvatar::NotAsked
    );
    assert_eq!(gh.calls().len(), 1);
}

#[test]
fn a_gh_outside_the_temporary_folder_never_runs() {
    let scratch = scratch();
    let sample = github_sample(&scratch);
    let context = Context {
        gh: Some(PathBuf::from("/opt/homebrew/bin/gh")),
        ..Context::default()
    };
    let answers = Avatars::new(&scratch.path.join("data")).lookup(
        &context,
        &sample.app,
        &[ask("ada@example.invalid", &[&sample.ada])],
    );
    assert_eq!(answers[0].avatar, CommitAvatar::NotAsked);
}

#[test]
fn the_remotes_newest_commits_are_looked_through_for_a_person() {
    let scratch = scratch();
    let sample = github_sample(&scratch);
    let wanted: HashSet<String> = [
        "ada@example.invalid",
        "noreply@anthropic.com",
        "zhang@example.invalid",
    ]
    .map(str::to_owned)
    .into();
    let found = scan(
        &Context::default(),
        &sample.app,
        "origin",
        &wanted,
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(found.len(), 2, "{found:?}");
    assert_eq!(found["ada@example.invalid"], sample.ada);
    // As a co-author, by git's reading of the trailer.
    assert_eq!(found["noreply@anthropic.com"], sample.grace);
    // A commit passed over is not found again.
    let skip: HashSet<String> = [sample.grace.clone()].into();
    let found = scan(&Context::default(), &sample.app, "origin", &wanted, &skip).unwrap();
    assert!(!found.contains_key("noreply@anthropic.com"));
    // A remote name git would read as a pattern is not used.
    assert!(
        scan(
            &Context::default(),
            &sample.app,
            "orig*",
            &wanted,
            &HashSet::new()
        )
        .unwrap()
        .is_empty()
    );
}
