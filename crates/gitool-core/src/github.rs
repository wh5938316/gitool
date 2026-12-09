//! GitHub, through the user's own `gh`: which remote is on github.com, the pull requests of a
//! repository, and the gh command every call is built from.
//!
//! gh never prompts, never shows an update notice and never picks a repository on its own:
//! every call names `--repo` explicitly, runs without a terminal (see `process`), and gets
//! the variables in [`quiet_gh`]. In offline mode (tests, self-tests) only a gh under the
//! temporary folder runs (see `guard`).
//!
//! Pull request state is read only when the page asks (a repository opened, an operation
//! done, a manual refresh, the window focused again after [`FOCUS_AFTER`]) and kept in memory
//! ([`PullRequestCache`]), never in the database.

use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::guard;
use crate::operations::{Context, prompt_free};
use crate::process::{self, Ended, Invocation};

/// How many pull requests are read per repository, most recently created first. A branch
/// whose pull request is older than these shows none.
pub const PULL_REQUEST_LIMIT: u32 = 200;
/// How long reading the pull requests may take.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// Regaining focus reads the pull requests again only when they are older than this.
pub const FOCUS_AFTER: Duration = Duration::from_secs(5 * 60);

/// A repository on github.com.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitHubRepository {
    pub owner: String,
    pub name: String,
}

impl GitHubRepository {
    /// As gh's `--repo` takes it, host included so that `GH_HOST` cannot change it.
    #[must_use]
    pub fn repo_argument(&self) -> String {
        format!("github.com/{}/{}", self.owner, self.name)
    }
}

/// The github.com repository a remote URL points at; `None` for any other host (GitHub
/// Enterprise included) or a URL that is not a repository's.
#[must_use]
pub fn repository_of(url: &str) -> Option<GitHubRepository> {
    let url = url.trim();
    let rest = if let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .or_else(|| url.strip_prefix("ssh://"))
        .or_else(|| url.strip_prefix("git://"))
        .or_else(|| url.strip_prefix("git+ssh://"))
        .or_else(|| url.strip_prefix("ssh+git://"))
    {
        // `user@host:port/owner/name`
        let (authority, path) = rest.split_once('/')?;
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(_, host)| host);
        let host = host.split_once(':').map_or(host, |(host, _)| host);
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path.to_owned()
    } else {
        // scp-like: `git@github.com:owner/name.git`
        let (authority, path) = url.split_once(':')?;
        if authority.contains('/') {
            return None;
        }
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(_, host)| host);
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path.to_owned()
    };
    let path = rest.trim_start_matches('/').trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    let valid = |part: &str| {
        !part.is_empty()
            && !part.starts_with('-')
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    (parts.next().is_none() && valid(owner) && valid(name)).then(|| GitHubRepository {
        owner: owner.to_owned(),
        name: name.to_owned(),
    })
}

/// Variables that keep gh from prompting, paging, colouring, showing an update notice or
/// reporting telemetry, and that let nothing in this process's environment pick another
/// host or repository than the one each call names.
pub(crate) fn quiet_gh(command: &mut Command) {
    command
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
        .env("GH_SPINNER_DISABLED", "1")
        .env("GH_TELEMETRY", "false")
        .env("DO_NOT_TRACK", "1")
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0")
        .env("GH_PAGER", "cat")
        .env("GH_EDITOR", "false")
        .env_remove("GH_HOST")
        .env_remove("GH_REPO")
        .env_remove("GH_FORCE_TTY")
        .env_remove("GH_DEBUG")
        .env_remove("DEBUG")
        .env_remove("CLICOLOR_FORCE");
}

/// A gh command running in `folder`, set up like every other: the tool environment's PATH,
/// the offline guard, no prompts. gh runs git itself, so git's no-prompt variables and the
/// offline guard apply to it as well.
///
/// # Errors
/// Fails when there is no gh, or offline mode refuses this one.
pub(crate) fn gh_command(context: &Context, folder: &Path) -> Result<Command, String> {
    let program = context.gh_program()?;
    guard::check_gh(&program)?;
    let mut command = Command::new(&program);
    if let Some(environment) = context.environment() {
        environment.apply(&mut command);
    }
    command.current_dir(folder).env("GIT_TERMINAL_PROMPT", "0");
    prompt_free(&mut command);
    guard::apply_git(&mut command);
    quiet_gh(&mut command);
    Ok(command)
}

