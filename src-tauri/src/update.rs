//! In-app updates in the shell. The rules are the core's (`gitool_core::update`): whether this
//! build may update itself, whether its bundle can be replaced, which state follows which and
//! when to check. Here Tauri's updater plugin does the checking (the release's latest.json),
//! the downloading (with progress) and the installing (the signature is checked first), and
//! the app restarts with `AppHandle::restart`.
//!
//! Offline (tests, self-tests) nothing here touches the network or the bundle: there is no
//! [`Target`] then, so the plugin is never asked, and a self-test's [`Rehearsal`] stands in for
//! what a check and a download would have done, through the same state machine. A restart in a
//! self-test checks everything a real one checks and stops before installing.

use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use gitool_core::guard;
use gitool_core::store;
use gitool_core::update::{
    self, Event, Ineligible, Rehearsal, Replaceable, Repository, RestartAnswer, RunningOperation,
    Target, UpdateFailReason, UpdateFailure, UpdateInfo, UpdateRelease, UpdateState, UpdateStep,
};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Built in by the release workflow (`github.repository`): which repository's releases are
/// this app's own. A fork's build updates from the fork. Absent in a local build, which then
/// never updates itself.
const REPOSITORY: Option<&str> = option_env!("GITOOL_RELEASE_REPOSITORY");
/// The commit and its date the release workflow built from, for Settings.
const BUILD_COMMIT: Option<&str> = option_env!("GITOOL_BUILD_COMMIT");
const BUILD_DATE: Option<&str> = option_env!("GITOOL_BUILD_DATE");

/// A check or download that takes longer than this fails (and can be tried again).
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
/// Progress goes to the page at most this often.
const PROGRESS_EVERY: Duration = Duration::from_millis(100);
/// A rehearsed step (self-tests) takes this long, so that the page draws each state.
const REHEARSED_STEP: Duration = Duration::from_millis(150);

/// Whether this is a test or a self-test: nothing is checked, downloaded or installed.
fn offline() -> bool {
    cfg!(test) || guard::active() || crate::selftest::active()
}

/// Whether the configuration carries the update key (`plugins.updater.pubkey`, from the
/// release configuration). The plugin is registered only then: it does not start without one.
pub fn configured(config: &tauri::Config) -> bool {
    config
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
        .unwrap_or(0)
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Updating, for the whole app (managed state).
pub struct Updates {
    /// Fixed at launch: who this process is does not change while it runs.
    target: Result<Target, Ineligible>,
    started: i64,
    inner: Mutex<Inner>,
    /// Wakes the schedule when automatic checks are turned on or off.
    wake: Condvar,
    /// The operations running now; a restart waits for none (see [`Updates::enter`]).
    busy: Mutex<Busy>,
}

struct Inner {
    state: UpdateState,
    channel: Option<Channel<UpdateState>>,
    /// The update the last check found, to download.
    found: Option<Update>,
    /// The update downloaded and checked, with its bytes: installed on restart.
    downloaded: Option<(Update, Vec<u8>)>,
    last_check: Option<i64>,
    auto: bool,
    /// Self-tests: what checks and downloads do instead.
    rehearsal: Rehearsal,
    rehearsed_repository: Option<Repository>,
}

#[derive(Default)]
struct Busy {
    next: u64,
    running: Vec<(u64, RunningOperation)>,
}

/// An operation running, from [`Updates::enter`] until dropped.
pub struct Running<'a> {
    updates: &'a Updates,
    id: u64,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        locked(&self.updates.busy)
            .running
            .retain(|(id, _)| *id != self.id);
    }
}

