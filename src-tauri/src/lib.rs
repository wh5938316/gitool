//! The Tauri shell. Commands here only forward to `gitool-core`; anything worth testing
//! lives there.

mod selftest;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use gitool_core::diff::{self, ChangedFile, DiffTarget, PatchStreamOptions, PatchStreamSummary};
use gitool_core::repository::{self, Added, Repository, RepositoryOverview};
use gitool_core::status::{self, LocationStatus};
use gitool_core::store::{self, Store, TaskNote, TaskStatus};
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

/// The database, opened on first use: a launch that never needs it (the ping
/// self-test, for one) never creates it.
struct AppState {
    data_dir: PathBuf,
    store: OnceLock<Result<Arc<Mutex<Store>>, String>>,
}

impl AppState {
    fn store(&self) -> Result<Arc<Mutex<Store>>, String> {
        self.store
            .get_or_init(|| {
                Store::open(&self.data_dir)
                    .map(|store| Arc::new(Mutex::new(store)))
                    .map_err(|error| error.to_string())
            })
            .clone()
    }
}

/// Runs `work` with the database, off the async runtime's threads.
async fn with_store<T: Send + 'static>(
    app: tauri::AppHandle,
    work: impl FnOnce(&mut Store) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    blocking(move || {
        let store = app.state::<AppState>().store()?;
        let mut store = store
            .lock()
            .map_err(|_| "the database is unusable after an earlier failure".to_owned())?;
        work(&mut store)
    })
    .await
}

#[tauri::command]
fn ping(message: String) -> String {
    gitool_core::ping(&message)
}

/// The repositories in the list (not archived), in sidebar order.
#[tauri::command]
async fn repo_list(app: tauri::AppHandle) -> Result<Vec<Repository>, String> {
    with_store(app, |store| {
        repository::list(store).map_err(|error| error.to_string())
    })
    .await
}

/// The archived repositories, most recently archived first.
#[tauri::command]
async fn repo_archived_list(app: tauri::AppHandle) -> Result<Vec<Repository>, String> {
    with_store(app, |store| {
        repository::list_archived(store).map_err(|error| error.to_string())
    })
    .await
}

/// Registers the repository that `path` (any of its checkouts, or a folder inside one)
/// belongs to; restores it when it is archived.
#[tauri::command]
async fn repo_add(app: tauri::AppHandle, path: PathBuf) -> Result<Added, String> {
    with_store(app, move |store| {
        repository::add(store, &path).map_err(|error| error.to_string())
    })
    .await
}

/// Takes a repository out of the list, keeping its notes. Nothing on disk changes.
#[tauri::command]
async fn repo_archive(app: tauri::AppHandle, id: i64) -> Result<Repository, String> {
    with_store(app, move |store| {
        store
            .archive_repository(id)
            .map(Repository::from)
            .map_err(|error| error.to_string())
    })
    .await
}

/// Puts an archived repository back in the list, with its notes.
#[tauri::command]
async fn repo_restore(app: tauri::AppHandle, id: i64) -> Result<Repository, String> {
    with_store(app, move |store| {
        store
            .restore_repository(id)
            .map(Repository::from)
            .map_err(|error| error.to_string())
    })
    .await
}

/// Deletes an archived repository and its notes for good; refuses one that is not
/// archived. Nothing on disk changes.
#[tauri::command]
async fn repo_delete(app: tauri::AppHandle, id: i64) -> Result<(), String> {
    with_store(app, move |store| {
        store
            .delete_repository(id)
            .map_err(|error| error.to_string())
    })
    .await
}

/// Locations, branches and base branch of a registered repository, read live from git.
/// The database is only held while looking up the path, not while git runs.
#[tauri::command]
async fn repo_overview(app: tauri::AppHandle, id: i64) -> Result<RepositoryOverview, String> {
    let record = with_store(app, move |store| {
        store.repository(id).map_err(|error| error.to_string())
    })
    .await?;
    blocking(move || repository::overview(record.into())).await
}

/// Staged, unstaged, untracked and conflicted files of the checkout at `path`.
#[tauri::command]
async fn location_status(path: PathBuf) -> Result<LocationStatus, String> {
    blocking(move || status::location_status(&path)).await
}

/// The notes people wrote on the tasks of one repository.
#[tauri::command]
async fn task_notes(app: tauri::AppHandle, repository_id: i64) -> Result<Vec<TaskNote>, String> {
    with_store(app, move |store| {
        store
            .task_notes(repository_id)
            .map_err(|error| error.to_string())
    })
    .await
}

/// Saves the description and status of a task; both empty deletes the note.
#[tauri::command]
async fn task_note_set(
    app: tauri::AppHandle,
    repository_id: i64,
    branch: String,
    description: String,
    status: Option<TaskStatus>,
) -> Result<Option<TaskNote>, String> {
    with_store(app, move |store| {
        store
            .set_task_note(repository_id, &branch, &description, status)
            .map_err(|error| error.to_string())
    })
    .await
}

/// The files `target` changes (unstaged when absent), without their content.
#[tauri::command]
async fn diff_changed_files(
    repo: PathBuf,
    target: Option<DiffTarget>,
) -> Result<Vec<ChangedFile>, String> {
    blocking(move || diff::list_changes(&repo, &target.unwrap_or_default())).await
}

/// The patch for the whole target or one path, as raw bytes: a large patch must not
/// pay for JSON encoding on its way to the page. `previous_path` lets git pair a
/// renamed file with where it came from.
#[tauri::command]
async fn diff_patch(
    repo: PathBuf,
    path: Option<String>,
    previous_path: Option<String>,
    target: Option<DiffTarget>,
) -> Result<Response, String> {
    blocking(move || {
        diff::patch(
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
/// once git is done. A batch the page can no longer receive stops the stream.
#[tauri::command]
async fn diff_patch_stream(
    repo: PathBuf,
    max_file_bytes: Option<usize>,
    on_batch: Channel<InvokeResponseBody>,
    target: Option<DiffTarget>,
) -> Result<PatchStreamSummary, String> {
    blocking(move || {
        let options = PatchStreamOptions {
            max_file_bytes,
            ..PatchStreamOptions::default()
        };
        diff::stream_patch(&repo, &target.unwrap_or_default(), options, |batch| {
            on_batch
                .send(InvokeResponseBody::Raw(batch.to_vec()))
                .is_ok()
        })
    })
    .await
}

/// Starts the app.
///
/// # Panics
/// Panics if the Tauri runtime cannot start, which leaves nothing to recover.
pub fn run() {
    let mut context = tauri::generate_context!();
    selftest::adjust_config(context.config_mut());
    let builder = tauri::Builder::default();
    // A self-test must not take the keyboard from the app in front (see selftest.rs);
    // a normal launch activates as it always has.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!selftest::active());
    builder
        .runtime(tauri_runtime_wry::Wry::default())
        .plugin(tauri_plugin_dialog::init())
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
            task_notes,
            task_note_set,
            diff_changed_files,
            diff_patch,
            diff_patch_stream,
            selftest::selftest_config,
            selftest::selftest_report,
            selftest::selftest_log,
            selftest::selftest_wait,
        ])
        .setup(|app| {
            let default_dir = match selftest::data_dir() {
                Some(dir) => dir,
                None => app.path().app_data_dir()?,
            };
            app.manage(AppState {
                data_dir: store::data_dir(default_dir),
                store: OnceLock::new(),
            });
            selftest::prepare(app);
            Ok(())
        })
        .run(context)
        .expect("error while running tauri application");
}