/// Where a pull request stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PullRequestState {
    Open,
    Draft,
    Merged,
    Closed,
}

/// A pull request as `gh pr list --json` describes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PullRequest {
    #[ts(type = "number")]
    pub number: u64,
    pub state: PullRequestState,
    pub title: String,
    /// The branch it comes from, on the head repository.
    pub head: String,
    /// The commit its head branch pointed at when GitHub last saw it.
    pub head_commit: String,
    /// The branch it asks to merge into.
    pub base: String,
    pub url: String,
    /// It comes from another repository (a fork), whatever its branch is called.
    pub cross_repository: bool,
    /// ISO 8601, as GitHub gives it.
    pub updated_at: String,
}

/// Reads `gh pr list --json number,state,isDraft,title,headRefName,headRefOid,baseRefName,
/// url,isCrossRepository,updatedAt`. An entry without a number or a known state is left out.
///
/// # Errors
/// Fails when the text is not a JSON list.
pub fn parse_pull_requests(text: &str) -> Result<Vec<PullRequest>, String> {
    let value: serde_json::Value = serde_json::from_str(text)
        .map_err(|error| format!("gh printed something that is not JSON: {error}"))?;
    let list = value
        .as_array()
        .ok_or_else(|| "gh printed JSON that is not a list".to_owned())?;
    let text_of = |entry: &serde_json::Value, key: &str| {
        entry
            .get(key)
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    Ok(list
        .iter()
        .filter_map(|entry| {
            let number = entry.get("number")?.as_u64()?;
            let draft = entry
                .get("isDraft")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let state = match entry.get("state")?.as_str()? {
                "OPEN" if draft => PullRequestState::Draft,
                "OPEN" => PullRequestState::Open,
                "MERGED" => PullRequestState::Merged,
                "CLOSED" => PullRequestState::Closed,
                _ => return None,
            };
            Some(PullRequest {
                number,
                state,
                title: text_of(entry, "title"),
                head: text_of(entry, "headRefName"),
                head_commit: text_of(entry, "headRefOid"),
                base: text_of(entry, "baseRefName"),
                url: text_of(entry, "url"),
                cross_repository: entry
                    .get("isCrossRepository")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
                updated_at: text_of(entry, "updatedAt"),
            })
        })
        .collect())
}

/// The pull request that stands for a branch pushed as `head`: one from this repository
/// (not a fork with a branch of the same name), open or draft before merged before closed,
/// then the most recently updated.
#[must_use]
pub fn pull_request_for<'a>(list: &'a [PullRequest], head: &str) -> Option<&'a PullRequest> {
    let rank = |state: PullRequestState| match state {
        PullRequestState::Open | PullRequestState::Draft => 0,
        PullRequestState::Merged => 1,
        PullRequestState::Closed => 2,
    };
    list.iter()
        .filter(|pull| pull.head == head && !pull.cross_repository)
        .min_by(|a, b| {
            rank(a.state)
                .cmp(&rank(b.state))
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        })
}

/// The open (or draft) pull request for `head`, if there is one.
#[must_use]
pub fn open_pull_request_for<'a>(list: &'a [PullRequest], head: &str) -> Option<&'a PullRequest> {
    pull_request_for(list, head)
        .filter(|pull| matches!(pull.state, PullRequestState::Open | PullRequestState::Draft))
}

/// Pull requests read for one repository, or why they could not be.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositoryPullRequests {
    /// The repository on github.com they were read from, `owner/name`.
    pub github: Option<String>,
    pub pulls: Vec<PullRequest>,
    /// Why there are none to show: no gh, not logged in, no GitHub remote, no network.
    pub problem: Option<String>,
    /// When they were read, in milliseconds since 1970.
    #[ts(type = "number")]
    pub read_at: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

/// The github.com repository pull requests are read from: `origin`'s when it is on
/// github.com, else the first other remote (by name) that is. `remotes` holds name and URL.
#[must_use]
pub fn repository_for(remotes: &[(String, String)]) -> Option<GitHubRepository> {
    remote_for(remotes).map(|(_, github)| github)
}