impl Updates {
    /// At launch. `configured`: whether the update key is in the configuration (and so the
    /// plugin registered). Reads the setting from the database without the app's shared
    /// connection: startup work must not wait for it.
    pub fn new(configured: bool, data_dir: &Path) -> Self {
        // Resolved: the updater works out the bundle from this path, so it must be the real one.
        let executable = std::env::current_exe()
            .and_then(std::fs::canonicalize)
            .unwrap_or_else(|_| PathBuf::new());
        let target = update::eligibility(REPOSITORY, configured, &executable, offline());
        let state = match &target {
            Ok(_) => UpdateState::Idle,
            Err(reason) => UpdateState::Disabled { reason: *reason },
        };
        let auto = update::auto_check_from(
            store::setting_in(data_dir, update::AUTO_CHECK_SETTING).as_deref(),
        );
        Self {
            target,
            started: now_ms(),
            inner: Mutex::new(Inner {
                state,
                channel: None,
                found: None,
                downloaded: None,
                last_check: None,
                auto,
                rehearsal: Rehearsal::default(),
                rehearsed_repository: None,
            }),
            wake: Condvar::new(),
            busy: Mutex::new(Busy::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        locked(&self.inner)
    }

    fn rehearsing(&self) -> bool {
        self.target == Err(Ineligible::Offline)
    }

    /// Moves to the state after `event` and tells the page; `false` (nothing changes) when the
    /// event does not belong in the current state.
    fn advance(&self, inner: &mut Inner, event: Event) -> bool {
        let Some(next) = update::apply(&inner.state, event) else {
            return false;
        };
        inner.state = next;
        if let Some(channel) = inner.channel.as_ref() {
            let _ = channel.send(inner.state.clone());
        }
        true
    }

    fn step(&self, event: Event) -> bool {
        let mut inner = self.lock();
        self.advance(&mut inner, event)
    }

    /// Marks an operation that changes a repository as running until the result is dropped.
    /// Waits while a restart is installing, which then ends the process: an operation is
    /// never cut off halfway, and none starts under an install.
    pub fn enter(&self, operation: RunningOperation) -> Running<'_> {
        let mut busy = locked(&self.busy);
        busy.next += 1;
        let id = busy.next;
        busy.running.push((id, operation));
        Running { updates: self, id }
    }

    pub fn info(&self, version: String) -> UpdateInfo {
        let inner = self.lock();
        UpdateInfo {
            version,
            commit: BUILD_COMMIT
                .filter(|commit| !commit.is_empty())
                .map(str::to_owned),
            built: BUILD_DATE
                .filter(|date| !date.is_empty())
                .map(str::to_owned),
            auto_check: inner.auto,
            release_page: self.repository(&inner).is_some(),
            state: inner.state.clone(),
        }
    }

    fn repository(&self, inner: &Inner) -> Option<Repository> {
        REPOSITORY
            .and_then(Repository::parse)
            .or_else(|| inner.rehearsed_repository.clone())
    }

    /// The release page to send the person to, built here from the repository the build knows.
    pub fn release_page(&self) -> Option<String> {
        self.repository(&self.lock())
            .map(|repository| repository.release_page())
    }

    /// Sends every state to `channel` from now on, starting with the current one. A second
    /// subscription (the page reloaded) replaces the first.
    pub fn subscribe(&self, channel: Channel<UpdateState>) {
        let mut inner = self.lock();
        let _ = channel.send(inner.state.clone());
        inner.channel = Some(channel);
    }

    /// Turns automatic checks on or off for the schedule (the caller keeps the setting).
    pub fn set_auto(&self, on: bool) {
        self.lock().auto = on;
        self.wake.notify_all();
    }

    /// Self-tests only: sets the state whole, what checks and downloads rehearse, and the
    /// repository whose release page is named.
    pub fn rehearse(
        &self,
        state: Option<UpdateState>,
        rehearsal: Option<Rehearsal>,
        repository: Option<String>,
    ) -> Result<(), String> {
        if !self.rehearsing() {
            return Err("only in a self-test".into());
        }
        let mut inner = self.lock();
        if let Some(rehearsal) = rehearsal {
            inner.rehearsal = rehearsal;
        }
        if let Some(name) = repository {
            inner.rehearsed_repository =
                Some(Repository::parse(&name).ok_or("not owner/name".to_owned())?);
        }
        if let Some(state) = state {
            inner.state = state;
            if let Some(channel) = inner.channel.as_ref() {
                let _ = channel.send(inner.state.clone());
            }
        }
        Ok(())
    }
}

/// Starts a check when one may start now; answers the state either way.
pub fn start_check(app: &AppHandle) -> UpdateState {
    let updates = app.state::<Updates>();
    let mut inner = updates.lock();
    if updates.advance(&mut inner, Event::CheckStarted) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { check(app).await });
    }
    inner.state.clone()
}

async fn check(app: AppHandle) {
    let updates = app.state::<Updates>();
    if updates.rehearsing() {
        tokio_sleep(REHEARSED_STEP).await;
        let events = updates.lock().rehearsal.check_events(now_ms());
        let found = events.iter().any(|event| matches!(event, Event::Found(_)))
            && !events
                .iter()
                .any(|event| matches!(event, Event::Unreplaceable(_)));
        for event in events {
            updates.step(event);
        }
        updates.lock().last_check = Some(now_ms());
        if found {
            start_download(&app);
        }
        return;
    }
    let Ok(target) = &updates.target else {
        return;
    };
    let result = ask(&app, target).await;
    let mut inner = updates.lock();
    inner.last_check = Some(now_ms());
    match result {
        Ok(None) => {
            updates.advance(&mut inner, Event::NothingNewer { at: now_ms() });
        }
        Err(error) => {
            updates.advance(&mut inner, failure(UpdateStep::Check, &error));
        }
        Ok(Some(found)) => {
            let release = UpdateRelease {
                version: found.version.clone(),
                notes: found.body.clone().filter(|notes| !notes.trim().is_empty()),
                date: found
                    .raw_json
                    .get("pub_date")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned),
            };
            updates.advance(&mut inner, Event::Found(release));
            inner.found = Some(found);
            // Downloaded only when it can be installed: otherwise the release page instead.
            match update::can_replace(target) {
                Err(reason) => {
                    updates.advance(&mut inner, Event::Unreplaceable(reason));
                }
                Ok(_) => {
                    drop(inner);
                    start_download(&app);
                }
            }
        }
    }
}

