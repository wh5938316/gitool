//! Runs scans on a thread of its own, with a database connection of its own: a scan never
//! waits for the app's shared connection (which a command may hold while git runs) and
//! never holds up the window.
//!
//! When to scan: a while after startup, when the window regains focus (at most once per
//! [`Schedule::on_focus`]), every [`Schedule::every`], and whenever asked. The agents' folders
//! are not watched: agents write to them all the time, so a watcher would rescan almost
//! continuously, for an index that only needs to be fresh when someone looks. Focus is when
//! someone looks; the timer keeps records from being cleaned up before they are indexed
//! while the window stays in the background. Asks that come while a scan runs are joined
//! into one more scan after it.

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::store::Store;

use super::roots;
use super::scan::{ScanLimits, scan};
use super::{ScanProgress, ScanStatus, ScanSummary};

/// When scans start without being asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Schedule {
    /// The first scan, this long after start. `None`: only when asked.
    pub first_after: Option<Duration>,
    /// Then again this long after each scan finished.
    pub every: Option<Duration>,
    /// On focus, when the last scan started at least this long ago. `None`: focus does
    /// nothing.
    pub on_focus: Option<Duration>,
}

impl Schedule {
    /// Scans only when asked: for self-tests, whose default roots are a real person's.
    #[must_use]
    pub fn manual() -> Self {
        Self::default()
    }

    /// The app's schedule: the first scan waits [`SCAN_AFTER_START`], so that it does not
    /// compete with the first page load and its git calls; then a scan every [`SCAN_EVERY`],
    /// so that records are indexed before the agents clean them up even while the window stays
    /// in the background; and on focus when the last scan started [`SCAN_ON_FOCUS`] ago.
    #[must_use]
    pub fn standard() -> Self {
        Self {
            first_after: Some(SCAN_AFTER_START),
            every: Some(SCAN_EVERY),
            on_focus: Some(SCAN_ON_FOCUS),
        }
    }
}

/// See [`Schedule::standard`].
const SCAN_AFTER_START: Duration = Duration::from_secs(3);
const SCAN_EVERY: Duration = Duration::from_secs(10 * 60);
const SCAN_ON_FOCUS: Duration = Duration::from_secs(30);

/// How often a running scan reports its progress, at most.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

type Listener = Box<dyn Fn(&ScanStatus) + Send + Sync>;

struct State {
    status: ScanStatus,
    requested: bool,
    last_started: Option<Instant>,
    last_finished: Option<Instant>,
}

struct Shared {
    state: Mutex<State>,
    wake: Condvar,
    listener: Mutex<Option<Listener>>,
    schedule: Schedule,
    started: Instant,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Shared {
    fn notify(&self, status: &ScanStatus) {
        if let Some(listener) = locked(&self.listener).as_ref() {
            listener(status);
        }
    }
}

/// The background indexer. Cheap to share: clones are the same indexer.
#[derive(Clone)]
pub struct SessionIndexer {
    shared: Arc<Shared>,
}

impl SessionIndexer {
    /// Starts the indexer's thread. `home` is where the default roots are looked for.
    ///
    /// # Errors
    /// Fails when the thread cannot be started.
    pub fn start(
        data_dir: PathBuf,
        home: PathBuf,
        schedule: Schedule,
        limits: ScanLimits,
    ) -> std::io::Result<Self> {
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                status: ScanStatus::default(),
                requested: false,
                last_started: None,
                last_finished: None,
            }),
            wake: Condvar::new(),
            listener: Mutex::new(None),
            schedule,
            started: Instant::now(),
        });
        let worker = Arc::clone(&shared);
        std::thread::Builder::new()
            .name("gitool sessions".into())
            .spawn(move || run(&worker, &data_dir, &home, limits))?;
        Ok(Self { shared })
    }

    /// Asks for a scan as soon as possible (after the running one, if any).
    pub fn request(&self) -> ScanStatus {
        let status = {
            let mut state = locked(&self.shared.state);
            state.requested = true;
            state.status.pending = true;
            state.status.clone()
        };
        self.shared.wake.notify_all();
        self.shared.notify(&status);
        status
    }

    /// The window regained focus: scans when the schedule says focus counts and the last
    /// scan (before the first one: the start) was at least `on_focus` ago.
    pub fn focused(&self) {
        let Some(gap) = self.shared.schedule.on_focus else {
            return;
        };
        let due = {
            let state = locked(&self.shared.state);
            // Before the first scan, counted from the start: the window gains focus as it
            // opens, and that must not jump ahead of the first scheduled scan.
            !state.requested
                && !state.status.running
                && state.last_started.unwrap_or(self.shared.started).elapsed() >= gap
        };
        if due {
            self.request();
        }
    }

    #[must_use]
    pub fn status(&self) -> ScanStatus {
        locked(&self.shared.state).status.clone()
    }

    /// Calls `listener` with the status whenever it changes (at most every 250 ms while a
    /// scan runs), in place of any listener set before.
    pub fn set_listener(&self, listener: impl Fn(&ScanStatus) + Send + Sync + 'static) {
        *locked(&self.shared.listener) = Some(Box::new(listener));
    }

    /// Waits until no scan is running or asked for, at most `limit`. For tests and tools.
    pub fn wait_idle(&self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        let mut state = locked(&self.shared.state);
        while state.requested || state.status.running {
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            state = self
                .shared
                .wake
                .wait_timeout(state, deadline - now)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        true
    }
}