/// [`repository_for`]'s repository, with the name of the remote it is: what has been fetched
/// from it is under `refs/remotes/<name>/`.
#[must_use]
pub fn remote_for(remotes: &[(String, String)]) -> Option<(String, GitHubRepository)> {
    let mut sorted: Vec<&(String, String)> = remotes.iter().collect();
    sorted.sort_by_key(|(name, _)| (name != "origin", name.clone()));
    sorted
        .iter()
        .find_map(|(name, url)| repository_of(url).map(|github| (name.clone(), github)))
}

/// The repository's remotes, name and fetch URL, as `git remote -v` lists them.
pub(crate) fn remotes_of(
    context: &Context,
    repository: &Path,
) -> Result<Vec<(String, String)>, crate::GitError> {
    let raw = crate::git::output_in(context.environment(), repository, &["remote", "-v"])?;
    Ok(String::from_utf8_lossy(&raw)
        .lines()
        .filter_map(|line| {
            let (name, rest) = line.split_once('\t')?;
            let url = rest.strip_suffix(" (fetch)")?;
            Some((name.to_owned(), url.to_owned()))
        })
        .collect())
}

/// Reads the pull requests of the repository at `repository` with gh. Never fails: what went
/// wrong is the result's `problem`.
#[must_use]
pub fn read_pull_requests(context: &Context, repository: &Path) -> RepositoryPullRequests {
    let mut result = RepositoryPullRequests {
        github: None,
        pulls: Vec::new(),
        problem: None,
        read_at: now_ms(),
    };
    let remotes = match remotes_of(context, repository) {
        Ok(remotes) => remotes,
        Err(error) => {
            result.problem = Some(error.to_string());
            return result;
        }
    };
    let Some(github) = repository_for(&remotes) else {
        result.problem = Some("no remote of this repository is on github.com".to_owned());
        return result;
    };
    result.github = Some(format!("{}/{}", github.owner, github.name));
    match list_pull_requests(context, repository, &github) {
        Ok(pulls) => result.pulls = pulls,
        Err(problem) => result.problem = Some(problem),
    }
    result
}

/// `gh pr list` for `github`, run in `folder`.
fn list_pull_requests(
    context: &Context,
    folder: &Path,
    github: &GitHubRepository,
) -> Result<Vec<PullRequest>, String> {
    let mut command = gh_command(context, folder)?;
    command.args([
        "pr",
        "list",
        &format!("--repo={}", github.repo_argument()),
        "--state=all",
        &format!("--limit={PULL_REQUEST_LIMIT}"),
        "--json=number,state,isDraft,title,headRefName,headRefOid,baseRefName,url,isCrossRepository,updatedAt",
    ]);
    let finished = process::run(
        Invocation {
            command,
            input: None,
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
            Err("gh is not logged in to GitHub; run `gh auth login` in a terminal".to_owned())
        }
        Ended::Exited(_) if !finished.succeeded() => {
            Err(format!("gh failed: {}", finished.words()))
        }
        Ended::Exited(_) => parse_pull_requests(&String::from_utf8_lossy(&finished.stdout)),
    }
}

/// Why the page asks for pull request state, which decides whether gh is asked again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RefreshReason {
    /// The repository's page was opened: asked when nothing was read in the last
    /// [`FOCUS_AFTER`].
    Opened,
    /// An operation finished there: always asked.
    AfterOperation,
    /// Someone asked: always asked.
    Manual,
    /// The window regained focus: asked when what was read is older than [`FOCUS_AFTER`].
    Focus,
}

/// Whether gh should be asked for `reason`, given when the state was last read (`None`:
/// never), at `now` (both in milliseconds since 1970).
#[must_use]
pub fn refresh_due(reason: RefreshReason, last_read: Option<i64>, now: i64) -> bool {
    let stale = || {
        last_read.is_none_or(|read| {
            now.saturating_sub(read) >= i64::try_from(FOCUS_AFTER.as_millis()).unwrap_or(i64::MAX)
        })
    };
    match reason {
        RefreshReason::AfterOperation | RefreshReason::Manual => true,
        RefreshReason::Opened | RefreshReason::Focus => stale(),
    }
}

/// Pull requests read so far, per repository (by main checkout path). In memory only.
#[derive(Debug, Default)]
pub struct PullRequestCache {
    entries: Mutex<HashMap<String, RepositoryPullRequests>>,
}

