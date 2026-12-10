//! Watches the repositories in the list for changes made outside gitool, so that what is on
//! screen follows without anyone switching windows.
//!
//! One FSEvents stream (through `notify`) covers every working tree of every watched
//! repository and each repository's git directory. Raw events are routed to the repository
//! and checkout they belong to, held back until their burst has been quiet for [`QUIET`]
//! (at most [`MAX_WAIT`]), and reported as one [`ChangeBatch`]: whose refs moved, and which
//! checkouts' files or index changed. A repository reports at most once per [`MIN_GAP`].
//!
//! Two things keep this from refreshing in a loop, or without end:
//! - gitool's own reads write nothing: every git call runs with `--no-optional-locks`, and
//!   in a git directory only the files git writes when something really changed count (an
//!   allow list: `HEAD`, `index`, branches and remote-tracking refs, `packed-refs`,
//!   `config`, the worktree list, and the markers of a merge, rebase, cherry-pick, revert or
//!   bisect under way). Objects, logs, lock files, fsmonitor cookies and anything else there
//!   are ignored.
//! - Changes to ignored files (a build's output, installed dependencies) are not changes:
//!   `git check-ignore` sorts them out once per burst, and directories it reports ignored are
//!   remembered, so that later events under them are dropped as they arrive, before they
//!   schedule anything.
//!
//! Watching is set up per repository from `git worktree list`; it follows worktrees being
//! added or removed outside the app, and a repository folder that disappears or comes back.
//!
//! Off macOS (the core on a Linux machine) `notify` uses inotify in place of FSEvents, and
//! everything above holds, with three differences: every folder of a watched tree is watched
//! by itself (ignored ones too, within the system's limit on watches), links to folders are not
//! followed (FSEvents never does), and a queue that overflows comes as one event naming no
//! path, which counts as events lost in every repository. The tests here pass there; large
//! trees have not been tried.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::{MetadataKind, ModifyKind};
use notify::{EventKind, PathOp, RecommendedWatcher, Watcher as _};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::git::{self, GitError};
use crate::index_stamp;
use crate::staging::read::UNDER_WAY;
use crate::worktree;

/// A burst of events is reported once it has been quiet this long.
pub const QUIET: Duration = Duration::from_millis(200);
/// ...or once its first event is this old, while events keep coming.
pub const MAX_WAIT: Duration = Duration::from_millis(1000);
/// A repository reports at most once per this long, however much changes.
pub const MIN_GAP: Duration = Duration::from_millis(1000);
/// How long FSEvents may gather events before delivering them.
const STREAM_LATENCY: Duration = Duration::from_millis(100);
/// How often folders that are gone are looked for again, and watched ones checked.
const TICK: Duration = Duration::from_secs(2);
/// How often a repository git could not read is tried again.
const RETRY_UNREADABLE: Duration = Duration::from_secs(30);
/// Paths of one checkout kept per burst for `git check-ignore`; past this, only their
/// directories are kept.
const PATHS_PER_BURST: usize = 20_000;
/// Directories known to be ignored, per checkout, before the memory is cleared.
const IGNORED_DIRS_KEPT: usize = 50_000;
/// Errors kept for the status.
const ERRORS_KEPT: usize = 10;

/// A repository to watch, as the list has it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchedRepository {
    pub id: i64,
    /// The main checkout (or the bare repository), canonical.
    pub path: String,
}

/// What changed in one repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepositoryChange {
    #[ts(type = "number")]
    pub repository_id: i64,
    /// As registered: what `Repository.path` is.
    pub repository_path: String,
    /// A branch, a checkout's HEAD, a remote-tracking branch or the list of worktrees
    /// changed: the repository's overview is out of date.
    pub refs: bool,
    /// Checkouts whose working tree or index changed, as `Location.path` has them.
    pub locations: Vec<String>,
    /// Of `locations`, those where nothing but the index changed (no file of the working tree,
    /// no ignore rules, no events lost), with what the index held once the burst was over. A
    /// list read since that has the same stamp already shows it (see `index_stamp`).
    pub index_only: Vec<IndexOnly>,
}

/// A checkout whose index alone changed, and the stamp of what it holds now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexOnly {
    /// As in `RepositoryChange::locations`.
    pub location: String,
    pub stamp: String,
}

/// One report: everything that changed since the last.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ChangeBatch {
    pub repositories: Vec<RepositoryChange>,
    /// A repository's folder disappeared or came back: the list of repositories is out of
    /// date (it shows which are missing).
    pub list: bool,
    /// The environment git runs in changed (see `tools::settle`): anything read with git may
    /// read differently. Never set by the watcher; the app sends it on the same channel.
    pub environment: bool,
}

impl ChangeBatch {
    /// The batch that says the environment changed.
    #[must_use]
    pub fn environment_changed() -> Self {
        Self {
            environment: true,
            ..Self::default()
        }
    }
}

/// How many changes were reported for one repository since the watcher started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ReportedChanges {
    #[ts(type = "number")]
    pub repository_id: i64,
    pub changes: u32,
}

/// What the watcher is doing, for Settings and the self-test.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchStatus {
    /// Repositories being watched.
    pub repositories: u32,
    /// Folders the stream covers.
    pub folders: u32,
    /// Repositories in the list that are not watched: folder missing, or git cannot read it.
    pub unwatched: u32,
    /// Events received.
    #[ts(type = "number")]
    pub events: u64,
    /// Events dropped on arrival because they were under a directory known to be ignored.
    #[ts(type = "number")]
    pub dropped_as_ignored: u64,
    /// `git check-ignore` runs.
    pub ignore_checks: u32,
    /// Batches reported.
    pub batches: u32,
    /// Times the system dropped events (too many at once) and a folder had to be judged as
    /// a whole.
    pub rescans: u32,
    pub reported: Vec<ReportedChanges>,
    /// The latest problems (a folder that could not be watched, a git call that failed).
    pub errors: Vec<WatchProblem>,
}

/// One problem the watcher met, with the paths its message names and what each one is, so
/// that the page shortens each the way it shortens that kind of path everywhere else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchProblem {
    pub message: String,
    /// Each path as it appears in `message`; a path named twice is listed once.
    pub paths: Vec<NamedPath>,
}

/// A path in a message, and what is at it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NamedPath {
    pub path: String,
    pub kind: PathKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PathKind {
    /// A registered repository's main checkout.
    Repository,
    /// A checkout's working tree.
    Checkout,
    /// Any other folder.
    Folder,
    /// A program gitool runs (git, gh).
    Program,
}

impl WatchProblem {
    /// `message`, naming `paths` (those that appear in it) and the programs gitool runs that
    /// appear in it.
    fn new(message: String, paths: &[(&str, PathKind)]) -> Self {
        Self::naming(message, paths, &crate::tools::programs())
    }

    fn naming(message: String, paths: &[(&str, PathKind)], programs: &[String]) -> Self {
        let mut named: Vec<NamedPath> = Vec::new();
        let candidates = paths
            .iter()
            .map(|(path, kind)| ((*path).to_owned(), *kind))
            .chain(
                programs
                    .iter()
                    .map(|path| (path.clone(), PathKind::Program)),
            );
        for (path, kind) in candidates {
            if !path.is_empty()
                && message.contains(&path)
                && !named.iter().any(|known| known.path == path)
            {
                named.push(NamedPath { path, kind });
            }
        }
        Self {
            message,
            paths: named,
        }
    }
}

enum Message {
    Event(notify::Result<notify::Event>),
    Set(Vec<WatchedRepository>),
    /// Try the repositories git could not read again now, not in `RETRY_UNREADABLE`.
    Retry,
    Stop,
}

