//! Pictures of the people commits name (authors and `Co-authored-by` co-authors), as GitHub
//! has them, through the user's own `gh`.
//!
//! Asked by commit, never by address: one `gh api graphql` request names the repository and a
//! batch of commit ids, and GitHub answers with the people each commit names and, for each, the
//! account it matched the address to (`Commit.authors`, `GitActor.user`). **No address is ever
//! sent to anyone**: the request holds the repository's owner and name and commit ids, nothing
//! else (a test checks), and nothing else is asked (no Gravatar). Agents go the same way: an
//! agent's address GitHub matches to an account gets that account's picture.
//!
//! Only commits on the github.com remote's tracking refs are asked about: GitHub cannot know one
//! that was never pushed. A person whom only unpushed commits name is looked for among the
//! remote's newest [`SCAN_COMMITS`] commits (their author and co-authors, as git reads them);
//! found there, that commit is asked about instead.
//!
//! What GitHub says is kept by address (lower case) in a file of the app's data folder
//! ([`CACHE_FILE`]), never in the database (the development build and the installed release
//! share it, and a schema change would lock the older one out). It is a cache: lost or damaged,
//! it is read as empty and GitHub is asked again. An account found is kept [`KNOWN_FOR`], an
//! address GitHub matched to none [`UNKNOWN_FOR`]; "could not ask" is never kept.
//!
//! The page draws a picture from the address the core gives it, which is GitHub's own and is
//! only ever on [`AVATAR_HOST`]. In offline mode (tests, self-tests) a synthetic picture made
//! here stands in for it, so nothing is loaded from outside there.
//!
//! Read-only for the repository: `remote -v`, `rev-list`, `for-each-ref` and `log`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::fs::File;
use std::hash::{Hash, Hasher};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::git::{self, GitError};
use crate::github::{self, GitHubRepository};
use crate::guard;
use crate::operations::Context;
use crate::process::{self, Ended, Invocation};

/// The one host a picture's address may be on: GitHub's avatars (`User.avatarUrl`). Anything
/// else GitHub gives is taken as "no picture". A content security policy that limits images
/// would allow `https://avatars.githubusercontent.com` and nothing more for these.
pub const AVATAR_HOST: &str = "avatars.githubusercontent.com";
/// The file in the app's data folder that keeps what GitHub said, by address.
pub const CACHE_FILE: &str = "avatars.json";
/// Taken while the file is read, merged and written again, so that two processes (the
/// development build and the installed app) do not lose each other's entries.
const LOCK_FILE: &str = "avatars.lock";
/// The file's format; a file of another version is read as empty.
const VERSION: u32 = 1;

/// How long an account found for an address is used without asking again. Accounts and their
/// pictures rarely change, and a picture's address is the account's (by its id), so GitHub's
/// newest picture is what loads whatever its age.
pub const KNOWN_FOR: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// How long a found account still stands in when asking again fails (no network, gh logged
/// out); after that it is dropped.
const KEPT_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// How long "GitHub matched this address to no account" stands: shorter, because adding the
/// address to an account is what someone does after seeing their commits without a picture.
pub const UNKNOWN_FOR: Duration = Duration::from_secs(24 * 60 * 60);
/// The most addresses the file keeps (the most recently asked). A person works with some
/// hundreds of people at most; a few thousand entries are a few hundred KiB.
pub const MOST_ENTRIES: usize = 2000;
/// A file larger than this is not read (it cannot be one this code wrote).
const MOST_FILE_BYTES: u64 = 4 * 1024 * 1024;

