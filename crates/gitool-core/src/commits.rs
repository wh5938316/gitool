//! A branch's commits, a page at a time: what it has that the base does not, the
//! history it shares with the base (asked for separately), or a branch's whole history (the
//! base's own list, or any branch of a repository without a base).
//!
//! Read-only: every git call goes through `git.rs` (`--no-optional-locks`), and none of them
//! writes anything (`log`, `rev-list`, `merge-base`, `for-each-ref`, `config --get-regexp`,
//! `remote`, `hash-object` without `-w`). A test checks that nothing under `.git` changes.
//!
//! Never the whole history: a page is one `git log --skip --max-count` in git's own order
//! (newest first by date, streamed as it walks), so the first page of a repository with a
//! hundred thousand commits costs what the first page of a small one does.
//!
//! A page's size does not grow with what the commits say: subjects, names and the start of
//! each message are cut to a fixed length, and so is the number of co-authors; the whole
//! message of one commit is asked for on its own ([`details`]).
//!
//! Trailers (`Co-authored-by: …`, `Signed-off-by: …` at a message's end) are read by git
//! itself, in the same `git log` (`%(trailers…)`), never guessed at here: which paragraph is a
//! trailer block, what a key is, how a folded value goes on, and the configuration that changes
//! any of it (`trailer.*`) are git's.

use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::branch;
use crate::git::{self, GitError};

/// Commits on a page unless asked for another number.
pub const PAGE_SIZE: u32 = 50;
/// The most commits one page holds, whatever is asked.
const MAX_PAGE: u32 = 500;
/// A subject longer than this many characters is cut (a row shows one line of it anyway).
const SUBJECT_CHARS: usize = 300;
/// The start of a message's body a row carries, for its hover card: so many lines at most,
/// and so many characters.
const PREVIEW_LINES: usize = 24;
const PREVIEW_CHARS: usize = 1200;
/// An author's name or address longer than this is cut.
const NAME_CHARS: usize = 200;
/// The most of one commit's message [`details`] returns.
const MESSAGE_BYTES: usize = 64 * 1024;
/// The most co-authors a commit carries; the rest are only counted.
const MOST_CO_AUTHORS: usize = 20;
/// The most trailers other than co-authors [`details`] returns, and how much of each.
const MOST_TRAILERS: usize = 50;
const TRAILER_KEY_CHARS: usize = 100;
const TRAILER_VALUE_CHARS: usize = 1000;
/// The trailer that names a co-author (git matches keys whatever their case).
const CO_AUTHORED_BY: &str = "Co-authored-by";

/// Which commits a page lists. Branches are named without `refs/heads/`; `base` is a full ref
/// name, as `BaseBranch::ref_name` has it (`refs/remotes/origin/main`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum CommitRange {
    /// What `branch` has that `base` does not (`base..branch`): the branch's own commits.
    Own { branch: String, base: String },
    /// The history `branch` shares with `base`: every commit both reach, from where they
    /// meet (their merge bases) down.
    Shared { branch: String, base: String },
    /// Everything `branch` reaches.
    All { branch: String },
}

impl CommitRange {
    fn branch(&self) -> &str {
        match self {
            Self::Own { branch, .. } | Self::Shared { branch, .. } | Self::All { branch } => branch,
        }
    }
}

/// A person a commit names: its author, or someone a `Co-authored-by` trailer names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitPerson {
    /// As written; may be empty (a trailer with only an address).
    pub name: String,
    /// As written, without the angle brackets; empty when a trailer gives none.
    pub email: String,
    /// Where a picture of them is, when one is known. Nothing in a page fills it: pages are
    /// kept for good, and a picture is asked for by address on its own (see `avatars`), so
    /// that knowing one later changes no page.
    pub avatar_url: Option<String>,
}

impl CommitPerson {
    fn new(name: &str, email: &str) -> Self {
        Self {
            name: cut_chars(name, NAME_CHARS).0,
            email: cut_chars(email, NAME_CHARS).0,
            avatar_url: None,
        }
    }

    /// What tells two people apart: the address whatever its case, or the name without one.
    fn identity(&self) -> String {
        if self.email.is_empty() {
            format!("name\u{0}{}", self.name)
        } else {
            self.email.to_lowercase()
        }
    }
}

