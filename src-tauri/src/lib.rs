//! The Tauri shell. Commands here only forward to `gitool-core`, nearly all of them to the one
//! `Machine` it manages; anything worth testing lives there. What belongs to the computer in
//! front of the person stays here: the clipboard, opening Finder, a browser or a terminal,
//! updating the app, the windows and the self-tests. Where a session or a pull request opens
//! is looked up by the machine from a key; only the opening is done here.

mod machines;
mod selftest;
mod update;
mod worker_policy;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use gitool_core::avatars::{CommitAvatarAnswer, CommitAvatarAsk};
use gitool_core::commits::{self, CommitDetails, CommitPage, CommitRange};
use gitool_core::diff::{ChangedFile, DiffTarget, PatchStreamOptions, PatchStreamSummary};
use gitool_core::github::{RefreshReason, RepositoryPullRequests};
use gitool_core::machine::{EnvironmentStart, Machine, MachineConfig};
use gitool_core::operations::{Operation, Preview, PreviewAnswer, RunEvent, RunResult, Snapshot};
use gitool_core::repository::{Added, Repository, RepositoryOverview};
use gitool_core::sessions::{
    self, OpenWith, RepositorySessions, ScanLimits, ScanStatus, Schedule, SessionOpened,
    SessionRoot, SessionRoots,
};
use gitool_core::staging::Uncommitted;
use gitool_core::status::LocationStatus;
use gitool_core::store::{self, BranchNote};
use gitool_core::terminal::{self, TerminalApp, TerminalChoice};
use gitool_core::tools::{self, Tool, ToolsReport};
use gitool_core::update::{Rehearsal, RestartAnswer, UpdateInfo, UpdateState};
use gitool_core::watch::{ChangeBatch, WatchStatus};
use tauri::Manager;
use tauri::ipc::{Channel, InvokeResponseBody, Response};

/// Runs blocking work (a git process, a database query) off the async runtime's threads
/// and turns any error into the text the page shows.
async fn blocking<T, E>(work: impl FnOnce() -> Result<T, E> + Send + 'static) -> Result<T, String>
where
    T: Send + 'static,
    E: std::fmt::Display + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("background task failed: {error}"))?
        .map_err(|error| error.to_string())
}

/// This machine's core (managed state): the database, the file watcher, the session indexer,
/// what was read from GitHub, the operations running now (see `gitool_core::machine`).
fn machine(app: &tauri::AppHandle) -> Machine {
    app.state::<Machine>().inner().clone()
}

#[tauri::command]
fn ping(app: tauri::AppHandle, message: String) -> String {
    machine(&app).reads().ping(&message)
}

/// The repositories in the list (not archived), in sidebar order.
#[tauri::command]
async fn repo_list(app: tauri::AppHandle) -> Result<Vec<Repository>, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().repositories()).await
}

/// The archived repositories, most recently archived first.
#[tauri::command]
async fn repo_archived_list(app: tauri::AppHandle) -> Result<Vec<Repository>, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().archived_repositories()).await
}

/// Registers the repository that `path` (any of its checkouts, or a folder inside one)
/// belongs to; restores it when it is archived.
#[tauri::command]
async fn repo_add(app: tauri::AppHandle, path: PathBuf) -> Result<Added, String> {
    let machine = machine(&app);
    blocking(move || machine.bookkeeping().add_repository(&path)).await
}

/// Takes a repository out of the list, keeping its notes. Nothing on disk changes.
#[tauri::command]
async fn repo_archive(app: tauri::AppHandle, id: i64) -> Result<Repository, String> {
    let machine = machine(&app);
    blocking(move || machine.bookkeeping().archive_repository(id)).await
}

/// Puts an archived repository back in the list, with its notes.
#[tauri::command]
async fn repo_restore(app: tauri::AppHandle, id: i64) -> Result<Repository, String> {
    let machine = machine(&app);
    blocking(move || machine.bookkeeping().restore_repository(id)).await
}

/// Deletes an archived repository and its notes for good; refuses one that is not
/// archived. Nothing on disk changes.
#[tauri::command]
async fn repo_delete(app: tauri::AppHandle, id: i64) -> Result<(), String> {
    let machine = machine(&app);
    blocking(move || machine.bookkeeping().delete_repository(id)).await
}