/// Commits named in one request. With [`AUTHORS`] people each the answer stays well inside what
/// `process` keeps of a program's output (256 KiB): about 50 × 21 × 130 bytes at worst.
pub const BATCH: usize = 50;
/// People asked for per commit: the author and the 20 co-authors a commit carries at most
/// (`commits::MOST_CO_AUTHORS`).
const AUTHORS: u32 = 21;
/// The picture's size GitHub is asked for, in pixels: the largest face is 24 px, drawn at 2×.
const PICTURE_SIZE: u32 = 64;
/// How long one request may take.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// After a request fails (no gh, not logged in, no network), the repository's addresses are
/// answered "could not ask" for this long without running gh again.
const COOL_DOWN: Duration = Duration::from_secs(2 * 60);
/// A commit GitHub did not have (or answered with an error for) is not asked about again for
/// this long: it may be pushed meanwhile.
const MISSING_FOR: Duration = Duration::from_secs(10 * 60);
/// How many of the remote's newest commits are looked through for one naming a person only
/// unpushed commits name.
pub const SCAN_COMMITS: u32 = 2000;
/// The most addresses one call answers, and the most commits it takes for each.
const MOST_ASKS: usize = 200;
const MOST_OFFERED: usize = 5;
/// An address longer than this is not one (as `commits` cuts names and addresses).
const MOST_ADDRESS_CHARS: usize = 200;

/// A person the page wants a picture of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitAvatarAsk {
    /// Their address as a commit names them (compared whatever its case).
    pub email: String,
    /// Full ids of commits on screen that name them, newest first: asked about when GitHub can
    /// have them. May be empty.
    pub commits: Vec<String>,
}

/// What is known of a person's picture.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum CommitAvatar {
    /// GitHub matched the address to this account. `url` is what the page draws: GitHub's
    /// address on [`AVATAR_HOST`], or in offline mode a synthetic picture (`data:`).
    Picture { login: String, url: String },
    /// GitHub was asked and matched the address to no account.
    Unknown,
    /// Nothing could be asked: no github.com remote, no gh or not logged in, no commit of theirs
    /// GitHub can have, the request failed. Never kept; asking again may answer.
    NotAsked,
}

/// The answer for one address, as the page asked it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitAvatarAnswer {
    pub email: String,
    pub avatar: CommitAvatar,
}

/// What the file keeps for one address: an account (its login and picture), or none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    login: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    /// When GitHub said so, in seconds since 1970.
    asked_at: i64,
}

impl Entry {
    fn account(&self) -> Option<(&str, &str)> {
        Some((self.login.as_deref()?, self.url.as_deref()?))
    }

    /// Whether it is still to be used at `now`: an account for [`KEPT_FOR`] (fresh for
    /// [`KNOWN_FOR`]), no account for [`UNKNOWN_FOR`].
    fn kept(&self, now: i64) -> bool {
        let limit = if self.account().is_some() {
            KEPT_FOR
        } else {
            UNKNOWN_FOR
        };
        age(self.asked_at, now) < seconds(limit)
    }

    /// Whether it answers without asking GitHub again.
    fn fresh(&self, now: i64) -> bool {
        let limit = if self.account().is_some() {
            KNOWN_FOR
        } else {
            UNKNOWN_FOR
        };
        age(self.asked_at, now) < seconds(limit)
    }

    /// Whether the file may hold it: a login and an allowed address together, or neither, and
    /// a time not far in the future (a clock set wrong once must not keep it forever).
    fn sound(&self, now: i64) -> bool {
        let account = match (&self.login, &self.url) {
            (Some(login), Some(url)) => sound_login(login) && allowed_picture(url).is_some(),
            (None, None) => true,
            _ => false,
        };
        account && self.asked_at <= now.saturating_add(seconds(UNKNOWN_FOR))
    }
}

fn seconds(duration: Duration) -> i64 {
    i64::try_from(duration.as_secs()).unwrap_or(i64::MAX)
}

fn age(asked_at: i64, now: i64) -> i64 {
    now.saturating_sub(asked_at).max(0)
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX)
        })
}

#[derive(Debug, Serialize, Deserialize)]
struct CacheFile {
    version: u32,
    people: BTreeMap<String, Entry>,
}

/// An address as the cache keys it: trimmed, lower case. `None` for anything that is not an
/// address (no `@`, white space or control characters, too long).
fn address_key(email: &str) -> Option<String> {
    let email = email.trim();
    let sound = email.contains('@')
        && email.chars().count() <= MOST_ADDRESS_CHARS
        && !email.chars().any(|c| c.is_whitespace() || c.is_control());
    sound.then(|| email.to_lowercase())
}