/// The watcher: a thread that owns the event stream. Dropping it stops watching.
pub struct Watcher {
    sender: Sender<Message>,
    status: Arc<Mutex<WatchStatus>>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Watcher {
    /// Starts watching nothing; [`Watcher::set_repositories`] says what. `on_change` is
    /// called on the watcher's own thread with each batch.
    ///
    /// # Errors
    /// Fails when the operating system's file events cannot be used.
    pub fn start(
        on_change: impl FnMut(ChangeBatch) + Send + 'static,
    ) -> Result<Self, notify::Error> {
        let (sender, receiver) = mpsc::channel();
        let events = sender.clone();
        // FSEvents gathers events for this long before handing them over: far fewer
        // callbacks in a flood (fewer events dropped by the system), and well inside QUIET.
        let config = notify::Config::default().with_fsevent_latency(STREAM_LATENCY);
        // Off macOS (inotify on Linux) folders are watched one by one, and links to folders are
        // followed unless this says not to: a change behind such a link would count as one in
        // the checkout, though git tracks the link and not what it points to, and the walk
        // could take in a whole tree outside the repository. FSEvents never follows links and
        // takes no notice of this, so macOS is left as it was.
        #[cfg(not(target_os = "macos"))]
        let config = config.with_follow_symlinks(false);
        // Called on the stream's own thread for every event: only hands it over.
        let stream = RecommendedWatcher::new(
            move |event| {
                let _ = events.send(Message::Event(event));
            },
            config,
        )?;
        let status = Arc::new(Mutex::new(WatchStatus::default()));
        let state = State {
            repos: Vec::new(),
            unwatched: HashMap::new(),
            roots: HashMap::new(),
            stream,
            status: status.clone(),
            counts: Counts::default(),
            on_change: Box::new(on_change),
        };
        let worker = std::thread::Builder::new()
            .name("gitool watcher".into())
            .spawn(move || run(state, &receiver))
            .map_err(notify::Error::io)?;
        Ok(Self {
            sender,
            status,
            worker: Some(worker),
        })
    }

    /// Watches exactly these repositories from now on. Setting the same list again changes
    /// nothing and reports nothing.
    pub fn set_repositories(&self, repositories: Vec<WatchedRepository>) {
        let _ = self.sender.send(Message::Set(repositories));
    }

    /// Tries the repositories git could not read again now: another git was chosen.
    pub fn retry_unreadable(&self) {
        let _ = self.sender.send(Message::Retry);
    }

    #[must_use]
    pub fn status(&self) -> WatchStatus {
        self.status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        let _ = self.sender.send(Message::Stop);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

/// One checkout of a watched repository.
#[derive(Debug, Clone, PartialEq, Eq)]
struct LocationLayout {
    /// As `git worktree list` has it: the key the page uses.
    key: String,
    /// Canonical working tree; `None` for a bare repository or a worktree whose folder is
    /// gone.
    work_tree: Option<PathBuf>,
    /// Canonical directory holding the checkout's HEAD and index: the common git directory
    /// for the main checkout, `<common>/worktrees/<name>` for a linked one.
    admin_dir: Option<PathBuf>,
}

/// Where a repository's files and git directories are.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Layout {
    common_dir: PathBuf,
    /// How the repository names objects (`sha1`, `sha256`): to read its indexes.
    object_format: String,
    locations: Vec<LocationLayout>,
}

impl Layout {
    /// The folders to watch, recursively: every working tree, and the git directory when no
    /// working tree contains it. A folder inside another is covered by it.
    fn roots(&self) -> Vec<PathBuf> {
        let mut roots: Vec<PathBuf> = self
            .locations
            .iter()
            .filter_map(|location| location.work_tree.clone())
            .collect();
        roots.push(self.common_dir.clone());
        roots.sort();
        roots.dedup();
        let mut kept: Vec<PathBuf> = Vec::new();
        for root in roots {
            if !kept.iter().any(|outer| root.starts_with(outer)) {
                kept.push(root);
            }
        }
        kept
    }
}

fn canonical(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path).ok()
}

/// Reads a repository's layout: `git worktree list`, then each checkout's own and the common
/// git directory.
fn read_layout(root: &Path) -> Result<Layout, GitError> {
    let locations = worktree::locations(root)?;
    let mut common_dir = None;
    let mut object_format = None;
    let mut layouts = Vec::with_capacity(locations.len());
    for location in locations {
        let path = PathBuf::from(&location.path);
        let reachable = (location.bare || location.has_working_tree())
            .then(|| canonical(&path))
            .flatten();
        let (work_tree, admin_dir) = match reachable {
            Some(dir) => {
                let raw = git::output(
                    &dir,
                    &[
                        "rev-parse",
                        "--path-format=absolute",
                        "--git-dir",
                        "--git-common-dir",
                        "--show-object-format",
                    ],
                )?;
                let text = String::from_utf8_lossy(&raw);
                let mut lines = text.lines();
                let own = lines.next().map(Path::new).and_then(canonical);
                let common = lines.next().map(Path::new).and_then(canonical);
                if common_dir.is_none() {
                    common_dir = common;
                }
                if object_format.is_none() {
                    object_format = lines.next().map(str::to_owned);
                }
                ((!location.bare).then_some(dir), own)
            }
            None => (None, None),
        };
        layouts.push(LocationLayout {
            key: location.path,
            work_tree,
            admin_dir,
        });
    }
    let common_dir = common_dir.ok_or_else(|| {
        GitError::Unparsed("no checkout of the repository could be read".to_owned())
    })?;
    Ok(Layout {
        common_dir,
        object_format: object_format.unwrap_or_default(),
        locations: layouts,
    })
}

/// What a changed path means.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Target {
    /// HEAD, a branch, a remote-tracking ref, packed refs or the config.
    Refs,
    /// Something under the worktree list: worktrees may have been added or removed.
    Worktrees,
    /// The index of a checkout.
    Index(usize),
    /// A marker of a command under way in a checkout (`MERGE_HEAD`, `rebase-merge/`…, as the
    /// list of uncommitted changes reads them): it started, moved on or ended.
    UnderWay(usize),
    /// The ignore rules of every checkout (`info/exclude`).
    Rules,
    /// A file in a checkout's working tree, relative to it.
    File(usize, PathBuf),
    /// The repository's folder itself.
    Root,
}

/// Routes `path` to the repository (index into `repos`) and what it means there; `None`
/// for a path that changes nothing gitool shows.
fn route(repos: &[RepoState], path: &Path) -> Option<(usize, Target)> {
    // Git directories first: the main checkout's sits inside its working tree.
    let in_git_dir = repos
        .iter()
        .enumerate()
        .filter(|(_, repo)| path.starts_with(&repo.layout.common_dir))
        .max_by_key(|(_, repo)| repo.layout.common_dir.as_os_str().len());
    if let Some((index, repo)) = in_git_dir {
        let relative = path.strip_prefix(&repo.layout.common_dir).ok()?;
        return git_target(&repo.layout, relative).map(|target| (index, target));
    }
    let mut best: Option<(usize, usize, usize)> = None;
    for (repo_index, repo) in repos.iter().enumerate() {
        for (location_index, location) in repo.layout.locations.iter().enumerate() {
            let Some(work_tree) = &location.work_tree else {
                continue;
            };
            let length = work_tree.as_os_str().len();
            if path.starts_with(work_tree) && best.is_none_or(|(_, _, longest)| length > longest) {
                best = Some((repo_index, location_index, length));
            }
        }
    }
    let (repo_index, location_index, _) = best?;
    let repo = &repos[repo_index];
    let work_tree = repo.layout.locations[location_index].work_tree.as_ref()?;
    let relative = path.strip_prefix(work_tree).ok()?;
    if relative.as_os_str().is_empty() {
        return Some((
            repo_index,
            if location_index == 0 {
                Target::Root
            } else {
                Target::Worktrees
            },
        ));
    }
    // A linked worktree's `.git` is a file pointing at its git directory, and a `.git`
    // further down belongs to a repository nested inside: neither is this checkout's
    // content.
    if relative
        .components()
        .any(|component| component == Component::Normal(".git".as_ref()))
    {
        return None;
    }
    Some((
        repo_index,
        Target::File(location_index, relative.to_path_buf()),
    ))
}

/// Whether `name` (a file or folder in a checkout's git directory) marks a command under way.
fn under_way(name: &str) -> bool {
    UNDER_WAY.iter().any(|(marker, _)| *marker == name)
}

/// What a path inside a git directory means; `None` for everything not on the allow list.
fn git_target(layout: &Layout, relative: &Path) -> Option<Target> {
    let parts: Vec<&str> = relative
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect();
    if parts.last().is_some_and(|last| last.ends_with(".lock")) {
        return None;
    }
    let main = || {
        layout
            .locations
            .iter()
            .position(|location| location.admin_dir.as_deref() == Some(&layout.common_dir))
    };
    match parts.as_slice() {
        [] => Some(Target::Root),
        ["HEAD" | "packed-refs" | "config" | "refs"] => Some(Target::Refs),
        ["index"] => main().map(Target::Index),
        ["refs", "heads" | "remotes", ..] | ["reftable", ..] => Some(Target::Refs),
        ["info", "exclude"] => Some(Target::Rules),
        [marker, ..] if under_way(marker) => main().map(Target::UnderWay),
        ["worktrees"] | ["worktrees", _] => Some(Target::Worktrees),
        ["worktrees", name, marker, ..] if under_way(marker) => {
            let admin = layout.common_dir.join("worktrees").join(name);
            let location = layout
                .locations
                .iter()
                .position(|location| location.admin_dir.as_deref() == Some(admin.as_path()));
            Some(location.map_or(Target::Worktrees, Target::UnderWay))
        }
        ["worktrees", name, file] => {
            let admin = layout.common_dir.join("worktrees").join(name);
            let location = layout
                .locations
                .iter()
                .position(|location| location.admin_dir.as_deref() == Some(admin.as_path()));
            match (*file, location) {
                ("HEAD", Some(_)) => Some(Target::Refs),
                ("index", Some(location)) => Some(Target::Index(location)),
                ("gitdir" | "locked", _) | (_, None) => Some(Target::Worktrees),
                _ => None,
            }
        }
        _ => None,
    }
}