/// Locations, branches and base branch of a registered repository, read live from git.
/// The database is only held while looking up the path, not while git runs.
#[tauri::command]
async fn repo_overview(app: tauri::AppHandle, id: i64) -> Result<RepositoryOverview, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().overview(id)).await
}

/// What each operation would do in a repository, side by side (the actions of a branch's
/// menu, asked when it opens). Reads only.
#[tauri::command]
async fn operation_previews(
    app: tauri::AppHandle,
    id: i64,
    operations: Vec<Operation>,
) -> Result<Vec<PreviewAnswer>, String> {
    let machine = machine(&app);
    blocking(move || machine.operations().previews(id, &operations)).await
}

/// What one operation would do, to confirm (and, for a pull request, with its form). `folder`
/// names the checkout of an operation asked in one (a commit).
#[tauri::command]
async fn operation_preview(
    app: tauri::AppHandle,
    id: i64,
    operation: Operation,
    folder: Option<PathBuf>,
) -> Result<Preview, String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .operations()
            .preview(id, &operation, folder.as_deref())
    })
    .await
}

/// Runs an operation after its preview: `expected` is the preview's snapshot, and the run
/// refuses when the repository no longer matches it. What the commands print goes to
/// `on_event` as it comes. `run` is the page's own number for this run, for `operation_cancel`;
/// `folder` names the checkout of an operation asked in one (a commit), as for the preview.
/// Until it ends, a restart into an update waits (and says for what).
#[tauri::command]
async fn operation_run(
    app: tauri::AppHandle,
    id: i64,
    run: u32,
    operation: Operation,
    expected: Snapshot,
    on_event: Channel<RunEvent>,
    folder: Option<PathBuf>,
) -> Result<RunResult, String> {
    let machine = machine(&app);
    blocking(move || {
        machine.operations().run(
            id,
            run,
            &operation,
            &expected,
            folder.as_deref(),
            &mut |event| {
                let _ = on_event.send(event);
            },
        )
    })
    .await
}

/// Stages or unstages in the checkout `folder` of a repository without a confirmation: the
/// core previews and runs at once with that preview's snapshot (`operations::run_now`), and
/// refuses when a file is no longer what the page read (its fingerprint). Anything but a stage
/// or an unstage is refused.
#[tauri::command]
async fn operation_run_now(
    app: tauri::AppHandle,
    id: i64,
    folder: PathBuf,
    operation: Operation,
) -> Result<RunResult, String> {
    let machine = machine(&app);
    blocking(move || machine.operations().run_now(id, &folder, &operation)).await
}

/// The app's version and build, and where updating stands (see update.rs).
#[tauri::command]
fn update_info(app: tauri::AppHandle) -> UpdateInfo {
    let version = app.package_info().version.to_string();
    app.state::<update::Updates>().info(version)
}

/// Sends every update state to `on_state` from now on, the current one first. A second
/// subscription (the page reloaded) replaces the first.
#[tauri::command]
fn update_subscribe(app: tauri::AppHandle, on_state: Channel<UpdateState>) {
    app.state::<update::Updates>().subscribe(on_state);
}

/// Checks for a newer release now, when a check may start (and downloads what it finds);
/// answers the state.
#[tauri::command]
fn update_check(app: tauri::AppHandle) -> UpdateState {
    update::start_check(&app)
}

/// Downloads the update found again, after a download or an install failed.
#[tauri::command]
fn update_download(app: tauri::AppHandle) -> UpdateState {
    update::start_download(&app)
}

/// Installs the downloaded update and restarts, unless an operation is running. The file
/// watcher stops just before installing (and starts again if installing fails).
#[tauri::command]
async fn update_restart(app: tauri::AppHandle) -> Result<RestartAnswer, String> {
    blocking(move || {
        let machine = machine(&app);
        Ok::<_, String>(update::restart(&app, &machine))
    })
    .await
}

/// Turns automatic update checks on or off, and keeps the choice.
#[tauri::command]
async fn update_auto_set(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    let machine = machine(&app);
    blocking(move || machine.set_auto_check(on)).await?;
    app.state::<update::Updates>().set_auto(on);
    Ok(())
}