impl PullRequestCache {
    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, RepositoryPullRequests>> {
        self.entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[must_use]
    pub fn get(&self, repository: &str) -> Option<RepositoryPullRequests> {
        self.entries().get(repository).cloned()
    }

    pub fn put(&self, repository: &str, pulls: RepositoryPullRequests) {
        self.entries().insert(repository.to_owned(), pulls);
    }

    /// The pull requests last read for `repository`, without the reason there are none.
    #[must_use]
    pub fn pulls(&self, repository: &str) -> Option<Vec<PullRequest>> {
        self.entries()
            .get(repository)
            .map(|entry| entry.pulls.clone())
    }

    /// Reads them again when `reason` calls for it (see [`refresh_due`]); returns what is
    /// known afterwards.
    pub fn refresh(
        &self,
        context: &Context,
        repository: &Path,
        reason: RefreshReason,
    ) -> RepositoryPullRequests {
        let key = repository.to_string_lossy().into_owned();
        let last = self.get(&key);
        if !refresh_due(reason, last.as_ref().map(|entry| entry.read_at), now_ms())
            && let Some(last) = last
        {
            return last;
        }
        let fresh = read_pull_requests(context, repository);
        self.put(&key, fresh.clone());
        fresh
    }

    /// The web address of pull request `number` of `repository`, as gh gave it: the page
    /// names the pull request, never a URL. Refused unless it is an https address.
    ///
    /// # Errors
    /// Fails when the pull request is not known or its address is not https.
    pub fn url(&self, repository: &str, number: u64) -> Result<String, String> {
        let entries = self.entries();
        let pull = entries
            .get(repository)
            .and_then(|entry| entry.pulls.iter().find(|pull| pull.number == number))
            .ok_or_else(|| format!("pull request #{number} is not known for this repository"))?;
        checked_url(&pull.url).map(str::to_owned)
    }
}

/// `url` when it is an https address with a host and nothing a shell or `open` could read
/// otherwise.
///
/// # Errors
/// Says why it is refused.
pub fn checked_url(url: &str) -> Result<&str, String> {
    let Some(rest) = url.strip_prefix("https://") else {
        return Err(format!("{url:?} is not an https address"));
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if host.is_empty() || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("{url:?} is not an address gitool will open"));
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_remotes_in_every_spelling_and_nothing_else() {
        let expected = Some(GitHubRepository {
            owner: "acme".into(),
            name: "tool.rs".into(),
        });
        for url in [
            "https://github.com/acme/tool.rs.git",
            "https://github.com/acme/tool.rs",
            "https://github.com/acme/tool.rs/",
            "http://github.com/acme/tool.rs",
            "https://someone@github.com/acme/tool.rs.git",
            "ssh://git@github.com/acme/tool.rs.git",
            "ssh://git@github.com:22/acme/tool.rs.git",
            "git://github.com/acme/tool.rs.git",
            "git@github.com:acme/tool.rs.git",
            "git@GitHub.com:acme/tool.rs",
            "github.com:acme/tool.rs.git",
        ] {
            assert_eq!(repository_of(url), expected, "{url}");
        }
        for url in [
            "https://gitlab.com/acme/tool.git",
            "https://github.example.com/acme/tool.git",
            "https://notgithub.com/acme/tool.git",
            "git@github.com.evil.example:acme/tool.git",
            "/srv/git/tool.git",
            "../tool.git",
            "file:///srv/git/tool.git",
            "https://github.com/acme",
            "https://github.com/acme/tool/extra",
            "https://github.com/-acme/tool",
            "git@github.com:acme/to ol.git",
        ] {
            assert_eq!(repository_of(url), None, "{url}");
        }
    }

    #[test]
    fn origin_is_preferred_then_names_in_order() {
        let remotes = vec![
            ("b".to_owned(), "git@github.com:b/repo.git".to_owned()),
            ("a".to_owned(), "https://gitlab.com/a/repo.git".to_owned()),
            ("origin".to_owned(), "git@github.com:o/repo.git".to_owned()),
        ];
        assert_eq!(repository_for(&remotes).unwrap().owner, "o");
        assert_eq!(repository_for(&remotes[..2]).unwrap().owner, "b");
        assert_eq!(repository_for(&remotes[1..2]), None);
        assert_eq!(remote_for(&remotes).unwrap().0, "origin");
        assert_eq!(remote_for(&remotes[..2]).unwrap().0, "b");
    }

    const LISTED: &str = r#"[
      {"number": 7, "state": "OPEN", "isDraft": true, "title": "Login", "headRefName": "feat/login",
       "headRefOid": "aaa", "baseRefName": "main", "url": "https://github.com/o/r/pull/7",
       "isCrossRepository": false, "updatedAt": "2026-12-01T10:00:00Z"},
      {"number": 5, "state": "MERGED", "isDraft": false, "title": "Login, first try",
       "headRefName": "feat/login", "headRefOid": "bbb", "baseRefName": "main",
       "url": "https://github.com/o/r/pull/5", "isCrossRepository": false,
       "updatedAt": "2026-11-01T10:00:00Z"},
      {"number": 9, "state": "OPEN", "isDraft": false, "title": "Fork", "headRefName": "fix/x",
       "headRefOid": "ccc", "baseRefName": "main", "url": "https://github.com/o/r/pull/9",
       "isCrossRepository": true, "updatedAt": "2026-12-02T10:00:00Z"},
      {"number": 3, "state": "CLOSED", "isDraft": false, "title": "Old", "headRefName": "fix/x",
       "headRefOid": "ddd", "baseRefName": "main", "url": "https://github.com/o/r/pull/3",
       "isCrossRepository": false, "updatedAt": "2026-10-02T10:00:00Z"},
      {"number": 4, "state": "MERGED", "headRefName": "fix/x", "updatedAt": "2026-10-01T10:00:00Z"},
      {"state": "OPEN", "headRefName": "nameless"},
      {"number": 11, "state": "SOMETHING_NEW", "headRefName": "future"}
    ]"#;