/// One trailer of a commit's message, as git reads it (a folded value on one line).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitTrailer {
    /// As written (`Signed-off-by`, `Refs`), never translated.
    pub key: String,
    pub value: String,
}

/// One commit as a row shows it, with what its hover card needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitSummary {
    /// The full id.
    pub id: String,
    /// Its parents' full ids: none for a root commit, two or more for a merge.
    pub parents: Vec<String>,
    /// More than one parent.
    pub merge: bool,
    pub author: CommitPerson,
    /// The people its `Co-authored-by` trailers name, in their order: each once (by address
    /// whatever its case, or by name when there is no address), never the author, at most 20.
    pub co_authors: Vec<CommitPerson>,
    /// How many more co-authors the trailers name than `co_authors` holds.
    pub co_authors_left_out: u32,
    /// When it was written, in seconds since 1970.
    #[ts(type = "number")]
    pub author_time: i64,
    /// When it was committed (differs after a rebase or an amend), in seconds since 1970.
    #[ts(type = "number")]
    pub commit_time: i64,
    /// The message's first paragraph on one line (as `git log --format=%s` has it).
    pub subject: String,
    /// The subject was longer than this and was cut.
    pub subject_cut: bool,
    /// The start of the rest of the message, after the subject's paragraph and without the
    /// trailers git finds at its end (as [`CommitDetails::body`]): empty when there are only
    /// trailers.
    pub body_preview: String,
    /// That body is longer than `body_preview`; [`details`] has it whole.
    pub body_cut: bool,
    /// The branch's push target (see [`PushTarget`]) does not have it. Always false when the
    /// page has no push target.
    pub unpushed: bool,
}

/// What "not pushed" is measured against: where a push of the branch would go, as the push
/// operation's preview decides it (`operations::inspect`'s `push_state`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PushTarget {
    pub kind: PushTargetKind,
    /// As shown: `origin/feat/x`, `origin`, or `any remote`.
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PushTargetKind {
    /// The branch follows its own name on a remote, which is there as last fetched: a commit
    /// is pushed when that branch has it.
    Upstream,
    /// The branch was not pushed yet (no upstream, or one of another name such as
    /// `origin/main`, or a local branch), or its upstream is gone: its first push goes to this
    /// remote, and a commit is pushed when any of that remote's branches has it.
    Remote,
    /// No remote can be chosen (several, none called origin, no `remote.pushDefault`): a
    /// commit is pushed when any remote's branch has it.
    AnyRemote,
}

/// A page of commits, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitPage {
    pub commits: Vec<CommitSummary>,
    /// How many commits of the range come before this page.
    pub skip: u32,
    /// The range has more after this page.
    pub has_more: bool,
    /// What `unpushed` is measured against; `None` when the repository has no remote (then
    /// nothing is marked).
    pub pushed_to: Option<PushTarget>,
}

/// One commit, for its own view: as a row has it, and its whole message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitDetails {
    pub summary: CommitSummary,
    /// The message as written, trailers and all, at most 64 KiB of it (what "Copy message"
    /// copies).
    pub message: String,
    pub message_cut: bool,
    /// The message after its subject's paragraph, without the trailers git finds at its end:
    /// what is shown as the message's text. Lines of the trailer block that are no trailer
    /// (a `(cherry picked from commit …)` line, a line of prose git counted in the block) are
    /// kept, as its last paragraph. At most 64 KiB.
    pub body: String,
    /// The trailers other than `Co-authored-by` (those are `summary.co_authors`), in their
    /// order, at most 50.
    pub trailers: Vec<CommitTrailer>,
    /// What `summary.unpushed` was measured against, when a branch was named.
    pub pushed_to: Option<PushTarget>,
}

/// Refuses a branch name git could read as an option or that no branch can have.
fn checked_branch(name: &str) -> Result<&str, GitError> {
    let bad = name.is_empty()
        || name.starts_with('-')
        || name.chars().any(|c| c.is_whitespace() || c.is_control())
        || name.contains("..");
    if bad {
        return Err(GitError::Invalid(format!(
            "{name:?} is not a branch name gitool will pass to git"
        )));
    }
    Ok(name)
}