/// Opens the newest release's page (built in the core from the repository the build knows) in
/// the browser. In a self-test it opens nothing and gives the address back.
#[tauri::command]
async fn update_open_release_page(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let url = app
        .state::<update::Updates>()
        .release_page()
        .ok_or("this build does not know where its releases are")?;
    if selftest::active() {
        return Ok(Some(url));
    }
    blocking(move || gitool_core::opener::open_url(&url)).await?;
    Ok(None)
}

/// Self-tests only: sets the update state whole, what checks and downloads rehearse instead
/// of asking the network, and the repository whose release page is named.
#[tauri::command]
fn selftest_update_set(
    app: tauri::AppHandle,
    state: Option<UpdateState>,
    rehearsal: Option<Rehearsal>,
    repository: Option<String>,
) -> Result<(), String> {
    if !selftest::active() {
        return Err("only in a self-test".into());
    }
    app.state::<update::Updates>()
        .rehearse(state, rehearsal, repository)
}

/// Stops a running operation at its network step (fetching, pushing); other steps run to
/// their end. Nothing happens when the run is over.
#[tauri::command]
fn operation_cancel(app: tauri::AppHandle, run: u32) {
    machine(&app).operations().cancel(run);
}

/// When the repository's remotes were last fetched (by anyone), in milliseconds since 1970.
#[tauri::command]
async fn repo_last_fetched(app: tauri::AppHandle, id: i64) -> Result<Option<i64>, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().last_fetched(id)).await
}

/// The repository's pull requests, read again with gh when `reason` calls for it (see
/// `gitool_core::github::refresh_due`); never asks gh for a repository with no remote on
/// github.com.
#[tauri::command]
async fn pull_requests_refresh(
    app: tauri::AppHandle,
    id: i64,
    reason: RefreshReason,
) -> Result<RepositoryPullRequests, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().refresh_pull_requests(id, reason)).await
}

/// Opens a pull request of a repository (by number, as last read) in the browser and returns
/// its address; refuses anything but an https address. A self-test opens nothing (a browser
/// would come up in front of whoever is at the machine) and gets the address back unopened.
#[tauri::command]
async fn pull_request_open(app: tauri::AppHandle, id: i64, number: u64) -> Result<String, String> {
    let machine = machine(&app);
    let url = blocking(move || machine.reads().pull_request_url(id, number)).await?;
    if selftest::active() {
        return Ok(url);
    }
    blocking(move || gitool_core::opener::open_url(&url).map(|()| url)).await
}

/// The uncommitted changes of the checkout at `repo` (HEAD against the working tree,
/// untracked files included) and what of each is staged, line by line where it can be told.
/// Reads only.
#[tauri::command]
async fn staging_uncommitted(app: tauri::AppHandle, repo: PathBuf) -> Result<Uncommitted, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().uncommitted(&repo)).await
}

/// Every staged line of one file of the checkout at `repo`, for a file with more runs of them
/// than `staging_uncommitted` carries, in its compact form (`FileLines::to_bytes`), as raw
/// bytes. Reads only.
#[tauri::command]
async fn staging_staged_lines(
    app: tauri::AppHandle,
    repo: PathBuf,
    path: String,
) -> Result<Response, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().staged_lines(&repo, &path))
        .await
        .map(Response::new)
}

/// Staged, unstaged, untracked and conflicted files of the checkout at `path`.
#[tauri::command]
async fn location_status(app: tauri::AppHandle, path: PathBuf) -> Result<LocationStatus, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().location_status(&path)).await
}

/// The notes people wrote on the branches of one repository.
#[tauri::command]
async fn branch_notes(
    app: tauri::AppHandle,
    repository_id: i64,
) -> Result<Vec<BranchNote>, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().branch_notes(repository_id)).await
}

/// Saves the note on a branch; an empty one clears it.
#[tauri::command]
async fn branch_note_set(
    app: tauri::AppHandle,
    repository_id: i64,
    branch: String,
    description: String,
) -> Result<Option<BranchNote>, String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .bookkeeping()
            .set_branch_note(repository_id, &branch, &description)
    })
    .await
}

/// The files `target` changes (unstaged when absent), without their content.
#[tauri::command]
async fn diff_changed_files(
    app: tauri::AppHandle,
    repo: PathBuf,
    target: Option<DiffTarget>,
) -> Result<Vec<ChangedFile>, String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .reads()
            .changed_files(&repo, &target.unwrap_or_default())
    })
    .await
}