/// Events of one checkout waiting to be reported.
#[derive(Debug, Default)]
struct LocationPending {
    index: bool,
    /// A command under way started, moved on or ended: what can be ticked changed.
    under_way: bool,
    /// Any file of the working tree changed (one not known to be ignored): with the index,
    /// this is not a change of the index alone.
    files: bool,
    /// A `.gitignore` changed: the checkout's status may have changed, and what is known to
    /// be ignored may no longer be.
    rules: bool,
    /// Changed paths, relative to the working tree.
    paths: HashSet<PathBuf>,
    /// Directories of the paths past `PATHS_PER_BURST`.
    overflow_dirs: HashSet<PathBuf>,
    /// Even the directories were too many: the burst is taken as a change.
    overflowed: bool,
}

impl LocationPending {
    /// Whether this already counts as a change, whatever the paths turn out to be.
    fn decided(&self) -> bool {
        self.index || self.under_way || self.rules || self.overflowed
    }
}

/// Events of one repository waiting to be reported.
#[derive(Debug, Default)]
struct Pending {
    first: Option<Instant>,
    last: Option<Instant>,
    refs: bool,
    worktrees: bool,
    root: bool,
    /// Ignore rules for every checkout changed, or events may have been lost: every
    /// checkout counts as changed.
    everything: bool,
    locations: HashMap<usize, LocationPending>,
}

impl Pending {
    fn touch(&mut self, now: Instant) {
        self.first.get_or_insert(now);
        self.last = Some(now);
    }

    #[cfg(test)]
    fn is_empty(&self) -> bool {
        self.first.is_none()
    }

    /// When this should be reported: once quiet for `QUIET`, or `MAX_WAIT` after it began,
    /// and never sooner than `MIN_GAP` after the repository's last report.
    fn due(&self, last_report: Option<Instant>) -> Option<Instant> {
        let (first, last) = (self.first?, self.last?);
        let ready = (last + QUIET).min(first + MAX_WAIT);
        Some(last_report.map_or(ready, |reported| ready.max(reported + MIN_GAP)))
    }
}

struct RepoState {
    repository: WatchedRepository,
    root: PathBuf,
    layout: Layout,
    /// Per checkout (same order as `layout.locations`), directories `git check-ignore`
    /// reported ignored. They hold no tracked file (git does not report a directory that does
    /// as ignored), and git cannot re-include anything below an ignored directory.
    ignored_dirs: Vec<HashSet<PathBuf>>,
    pending: Pending,
    last_report: Option<Instant>,
}

impl RepoState {
    fn new(repository: WatchedRepository, root: PathBuf, layout: Layout) -> Self {
        let ignored_dirs = vec![HashSet::new(); layout.locations.len()];
        Self {
            repository,
            root,
            layout,
            ignored_dirs,
            pending: Pending::default(),
            last_report: None,
        }
    }

    /// Takes a new layout, keeping what is known about checkouts that are still there.
    fn relayout(&mut self, layout: Layout) {
        let mut kept: HashMap<String, HashSet<PathBuf>> = self
            .layout
            .locations
            .iter()
            .map(|location| location.key.clone())
            .zip(std::mem::take(&mut self.ignored_dirs))
            .collect();
        self.ignored_dirs = layout
            .locations
            .iter()
            .map(|location| kept.remove(&location.key).unwrap_or_default())
            .collect();
        self.layout = layout;
    }

    /// Records one routed event. Returns false when it was dropped as ignored.
    fn record(&mut self, target: Target, now: Instant) -> bool {
        match target {
            Target::Refs => self.pending.refs = true,
            Target::Worktrees => self.pending.worktrees = true,
            Target::Root => self.pending.root = true,
            Target::Rules => self.pending.everything = true,
            Target::Index(location) => {
                self.pending.locations.entry(location).or_default().index = true
            }
            Target::UnderWay(location) => {
                self.pending
                    .locations
                    .entry(location)
                    .or_default()
                    .under_way = true
            }
            Target::File(location, relative) => {
                let rules = relative.file_name() == Some(".gitignore".as_ref());
                if !rules
                    && self
                        .ignored_dirs
                        .get(location)
                        .is_some_and(|ignored| under_any(&relative, ignored))
                {
                    return false;
                }
                let pending = self.pending.locations.entry(location).or_default();
                pending.files = true;
                if rules {
                    pending.rules = true;
                } else if !pending.decided() {
                    if pending.paths.len() < PATHS_PER_BURST {
                        pending.paths.insert(relative);
                    } else if pending.overflow_dirs.len() < PATHS_PER_BURST {
                        pending
                            .overflow_dirs
                            .insert(relative.parent().map(Path::to_path_buf).unwrap_or_default());
                    } else {
                        pending.overflowed = true;
                        pending.paths.clear();
                        pending.overflow_dirs.clear();
                    }
                }
            }
        }
        self.pending.touch(now);
        true
    }
}

/// Whether `path` or one of its ancestors is in `dirs`.
fn under_any(path: &Path, dirs: &HashSet<PathBuf>) -> bool {
    !dirs.is_empty() && path.ancestors().any(|ancestor| dirs.contains(ancestor))
}

/// The directories above `path` inside the working tree, not counting the tree itself.
fn parents(path: &Path) -> impl Iterator<Item = &Path> {
    path.ancestors()
        .skip(1)
        .filter(|ancestor| !ancestor.as_os_str().is_empty())
}

/// Whether any of a burst's paths in one checkout is something `git status` shows: not
/// ignored, and not under an ignored directory. Directories found ignored on the way are
/// added to `ignored_dirs`. Returns how many paths were asked about, too.
fn relevant_paths(
    work_tree: &Path,
    pending: &LocationPending,
    ignored_dirs: &mut HashSet<PathBuf>,
) -> Result<(bool, usize), GitError> {
    if pending.decided() {
        return Ok((true, 0));
    }
    // What arrived before a directory above it was learned to be ignored.
    let candidates: Vec<&Path> = pending
        .paths
        .iter()
        .map(PathBuf::as_path)
        .filter(|path| !under_any(path, ignored_dirs))
        .collect();
    let dirs: Vec<&Path> = pending
        .overflow_dirs
        .iter()
        .map(PathBuf::as_path)
        .filter(|dir| dir.as_os_str().is_empty() || !under_any(dir, ignored_dirs))
        .collect();
    if dirs.iter().any(|dir| dir.as_os_str().is_empty()) {
        // Files changed at the top of the working tree, beyond what was kept.
        return Ok((true, 0));
    }
    if candidates.is_empty() && dirs.is_empty() {
        return Ok((false, 0));
    }
    let mut files: HashSet<&Path> = HashSet::new();
    let mut directories: HashSet<&Path> = HashSet::new();
    for path in &candidates {
        files.insert(path);
        directories.extend(parents(path));
    }
    for dir in &dirs {
        directories.insert(dir);
        directories.extend(parents(dir));
    }
    let ignored = check_ignore(work_tree, &files, &directories)?;
    if ignored_dirs.len() > IGNORED_DIRS_KEPT {
        ignored_dirs.clear();
    }
    for dir in &directories {
        if ignored.directories.contains(*dir) {
            ignored_dirs.insert((*dir).to_path_buf());
        }
    }
    let covered = |path: &Path| {
        ignored.files.contains(path)
            || path
                .ancestors()
                .any(|ancestor| ignored.directories.contains(ancestor))
    };
    let relevant =
        candidates.iter().any(|path| !covered(path)) || dirs.iter().any(|dir| !covered(dir));
    Ok((relevant, files.len() + directories.len()))
}

/// What `git check-ignore` reported ignored.
struct Ignored {
    files: HashSet<PathBuf>,
    directories: HashSet<PathBuf>,
}

/// Asks git which of `files` and `directories` (relative to `work_tree`) it ignores.
/// Directories are asked with a trailing slash, so that a pattern for directories only
/// (`node_modules/`) matches one that no longer exists, too. Tracked files are never
/// reported, nor directories that hold one.
fn check_ignore(
    work_tree: &Path,
    files: &HashSet<&Path>,
    directories: &HashSet<&Path>,
) -> Result<Ignored, GitError> {
    let mut input = Vec::new();
    for path in files {
        input.extend_from_slice(path.as_os_str().as_encoded_bytes());
        input.push(0);
    }
    for dir in directories {
        input.extend_from_slice(dir.as_os_str().as_encoded_bytes());
        input.extend_from_slice(b"/\0");
    }
    let args = ["check-ignore", "-z", "--stdin"];
    // Path names, not pathspecs: a file called `*.js` is that file.
    let output = git::run_with_input(work_tree, &args, &input, git::Pathspecs::NotTaken)?;
    // 0: some are ignored, 1: none is.
    if !matches!(output.status.code(), Some(0 | 1)) {
        return Err(git::failed(&args, &output.status, &output.stderr));
    }
    let mut ignored = Ignored {
        files: HashSet::new(),
        directories: HashSet::new(),
    };
    for field in output.stdout.split(|byte| *byte == 0) {
        let text = String::from_utf8_lossy(field);
        match text.strip_suffix('/') {
            Some(dir) => ignored.directories.insert(PathBuf::from(dir)),
            None if !text.is_empty() => ignored.files.insert(PathBuf::from(text.into_owned())),
            None => false,
        };
    }
    Ok(ignored)
}

/// Why a repository in the list is not watched.
enum Unwatched {
    Missing,
    Unreadable { since: Instant },
}