/// A full commit id (SHA-1 or SHA-256), lower-case hex only: what may go into the query.
fn commit_id(id: &str) -> Option<&str> {
    ((id.len() == 40 || id.len() == 64)
        && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
    .then_some(id)
}

/// A login as GitHub's are (letters, digits and `-`), leniently: it is only ever shown.
fn sound_login(login: &str) -> bool {
    !login.is_empty()
        && login.len() <= 100
        && login
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '[' | ']'))
}

/// `url` when it is a picture's address the page may load: https, on [`AVATAR_HOST`] exactly
/// (no user, no port), with a path, nothing a page or a shell could read otherwise, and no
/// address in it (GitHub's picture for an address no account has carries the address; loading
/// it would send it to GitHub again).
#[must_use]
pub fn allowed_picture(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://")?;
    let (host, path) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    let lower = url.to_ascii_lowercase();
    let sound = host == AVATAR_HOST
        && path.starts_with('/')
        && url.len() <= 300
        && !url.contains(['@', '#', '"', '\'', '\\', '<', '>', '`', '{', '}', '|', '^'])
        && !lower.contains("%40")
        && !lower.contains("email")
        && !url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || !c.is_ascii());
    sound.then_some(url)
}

/// What the page draws for `login`'s picture at `url`: the address itself, which the page
/// loads from [`AVATAR_HOST`]; in offline mode a synthetic picture, so that a test or a
/// self-test never loads anything from outside.
fn picture(login: &str, url: &str) -> String {
    if guard::active() {
        synthetic_picture(login)
    } else {
        url.to_owned()
    }
}

/// A picture made here for `login` (offline mode): a figure on two colours of its own, plainly
/// a picture and not initials, as an SVG `data:` address.
#[must_use]
pub fn synthetic_picture(login: &str) -> String {
    const COLOURS: [(&str, &str); 6] = [
        ("#2f6f8f", "#6fb3d2"),
        ("#7a4fa0", "#b48ad8"),
        ("#2f7d4f", "#73c08f"),
        ("#9a5a1f", "#e0a35f"),
        ("#8f2f4f", "#d77a98"),
        ("#3f4f9a", "#8a9ae0"),
    ];
    let mut hash: u32 = 0x811c_9dc5;
    for byte in login.bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    let (ground, accent) = COLOURS[hash as usize % COLOURS.len()];
    let svg = format!(
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='{ground}'/><path d='M0 64L64 0V64Z' fill='{accent}'/><circle cx='32' cy='25' r='11' fill='#fff'/><path d='M11 64C12 51 21 43 32 43S52 51 53 64Z' fill='#fff'/></svg>"
    );
    let mut url = String::from("data:image/svg+xml,");
    for byte in svg.bytes() {
        if byte.is_ascii_alphanumeric() || b"'/:;=,.-_() ".contains(&byte) {
            if byte == b' ' {
                url.push_str("%20");
            } else {
                url.push(char::from(byte));
            }
        } else {
            let _ = write!(url, "%{byte:02X}");
        }
    }
    url
}

/// What a request found for one commit's people, by address.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Seen {
    Account { login: String, url: String },
    NoAccount,
}

/// What one request found: for each commit asked about, its people, or `None` when GitHub did
/// not have it or answered it with an error (nothing is learnt from it).
type Found = HashMap<String, Option<Vec<(String, Seen)>>>;