/// The patch for the whole target or one path, as raw bytes: a large patch must not
/// pay for JSON encoding on its way to the page. `previous_path` lets git pair a
/// renamed file with where it came from.
#[tauri::command]
async fn diff_patch(
    app: tauri::AppHandle,
    repo: PathBuf,
    path: Option<String>,
    previous_path: Option<String>,
    target: Option<DiffTarget>,
) -> Result<Response, String> {
    let machine = machine(&app);
    blocking(move || {
        machine.reads().patch(
            &repo,
            &target.unwrap_or_default(),
            path.as_deref(),
            previous_path.as_deref(),
        )
    })
    .await
    .map(Response::new)
}

/// Streams the patch to `on_batch` in batches of whole files and resolves with a summary
/// once git is done. A batch the page can no longer receive stops the stream. With
/// `fingerprint`, the summary carries the target's fingerprint, taken before git started.
#[tauri::command]
async fn diff_patch_stream(
    app: tauri::AppHandle,
    repo: PathBuf,
    max_file_bytes: Option<usize>,
    on_batch: Channel<InvokeResponseBody>,
    target: Option<DiffTarget>,
    fingerprint: Option<bool>,
) -> Result<PatchStreamSummary, String> {
    let machine = machine(&app);
    blocking(move || {
        let options = PatchStreamOptions {
            max_file_bytes,
            fingerprint: fingerprint.unwrap_or(false),
            ..PatchStreamOptions::default()
        };
        machine
            .reads()
            .stream_patch(&repo, &target.unwrap_or_default(), options, |batch| {
                on_batch
                    .send(InvokeResponseBody::Raw(batch.to_vec()))
                    .is_ok()
            })
    })
    .await
}

/// A short text that changes when the patch of `target` (unstaged when absent) may have,
/// so that a diff on screen reloads only when its content moved.
#[tauri::command]
async fn diff_fingerprint(
    app: tauri::AppHandle,
    repo: PathBuf,
    target: Option<DiffTarget>,
) -> Result<String, String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .reads()
            .diff_fingerprint(&repo, &target.unwrap_or_default())
    })
    .await
}

/// A page of a branch's commits (its own, the history it shares with the base, or a branch's
/// whole history), newest first, each marked when its push target does not have it.
#[tauri::command]
async fn commit_page(
    app: tauri::AppHandle,
    repo: PathBuf,
    range: CommitRange,
    skip: u32,
    count: Option<u32>,
) -> Result<CommitPage, String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .reads()
            .commit_page(&repo, &range, skip, count.unwrap_or(commits::PAGE_SIZE))
    })
    .await
}

/// A short text that changes when a list of `branch`'s commits may have (its tip, the base's,
/// its push target's), and never because a file was edited.
#[tauri::command]
async fn commit_list_key(
    app: tauri::AppHandle,
    repo: PathBuf,
    branch: String,
    base: Option<String>,
) -> Result<String, String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .reads()
            .commit_list_key(&repo, &branch, base.as_deref())
    })
    .await
}

/// One commit with its whole message, marked against `branch`'s push target when given.
#[tauri::command]
async fn commit_details(
    app: tauri::AppHandle,
    repo: PathBuf,
    id: String,
    branch: Option<String>,
) -> Result<CommitDetails, String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .reads()
            .commit_details(&repo, &id, branch.as_deref())
    })
    .await
}

/// The pictures of commits' people in a repository, by address: asks GitHub (with gh, by
/// commit, never sending an address) about those not known yet when it can, and keeps what it
/// says (see `gitool_core::avatars`). Never fails for want of an answer: what could not be
/// asked is said so. Reads the repository only.
#[tauri::command]
async fn commit_avatars(
    app: tauri::AppHandle,
    id: i64,
    asks: Vec<CommitAvatarAsk>,
) -> Result<Vec<CommitAvatarAnswer>, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().commit_avatars(id, &asks)).await
}

/// Where PATH came from, and which git and gh are used. Waits for the startup resolution
/// only when no remembered PATH could be started with.
#[tauri::command]
async fn tools_info(app: tauri::AppHandle) -> Result<ToolsReport, String> {
    let machine = machine(&app);
    blocking(move || Ok::<_, String>(machine.reads().tools_report())).await
}