#[derive(Default)]
struct Counts {
    events: u64,
    rescans: u32,
    dropped: u64,
    ignore_checks: u32,
    batches: u32,
    reported: HashMap<i64, u32>,
    errors: Vec<WatchProblem>,
}

struct State {
    repos: Vec<RepoState>,
    unwatched: HashMap<i64, (WatchedRepository, Unwatched)>,
    /// Folders given to the stream, with how many repositories want each.
    roots: HashMap<PathBuf, usize>,
    stream: RecommendedWatcher,
    status: Arc<Mutex<WatchStatus>>,
    counts: Counts,
    on_change: Box<dyn FnMut(ChangeBatch) + Send>,
}

fn run(mut state: State, receiver: &Receiver<Message>) {
    let mut next_tick = Instant::now() + TICK;
    loop {
        let now = Instant::now();
        let deadline = state.next_due().map_or(next_tick, |due| due.min(next_tick));
        match receiver.recv_timeout(deadline.saturating_duration_since(now)) {
            Ok(Message::Event(event)) => state.take_event(event, Instant::now()),
            Ok(Message::Set(repositories)) => state.set_repositories(repositories),
            Ok(Message::Retry) => state.retry_unreadable(),
            Ok(Message::Stop) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        let now = Instant::now();
        let mut batch = ChangeBatch::default();
        if now >= next_tick {
            batch.list |= state.tick(now);
            // Counters move without a report (events dropped as ignored, for one).
            state.publish();
            next_tick = now + TICK;
        }
        state.report_due(now, &mut batch);
        if !batch.repositories.is_empty() || batch.list {
            state.counts.batches += 1;
            for change in &batch.repositories {
                *state
                    .counts
                    .reported
                    .entry(change.repository_id)
                    .or_default() += 1;
            }
            state.publish();
            (state.on_change)(batch);
        }
    }
}

impl State {
    /// Keeps a problem, naming the paths in it that are what `paths` says.
    fn error(&mut self, message: String, paths: &[(&str, PathKind)]) {
        if self.counts.errors.len() >= ERRORS_KEPT {
            self.counts.errors.remove(0);
        }
        self.counts.errors.push(WatchProblem::new(message, paths));
    }

    fn publish(&self) {
        let mut reported: Vec<ReportedChanges> = self
            .counts
            .reported
            .iter()
            .map(|(id, changes)| ReportedChanges {
                repository_id: *id,
                changes: *changes,
            })
            .collect();
        reported.sort_by_key(|entry| entry.repository_id);
        let status = WatchStatus {
            repositories: u32::try_from(self.repos.len()).unwrap_or(u32::MAX),
            folders: u32::try_from(self.roots.len()).unwrap_or(u32::MAX),
            unwatched: u32::try_from(self.unwatched.len()).unwrap_or(u32::MAX),
            events: self.counts.events,
            dropped_as_ignored: self.counts.dropped,
            ignore_checks: self.counts.ignore_checks,
            batches: self.counts.batches,
            rescans: self.counts.rescans,
            reported,
            errors: self.counts.errors.clone(),
        };
        *self
            .status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = status;
    }

    fn next_due(&self) -> Option<Instant> {
        self.repos
            .iter()
            .filter_map(|repo| repo.pending.due(repo.last_report))
            .min()
    }

    fn take_event(&mut self, event: notify::Result<notify::Event>, now: Instant) {
        let event = match event {
            Ok(event) => event,
            Err(error) => {
                self.error(format!("file events: {error}"), &[]);
                return;
            }
        };
        self.counts.events += 1;
        if event.need_rescan() {
            self.counts.rescans += 1;
            let why = event.info().unwrap_or("rescan").to_owned();
            if event.paths.is_empty() {
                self.lost_under(Path::new("/"), &why, now);
            }
            for path in &event.paths {
                self.lost_under(path, &why, now);
            }
            return;
        }
        match event.kind {
            // Reads, and extended attributes (quarantine flags, Finder tags), which git does
            // not look at.
            EventKind::Access(_)
            | EventKind::Modify(ModifyKind::Metadata(MetadataKind::Extended)) => {
                return;
            }
            _ => {}
        }
        for path in &event.paths {
            if let Some((index, target)) = route(&self.repos, path)
                && !self.repos[index].record(target, now)
            {
                self.counts.dropped += 1;
            }
        }
    }

    /// The system dropped events under `path` (too many at once): what changed there is not
    /// known. Inside a working tree, that directory is judged as a whole, like the directories
    /// of a burst too large to keep, so that a flood in an ignored folder still changes
    /// nothing. Anywhere else, the repositories it touches are taken as changed throughout.
    fn lost_under(&mut self, path: &Path, why: &str, now: Instant) {
        match route(&self.repos, path) {
            Some((index, Target::File(location, relative))) => {
                let repo = &mut self.repos[index];
                if repo
                    .ignored_dirs
                    .get(location)
                    .is_some_and(|ignored| under_any(&relative, ignored))
                {
                    self.counts.dropped += 1;
                    return;
                }
                let pending = repo.pending.locations.entry(location).or_default();
                pending.files = true;
                if !pending.decided() {
                    if pending.overflow_dirs.len() < PATHS_PER_BURST {
                        pending.overflow_dirs.insert(relative);
                    } else {
                        pending.overflowed = true;
                    }
                }
                repo.pending.touch(now);
            }
            Some((index, _)) => {
                let pending = &mut self.repos[index].pending;
                pending.refs = true;
                pending.everything = true;
                pending.touch(now);
            }
            None => {
                for repo in &mut self.repos {
                    let touched = repo.root.starts_with(path)
                        || repo
                            .layout
                            .roots()
                            .iter()
                            .any(|root| root.starts_with(path));
                    if touched {
                        repo.pending.refs = true;
                        repo.pending.everything = true;
                        repo.pending.touch(now);
                    }
                }
            }
        }
        let folder = path.display().to_string();
        self.error(
            format!("events were lost under {folder} ({why})"),
            &[(&folder, PathKind::Folder)],
        );
    }

    /// Updates the stream: watches `add`, stops watching `remove` (each counted per
    /// repository, so a folder two repositories share stays watched while either wants it).
    fn change_roots(&mut self, add: &[PathBuf], remove: &[PathBuf]) {
        let mut ops = Vec::new();
        for root in remove {
            if let Some(count) = self.roots.get_mut(root) {
                *count -= 1;
                if *count == 0 {
                    self.roots.remove(root);
                    ops.push(PathOp::unwatch(root.clone()));
                }
            }
        }
        for root in add {
            let count = self.roots.entry(root.clone()).or_default();
            *count += 1;
            if *count == 1 {
                ops.push(PathOp::watch_recursive(root.clone()));
            }
        }
        // One restart of the stream for the whole change; a folder that cannot be watched
        // (gone since it was listed) is reported and skipped, and the rest still applies.
        while !ops.is_empty() {
            match self.stream.update_paths(std::mem::take(&mut ops)) {
                Ok(()) => break,
                Err(error) => {
                    self.error(format!("could not watch: {}", error.source), &[]);
                    ops = error.remaining;
                }
            }
        }
    }

    /// Starts watching one repository; one whose folder is gone, or that git cannot read,
    /// waits in `unwatched`. Returns whether it is watched.
    fn add(&mut self, repository: WatchedRepository, now: Instant) -> bool {
        let id = repository.id;
        let Some(root) = canonical(Path::new(&repository.path)).filter(|root| root.is_dir()) else {
            self.unwatched.insert(id, (repository, Unwatched::Missing));
            return false;
        };
        match read_layout(&root) {
            Ok(layout) => {
                let roots = layout.roots();
                self.change_roots(&roots, &[]);
                self.repos.push(RepoState::new(repository, root, layout));
                self.unwatched.remove(&id);
                true
            }
            Err(error) => {
                let message = format!("{}: {error}", repository.path);
                self.error(message, &[(&repository.path, PathKind::Repository)]);
                self.unwatched
                    .insert(id, (repository, Unwatched::Unreadable { since: now }));
                false
            }
        }
    }

    fn remove(&mut self, index: usize) -> RepoState {
        let repo = self.repos.remove(index);
        let roots = repo.layout.roots();
        self.change_roots(&[], &roots);
        repo
    }

    fn set_repositories(&mut self, wanted: Vec<WatchedRepository>) {
        let wanted_ids: HashSet<i64> = wanted.iter().map(|repo| repo.id).collect();
        let mut index = 0;
        while index < self.repos.len() {
            let repo = &self.repos[index].repository;
            if wanted.contains(repo) {
                index += 1;
            } else {
                self.remove(index);
            }
        }
        self.unwatched
            .retain(|id, (repository, _)| wanted.contains(repository) && wanted_ids.contains(id));
        let now = Instant::now();
        for repository in wanted {
            let known = self.repos.iter().any(|repo| repo.repository == repository)
                || self.unwatched.contains_key(&repository.id);
            if !known {
                self.add(repository, now);
            }
        }
        self.publish();
    }

    fn retry_unreadable(&mut self) {
        let now = Instant::now();
        let retry: Vec<WatchedRepository> = self
            .unwatched
            .values()
            .filter(|(_, why)| matches!(why, Unwatched::Unreadable { .. }))
            .map(|(repository, _)| repository.clone())
            .collect();
        for repository in retry {
            self.add(repository, now);
        }
        self.publish();
    }

    /// Looks for folders that went away or came back. Returns whether the list changed.
    fn tick(&mut self, now: Instant) -> bool {
        let mut changed = false;
        let mut index = 0;
        while index < self.repos.len() {
            if self.repos[index].root.is_dir() {
                index += 1;
            } else {
                let repo = self.remove(index);
                self.unwatched
                    .insert(repo.repository.id, (repo.repository, Unwatched::Missing));
                changed = true;
            }
        }
        let retry: Vec<WatchedRepository> = self
            .unwatched
            .values()
            .filter(|(repository, why)| match why {
                Unwatched::Missing => Path::new(&repository.path).is_dir(),
                Unwatched::Unreadable { since } => now.duration_since(*since) >= RETRY_UNREADABLE,
            })
            .map(|(repository, _)| repository.clone())
            .collect();
        for repository in retry {
            let was_missing = matches!(
                self.unwatched.get(&repository.id),
                Some((_, Unwatched::Missing))
            );
            if self.add(repository, now) && was_missing {
                changed = true;
            }
        }
        if changed {
            self.publish();
        }
        changed
    }

    fn report_due(&mut self, now: Instant, batch: &mut ChangeBatch) {
        let due: Vec<i64> = self
            .repos
            .iter()
            .filter(|repo| {
                repo.pending
                    .due(repo.last_report)
                    .is_some_and(|due| due <= now)
            })
            .map(|repo| repo.repository.id)
            .collect();
        for id in due {
            let Some(index) = self.repos.iter().position(|repo| repo.repository.id == id) else {
                continue;
            };
            let pending = std::mem::take(&mut self.repos[index].pending);
            self.repos[index].last_report = Some(now);
            match self.settle(index, pending) {
                Settled::Change(change) => batch.repositories.push(change),
                Settled::Gone => batch.list = true,
                Settled::Nothing => {}
            }
        }
    }

    /// Works out what a repository's pending events amount to.
    fn settle(&mut self, index: usize, mut pending: Pending) -> Settled {
        if pending.root && !self.repos[index].root.is_dir() {
            let repo = self.remove(index);
            self.unwatched
                .insert(repo.repository.id, (repo.repository, Unwatched::Missing));
            self.publish();
            return Settled::Gone;
        }
        if pending.worktrees {
            pending.refs = true;
            let root = self.repos[index].root.clone();
            match read_layout(&root) {
                Ok(layout) if layout != self.repos[index].layout => {
                    let old = self.repos[index].layout.roots();
                    let new = layout.roots();
                    let add: Vec<PathBuf> = new
                        .iter()
                        .filter(|root| !old.contains(root))
                        .cloned()
                        .collect();
                    let remove: Vec<PathBuf> = old
                        .iter()
                        .filter(|root| !new.contains(root))
                        .cloned()
                        .collect();
                    self.change_roots(&add, &remove);
                    self.repos[index].relayout(layout);
                    // Pending paths were routed by the old layout's checkout indices.
                    pending.everything = true;
                    pending.locations.clear();
                    self.publish();
                }
                Ok(_) => {}
                Err(_) if !root.is_dir() => {
                    let repo = self.remove(index);
                    self.unwatched
                        .insert(repo.repository.id, (repo.repository, Unwatched::Missing));
                    self.publish();
                    return Settled::Gone;
                }
                Err(error) => {
                    let root = root.display().to_string();
                    self.error(format!("{root}: {error}"), &[(&root, PathKind::Repository)]);
                }
            }
        }
        let mut locations = Vec::new();
        let mut index_only = Vec::new();
        let location_count = self.repos[index].layout.locations.len();
        for location_index in 0..location_count {
            let repo = &mut self.repos[index];
            let layout = &repo.layout.locations[location_index];
            let Some(work_tree) = layout.work_tree.clone() else {
                continue;
            };
            let key = layout.key.clone();
            let relevant = if pending.everything {
                repo.ignored_dirs[location_index].clear();
                true
            } else if let Some(location) = pending.locations.get(&location_index) {
                if location.index || location.rules {
                    // The index can make an ignored directory hold a tracked file, and new
                    // rules can un-ignore one: start over.
                    repo.ignored_dirs[location_index].clear();
                }
                match relevant_paths(&work_tree, location, &mut repo.ignored_dirs[location_index]) {
                    Ok((relevant, asked)) => {
                        if asked > 0 {
                            self.counts.ignore_checks += 1;
                        }
                        relevant
                    }
                    Err(error) => {
                        let work_tree = work_tree.display().to_string();
                        self.error(
                            format!("{work_tree}: {error}"),
                            &[(&work_tree, PathKind::Checkout)],
                        );
                        true
                    }
                }
            } else {
                false
            };
            if relevant {
                let repo = &self.repos[index];
                let stamp = index_alone(
                    &repo.layout,
                    location_index,
                    &pending,
                    pending.locations.get(&location_index),
                );
                if let Some(stamp) = stamp {
                    index_only.push(IndexOnly {
                        location: key.clone(),
                        stamp,
                    });
                }
                locations.push(key);
            }
        }
        let repo = &self.repos[index];
        if !pending.refs && locations.is_empty() {
            return Settled::Nothing;
        }
        Settled::Change(RepositoryChange {
            repository_id: repo.repository.id,
            repository_path: repo.repository.path.clone(),
            refs: pending.refs,
            locations,
            index_only,
        })
    }
}

/// The stamp of a checkout's index when nothing but its index changed in a burst (read now,
/// once the burst is over); `None` when anything else did too (a file of the working tree, the
/// ignore rules, a marker of a command under way, events lost), or the index cannot be read so.
fn index_alone(
    layout: &Layout,
    location_index: usize,
    pending: &Pending,
    location: Option<&LocationPending>,
) -> Option<String> {
    let location = location?;
    let more = location.files
        || location.under_way
        || location.rules
        || location.overflowed
        || !location.paths.is_empty()
        || !location.overflow_dirs.is_empty();
    if pending.everything || !location.index || more {
        return None;
    }
    let admin_dir = layout.locations.get(location_index)?.admin_dir.as_ref()?;
    index_stamp::of(&admin_dir.join("index"), &layout.object_format)
}

enum Settled {
    Change(RepositoryChange),
    /// The folder is gone: the list changed.
    Gone,
    Nothing,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{commit_all, git, path_text, repo_with_commit, scratch, write};

    fn state_for(repos: Vec<(i64, &Path)>) -> Vec<RepoState> {
        repos
            .into_iter()
            .map(|(id, path)| {
                let root = path.canonicalize().unwrap();
                let layout = read_layout(&root).unwrap();
                RepoState::new(
                    WatchedRepository {
                        id,
                        path: path_text(&root),
                    },
                    root,
                    layout,
                )
            })
            .collect()
    }

    #[test]
    fn the_layout_lists_every_checkout_and_the_folders_to_watch() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let inside = repo.join(".claude/worktrees/agent");
        let outside = scratch.path.join("outside");
        let gone = scratch.path.join("gone");
        git(
            &repo,
            &["worktree", "add", "--quiet", "-b", "a", &path_text(&inside)],
        );
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "b",
                &path_text(&outside),
            ],
        );
        git(
            &repo,
            &["worktree", "add", "--quiet", "-b", "c", &path_text(&gone)],
        );
        std::fs::remove_dir_all(&gone).unwrap();
        let layout = read_layout(&repo).unwrap();
        assert_eq!(layout.common_dir, repo.join(".git"));
        assert_eq!(layout.locations.len(), 4);
        assert_eq!(
            layout.locations[0].admin_dir.as_deref(),
            Some(repo.join(".git").as_path())
        );
        let gone_entry = layout
            .locations
            .iter()
            .find(|l| l.key == path_text(&gone))
            .unwrap();
        assert_eq!(
            gone_entry.work_tree, None,
            "a folder that is gone is not watched"
        );
        // The worktree inside the main checkout is covered by it, the git directory too.
        assert_eq!(layout.roots(), vec![repo.clone(), outside.clone()]);
    }

    #[test]
    fn a_bare_repository_watches_its_git_directory() {
        let scratch = scratch();
        let bare = scratch.path.join("shared.git");
        git(
            &scratch.path,
            &["init", "--quiet", "--bare", &path_text(&bare)],
        );
        let layout = read_layout(&bare).unwrap();
        assert_eq!(layout.common_dir, bare);
        assert_eq!(layout.locations[0].work_tree, None);
        assert_eq!(layout.roots(), vec![bare]);
    }

    #[test]
    fn paths_are_routed_to_the_innermost_checkout_and_git_files_by_allow_list() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let inside = repo.join(".claude/worktrees/agent");
        git(
            &repo,
            &["worktree", "add", "--quiet", "-b", "a", &path_text(&inside)],
        );
        let repos = state_for(vec![(7, &repo)]);
        let at = |path: &Path| route(&repos, path).map(|(_, target)| target);
        let git_dir = repo.join(".git");
        let linked_admin = repos[0].layout.locations[1].admin_dir.clone().unwrap();
        let linked_name = linked_admin
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            at(&repo.join("src/a.ts")),
            Some(Target::File(0, "src/a.ts".into()))
        );
        assert_eq!(
            at(&inside.join("b.ts")),
            Some(Target::File(1, "b.ts".into()))
        );
        assert_eq!(
            at(&inside.join(".git")),
            None,
            "a linked worktree's .git file"
        );
        assert_eq!(
            at(&repo.join("vendor/lib/.git/index")),
            None,
            "a nested repository"
        );
        assert_eq!(at(&git_dir.join("HEAD")), Some(Target::Refs));
        assert_eq!(at(&git_dir.join("index")), Some(Target::Index(0)));
        assert_eq!(at(&git_dir.join("index.lock")), None);
        assert_eq!(at(&git_dir.join("refs/heads/feat/x")), Some(Target::Refs));
        assert_eq!(
            at(&git_dir.join("refs/remotes/origin/main")),
            Some(Target::Refs)
        );
        assert_eq!(at(&git_dir.join("refs/tags/v1")), None);
        assert_eq!(at(&git_dir.join("packed-refs")), Some(Target::Refs));
        assert_eq!(at(&git_dir.join("info/exclude")), Some(Target::Rules));
        assert_eq!(at(&git_dir.join("worktrees")), Some(Target::Worktrees));
        assert_eq!(
            at(&git_dir.join("worktrees/new-one/gitdir")),
            Some(Target::Worktrees)
        );
        assert_eq!(
            at(&git_dir.join("worktrees").join(&linked_name).join("index")),
            Some(Target::Index(1))
        );
        assert_eq!(
            at(&git_dir.join("worktrees").join(&linked_name).join("HEAD")),
            Some(Target::Refs)
        );
        assert_eq!(
            at(&git_dir
                .join("worktrees")
                .join(&linked_name)
                .join("logs/HEAD")),
            None
        );
        // Every marker the list reads, in the main checkout's git directory and in a linked
        // one's, a folder's files too.
        for (marker, _) in UNDER_WAY {
            assert_eq!(
                at(&git_dir.join(marker)),
                Some(Target::UnderWay(0)),
                "{marker}"
            );
            assert_eq!(
                at(&git_dir.join("worktrees").join(&linked_name).join(marker)),
                Some(Target::UnderWay(1)),
                "{marker} of the linked worktree"
            );
        }
        assert_eq!(
            at(&git_dir.join("rebase-merge/done")),
            Some(Target::UnderWay(0))
        );
        assert_eq!(
            at(&git_dir
                .join("worktrees")
                .join(&linked_name)
                .join("rebase-apply/next")),
            Some(Target::UnderWay(1))
        );
        assert_eq!(at(&git_dir.join("MERGE_HEAD.lock")), None);
        for noise in [
            "objects/ab/cdef",
            "logs/HEAD",
            "FETCH_HEAD",
            "ORIG_HEAD",
            "fsmonitor--daemon/cookies/1-2",
            "hooks/pre-commit",
            "gc.pid",
        ] {
            assert_eq!(at(&git_dir.join(noise)), None, "{noise}");
        }
        assert_eq!(at(&repo), Some(Target::Root));
        assert_eq!(at(&inside), Some(Target::Worktrees));
        assert_eq!(at(Path::new("/elsewhere/file")), None);
    }

    #[test]
    fn a_change_of_the_index_alone_carries_its_stamp() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let mut repos = state_for(vec![(1, &repo)]);
        let layout = repos[0].layout.clone();
        assert_eq!(layout.object_format, "sha1");
        let index = layout.locations[0].admin_dir.clone().unwrap().join("index");
        let now = Instant::now();
        let file = || Target::File(0, PathBuf::from("a.txt"));
        let mut alone = |targets: Vec<Target>, everything: bool| {
            for target in targets {
                assert!(repos[0].record(target, now));
            }
            let mut pending = std::mem::take(&mut repos[0].pending);
            pending.everything = everything;
            index_alone(&layout, 0, &pending, pending.locations.get(&0))
        };

        let stamp = alone(vec![Target::Index(0)], false);
        assert!(stamp.is_some());
        assert_eq!(stamp, index_stamp::of(&index, "sha1"));
        // A file of the working tree in the same burst, before the index or after it.
        assert_eq!(alone(vec![file(), Target::Index(0)], false), None);
        assert_eq!(alone(vec![Target::Index(0), file()], false), None);
        let rules = Target::File(0, PathBuf::from(".gitignore"));
        assert_eq!(alone(vec![Target::Index(0), rules], false), None);
        // A marker of a command under way, with the index or after it.
        assert_eq!(
            alone(vec![Target::Index(0), Target::UnderWay(0)], false),
            None
        );
        assert_eq!(
            alone(vec![Target::UnderWay(0), Target::Index(0)], false),
            None
        );
        // Events lost: anything may have changed. In the git directory or above the checkout
        // (`everything`), or in a folder of the working tree (kept as its directory).
        assert_eq!(alone(vec![Target::Index(0)], true), None);
        // Files alone: no index change to stamp.
        assert_eq!(alone(vec![file()], false), None);
        // What `lost_under` leaves for a folder of the working tree, with the index changed.
        let mut lost = Pending::default();
        let location = lost.locations.entry(0).or_default();
        location.index = true;
        location.overflow_dirs.insert(PathBuf::from("src"));
        assert_eq!(index_alone(&layout, 0, &lost, lost.locations.get(&0)), None);
    }

    #[test]
    fn bursts_wait_for_quiet_and_reports_are_spaced() {
        let start = Instant::now();
        let mut pending = Pending::default();
        assert_eq!(pending.due(None), None);
        pending.touch(start);
        assert_eq!(pending.due(None), Some(start + QUIET));
        // Events keep coming: reported MAX_WAIT after the first.
        for step in 1..20 {
            pending.touch(start + Duration::from_millis(step * 100));
        }
        assert_eq!(pending.due(None), Some(start + MAX_WAIT));
        // Right after a report, the next waits for MIN_GAP.
        let mut next = Pending::default();
        let reported = start + Duration::from_millis(1000);
        next.touch(reported + Duration::from_millis(10));
        assert_eq!(next.due(Some(reported)), Some(reported + MIN_GAP));
    }

    #[test]
    fn ignored_paths_are_not_changes_and_their_directories_are_remembered() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, ".gitignore", "node_modules/\n*.log\nbuild\n");
        write(&repo, "build/keep/tracked.txt", "x");
        git(&repo, &["add", ".gitignore"]);
        git(&repo, &["add", "--force", "build/keep/tracked.txt"]);
        commit_all(&repo, "rules");
        let mut repos = state_for(vec![(1, &repo)]);
        let now = Instant::now();
        let file = |path: &str| Target::File(0, PathBuf::from(path));

        for path in [
            "node_modules/a/index.js",
            "node_modules/b/c/d.js",
            "debug.log",
        ] {
            assert!(repos[0].record(file(path), now));
        }
        let pending = std::mem::take(&mut repos[0].pending);
        let mut ignored = HashSet::new();
        let (relevant, asked) =
            relevant_paths(&repos[0].root, &pending.locations[&0], &mut ignored).unwrap();
        assert!(!relevant, "only ignored files changed");
        assert!(asked > 0);
        assert!(ignored.contains(Path::new("node_modules")), "{ignored:?}");
        repos[0].ignored_dirs[0] = ignored.clone();
        // Under a directory known to be ignored: dropped on arrival, nothing scheduled.
        assert!(!repos[0].record(file("node_modules/z/new.js"), now));
        assert!(repos[0].pending.is_empty());

        // A tracked file inside an ignored pattern's directory still counts.
        assert!(repos[0].record(file("build/keep/tracked.txt"), now));
        let pending = std::mem::take(&mut repos[0].pending);
        let (relevant, _) =
            relevant_paths(&repos[0].root, &pending.locations[&0], &mut ignored).unwrap();
        assert!(
            relevant,
            "build/keep holds a tracked file, so it is not ignored"
        );
        assert!(!ignored.contains(Path::new("build/keep")));

        // An ordinary file among ignored ones makes the burst a change.
        for path in ["node_modules/q.js", "src/new.ts"] {
            repos[0].record(file(path), now);
        }
        let pending = std::mem::take(&mut repos[0].pending);
        assert!(
            relevant_paths(&repos[0].root, &pending.locations[&0], &mut ignored)
                .unwrap()
                .0
        );

        // A .gitignore change always counts, without asking git.
        repos[0].record(file("sub/.gitignore"), now);
        let pending = std::mem::take(&mut repos[0].pending);
        assert_eq!(
            relevant_paths(&repos[0].root, &pending.locations[&0], &mut ignored).unwrap(),
            (true, 0)
        );
    }

    #[test]
    fn a_burst_too_large_to_keep_is_judged_by_its_directories() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, ".gitignore", "target/\n");
        commit_all(&repo, "rules");
        let mut repos = state_for(vec![(1, &repo)]);
        let now = Instant::now();
        for n in 0..(PATHS_PER_BURST + 500) {
            repos[0].record(
                Target::File(
                    0,
                    PathBuf::from(format!("target/debug/deps/{}/f{n}.o", n % 50)),
                ),
                now,
            );
        }
        let pending = std::mem::take(&mut repos[0].pending);
        let location = &pending.locations[&0];
        assert_eq!(location.paths.len(), PATHS_PER_BURST);
        assert!(!location.overflow_dirs.is_empty());
        let mut ignored = HashSet::new();
        assert!(
            !relevant_paths(&repos[0].root, location, &mut ignored)
                .unwrap()
                .0
        );
        for n in 0..(PATHS_PER_BURST + 10) {
            repos[0].record(Target::File(0, PathBuf::from(format!("gen/{n}.txt"))), now);
        }
        let pending = std::mem::take(&mut repos[0].pending);
        assert!(
            relevant_paths(&repos[0].root, &pending.locations[&0], &mut ignored)
                .unwrap()
                .0
        );
    }

    fn state_with(repos: Vec<RepoState>) -> State {
        State {
            repos,
            unwatched: HashMap::new(),
            roots: HashMap::new(),
            stream: RecommendedWatcher::new(|_| {}, notify::Config::default()).unwrap(),
            status: Arc::default(),
            counts: Counts::default(),
            on_change: Box::new(|_| {}),
        }
    }

    #[test]
    fn lost_events_are_judged_by_the_folder_they_were_lost_in() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, ".gitignore", "node_modules/\n");
        commit_all(&repo, "rules");
        let mut state = state_with(state_for(vec![(1, &repo)]));
        let now = Instant::now();
        let settle = |state: &mut State| {
            let pending = std::mem::take(&mut state.repos[0].pending);
            state.settle(0, pending)
        };
        // In an ignored folder: nothing.
        state.lost_under(&repo.join("node_modules/pkg/lib"), "test", now);
        assert!(matches!(settle(&mut state), Settled::Nothing));
        // Learned: the next loss there is dropped on arrival.
        state.lost_under(&repo.join("node_modules/other"), "test", now);
        assert!(state.repos[0].pending.is_empty());
        // In an ordinary folder: that checkout changed, refs did not.
        state.lost_under(&repo.join("src"), "test", now);
        let Settled::Change(change) = settle(&mut state) else {
            panic!("a loss in src is a change");
        };
        assert_eq!((change.refs, change.locations.len()), (false, 1));
        // Above the repository: everything.
        state.lost_under(&scratch.path, "test", now);
        let Settled::Change(change) = settle(&mut state) else {
            panic!("a loss above the repository is a change");
        };
        assert!(change.refs);
        assert_eq!(state.counts.errors.len(), 3, "{:?}", state.counts.errors);
    }

    /// A message naming a repository and the git chosen in Settings: each path with its kind,
    /// so the page can show `repo` for the one and `…/tools/bin/git` for the other.
    #[test]
    fn a_problem_says_what_each_path_is() {
        let problem = WatchProblem::naming(
            "/work/repo: there is no file at /opt/tools/bin/git".to_owned(),
            &[("/work/repo", PathKind::Repository)],
            &["/opt/tools/bin/git".to_owned(), "/usr/bin/gh".to_owned()],
        );
        assert_eq!(
            problem.paths,
            vec![
                NamedPath {
                    path: "/work/repo".to_owned(),
                    kind: PathKind::Repository
                },
                NamedPath {
                    path: "/opt/tools/bin/git".to_owned(),
                    kind: PathKind::Program
                },
            ]
        );
        // A path the message does not name is not listed.
        let lost = WatchProblem::naming("file events: gone".to_owned(), &[], &[]);
        assert!(lost.paths.is_empty());
    }

    /// Collects batches from a running watcher.
    struct Collector {
        receiver: Receiver<ChangeBatch>,
    }

    impl Collector {
        fn start() -> (Watcher, Self) {
            let (sender, receiver) = mpsc::channel();
            let watcher = Watcher::start(move |batch| {
                let _ = sender.send(batch);
            })
            .unwrap();
            (watcher, Self { receiver })
        }

        /// Batches arriving within `within`.
        fn gather(&self, within: Duration) -> Vec<ChangeBatch> {
            let until = Instant::now() + within;
            let mut batches = Vec::new();
            while let Some(left) = until.checked_duration_since(Instant::now()) {
                match self.receiver.recv_timeout(left) {
                    Ok(batch) => batches.push(batch),
                    Err(_) => break,
                }
            }
            batches
        }

        /// Waits until no batch has arrived for 1.5 s (at most 15 s), so that what an earlier
        /// step caused cannot land in the next step's window on a slow machine.
        fn quiet(&self) {
            for _ in 0..10 {
                if self.gather(Duration::from_millis(1500)).is_empty() {
                    return;
                }
            }
            panic!("batches kept coming");
        }

        /// The first batch that satisfies `wanted`, within `within`.
        fn wait_for(
            &self,
            within: Duration,
            wanted: impl Fn(&ChangeBatch) -> bool,
        ) -> Option<ChangeBatch> {
            let until = Instant::now() + within;
            while let Some(left) = until.checked_duration_since(Instant::now()) {
                match self.receiver.recv_timeout(left) {
                    Ok(batch) if wanted(&batch) => return Some(batch),
                    Ok(_) => {}
                    Err(_) => return None,
                }
            }
            None
        }
    }

    fn changed_location(batch: &ChangeBatch, key: &str) -> bool {
        batch
            .repositories
            .iter()
            .any(|change| change.locations.iter().any(|location| location == key))
    }

    /// The whole watcher on real file events: what counts, what does not, and following
    /// worktrees and the folder itself.
    #[test]
    fn the_watcher_reports_real_changes_and_nothing_else() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, ".gitignore", "node_modules/\n");
        commit_all(&repo, "rules");
        let key = path_text(&repo);
        let (watcher, batches) = Collector::start();
        watcher.set_repositories(vec![WatchedRepository {
            id: 1,
            path: key.clone(),
        }]);
        // Events from setting the repository up may still be on their way.
        batches.quiet();

        // gitool's own reads change nothing.
        write(&repo, "a.txt", "edited before watching quietly\n");
        batches.quiet();
        for _ in 0..3 {
            crate::status::location_status(&repo).unwrap();
            crate::diff::patch(&repo, &crate::diff::DiffTarget::Unstaged, None, None).unwrap();
            crate::repository::overview(crate::repository::Repository {
                id: 1,
                path: key.clone(),
                name: "main".into(),
                added_at: 0,
                position: 0,
                missing: false,
                archived_at: None,
            })
            .unwrap();
        }
        assert_eq!(
            batches.gather(Duration::from_millis(1500)),
            vec![],
            "reads report nothing"
        );

        // Ignored files: nothing.
        batches.quiet();
        for n in 0..200 {
            write(&repo, &format!("node_modules/pkg{}/file{n}.js", n % 7), "x");
        }
        assert_eq!(
            batches.gather(Duration::from_millis(1500)),
            vec![],
            "ignored writes"
        );
        assert!(watcher.status().ignore_checks >= 1);

        // An edit: the checkout changed, refs did not.
        write(&repo, "a.txt", "edited\n");
        let batch = batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &key)
            })
            .expect("the edit is reported");
        assert!(!batch.repositories[0].refs);

        // A commit: refs.
        commit_all(&repo, "second");
        batches
            .wait_for(Duration::from_secs(5), |batch| {
                batch.repositories.iter().any(|c| c.refs)
            })
            .expect("the commit is reported");

        // A worktree added outside: refs, and its files are watched from then on.
        let linked = scratch.path.join("linked");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feat",
                &path_text(&linked),
            ],
        );
        batches
            .wait_for(Duration::from_secs(5), |batch| {
                batch.repositories.iter().any(|c| c.refs)
            })
            .expect("the new worktree is reported");
        let linked_key = path_text(&linked);
        write(&linked, "new.txt", "n\n");
        batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &linked_key)
            })
            .expect("a file in the new worktree is reported");

        // No longer watched: nothing.
        batches.quiet();
        watcher.set_repositories(Vec::new());
        batches.gather(Duration::from_millis(500));
        write(&repo, "a.txt", "after\n");
        assert_eq!(
            batches.gather(Duration::from_millis(1500)),
            vec![],
            "not watched"
        );
        assert_eq!(watcher.status().repositories, 0);
        assert_eq!(watcher.status().folders, 0);

        // Watched again, then the folder goes away: the list changed.
        watcher.set_repositories(vec![WatchedRepository {
            id: 1,
            path: key.clone(),
        }]);
        batches.gather(Duration::from_millis(800));
        let aside = scratch.path.join("aside");
        std::fs::rename(&repo, &aside).unwrap();
        batches
            .wait_for(Duration::from_secs(6), |batch| batch.list)
            .expect("the missing folder is reported");
        assert_eq!(watcher.status().unwatched, 1);
        std::fs::rename(&aside, &repo).unwrap();
        batches
            .wait_for(Duration::from_secs(6), |batch| batch.list)
            .expect("the folder coming back is reported");
        assert_eq!(watcher.status().repositories, 1);
    }

    /// A symbolic link in a working tree to a folder elsewhere is one file to git (it tracks
    /// where the link points, not what is there), so a change behind the link changes nothing.
    /// FSEvents never follows links; inotify, which watches folder by folder, does unless told
    /// not to.
    #[test]
    fn a_change_behind_a_link_to_a_folder_is_not_reported() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let elsewhere = scratch.path.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, repo.join("linked")).unwrap();
        commit_all(&repo, "a link");
        let key = path_text(&repo);
        let (watcher, batches) = Collector::start();
        watcher.set_repositories(vec![WatchedRepository {
            id: 1,
            path: key.clone(),
        }]);
        batches.quiet();

        write(&elsewhere, "behind.txt", "x");
        write(&elsewhere, "deeper/behind.txt", "x");
        assert_eq!(
            batches.gather(Duration::from_millis(1500)),
            vec![],
            "changes behind a link"
        );
        // The watcher is alive all the same.
        write(&repo, "a.txt", "edited\n");
        batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &key)
            })
            .expect("the edit is reported");
    }

    /// A tick made through the operations entry, the list read after it, and the watcher's
    /// report of it: the index alone, with the stamp the list read carries (whether or not the
    /// read wrote the index again on its way). Then someone else's `git add`: the index alone
    /// with another stamp; and an edit with its `git add`: not the index alone.
    #[test]
    fn a_tick_is_reported_as_the_index_alone_with_the_stamp_the_list_read() {
        use crate::operations::{self, Context, Limits, Operation, Outcome};
        use crate::staging::{self, FilePick, Pick};

        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, "a.txt", "one\nTWO\n");
        write(&repo, "new.txt", "new\n");
        let key = path_text(&repo);
        let before = staging::uncommitted(&repo).unwrap();
        let (watcher, batches) = Collector::start();
        watcher.set_repositories(vec![WatchedRepository {
            id: 1,
            path: key.clone(),
        }]);
        batches.quiet();

        let files = before
            .files
            .iter()
            .map(|file| FilePick {
                path: file.path.clone(),
                fingerprint: file.fingerprint.clone(),
                pick: Pick::File,
            })
            .collect();
        let context = Context {
            environment: None,
            gh: None,
            limits: Limits {
                network: Duration::from_secs(60),
                local: Duration::from_secs(60),
            },
        };
        let result = operations::run_now(&context, &repo, &Operation::Stage { files }, &mut |_| {});
        assert!(matches!(result.outcome, Outcome::Done), "{result:?}");
        let read = staging::uncommitted(&repo).unwrap();
        let stamp = read
            .index_stamp
            .clone()
            .expect("the read knows the index it read");
        let batch = batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &key)
            })
            .expect("the tick is reported");
        let change = &batch.repositories[0];
        assert!(!change.refs);
        assert_eq!(
            change.index_only,
            vec![IndexOnly {
                location: key.clone(),
                stamp: stamp.clone(),
            }]
        );
        // A rewrite of the index by the read itself, if it came apart from the tick's: the
        // same stamp.
        for later in batches.gather(Duration::from_millis(1500)) {
            for change in later.repositories {
                assert_eq!(change.locations, vec![key.clone()]);
                assert_eq!(change.index_only.len(), 1);
                assert_eq!(change.index_only[0].stamp, stamp);
            }
        }

        // Someone else's `git add`, the edit reported first.
        write(&repo, "a.txt", "one\nthree\n");
        batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &key)
            })
            .expect("the edit is reported");
        batches.quiet();
        git(&repo, &["add", "a.txt"]);
        let batch = batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &key)
            })
            .expect("the add is reported");
        let other = &batch.repositories[0].index_only;
        assert_eq!(other.len(), 1);
        assert_ne!(other[0].stamp, stamp);
        assert_eq!(
            staging::uncommitted(&repo).unwrap().index_stamp.as_ref(),
            Some(&other[0].stamp)
        );

        // An edit and its `git add` in one burst.
        batches.quiet();
        write(&repo, "a.txt", "four\n");
        git(&repo, &["add", "a.txt"]);
        let batch = batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &key)
            })
            .expect("the edit and its add are reported");
        assert!(batch.repositories[0].index_only.is_empty());
    }

    /// The same in a linked worktree (its index is in the common git directory's
    /// `worktrees/<name>`), where agents work.
    #[test]
    fn a_tick_in_a_linked_worktree_is_reported_with_its_stamp() {
        use crate::operations::{self, Context, Limits, Operation, Outcome};
        use crate::staging::{self, FilePick, Pick};

        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let linked = scratch.path.join("linked");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feat",
                &path_text(&linked),
            ],
        );
        write(&linked, "new.txt", "new\n");
        let key = path_text(&linked);
        let before = staging::uncommitted(&linked).unwrap();
        let (watcher, batches) = Collector::start();
        watcher.set_repositories(vec![WatchedRepository {
            id: 1,
            path: path_text(&repo),
        }]);
        batches.quiet();
        let files = before
            .files
            .iter()
            .map(|file| FilePick {
                path: file.path.clone(),
                fingerprint: file.fingerprint.clone(),
                pick: Pick::File,
            })
            .collect();
        let context = Context {
            environment: None,
            gh: None,
            limits: Limits {
                network: Duration::from_secs(60),
                local: Duration::from_secs(60),
            },
        };
        let result =
            operations::run_now(&context, &linked, &Operation::Stage { files }, &mut |_| {});
        assert!(matches!(result.outcome, Outcome::Done), "{result:?}");
        let stamp = staging::uncommitted(&linked)
            .unwrap()
            .index_stamp
            .expect("the read knows the index it read");
        let batch = batches
            .wait_for(Duration::from_secs(5), |batch| {
                changed_location(batch, &key)
            })
            .expect("the tick is reported");
        let change = &batch.repositories[0];
        assert_eq!(
            change.locations,
            vec![key.clone()],
            "the main checkout did not change"
        );
        assert_eq!(
            change.index_only,
            vec![IndexOnly {
                location: key,
                stamp,
            }]
        );
    }

    /// A merge started and given up with the index as it was (`-s ours --no-commit`): only
    /// `MERGE_HEAD` and its like come and go, and the list's blockers with them. Each is a
    /// change of the checkout, never of its index alone, in the main checkout and in a linked
    /// worktree (whose markers are in `worktrees/<name>`).
    #[test]
    fn a_merge_started_or_given_up_with_the_same_index_is_not_the_index_alone() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        git(&repo, &["switch", "--quiet", "-c", "other"]);
        write(&repo, "b.txt", "other\n");
        commit_all(&repo, "other");
        git(&repo, &["switch", "--quiet", "main"]);
        write(&repo, "c.txt", "main\n");
        commit_all(&repo, "main");
        let linked = scratch.path.join("linked");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feat",
                &path_text(&linked),
                "main",
            ],
        );
        let (watcher, batches) = Collector::start();
        watcher.set_repositories(vec![WatchedRepository {
            id: 1,
            path: path_text(&repo),
        }]);
        batches.quiet();
        for checkout in [&repo, &linked] {
            let key = path_text(checkout);
            let blocked = || {
                !crate::staging::uncommitted(checkout)
                    .unwrap()
                    .blockers
                    .is_empty()
            };
            for (step, args, blocks) in [
                (
                    "a merge started",
                    &[
                        "merge",
                        "--quiet",
                        "-s",
                        "ours",
                        "--no-commit",
                        "--no-ff",
                        "other",
                    ][..],
                    true,
                ),
                ("the merge given up", &["merge", "--abort"][..], false),
            ] {
                batches.quiet();
                git(checkout, args);
                assert_eq!(blocked(), blocks, "{step} in {key}");
                let batch = batches
                    .wait_for(Duration::from_secs(5), |batch| {
                        changed_location(batch, &key)
                    })
                    .unwrap_or_else(|| panic!("{step} in {key} is reported"));
                for change in &batch.repositories {
                    assert!(
                        change.index_only.iter().all(|only| only.location != key),
                        "{step} in {key}: {change:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn setting_the_same_list_twice_reports_nothing() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let list = vec![WatchedRepository {
            id: 3,
            path: path_text(&repo),
        }];
        let (watcher, batches) = Collector::start();
        watcher.set_repositories(list.clone());
        batches.gather(Duration::from_millis(1200));
        for _ in 0..5 {
            watcher.set_repositories(list.clone());
        }
        assert_eq!(batches.gather(Duration::from_millis(1500)), vec![]);
        assert_eq!(watcher.status().repositories, 1);
        // A missing folder and a folder that is not a repository are listed, not watched,
        // and do not stop the others.
        let plain = scratch.path.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let mut more = list;
        more.push(WatchedRepository {
            id: 4,
            path: path_text(&scratch.path.join("nope")),
        });
        more.push(WatchedRepository {
            id: 5,
            path: path_text(&plain),
        });
        watcher.set_repositories(more);
        batches.gather(Duration::from_millis(300));
        let status = watcher.status();
        assert_eq!((status.repositories, status.unwatched), (1, 2));
    }
}