/// Asks the release's latest.json whether there is a newer version, for `target`'s executable
/// (the updater works out the bundle it would replace from it) and from `target`'s repository.
async fn ask(
    app: &AppHandle,
    target: &Target,
) -> Result<Option<Update>, tauri_plugin_updater::Error> {
    let endpoint = tauri::Url::parse(&target.repository().manifest_url())?;
    app.updater_builder()
        .executable_path(target.executable())
        .endpoints(vec![endpoint])?
        .version_comparator(|current, remote| {
            update::is_newer(&current.to_string(), &remote.version.to_string())
        })
        .timeout(REQUEST_TIMEOUT)
        .build()?
        .check()
        .await
}

/// Starts downloading the update found when one may start now; answers the state either way.
pub fn start_download(app: &AppHandle) -> UpdateState {
    let updates = app.state::<Updates>();
    let mut inner = updates.lock();
    if updates.advance(&mut inner, Event::DownloadStarted) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { download(app).await });
    }
    inner.state.clone()
}

async fn download(app: AppHandle) {
    let updates = app.state::<Updates>();
    if updates.rehearsing() {
        let events = updates.lock().rehearsal.download_events();
        for event in events {
            tokio_sleep(REHEARSED_STEP).await;
            updates.step(event);
        }
        return;
    }
    let Some(found) = updates.lock().found.clone() else {
        updates.step(Event::Failed(UpdateFailure {
            step: UpdateStep::Download,
            reason: UpdateFailReason::Other,
            detail: "nothing to download".into(),
        }));
        return;
    };
    let mut received: u64 = 0;
    let mut sent = Instant::now();
    let result = found
        .download(
            |chunk, total| {
                received += chunk as u64;
                if sent.elapsed() >= PROGRESS_EVERY {
                    sent = Instant::now();
                    updates.step(Event::Progress { received, total });
                }
            },
            || {
                // The plugin checks the signature next.
                updates.step(Event::Downloaded);
            },
        )
        .await;
    let mut inner = updates.lock();
    match result {
        Ok(bytes) => {
            updates.advance(&mut inner, Event::Downloaded);
            if updates.advance(&mut inner, Event::Verified) {
                inner.downloaded = Some((found, bytes));
            }
        }
        Err(error) => {
            updates.advance(&mut inner, failure(UpdateStep::Download, &error));
        }
    }
}

/// Installs the downloaded update and restarts, when nothing is running that a restart would
/// cut off. `stop_watching` is called just before installing, `start_watching` when installing
/// failed and the app goes on.
pub fn restart(
    app: &AppHandle,
    stop_watching: impl FnOnce(),
    start_watching: impl FnOnce(),
) -> RestartAnswer {
    let updates = app.state::<Updates>();
    // Held to the end: an operation asked for meanwhile waits, and never starts if the app
    // restarts.
    let busy = locked(&updates.busy);
    if !busy.running.is_empty() {
        return RestartAnswer::Busy {
            operations: busy
                .running
                .iter()
                .map(|(_, operation)| *operation)
                .collect(),
        };
    }
    let mut inner = updates.lock();
    if !matches!(inner.state, UpdateState::Ready { .. }) {
        return RestartAnswer::NotReady;
    }
    if updates.rehearsing() {
        return RestartAnswer::Rehearsed;
    }
    let Ok(target) = &updates.target else {
        return RestartAnswer::NotReady;
    };
    let replaceable = match update::can_replace(target) {
        Ok(replaceable) => replaceable,
        Err(reason) => {
            updates.advance(&mut inner, Event::Unreplaceable(reason));
            return RestartAnswer::CannotReplace;
        }
    };
    let Some((found, bytes)) = inner.downloaded.take() else {
        return RestartAnswer::NotReady;
    };
    updates.advance(&mut inner, Event::InstallStarted);
    drop(inner);
    stop_watching();
    match install(&replaceable, &found, &bytes) {
        Ok(()) => app.restart(),
        Err(error) => {
            updates.step(failure(UpdateStep::Install, &error));
            start_watching();
            drop(busy);
            RestartAnswer::Failed
        }
    }
}

/// Moves the downloaded bundle into place. Takes a [`Replaceable`] (made just now by
/// `can_replace` for the same [`Target`] the update was checked for, whose executable the
/// updater worked the bundle out from): there is no other way to install.
fn install(
    _replaceable: &Replaceable<'_>,
    found: &Update,
    bytes: &[u8],
) -> Result<(), tauri_plugin_updater::Error> {
    found.install(bytes)
}