/// Fields of a commit in `git log -z`, NUL between them; `-z` ends each commit with one more.
/// A message cannot hold a NUL (git ends it there), so the fields line up. Before the message,
/// three readings of its trailers by git:
/// - the values of its `Co-authored-by` trailers (`key=` matches the key whatever its case and
///   leaves the other trailers out; `unfold` puts a folded value on one line), a line each;
/// - the trailer block as written (`%(trailers)`: the block's lines as they are, the lines git
///   counts in the block that are no trailer among them);
/// - the block read item by item (a line each: a trailer as its key, US, and its unfolded value;
///   a line of the block that is no trailer as it is).
///
/// The list and one commit's view read the same fields: a row's preview of the body leaves the
/// trailers out as the view's body does.
const LOG_FORMAT: &str = "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%(trailers:key=Co-authored-by,unfold,valueonly)%x00%(trailers)%x00%(trailers:only=no,unfold,key_value_separator=%x1f)%x00%B";
const LOG_FIELDS: usize = 10;

/// `git log` arguments that keep its output what [`LOG_FORMAT`] says whatever the user's
/// configuration: no colour, no signature check printed between commits.
const LOG_ARGS: [&str; 4] = ["log", "--no-color", "--no-show-signature", "-z"];

/// One commit as `git log` printed it, its message whole.
struct Logged {
    summary: CommitSummary,
    message: String,
    /// What follows the subject's paragraph, without the trailers ([`body_of`]), whole.
    body: String,
    /// Its trailers other than co-authors.
    trailers: Vec<CommitTrailer>,
}

fn cut_chars(text: &str, limit: usize) -> (String, bool) {
    match text.char_indices().nth(limit) {
        Some((at, _)) => (text[..at].to_owned(), true),
        None => (text.to_owned(), false),
    }
}

/// A line with nothing on it but white space (a `\r` included), as git's `is_blank_line`.
fn blank(line: &str) -> bool {
    line.trim().is_empty()
}

/// The subject (the first paragraph, its lines joined by spaces, as `%s` makes it) and the
/// rest of the message. A paragraph ends at a line with nothing but white space on it, as in
/// git, so a message written with CRLF splits where one written with LF does.
fn split_message(message: &str) -> (String, &str) {
    let mut lines = message.split_inclusive('\n').peekable();
    let mut at = 0;
    while let Some(line) = lines.next_if(|line| blank(line)) {
        at += line.len();
    }
    let mut subject: Vec<&str> = Vec::new();
    for line in lines.by_ref() {
        at += line.len();
        if blank(line) {
            break;
        }
        subject.push(line.trim());
    }
    (
        subject.join(" "),
        message[at..].trim_matches(['\n', '\r', ' ', '\t']),
    )
}

/// A person as a trailer names them, `Name <address>`: the name is what comes before the
/// first `<`, the address what is between it and the next `>`. Without both brackets the whole
/// value is the name.
pub(crate) fn person_from(value: &str) -> CommitPerson {
    let value = value.trim();
    if let Some(open) = value.find('<')
        && let Some(close) = value[open..].find('>')
    {
        return CommitPerson::new(value[..open].trim(), value[open + 1..open + close].trim());
    }
    CommitPerson::new(value, "")
}

/// The co-authors `values` (one trailer value a line, as [`LOG_FORMAT`] has them) name, each
/// once and never `author`; at most [`MOST_CO_AUTHORS`] of them, and how many more there are.
fn co_authors(values: &str, author: &CommitPerson) -> (Vec<CommitPerson>, u32) {
    let mut seen: HashSet<String> = HashSet::from([author.identity()]);
    let mut people = Vec::new();
    let mut left_out: u32 = 0;
    for value in values.lines() {
        let person = person_from(value);
        if (person.name.is_empty() && person.email.is_empty()) || !seen.insert(person.identity()) {
            continue;
        }
        if people.len() < MOST_CO_AUTHORS {
            people.push(person);
        } else {
            left_out = left_out.saturating_add(1);
        }
    }
    (people, left_out)
}