/// The request for `commits` of `github`, as `gh api graphql --input -` sends it: the query
/// and its two variables (the repository's owner and name). Each commit is one alias, `c<id>`.
/// The ids must be [`commit_id`]s: they are written into the query.
fn request(github: &GitHubRepository, commits: &[&str]) -> String {
    let mut query =
        String::from("query($owner:String!,$name:String!){repository(owner:$owner,name:$name){");
    for id in commits {
        let _ = write!(
            query,
            "c{id}:object(oid:\"{id}\"){{...on Commit{{authors(first:{AUTHORS}){{nodes{{email user{{login avatarUrl(size:{PICTURE_SIZE})}}}}}}}}}}"
        );
    }
    query.push_str("}}");
    serde_json::json!({
        "query": query,
        "variables": { "owner": github.owner, "name": github.name },
    })
    .to_string()
}

/// Reads GitHub's answer to [`request`] for `commits`. A commit missing from the answer, null
/// (GitHub has no such commit) or named in an error is `None`; a person without an address or
/// one that is not an address is left out; one whose account is missing or whose picture is not
/// an [`allowed_picture`] has [`Seen::NoAccount`].
///
/// # Errors
/// Fails when the text is not JSON or has no repository in its data (not found, not visible).
fn parse_answer(text: &str, commits: &[&str]) -> Result<Found, String> {
    let value: serde_json::Value = serde_json::from_str(text)
        .map_err(|error| format!("gh printed something that is not JSON: {error}"))?;
    let repository = value
        .get("data")
        .and_then(|data| data.get("repository"))
        .filter(|repository| repository.is_object())
        .ok_or_else(|| match first_error(&value) {
            Some(message) => format!("GitHub answered: {message}"),
            None => "GitHub's answer has no repository in it".to_owned(),
        })?;
    // Aliases an error names (`path: ["repository", "c<id>", …]`): what came back for them may
    // be partial (a person without their account), so nothing is learnt from them.
    let erred: HashSet<&str> = value
        .get("errors")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|error| error.get("path")?.as_array()?.get(1)?.as_str())
        .collect();
    let mut found = Found::new();
    for id in commits {
        let alias = format!("c{id}");
        let nodes = (!erred.contains(alias.as_str()))
            .then(|| repository.get(&alias))
            .flatten()
            .and_then(|commit| commit.get("authors")?.get("nodes")?.as_array());
        let people = nodes.map(|nodes| {
            nodes
                .iter()
                .filter_map(|node| {
                    let email = address_key(node.get("email")?.as_str()?)?;
                    let account = node.get("user").and_then(|user| {
                        let login = user.get("login")?.as_str()?;
                        let url = allowed_picture(user.get("avatarUrl")?.as_str()?)?;
                        sound_login(login).then(|| Seen::Account {
                            login: login.to_owned(),
                            url: url.to_owned(),
                        })
                    });
                    Some((email, account.unwrap_or(Seen::NoAccount)))
                })
                .collect()
        });
        found.insert((*id).to_owned(), people);
    }
    Ok(found)
}

fn first_error(value: &serde_json::Value) -> Option<String> {
    let message = value
        .get("errors")?
        .as_array()?
        .first()?
        .get("message")?
        .as_str()?;
    Some(message.chars().take(300).collect())
}

/// Asks GitHub about `commits` (at most [`BATCH`]) of `github` with gh, run in `folder`.
///
/// gh prints GraphQL's answer and exits 1 when it holds errors, so what it printed is read
/// whatever its exit code; only an answer without data is a failure.
fn ask_github(
    context: &Context,
    folder: &Path,
    github: &GitHubRepository,
    commits: &[&str],
) -> Result<Found, String> {
    let mut command = github::gh_command(context, folder)?;
    command.args([
        "api",
        "graphql",
        "--hostname=github.com",
        "--method=POST",
        "--input=-",
    ]);
    let finished = process::run(
        Invocation {
            command,
            input: Some(request(github, commits).into_bytes()),
            timeout: READ_TIMEOUT,
            cancel: None,
        },
        &mut |_| {},
    )
    .map_err(|error| format!("could not run gh: {error}"))?;
    match finished.ended {
        Ended::TimedOut => Err(format!(
            "gh did not answer within {} s",
            READ_TIMEOUT.as_secs()
        )),
        Ended::Cancelled => Err("stopped".to_owned()),
        Ended::Exited(_) if finished.code() == Some(4) => {
            Err("gh is not logged in to GitHub".to_owned())
        }
        Ended::Exited(_) => parse_answer(&String::from_utf8_lossy(&finished.stdout), commits)
            .map_err(|problem| {
                if finished.succeeded() {
                    problem
                } else {
                    format!("gh failed: {}", finished.words())
                }
            }),
    }
}