/// Uses `path` for `tool` from now on, after checking that it is that tool; `None` looks
/// the tool up on PATH again. Stored, so it applies to later launches too.
#[tauri::command]
async fn tool_path_set(
    app: tauri::AppHandle,
    tool: Tool,
    path: Option<String>,
) -> Result<ToolsReport, String> {
    let machine = machine(&app);
    blocking(move || machine.bookkeeping().set_tool_path(tool, path.as_deref())).await
}

/// Puts `text` on the clipboard (a path shown shortened, say), whether or not the window
/// has focus.
#[tauri::command]
async fn clipboard_write(text: String) -> Result<(), String> {
    blocking(move || gitool_core::clipboard::copy_text(&text)).await
}

/// Sends every batch of changes the watcher reports to `on_change`, from now on. A second
/// subscription (the page reloaded) replaces the first. When the environment already
/// changed after startup, says so at once: the page may have read with the old one.
#[tauri::command]
fn watch_subscribe(app: tauri::AppHandle, on_change: Channel<ChangeBatch>) {
    machine(&app).listen_changes(move |batch| {
        let _ = on_change.send(batch);
    });
}

/// What the watcher covers and has reported so far.
#[tauri::command]
fn watch_status(app: tauri::AppHandle) -> WatchStatus {
    machine(&app).reads().watch_status()
}

/// Asks for a scan of the agents' session records, after the running one if any.
#[tauri::command]
fn session_scan(app: tauri::AppHandle) -> ScanStatus {
    machine(&app).reads().scan_sessions()
}

/// Whether a scan runs, how far it is, and what the last one did.
#[tauri::command]
fn session_scan_status(app: tauri::AppHandle) -> ScanStatus {
    machine(&app).reads().scan_status()
}

/// Sends the scan status to `on_status` whenever it changes (at most every 250 ms while a
/// scan runs). A second subscription (the page reloaded) replaces the first.
#[tauri::command]
fn session_scan_subscribe(app: tauri::AppHandle, on_status: Channel<ScanStatus>) {
    machine(&app).listen_scan_status(move |status| {
        let _ = on_status.send(status.clone());
    });
}

/// How many sessions each branch and location of a repository has. Quick enough for every
/// refresh of the branch list.
#[tauri::command]
async fn session_counts(
    app: tauri::AppHandle,
    repository_id: i64,
) -> Result<RepositorySessions, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().session_counts(repository_id)).await
}

/// A repository's sessions, each with its title, times and resume command, by branch and
/// location.
#[tauri::command]
async fn session_list(
    app: tauri::AppHandle,
    repository_id: i64,
) -> Result<RepositorySessions, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().session_list(repository_id)).await
}

/// Assigns a session to a branch by hand; it then appears there and nowhere else.
#[tauri::command]
async fn session_bind(
    app: tauri::AppHandle,
    session: i64,
    repository_id: i64,
    branch: String,
) -> Result<(), String> {
    let machine = machine(&app);
    blocking(move || {
        machine
            .bookkeeping()
            .bind_session(session, repository_id, &branch)
    })
    .await
}

/// Lets a session be placed by its directories and branches again.
#[tauri::command]
async fn session_unbind(app: tauri::AppHandle, session: i64) -> Result<(), String> {
    let machine = machine(&app);
    blocking(move || machine.bookkeeping().unbind_session(session)).await
}

/// Opens a session's folder in Finder and says which folder it was. The page names the
/// session, never a path: the folder is the one its list shows, looked up by the machine. A
/// self-test never opens anything (a Finder window would come up in front of whoever is at
/// the machine): it gets the folder back unopened, to check what would have been opened.
#[tauri::command]
async fn session_open_folder(app: tauri::AppHandle, session: i64) -> Result<String, String> {
    let machine = machine(&app);
    let folder = blocking(move || machine.reads().session_folder(session)).await?;
    if selftest::active() {
        return Ok(folder);
    }
    blocking(move || gitool_core::opener::open_folder(Path::new(&folder)).map(|()| folder)).await
}

/// Which terminals are installed: looked for in their places on this disk, or, in a self-test,
/// a fixed list (Terminal, Warp and iTerm2, not Ghostty) whatever this machine has.
fn installed_terminals() -> terminal::Installed {
    if selftest::active() {
        terminal::Installed::synthetic()
    } else {
        terminal::Installed::look(Path::new("/"))
    }
}