/// The trailer block read item by item ([`LOG_FORMAT`]): its trailers other than
/// co-authors (at most [`MOST_TRAILERS`], each cut), and its lines that are no trailer.
///
/// An item is a trailer when it has a US with a key before it (git's keys are letters, digits
/// and `-`; a folded value is on one line, so no item spans two).
fn block_items(items: &str) -> (Vec<CommitTrailer>, Vec<&str>) {
    let mut trailers = Vec::new();
    let mut stray = Vec::new();
    for item in items.lines() {
        match item.split_once('\u{1f}') {
            Some((key, value)) if !key.is_empty() && !key.contains(char::is_whitespace) => {
                if key.eq_ignore_ascii_case(CO_AUTHORED_BY) || trailers.len() >= MOST_TRAILERS {
                    continue;
                }
                trailers.push(CommitTrailer {
                    key: cut_chars(key, TRAILER_KEY_CHARS).0,
                    value: cut_chars(value.trim(), TRAILER_VALUE_CHARS).0,
                });
            }
            _ => {
                if !blank(item) {
                    stray.push(item.trim_end());
                }
            }
        }
    }
    (trailers, stray)
}

/// The text a commit's view shows of `message`: what follows the subject's paragraph, without
/// the trailer block `block` (as `%(trailers)` printed it), and with the block's lines that
/// are no trailer (`stray`) put back as its last paragraph. The block is taken away only when
/// it is exactly the end of the message, starting a line; otherwise nothing is.
fn body_of(message: &str, block: &str, stray: &[&str]) -> String {
    let (_, rest) = split_message(message);
    // Trimmed as `rest` is, so that their ends compare.
    let block = block.trim_end_matches(['\n', '\r', ' ', '\t']);
    let start = rest.len().checked_sub(block.len());
    let head = match start {
        Some(start)
            if !block.is_empty()
                && rest.ends_with(block)
                && (start == 0 || rest[..start].ends_with('\n')) =>
        {
            rest[..start].trim_end()
        }
        _ => return rest.to_owned(),
    };
    match (head.is_empty(), stray.is_empty()) {
        (_, true) => head.to_owned(),
        (true, false) => stray.join("\n"),
        (false, false) => format!("{head}\n\n{}", stray.join("\n")),
    }
}

/// `text` cut to at most `limit` bytes, on a character's boundary.
fn cut_bytes(text: String, limit: usize) -> (String, bool) {
    if text.len() <= limit {
        return (text, false);
    }
    let mut at = limit;
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    (text[..at].to_owned(), true)
}

/// The start of a body: so many lines, so many characters.
fn preview(body: &str) -> (String, bool) {
    let mut lines = body.lines();
    let kept: Vec<&str> = lines.by_ref().take(PREVIEW_LINES).collect();
    let more_lines = lines.next().is_some();
    let (text, more_chars) = cut_chars(&kept.join("\n"), PREVIEW_CHARS);
    (text, more_lines || more_chars)
}

/// Reads `git log` output in [`LOG_FORMAT`]. Text that is not UTF-8 (an author's name in
/// Latin-1, an old message) is decoded with replacement characters rather than failing.
fn parse_log(raw: &[u8]) -> Result<Vec<Logged>, GitError> {
    let count = LOG_FIELDS;
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let mut fields: Vec<&[u8]> = raw.split(|byte| *byte == 0).collect();
    // The NUL that ends the last commit leaves an empty piece after it.
    if fields.last().is_some_and(|last| last.is_empty()) {
        fields.pop();
    }
    if !fields.len().is_multiple_of(count) {
        return Err(GitError::Unparsed(format!(
            "git log printed {} fields, not a multiple of {count}",
            fields.len()
        )));
    }
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    fields
        .chunks(count)
        .map(|record| {
            let id = text(record[0]).trim_start_matches('\n').to_owned();
            if id.len() < 40 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(GitError::Unparsed(format!("{id:?} is not a commit id")));
            }
            let parents: Vec<String> = text(record[1])
                .split_whitespace()
                .map(str::to_owned)
                .collect();
            let message = text(record[count - 1]);
            let (subject, _) = split_message(&message);
            let (subject, subject_cut) = cut_chars(&subject, SUBJECT_CHARS);
            let items = text(record[8]);
            let (trailers, stray) = block_items(&items);
            let body = body_of(&message, &text(record[7]), &stray);
            let (body_preview, body_cut) = preview(&body);
            let author = CommitPerson::new(&text(record[2]), &text(record[3]));
            let (co_authors, co_authors_left_out) = co_authors(&text(record[6]), &author);
            Ok(Logged {
                summary: CommitSummary {
                    merge: parents.len() > 1,
                    id,
                    parents,
                    author,
                    co_authors,
                    co_authors_left_out,
                    author_time: text(record[4]).trim().parse().unwrap_or(0),
                    commit_time: text(record[5]).trim().parse().unwrap_or(0),
                    subject,
                    subject_cut,
                    body_preview,
                    body_cut,
                    unpushed: false,
                },
                message: message.trim_end().to_owned(),
                body,
                trailers,
            })
        })
        .collect()
}