/// A remote name gitool will put after `--remotes=` (where git reads `*?[` as a pattern).
fn sound_remote(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '*' | '?' | '[' | '\\'))
}

/// Of `ids`, those the remote's tracking refs have (`refs/remotes/<remote>/*`). One `rev-list`:
/// it lists what the ids reach that the remote does not.
fn on_remote(
    context: &Context,
    repo: &Path,
    ids: &[&str],
    remote: &str,
) -> Result<HashSet<String>, GitError> {
    let remotes = format!("--remotes={remote}");
    let mut args: Vec<&str> = vec!["rev-list", "--ignore-missing"];
    args.extend(ids.iter().copied());
    args.extend(["--not", remotes.as_str(), "--"]);
    let raw = git::output_in(context.environment(), repo, &args)?;
    let missing: HashSet<&str> = std::str::from_utf8(&raw)
        .unwrap_or_default()
        .lines()
        .collect();
    Ok(ids
        .iter()
        .filter(|id| !missing.contains(**id))
        .map(|id| (*id).to_owned())
        .collect())
}

/// A text that changes whenever the remote's tracking refs move: "found no commit naming this
/// address" stands until a fetch brings new ones. `None` when the remote has none.
fn remote_tips(context: &Context, repo: &Path, remote: &str) -> Result<Option<u64>, GitError> {
    let prefix = format!("refs/remotes/{remote}/");
    let raw = git::output_in(
        context.environment(),
        repo,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)",
            &prefix,
        ],
    )?;
    if raw.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    let mut hasher = std::hash::DefaultHasher::new();
    raw.hash(&mut hasher);
    Ok(Some(hasher.finish()))
}

/// For each of `wanted` (address keys), the newest of the remote's newest [`SCAN_COMMITS`]
/// commits that names them, as its author (`%ae`, the address as written, no mailmap: GitHub
/// matches the address as written) or in a `Co-authored-by` trailer (read by git); commits in
/// `skip` are passed over. Read-only.
///
/// # Errors
/// Fails when git fails.
pub fn scan(
    context: &Context,
    repo: &Path,
    remote: &str,
    wanted: &HashSet<String>,
    skip: &HashSet<String>,
) -> Result<HashMap<String, String>, GitError> {
    let mut found = HashMap::new();
    if wanted.is_empty() || !sound_remote(remote) {
        return Ok(found);
    }
    let remotes = format!("--remotes={remote}");
    let count = format!("--max-count={SCAN_COMMITS}");
    let raw = git::output_in(
        context.environment(),
        repo,
        &[
            "log",
            "--no-color",
            "--no-show-signature",
            "-z",
            &count,
            "--format=%H%x00%ae%x00%(trailers:key=Co-authored-by,unfold,valueonly)",
            &remotes,
            "--",
        ],
    )?;
    let mut fields: Vec<&[u8]> = raw.split(|byte| *byte == 0).collect();
    if fields.last().is_some_and(|last| last.is_empty()) {
        fields.pop();
    }
    for record in fields.as_chunks::<3>().0 {
        let id = String::from_utf8_lossy(record[0]);
        let id = id.trim();
        if skip.contains(id) || commit_id(id).is_none() {
            continue;
        }
        let author = String::from_utf8_lossy(record[1]);
        let trailers = String::from_utf8_lossy(record[2]);
        let named = std::iter::once(author.to_string()).chain(
            trailers
                .lines()
                .map(|value| crate::commits::person_from(value).email),
        );
        for email in named {
            if let Some(key) = address_key(&email)
                && wanted.contains(&key)
                && !found.contains_key(&key)
            {
                found.insert(key, id.to_owned());
            }
        }
        if found.len() == wanted.len() {
            break;
        }
    }
    Ok(found)
}