fn run(shared: &Shared, data_dir: &std::path::Path, home: &std::path::Path, limits: ScanLimits) {
    loop {
        {
            let mut state = locked(&shared.state);
            loop {
                if state.requested {
                    break;
                }
                let due = match state.last_finished {
                    None => shared
                        .schedule
                        .first_after
                        .map(|after| shared.started + after),
                    Some(finished) => shared.schedule.every.map(|every| finished + every),
                };
                match due {
                    Some(due) if Instant::now() >= due => break,
                    Some(due) => {
                        let wait = due.saturating_duration_since(Instant::now());
                        state = shared
                            .wake
                            .wait_timeout(state, wait)
                            .unwrap_or_else(PoisonError::into_inner)
                            .0;
                    }
                    None => {
                        state = shared
                            .wake
                            .wait(state)
                            .unwrap_or_else(PoisonError::into_inner);
                    }
                }
            }
            state.requested = false;
            state.last_started = Some(Instant::now());
            state.status.pending = false;
            state.status.running = true;
            state.status.progress = Some(ScanProgress::default());
        }
        let status = locked(&shared.state).status.clone();
        shared.notify(&status);

        let mut last_report = Instant::now();
        let summary = scan_once(data_dir, home, &limits, &mut |progress| {
            let status = {
                let mut state = locked(&shared.state);
                state.status.progress = Some(progress.clone());
                state.status.clone()
            };
            if last_report.elapsed() >= PROGRESS_EVERY {
                last_report = Instant::now();
                shared.notify(&status);
            }
        });

        let status = {
            let mut state = locked(&shared.state);
            state.last_finished = Some(Instant::now());
            state.status.running = false;
            state.status.progress = None;
            state.status.completed += 1;
            state.status.pending = state.requested;
            state.status.last = Some(summary);
            state.status.clone()
        };
        shared.wake.notify_all();
        shared.notify(&status);
    }
}

/// The database in `data_dir`, on a connection of its own set up for scanning.
///
/// # Errors
/// Fails when the database cannot be opened.
pub fn open_for_scan(data_dir: &std::path::Path) -> Result<Store, crate::store::StoreError> {
    let store = Store::open(data_dir)?;
    // A batch lost to a power cut takes its files' read positions with it, so those files
    // are read again by the next scan; a sync on every batch is not worth that.
    store
        .connection()
        .pragma_update(None, "synchronous", "NORMAL")?;
    Ok(store)
}

/// One scan through a connection of its own.
fn scan_once(
    data_dir: &std::path::Path,
    home: &std::path::Path,
    limits: &ScanLimits,
    progress: &mut dyn FnMut(&ScanProgress),
) -> ScanSummary {
    let failed = |error: String| ScanSummary {
        started_at: crate::store::now_ms(),
        error: Some(error),
        ..ScanSummary::default()
    };
    let mut store = match open_for_scan(data_dir) {
        Ok(store) => store,
        Err(error) => return failed(error.to_string()),
    };
    let variable = |name: &str| std::env::var(name).ok();
    let roots = match roots::roots(&store, home, &variable) {
        Ok((roots, _)) => roots,
        Err(error) => return failed(error.to_string()),
    };
    scan(&mut store, &roots, limits, progress)
}