/// "Open session": opens a session where it was started and says where it went. A session
/// started in Claude Code Desktop goes to Desktop and a Codex session to the Codex app, each by
/// its link (`claude://`, `codex://`); a Claude Code session started in a terminal goes to the
/// terminal chosen in Settings, which runs its resume command. The page names the session,
/// never a link, an id or a command: what to open is decided in the core, from the session's
/// row. A self-test never opens anything and writes no script (an app would come up in front
/// of whoever is at the machine): it gets the link or the command back, to check.
#[tauri::command]
async fn session_open(app: tauri::AppHandle, session: i64) -> Result<SessionOpened, String> {
    let machine = machine(&app);
    let (opening, chosen) = blocking(move || {
        let opening = machine.reads().session_opening(session)?;
        // The terminal chosen is this computer's setting, not the machine's.
        let chosen = machine.terminal()?;
        Ok::<_, String>((opening, chosen))
    })
    .await?;
    match opening {
        sessions::Opening::App(link) => {
            let opened = SessionOpened {
                opens_with: link.app(),
                terminal: None,
                terminal_name: None,
                unopened: selftest::active().then(|| link.as_str().to_owned()),
            };
            if !selftest::active() {
                blocking(move || gitool_core::opener::open_session_link(&link)).await?;
            }
            Ok(opened)
        }
        sessions::Opening::Terminal { command } => {
            let launch =
                blocking(move || terminal::plan(chosen, &installed_terminals(), command)).await?;
            let opened = SessionOpened {
                opens_with: OpenWith::Terminal,
                terminal: Some(launch.terminal()),
                terminal_name: Some(launch.terminal().name().to_owned()),
                unopened: selftest::active().then(|| launch.command().to_owned()),
            };
            if !selftest::active() {
                blocking(move || terminal::launch(&launch, &terminal::scripts_dir())).await?;
            }
            Ok(opened)
        }
    }
}

/// The terminal sessions started in a terminal are resumed in, and which terminals are
/// installed (looked for now, not at startup).
#[tauri::command]
async fn terminal_info(app: tauri::AppHandle) -> Result<TerminalChoice, String> {
    let machine = machine(&app);
    blocking(move || {
        let chosen = machine.terminal()?;
        Ok::<_, String>(terminal::choice(chosen, &installed_terminals()))
    })
    .await
}

/// Chooses that terminal; one that is not installed is taken too (opening then says so).
#[tauri::command]
async fn terminal_set(
    app: tauri::AppHandle,
    terminal: TerminalApp,
) -> Result<TerminalChoice, String> {
    let machine = machine(&app);
    blocking(move || {
        machine.set_terminal(terminal)?;
        let chosen = machine.terminal()?;
        Ok::<_, String>(terminal::choice(chosen, &installed_terminals()))
    })
    .await
}

/// The folders scanned for session records, and whether they exist.
#[tauri::command]
async fn session_roots(app: tauri::AppHandle) -> Result<SessionRoots, String> {
    let machine = machine(&app);
    blocking(move || machine.reads().session_roots()).await
}

/// Chooses the folders scanned for session records; `None` goes back to the defaults. Takes
/// effect at the next scan.
#[tauri::command]
async fn session_roots_set(
    app: tauri::AppHandle,
    roots: Option<Vec<SessionRoot>>,
) -> Result<SessionRoots, String> {
    let machine = machine(&app);
    blocking(move || machine.bookkeeping().set_session_roots(roots)).await
}