/// One address the page asked about, made sound.
#[derive(Debug)]
struct Wanted {
    /// As the page asked it: the answer gives it back.
    email: String,
    key: Option<String>,
    commits: Vec<String>,
}

fn wanted(asks: &[CommitAvatarAsk]) -> Vec<Wanted> {
    asks.iter()
        .take(MOST_ASKS)
        .map(|ask| Wanted {
            email: ask.email.clone(),
            key: address_key(&ask.email),
            commits: ask
                .commits
                .iter()
                .filter_map(|id| commit_id(id))
                .take(MOST_OFFERED)
                .map(str::to_owned)
                .collect(),
        })
        .collect()
}

/// What is known in memory, and what this process remembers about asking.
#[derive(Debug, Default)]
struct State {
    people: HashMap<String, Entry>,
    /// The file's length and modification time when last read or written: read again when they
    /// change (another process wrote it).
    read: Option<(u64, Option<SystemTime>)>,
    /// When asking failed, by repository.
    cooling: HashMap<String, Instant>,
    /// When GitHub had no such commit, by repository and commit.
    missing: HashMap<(String, String), Instant>,
    /// The remote's tips when no commit naming an address was found, by repository and address.
    looked: HashMap<(String, String), u64>,
}

/// The pictures of commits' people: what GitHub said, kept in memory and in [`CACHE_FILE`], and
/// how to ask it. One for the app; asks are made one at a time.
#[derive(Debug)]
pub struct Avatars {
    dir: PathBuf,
    state: Mutex<State>,
    asking: Mutex<()>,
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The file's entries the cache may use at `now`; empty when it is missing, too large, not
/// JSON, of another version.
fn read_file(path: &Path, now: i64) -> HashMap<String, Entry> {
    let Ok(metadata) = std::fs::metadata(path) else {
        return HashMap::new();
    };
    if metadata.len() > MOST_FILE_BYTES {
        return HashMap::new();
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    match serde_json::from_str::<CacheFile>(&text) {
        Ok(file) if file.version == VERSION => file
            .people
            .into_iter()
            .filter(|(key, entry)| {
                address_key(key).as_deref() == Some(key.as_str())
                    && entry.sound(now)
                    && entry.kept(now)
            })
            .collect(),
        _ => HashMap::new(),
    }
}

fn stamp(path: &Path) -> Option<(u64, Option<SystemTime>)> {
    let metadata = std::fs::metadata(path).ok()?;
    Some((metadata.len(), metadata.modified().ok()))
}

/// Puts `from` into `into`, the more recently asked entry winning.
fn merge(into: &mut HashMap<String, Entry>, from: HashMap<String, Entry>) {
    for (key, entry) in from {
        match into.get(&key) {
            Some(kept) if kept.asked_at >= entry.asked_at => {}
            _ => {
                into.insert(key, entry);
            }
        }
    }
}

/// Leaves out what is no longer kept at `now`, and all but the [`MOST_ENTRIES`] most recently
/// asked.
fn prune(people: &mut HashMap<String, Entry>, now: i64) {
    people.retain(|_, entry| entry.kept(now));
    if people.len() > MOST_ENTRIES {
        let mut ordered: Vec<(String, Entry)> = people.drain().collect();
        ordered.sort_by(|a, b| b.1.asked_at.cmp(&a.1.asked_at).then_with(|| a.0.cmp(&b.0)));
        people.extend(ordered.into_iter().take(MOST_ENTRIES));
    }
}

impl Avatars {
    /// Pictures kept in `dir` (the app's data folder). Reads and writes nothing yet.
    #[must_use]
    pub fn new(dir: &Path) -> Self {
        Self {
            dir: dir.to_path_buf(),
            state: Mutex::new(State::default()),
            asking: Mutex::new(()),
        }
    }

    fn file(&self) -> PathBuf {
        self.dir.join(CACHE_FILE)
    }

    /// Reads the file again when it changed since it was last read or written.
    fn refresh(&self, state: &mut State, now: i64) {
        let file = self.file();
        let current = stamp(&file);
        if current.is_some() && current != state.read {
            merge(&mut state.people, read_file(&file, now));
            state.read = current;
        }
    }

    /// Writes `learnt` into the file, merged with what it holds now (another process may have
    /// written since), as a new file put in place of the old one: a write cut short leaves the
    /// old one whole. Nothing is written when the lock cannot be had within a second (the other
    /// process is writing); the entries stay in memory.
    fn save(&self, learnt: HashMap<String, Entry>, now: i64) {
        let mut state = locked(&self.state);
        merge(&mut state.people, learnt);
        prune(&mut state.people, now);
        if std::fs::create_dir_all(&self.dir).is_err() {
            return;
        }
        let Ok(lock) = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.dir.join(LOCK_FILE))
        else {
            return;
        };
        let started = Instant::now();
        while lock.try_lock().is_err() {
            if started.elapsed() > Duration::from_secs(1) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let file = self.file();
        let mut people = read_file(&file, now);
        merge(&mut people, std::mem::take(&mut state.people));
        prune(&mut people, now);
        let text = serde_json::to_string(&CacheFile {
            version: VERSION,
            people: people.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        });
        state.people = people;
        let Ok(text) = text else {
            return;
        };
        let temporary = self
            .dir
            .join(format!("{CACHE_FILE}.{}.tmp", std::process::id()));
        let written = File::create(&temporary).and_then(|mut out| {
            out.write_all(text.as_bytes())?;
            out.sync_all()
        });
        if written.is_ok() && std::fs::rename(&temporary, &file).is_ok() {
            if let Ok(dir) = File::open(&self.dir) {
                let _ = dir.sync_all();
            }
            state.read = stamp(&file);
        } else {
            let _ = std::fs::remove_file(&temporary);
        }
        drop(lock);
    }

    /// What is known of each asked address, asking GitHub first about those not known (or no
    /// longer fresh) when it can. Never fails: what could not be asked is
    /// [`CommitAvatar::NotAsked`].
    #[must_use]
    pub fn lookup(
        &self,
        context: &Context,
        repo: &Path,
        asks: &[CommitAvatarAsk],
    ) -> Vec<CommitAvatarAnswer> {
        let wanted = wanted(asks);
        let _one_at_a_time = locked(&self.asking);
        let now = now_secs();
        let pending: Vec<&Wanted> = {
            let mut state = locked(&self.state);
            self.refresh(&mut state, now);
            wanted
                .iter()
                .filter(|want| {
                    want.key.as_ref().is_some_and(|key| {
                        !state.people.get(key).is_some_and(|entry| entry.fresh(now))
                    })
                })
                .collect()
        };
        if !pending.is_empty() {
            self.ask(context, repo, &pending, now);
        }
        let state = locked(&self.state);
        wanted
            .iter()
            .map(|want| CommitAvatarAnswer {
                email: want.email.clone(),
                avatar: answer(want.key.as_ref().and_then(|key| state.people.get(key)), now),
            })
            .collect()
    }

    /// Asks GitHub about `pending` in `repo` and keeps what it says. Gives up quietly (cooling
    /// down) when it cannot.
    fn ask(&self, context: &Context, repo: &Path, pending: &[&Wanted], now: i64) {
        let repo_key = repo.to_string_lossy().into_owned();
        {
            let mut state = locked(&self.state);
            state.cooling.retain(|_, since| since.elapsed() < COOL_DOWN);
            state
                .missing
                .retain(|_, since| since.elapsed() < MISSING_FOR);
            if state.cooling.contains_key(&repo_key) {
                return;
            }
        }
        let Some((remote, github)) = github::remotes_of(context, repo)
            .ok()
            .and_then(|remotes| github::remote_for(&remotes))
            .filter(|(remote, _)| sound_remote(remote))
        else {
            return;
        };
        let missing: HashSet<String> = locked(&self.state)
            .missing
            .keys()
            .filter(|(repository, _)| *repository == repo_key)
            .map(|(_, id)| id.clone())
            .collect();
        let mut offered: Vec<&str> = Vec::new();
        for want in pending {
            for id in &want.commits {
                if !missing.contains(id) && !offered.contains(&id.as_str()) {
                    offered.push(id);
                }
            }
        }
        let pushed = if offered.is_empty() {
            HashSet::new()
        } else {
            on_remote(context, repo, &offered, &remote).unwrap_or_default()
        };
        let mut chosen: Vec<String> = Vec::new();
        let mut left: Vec<&Wanted> = Vec::new();
        for want in pending {
            if want.commits.iter().any(|id| chosen.contains(id)) {
                continue;
            }
            match want.commits.iter().find(|id| pushed.contains(*id)) {
                Some(id) => chosen.push(id.clone()),
                None => left.push(want),
            }
        }
        if !left.is_empty() {
            self.look_for(
                context,
                repo,
                &repo_key,
                &remote,
                &left,
                &missing,
                &mut chosen,
            );
        }
        let mut learnt: HashMap<String, Entry> = HashMap::new();
        for batch in chosen.chunks(BATCH) {
            let ids: Vec<&str> = batch.iter().map(String::as_str).collect();
            match ask_github(context, repo, &github, &ids) {
                Ok(found) => {
                    let mut state = locked(&self.state);
                    for (id, people) in found {
                        let Some(people) = people else {
                            state.missing.insert((repo_key.clone(), id), Instant::now());
                            continue;
                        };
                        for (key, seen) in people {
                            let entry = match seen {
                                Seen::Account { login, url } => Entry {
                                    login: Some(login),
                                    url: Some(url),
                                    asked_at: now,
                                },
                                Seen::NoAccount => Entry {
                                    login: None,
                                    url: None,
                                    asked_at: now,
                                },
                            };
                            learnt.insert(key, entry);
                        }
                    }
                }
                Err(_) => {
                    locked(&self.state)
                        .cooling
                        .insert(repo_key.clone(), Instant::now());
                    break;
                }
            }
        }
        if !learnt.is_empty() {
            self.save(learnt, now);
        }
    }

    /// Finds, among the remote's newest commits, one naming each of `left` (passing over those
    /// looked for since the remote last moved), and adds it to `chosen`.
    #[allow(clippy::too_many_arguments)]
    fn look_for(
        &self,
        context: &Context,
        repo: &Path,
        repo_key: &str,
        remote: &str,
        left: &[&Wanted],
        missing: &HashSet<String>,
        chosen: &mut Vec<String>,
    ) {
        let Ok(Some(tips)) = remote_tips(context, repo, remote) else {
            return;
        };
        let keys: HashSet<String> = {
            let state = locked(&self.state);
            left.iter()
                .filter_map(|want| want.key.clone())
                .filter(|key| state.looked.get(&(repo_key.to_owned(), key.clone())) != Some(&tips))
                .collect()
        };
        if keys.is_empty() {
            return;
        }
        let Ok(found) = scan(context, repo, remote, &keys, missing) else {
            return;
        };
        let mut state = locked(&self.state);
        for key in keys {
            match found.get(&key) {
                Some(id) => {
                    if !chosen.contains(id) {
                        chosen.push(id.clone());
                    }
                }
                None => {
                    state.looked.insert((repo_key.to_owned(), key), tips);
                }
            }
        }
    }
}

/// The answer an entry gives at `now`.
fn answer(entry: Option<&Entry>, now: i64) -> CommitAvatar {
    let Some(entry) = entry.filter(|entry| entry.kept(now)) else {
        return CommitAvatar::NotAsked;
    };
    match entry.account() {
        Some((login, url)) => CommitAvatar::Picture {
            login: login.to_owned(),
            url: picture(login, url),
        },
        None => CommitAvatar::Unknown,
    }
}

#[cfg(test)]
mod tests;