/// What follows `git log` to list `range`; `None` when it has no commits (two histories that
/// share nothing have no shared part).
fn range_args(repo: &Path, range: &CommitRange) -> Result<Option<Vec<String>>, GitError> {
    let branch_ref = format!("refs/heads/{}", checked_branch(range.branch())?);
    Ok(Some(match range {
        CommitRange::All { .. } => vec![branch_ref],
        CommitRange::Own { base, .. } => {
            vec![format!("{}..{branch_ref}", git::checked_revision(base)?)]
        }
        CommitRange::Shared { base, .. } => {
            let args = [
                "merge-base",
                "--all",
                git::checked_revision(base)?,
                &branch_ref,
            ];
            let output = git::status(repo, &args)?;
            match output.status.code() {
                Some(0) => {}
                // Nothing in common.
                Some(1) => return Ok(None),
                _ => return Err(git::failed(&args, &output.status, &output.stderr)),
            }
            let bases: Vec<String> = String::from_utf8_lossy(&output.stdout)
                .split_whitespace()
                .map(str::to_owned)
                .collect();
            if bases.is_empty() {
                return Ok(None);
            }
            bases
        }
    }))
}

/// A page of `range`: `count` commits (at most 500) after the first `skip`, newest first, each
/// marked when the branch's push target does not have it.
///
/// # Errors
/// Fails when git cannot be run or reports an error (a branch or base that does not exist),
/// when a name could be read as an option, or when git prints something this cannot read.
pub fn page(
    repo: &Path,
    range: &CommitRange,
    skip: u32,
    count: u32,
) -> Result<CommitPage, GitError> {
    let count = count.clamp(1, MAX_PAGE);
    let pushed = push_compare(repo, checked_branch(range.branch())?)?;
    let Some(revisions) = range_args(repo, range)? else {
        return Ok(CommitPage {
            commits: Vec::new(),
            skip,
            has_more: false,
            pushed_to: pushed.map(|compare| compare.target),
        });
    };
    let skip_arg = format!("--skip={skip}");
    // One more than asked: whether there is a next page, without counting the range.
    let count_arg = format!("--max-count={}", count + 1);
    let mut args: Vec<&str> = LOG_ARGS.to_vec();
    args.extend([LOG_FORMAT, skip_arg.as_str(), count_arg.as_str()]);
    args.extend(revisions.iter().map(String::as_str));
    args.push("--");
    let mut logged = parse_log(&git::output(repo, &args)?)?;
    let has_more = logged.len() > count as usize;
    logged.truncate(count as usize);
    let mut commits: Vec<CommitSummary> = logged.into_iter().map(|commit| commit.summary).collect();
    if let Some(compare) = &pushed {
        let ids: Vec<&str> = commits.iter().map(|commit| commit.id.as_str()).collect();
        let unpushed = not_on(repo, &ids, &compare.args)?;
        for commit in &mut commits {
            commit.unpushed = unpushed.contains(&commit.id);
        }
    }
    Ok(CommitPage {
        commits,
        skip,
        has_more,
        pushed_to: pushed.map(|compare| compare.target),
    })
}

/// Of `ids`, those `compare` (what follows `--not`) does not reach. One `rev-list` for the
/// whole page: it walks from the page's commits and stops where the push target's history
/// takes over, so it costs as much as there is unpushed, plus the way down to the page.
fn not_on(repo: &Path, ids: &[&str], compare: &[String]) -> Result<HashSet<String>, GitError> {
    if ids.is_empty() {
        return Ok(HashSet::new());
    }
    let mut args: Vec<&str> = vec!["rev-list"];
    for id in ids {
        args.push(git::checked_revision(id)?);
    }
    args.push("--not");
    args.extend(compare.iter().map(String::as_str));
    args.push("--");
    let raw = git::output(repo, &args)?;
    let wanted: HashSet<&str> = ids.iter().copied().collect();
    Ok(String::from_utf8_lossy(&raw)
        .lines()
        .filter(|line| wanted.contains(line))
        .map(str::to_owned)
        .collect())
}