    #[test]
    fn pull_requests_are_read_leniently_and_matched_to_branches() {
        let pulls = parse_pull_requests(LISTED).unwrap();
        assert_eq!(pulls.len(), 5, "no number or an unknown state: left out");
        assert_eq!(pulls[0].state, PullRequestState::Draft);
        assert_eq!(pulls[1].state, PullRequestState::Merged);
        assert_eq!(pull_request_for(&pulls, "feat/login").unwrap().number, 7);
        assert_eq!(
            open_pull_request_for(&pulls, "feat/login").unwrap().number,
            7
        );
        // The fork's open one does not count; the merged one beats the closed one.
        assert_eq!(pull_request_for(&pulls, "fix/x").unwrap().number, 4);
        assert_eq!(open_pull_request_for(&pulls, "fix/x"), None);
        assert_eq!(pull_request_for(&pulls, "other"), None);
        assert!(parse_pull_requests("{}").is_err());
        assert!(parse_pull_requests("nope").is_err());
        assert_eq!(parse_pull_requests("[]").unwrap(), Vec::new());
    }

    #[test]
    fn only_https_addresses_are_opened() {
        assert_eq!(
            checked_url("https://github.com/o/r/pull/7"),
            Ok("https://github.com/o/r/pull/7")
        );
        for url in [
            "http://github.com/o/r/pull/7",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https:///nohost",
            "https://github.com/o/r/pull/7 -a Calculator",
            "-a Terminal",
            "",
        ] {
            assert!(checked_url(url).is_err(), "{url}");
        }
        let cache = PullRequestCache::default();
        let mut pulls = parse_pull_requests(LISTED).unwrap();
        pulls[1].url = "http://github.com/o/r/pull/5".into();
        cache.put(
            "/repo",
            RepositoryPullRequests {
                github: Some("o/r".into()),
                pulls,
                problem: None,
                read_at: 0,
            },
        );
        assert_eq!(
            cache.url("/repo", 7).unwrap(),
            "https://github.com/o/r/pull/7"
        );
        assert!(cache.url("/repo", 5).unwrap_err().contains("not an https"));
        assert!(cache.url("/repo", 99).unwrap_err().contains("not known"));
        assert!(cache.url("/other", 7).is_err());
    }

    #[test]
    fn gh_is_asked_again_only_when_it_should_be() {
        let minute = 60_000;
        let now = 100 * minute;
        for reason in [RefreshReason::Manual, RefreshReason::AfterOperation] {
            assert!(refresh_due(reason, Some(now), now));
        }
        for reason in [RefreshReason::Opened, RefreshReason::Focus] {
            assert!(refresh_due(reason, None, now));
            assert!(!refresh_due(reason, Some(now - minute), now));
            assert!(refresh_due(reason, Some(now - 5 * minute), now));
        }
    }
}