/// Starts the app.
///
/// # Panics
/// Panics if the Tauri runtime cannot start, which leaves nothing to recover.
pub fn run() {
    let mut context = tauri::generate_context!();
    selftest::adjust_config(context.config_mut());
    // Built in `setup` instead, where every response served to them can get a policy
    // (worker_policy.rs); after `adjust_config`, so they are built as a self-test wants them.
    let windows = worker_policy::claim_windows(context.config_mut());
    let updates_configured = update::configured(context.config());
    let builder = tauri::Builder::default();
    // A self-test must not take the keyboard from the app in front (see selftest.rs);
    // a normal launch activates as it always has.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!selftest::active());
    let builder = builder
        .runtime(tauri_runtime_wry::Wry::default())
        .plugin(tauri_plugin_dialog::init());
    // The updater only in a build that carries the update key (the release configuration's):
    // it does not start without one. The page gets none of its commands (no `updater:`
    // permission); updating goes through update.rs.
    let builder = if updates_configured {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    // Self-test only: keeps the page's content security policy violations from its first
    // moment, for the report (selftest.rs). A normal launch carries no such script.
    let builder = if selftest::active() {
        builder.plugin(selftest::policy_watch())
    } else {
        builder
    };
    builder
        .invoke_handler(tauri::generate_handler![
            ping,
            repo_list,
            repo_archived_list,
            repo_add,
            repo_archive,
            repo_restore,
            repo_delete,
            repo_overview,
            location_status,
            staging_uncommitted,
            staging_staged_lines,
            branch_notes,
            branch_note_set,
            diff_changed_files,
            diff_patch,
            diff_patch_stream,
            diff_fingerprint,
            commit_page,
            commit_list_key,
            commit_details,
            commit_avatars,
            tools_info,
            tool_path_set,
            watch_subscribe,
            watch_status,
            session_scan,
            session_scan_status,
            session_scan_subscribe,
            session_counts,
            session_list,
            session_bind,
            session_unbind,
            session_open_folder,
            session_open,
            terminal_info,
            terminal_set,
            session_roots,
            session_roots_set,
            operation_previews,
            operation_preview,
            operation_run,
            operation_run_now,
            operation_cancel,
            repo_last_fetched,
            pull_requests_refresh,
            pull_request_open,
            clipboard_write,
            update_info,
            update_subscribe,
            update_check,
            update_download,
            update_restart,
            update_auto_set,
            update_open_release_page,
            selftest_update_set,
            machines::machine_list,
            machines::machine_add,
            machines::machine_edit,
            machines::machine_remove,
            machines::machine_retry,
            machines::machine_subscribe,
            machines::machine_ask,
            machines::machine_patch,
            machines::machine_patch_stream,
            selftest::selftest_config,
            selftest::selftest_report,
            selftest::selftest_log,
            selftest::selftest_wait,
            selftest::selftest_snapshot,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(true) = event {
                if let Some(machine) = window.try_state::<Machine>() {
                    machine.focused();
                }
                if let Some(machines) = window.try_state::<Arc<machines::Machines>>() {
                    machines.links.focused();
                }
            }
        })
        .setup(move |app| {
            // First, where Tauri would have built them from the configuration.
            worker_policy::create_windows(app, &windows, selftest::note_stamped)?;
            let throwaway = selftest::data_dir();
            let remembers_environment =
                throwaway.is_none() || std::env::var_os(store::DATA_DIR_ENV).is_some();
            let default_dir = match throwaway {
                Some(dir) => dir,
                None => app.path().app_data_dir()?,
            };
            let machine = Machine::start(MachineConfig {
                data_dir: store::data_dir(default_dir),
                home: sessions::home(),
                // A self-test scans only when it asks, after pointing the roots at its own
                // synthetic folders: the default roots are a real person's records.
                schedule: if selftest::active() {
                    Schedule::manual()
                } else {
                    Schedule::standard()
                },
                scan_limits: ScanLimits::default(),
                // Not remembered in a self-test's throwaway data folder, deleted when it ends.
                environment: EnvironmentStart::Resolve {
                    shell: tools::login_shell(),
                    timeout: tools::SHELL_TIMEOUT,
                    remember: remembers_environment,
                },
            })?;
            app.manage(update::Updates::new(updates_configured, machine.data_dir()));
            // The other machines connect in the background from now on.
            app.manage(machines::start(machine.data_dir()));
            app.manage(machine);
            // Checks for updates by itself, in a build that updates itself (never offline).
            update::start_schedule(app.handle());
            selftest::prepare(app);
            Ok(())
        })
        .build(context)
        .expect("error while running tauri application")
        .run(|app, event| {
            // Leaving (a restart for an update too): every helper sees its input end, rather
            // than its connection dropped when the process is gone.
            if let tauri::RunEvent::Exit = event
                && let Some(machines) = app.try_state::<Arc<machines::Machines>>()
            {
                machines.links.close_all();
            }
        });
}