/// A push target and what follows `--not` to leave out what it has.
struct Compare {
    target: PushTarget,
    args: Vec<String>,
    /// The refs whose tips the marks depend on, for [`list_key`].
    refs: String,
}

/// The repository's remote and branch configuration, keys as git normalises them (section and
/// variable lower case, the subsection as written). `--get-regexp` exits 1 when nothing matches.
fn config(repo: &Path) -> Result<Vec<(String, String)>, GitError> {
    let args = ["config", "-z", "--get-regexp", r"^(remote|branch)\."];
    let output = git::status(repo, &args)?;
    match output.status.code() {
        Some(0) => {}
        Some(1) => return Ok(Vec::new()),
        _ => return Err(git::failed(&args, &output.status, &output.stderr)),
    }
    Ok(git::nul_fields(&output.stdout)
        .map(|entry| match entry.split_once('\n') {
            Some((key, value)) => (key.to_owned(), value.to_owned()),
            None => (entry, String::new()),
        })
        .collect())
}

fn config_value<'a>(config: &'a [(String, String)], key: &str) -> Option<&'a str> {
    config
        .iter()
        .rev()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
}

/// Where a push of `branch` would go, by the push preview's rule (`operations::inspect`,
/// `push_state`): its upstream when that is its own name on a remote (`branch::follows_own_name`)
/// and still there; otherwise a first push's remote: the upstream's remote when the upstream
/// is its own name but gone, else `branch.<b>.pushRemote`, `remote.pushDefault`, `origin`, the
/// only remote. `None` when the repository has no remote at all.
fn push_compare(repo: &Path, name: &str) -> Result<Option<Compare>, GitError> {
    let reference = format!("refs/heads/{name}");
    let raw = git::output(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(upstream)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream:track,nobracket)%00",
            &reference,
        ],
    )?;
    let fields: Vec<String> = raw
        .split(|byte| *byte == 0)
        .map(|field| String::from_utf8_lossy(field).into_owned())
        .collect();
    // A pattern also matches the refs under it (`refs/heads/feat` and `refs/heads/feat/x`):
    // only the exact name counts.
    let record = fields
        .as_chunks::<6>()
        .0
        .iter()
        .find(|record| record[0].trim_start_matches('\n') == reference)
        .ok_or_else(|| GitError::Invalid(format!("there is no branch called {name}")))?;
    let (tracking, shown, remote, merge_ref, track) =
        (&record[1], &record[2], &record[3], &record[4], &record[5]);
    let remote_compare = |remote: &str| Compare {
        target: PushTarget {
            kind: PushTargetKind::Remote,
            name: remote.to_owned(),
        },
        args: vec![format!("--remotes={remote}")],
        refs: format!("refs/remotes/{remote}/"),
    };
    if !tracking.is_empty() && branch::follows_own_name(name, remote, merge_ref) {
        return Ok(Some(if track.trim() == "gone" {
            remote_compare(remote)
        } else {
            Compare {
                target: PushTarget {
                    kind: PushTargetKind::Upstream,
                    name: shown.clone(),
                },
                args: vec![git::checked_revision(tracking)?.to_owned()],
                refs: tracking.clone(),
            }
        }));
    }
    let remotes: Vec<String> = String::from_utf8_lossy(&git::output(repo, &["remote"])?)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect();
    if remotes.is_empty() {
        return Ok(None);
    }
    let config = config(repo)?;
    let configured = config_value(&config, &format!("branch.{name}.pushremote"))
        .or_else(|| config_value(&config, "remote.pushdefault"))
        .map(str::to_owned);
    let chosen = configured.or_else(|| {
        if remotes.iter().any(|remote| remote == "origin") {
            Some("origin".to_owned())
        } else if remotes.len() == 1 {
            Some(remotes[0].clone())
        } else {
            None
        }
    });
    Ok(Some(match chosen {
        Some(remote) if remotes.contains(&remote) => remote_compare(&remote),
        // None chosen, or one configured that does not exist (a push would fail): any remote
        // that has the commit counts.
        _ => Compare {
            target: PushTarget {
                kind: PushTargetKind::AnyRemote,
                name: "any remote".to_owned(),
            },
            args: vec!["--remotes".to_owned()],
            refs: "refs/remotes/".to_owned(),
        },
    }))
}