/// Checks by itself while automatic checks are on: a minute after launch, then every six
/// hours (`update::next_check`). Never in a build that does not update itself, nor offline.
pub fn start_schedule(app: &AppHandle) {
    if app.state::<Updates>().target.is_err() {
        return;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("gitool updates".into())
        .spawn(move || {
            let updates = app.state::<Updates>();
            let mut inner = updates.lock();
            loop {
                let now = now_ms();
                match update::next_check(updates.started, inner.last_check, inner.auto) {
                    None => {
                        inner = updates
                            .wake
                            .wait(inner)
                            .unwrap_or_else(PoisonError::into_inner);
                    }
                    Some(due) if due > now => {
                        let wait = Duration::from_millis(u64::try_from(due - now).unwrap_or(0));
                        inner = updates
                            .wake
                            .wait_timeout(inner, wait)
                            .unwrap_or_else(PoisonError::into_inner)
                            .0;
                    }
                    Some(_) => {
                        // Counted from now whether it runs or not (a ready update is not
                        // checked past), and again when it finishes.
                        inner.last_check = Some(now);
                        if inner.state.checks_by_itself() {
                            drop(inner);
                            start_check(&app);
                            inner = updates.lock();
                        }
                    }
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("gitool: cannot schedule update checks: {error}");
    }
}

fn failure(step: UpdateStep, error: &tauri_plugin_updater::Error) -> Event {
    use tauri_plugin_updater::Error as E;
    let reason = match error {
        E::Reqwest(_) | E::Network(_) | E::Http(_) => UpdateFailReason::Network,
        E::ReleaseNotFound => UpdateFailReason::NoManifest,
        E::Serialization(_)
        | E::Semver(_)
        | E::UrlParse(_)
        | E::TargetNotFound(_)
        | E::TargetsNotFound(_)
        | E::InvalidUpdaterFormat
        | E::BinaryNotFoundInArchive => UpdateFailReason::BadManifest,
        E::Minisign(_)
        | E::Base64(_)
        | E::SignatureUtf8(_)
        | E::SignedVersionMismatch { .. }
        | E::MissingSignedVersion => UpdateFailReason::BadSignature,
        _ if step == UpdateStep::Install => UpdateFailReason::Install,
        _ => UpdateFailReason::Other,
    };
    Event::Failed(UpdateFailure {
        step,
        reason,
        detail: error.to_string(),
    })
}

async fn tokio_sleep(duration: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(duration)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// latest.json as scripts/release/updates.ts `latestJson` writes it (pretty, a publication
    /// date with milliseconds), read by the plugin itself: the format the app will be offered.
    const LATEST_JSON: &str = r#"{
  "version": "1.2.3",
  "notes": "Changes since v1.2.2:\n\n- one\n",
  "pub_date": "2026-12-08T10:00:00.000Z",
  "platforms": {
    "darwin-aarch64": {
      "signature": "c2lnbmF0dXJl",
      "url": "https://github.com/someone/something/releases/download/v1.2.3/gitool_1.2.3_aarch64.app.tar.gz"
    }
  }
}"#;

    #[test]
    fn the_plugin_reads_the_release_scripts_latest_json() {
        let release: tauri_plugin_updater::RemoteRelease =
            serde_json::from_str(LATEST_JSON).unwrap();
        assert_eq!(release.version.to_string(), "1.2.3");
        assert!(release.pub_date.is_some());
        assert_eq!(
            release.download_url("darwin-aarch64").unwrap().as_str(),
            "https://github.com/someone/something/releases/download/v1.2.3/gitool_1.2.3_aarch64.app.tar.gz"
        );
        assert_eq!(release.signature("darwin-aarch64").unwrap(), "c2lnbmF0dXJl");
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    #[test]
    fn the_plugin_asks_for_the_one_platform_released() {
        assert_eq!(
            tauri_plugin_updater::target().as_deref(),
            Some("darwin-aarch64")
        );
    }

    #[test]
    fn the_plugin_is_wanted_only_with_a_key() {
        let mut config = tauri::Config::default();
        assert!(!configured(&config));
        config.plugins.0.insert(
            "updater".into(),
            serde_json::json!({ "requireSignedVersion": true }),
        );
        assert!(!configured(&config));
        config
            .plugins
            .0
            .insert("updater".into(), serde_json::json!({ "pubkey": "  " }));
        assert!(!configured(&config));
        config
            .plugins
            .0
            .insert("updater".into(), serde_json::json!({ "pubkey": "a key" }));
        assert!(configured(&config));
    }

    #[test]
    fn tests_are_offline() {
        assert!(offline());
    }
}