/// A short text that changes whenever a list of `branch`'s commits may have (the branch moved,
/// the base moved, or a branch of the push target did) and stays the same otherwise; files
/// edited in a checkout never change it. `base` is a full ref name, `None` for the base's own
/// list.
///
/// # Errors
/// Fails when git cannot be run or reports an error, or a name could be read as an option.
pub fn list_key(repo: &Path, branch: &str, base: Option<&str>) -> Result<String, GitError> {
    let name = checked_branch(branch)?;
    let compare = push_compare(repo, name)?;
    let reference = format!("refs/heads/{name}");
    let mut args = vec![
        "for-each-ref",
        "--format=%(refname)%00%(objectname)%00",
        reference.as_str(),
    ];
    if let Some(base) = base {
        args.push(git::checked_revision(base)?);
    }
    if let Some(compare) = &compare {
        args.push(&compare.refs);
    }
    let tips = git::output(repo, &args)?;
    let mut hasher = std::hash::DefaultHasher::new();
    tips.hash(&mut hasher);
    base.hash(&mut hasher);
    compare
        .as_ref()
        .map(|compare| (&compare.target.name, compare.target.kind as u8))
        .hash(&mut hasher);
    Ok(format!("{:016x}", hasher.finish()))
}

/// The commit `id` names, and its parents. Refused when `id` could be read as an option or
/// names no commit (a tree, a blob, nothing).
pub(crate) fn resolve(repo: &Path, id: &str) -> Result<(String, Vec<String>), GitError> {
    let peeled = format!("{}^{{commit}}", git::checked_revision(id)?);
    let args = [
        "rev-list",
        "--parents",
        "--max-count=1",
        peeled.as_str(),
        "--",
    ];
    let output = git::status(repo, &args)?;
    if !output.status.success() {
        return Err(GitError::Invalid(format!(
            "{id} is not a commit here: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut ids = text.split_whitespace().map(str::to_owned);
    let resolved = ids
        .next()
        .ok_or_else(|| GitError::Unparsed(format!("rev-list printed nothing for {id}")))?;
    Ok((resolved, ids.collect()))
}

/// The empty tree's id in this repository (it differs between SHA-1 and SHA-256 ones), what a
/// root commit is compared with. Hashed, not written.
pub(crate) fn empty_tree(repo: &Path) -> Result<String, GitError> {
    let raw = git::output_with_input(repo, &["hash-object", "-t", "tree", "--stdin"], b"")?;
    Ok(String::from_utf8_lossy(&raw).trim().to_owned())
}

/// One commit: as a row has it, with its whole message (64 KiB at most); marked unpushed
/// against `branch`'s push target when a branch is named.
///
/// # Errors
/// Fails when `id` could be read as an option or names no commit, or git fails.
pub fn details(repo: &Path, id: &str, branch: Option<&str>) -> Result<CommitDetails, GitError> {
    let (resolved, _) = resolve(repo, id)?;
    let mut args: Vec<&str> = LOG_ARGS.to_vec();
    args.extend([
        LOG_FORMAT,
        "--max-count=1",
        "--no-walk",
        resolved.as_str(),
        "--",
    ]);
    let mut logged = parse_log(&git::output(repo, &args)?)?;
    let Some(Logged {
        mut summary,
        message,
        body,
        trailers,
    }) = logged.pop()
    else {
        return Err(GitError::Unparsed(format!(
            "git log printed nothing for {id}"
        )));
    };
    let (body, _) = cut_bytes(body, MESSAGE_BYTES);
    let mut pushed_to = None;
    if let Some(branch) = branch
        && let Some(compare) = push_compare(repo, checked_branch(branch)?)?
    {
        summary.unpushed =
            not_on(repo, &[summary.id.as_str()], &compare.args)?.contains(&summary.id);
        pushed_to = Some(compare.target);
    }
    let (message, message_cut) = cut_bytes(message, MESSAGE_BYTES);
    Ok(CommitDetails {
        summary,
        message,
        message_cut,
        body,
        trailers,
        pushed_to,
    })
}

#[cfg(test)]
mod tests;
