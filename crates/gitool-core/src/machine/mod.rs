//! One machine's core: everything gitool keeps and runs on the machine where the repositories
//! are, owned by one value. The app uses it in its own process; a helper on another machine
//! will use the same thing there.
//!
//! What it owns: the database (opened on first use), the file watcher and the one listener of
//! its reports, the session indexer and its schedule, the pull requests and pictures read from
//! GitHub, the operations running now (with how to stop each and a gate a restart holds), and
//! the startup work that finds out which git and gh to run (the login shell's PATH, asked once).
//!
//! What it does not own: whatever belongs to the computer in front of the person rather than to
//! the machine with the repositories, which stays with the app (the clipboard, opening Finder, a
//! browser or a terminal, updating the app, windows). Two settings of that computer are kept in
//! the database here, each behind a method of its own ([`Machine::terminal`],
//! [`Machine::set_terminal`], [`Machine::set_auto_check`]). Besides the machine's own
//! connections (its shared one, the session indexer's), the database is opened only by the
//! app's update check at startup, read-only and on a connection of its own
//! (`store::setting_in`), so as not to wait for the machine's lock, and by tests on databases
//! of their own.
//!
//! Its methods come in three groups, each a type of its own: [`Reads`] change no repository and
//! nothing a person chose or wrote; [`Bookkeeping`] changes what a person chose or wrote on the
//! machine (the list of repositories, the paths of git and gh); [`Operations`] change
//! repositories. None of the three leads back to the others, so code handed only a [`Reads`]
//! can change nothing. A fourth, [`Served`], is what the machine serves to another computer: some
//! of the reads, with checkouts named by key rather than by folder, and some of the bookkeeping;
//! nothing that changes a repository and nothing of the computer in front of the person.
//!
//! The environment git runs in is the process's own (`tools` keeps it process-wide, and every
//! git call takes it from there): a `Machine` is a value, but one process has one machine that
//! asks the login shell ([`EnvironmentStart::Resolve`]).
//!
//! Every method blocks (git runs, the database is waited for): callers keep them off threads
//! that must not wait.

mod bookkeeping;
mod environment;
mod gate;
mod operations;
mod reads;
mod served;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use crate::avatars::Avatars;
use crate::github::PullRequestCache;
use crate::process::Cancel;
use crate::remote::listed;
use crate::sessions::{ScanLimits, ScanStatus, Schedule, SessionIndexer};
use crate::store::{self, Store};
use crate::terminal::{self, TerminalApp};
use crate::tools;
use crate::update::{self, RunningOperation};
use crate::watch::{ChangeBatch, WatchedRepository, Watcher};

pub use bookkeeping::Bookkeeping;
pub use gate::OperationsHeld;
pub use operations::Operations;
pub use reads::Reads;
pub use served::{Checkout, RepositoryFolder, Served};

/// How a machine starts.
#[derive(Debug, Clone)]
pub struct MachineConfig {
    /// Where the database and the other files of the machine live (`store::data_dir` already
    /// applied).
    pub data_dir: PathBuf,
    /// Where the default session roots are looked for (`sessions::home()`).
    pub home: PathBuf,
    /// When sessions are scanned without being asked. No default on purpose: a self-test must
    /// say `Schedule::manual()`, since the default roots are a real person's records.
    pub schedule: Schedule,
    pub scan_limits: ScanLimits,
    pub environment: EnvironmentStart,
}

/// What a machine does about the environment git and gh run in.
#[derive(Debug, Clone)]
pub enum EnvironmentStart {
    /// Asks `shell` (a login shell) for PATH on a thread of its own, starting with the PATH a
    /// previous start remembered when git runs in it, and git calls wait for an answer meanwhile
    /// (see `tools`). The file watcher starts once an environment is in use. With `remember`,
    /// the shell's answer is kept for the next start. At most one machine of a process does this.
    Resolve {
        shell: PathBuf,
        timeout: Duration,
        remember: bool,
    },
    /// Leaves the process's environment as it is and starts watching at once: for tests and
    /// tools that run in an environment already right.
    Inherit,
}

/// One machine's core; see the module comment. Cheap to clone: clones are the same machine.
#[derive(Clone)]
pub struct Machine {
    inner: Arc<Inner>,
}

type ChangeSink = Box<dyn Fn(ChangeBatch) + Send + Sync>;
type RecordSink = Box<dyn Fn(RecordsChanged) + Send + Sync>;

/// Which kind of record a change touched (see [`Machine::listen_records`]): whoever shows them
/// reads that kind again. The page sees it in another machine's events
/// ([`crate::remote::page::MachineHappening::Records`]), never [`RecordKind::Other`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RecordKind {
    /// Registered, archived, restored or deleted repositories.
    Repositories,
    /// Notes on branches.
    Notes,
    /// Sessions placed on a branch by hand, or let go.
    Bindings,
    /// The folders scanned for session records.
    SessionRoots,
    /// A kind this build does not know (one added later): read everything again. Never sent.
    #[ts(skip)]
    Other,
}

// By hand, not `#[serde(other)]`: ts-rs does not read that attribute.
impl<'de> serde::Deserialize<'de> for RecordKind {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        Ok(match name.as_str() {
            "repositories" => Self::Repositories,
            "notes" => Self::Notes,
            "bindings" => Self::Bindings,
            "sessionRoots" => Self::SessionRoots,
            _ => Self::Other,
        })
    }
}

/// A change to what a person chose or wrote, as [`Machine::listen_records`] reports it: only
/// which kind, never what changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, ts_rs::TS)]
pub struct RecordsChanged {
    pub kind: RecordKind,
}

/// Where the watcher's reports go: the one listener (a second one replaces the first), and
/// whether the environment changed after startup, so that a listener set after that change
/// still hears of it.
#[derive(Default)]
struct Changes {
    sink: Option<ChangeSink>,
    environment_changed: bool,
}

struct Inner {
    data_dir: PathBuf,
    /// Where the default session roots are looked for, and what resume commands are written
    /// against (`sessions::home()` for the app).
    home: PathBuf,
    /// Opened on first use: a start that never needs it (the ping self-test, for one) never
    /// creates it.
    store: OnceLock<Result<Arc<Mutex<Store>>, String>>,
    /// Started once an environment is in use (it runs git).
    watcher: Mutex<Option<Watcher>>,
    /// Shared with the watcher's callback (not the whole machine, which owns the watcher).
    changes: Arc<Mutex<Changes>>,
    /// Scans the agents' session records in the background, on a connection of its own.
    sessions: SessionIndexer,
    /// Pull requests last read from GitHub, per repository; in memory only.
    pull_requests: PullRequestCache,
    /// What GitHub said of the pictures of commits' people, kept in a file of its own in the
    /// data folder (never the database), read on first use.
    avatars: Avatars,
    /// How to stop the operations running now, by the number the caller gave each run.
    runs: Mutex<HashMap<u32, Cancel>>,
    /// The operations running now, which a restart waits for.
    gate: gate::Gate,
    /// The one listener of changes to the records (see [`Machine::listen_records`]).
    records: Mutex<Option<RecordSink>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Set by the machine of this process that asks the login shell.
static RESOLVING: AtomicBool = AtomicBool::new(false);

/// Takes `flag` for the one machine that resolves; `false` when another took it.
fn claim(flag: &AtomicBool) -> bool {
    flag.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}

impl Machine {
    /// Starts the machine: the session indexer's thread, then, with
    /// [`EnvironmentStart::Resolve`], the environment's (git calls wait for it from before this
    /// returns), or with [`EnvironmentStart::Inherit`] the watcher at once.
    ///
    /// # Errors
    /// Fails when a thread cannot be started, or when another machine of this process already
    /// asks the login shell.
    pub fn start(config: MachineConfig) -> std::io::Result<Self> {
        if matches!(config.environment, EnvironmentStart::Resolve { .. }) && !claim(&RESOLVING) {
            return Err(std::io::Error::other(
                "another machine of this process already resolves the environment",
            ));
        }
        let sessions = SessionIndexer::start(
            config.data_dir.clone(),
            config.home.clone(),
            config.schedule,
            config.scan_limits,
        )?;
        let machine = Self {
            inner: Arc::new(Inner {
                avatars: Avatars::new(&config.data_dir),
                data_dir: config.data_dir,
                home: config.home,
                store: OnceLock::new(),
                watcher: Mutex::new(None),
                changes: Arc::new(Mutex::new(Changes::default())),
                sessions,
                pull_requests: PullRequestCache::default(),
                runs: Mutex::new(HashMap::new()),
                gate: gate::Gate::default(),
                records: Mutex::new(None),
            }),
        };
        match config.environment {
            EnvironmentStart::Resolve {
                shell,
                timeout,
                remember,
            } => {
                // Before anything can run git: git calls wait for the environment from here on.
                tools::begin_resolution();
                let steps = environment::Startup {
                    inner: Arc::clone(&machine.inner),
                    shell,
                    timeout,
                };
                std::thread::Builder::new()
                    .name("gitool environment".into())
                    .spawn(move || environment::prepare(&steps, remember))?;
            }
            EnvironmentStart::Inherit => machine.inner.start_watching(),
        }
        Ok(machine)
    }

    #[must_use]
    pub fn data_dir(&self) -> &Path {
        &self.inner.data_dir
    }

    /// What changes nothing; see the module comment.
    #[must_use]
    pub fn reads(&self) -> Reads<'_> {
        Reads::new(&self.inner)
    }

    /// What changes what a person chose or wrote on this machine; see the module comment.
    #[must_use]
    pub fn bookkeeping(&self) -> Bookkeeping<'_> {
        Bookkeeping::new(&self.inner)
    }

    /// What changes repositories; see the module comment.
    #[must_use]
    pub fn operations(&self) -> Operations<'_> {
        Operations::new(&self.inner)
    }

    /// Someone looks (the window regained focus): sessions are scanned when the schedule says so.
    pub fn focused(&self) {
        self.inner.sessions.focused();
    }

    /// Sends every batch of changes the watcher reports to `sink`, from now on, in place of the
    /// listener set before. When the environment already changed after startup, says so at once:
    /// whoever listens may have read with the old one. `sink` is called on the watcher's own
    /// thread and must not wait.
    pub fn listen_changes(&self, sink: impl Fn(ChangeBatch) + Send + Sync + 'static) {
        let mut changes = locked(&self.inner.changes);
        if changes.environment_changed {
            sink(ChangeBatch::environment_changed());
        }
        changes.sink = Some(Box::new(sink));
    }

    /// Sends the scan status to `sink` whenever it changes (at most every 250 ms while a scan
    /// runs), in place of the listener set before. `sink` is called on the indexer's own thread
    /// and must not wait.
    pub fn listen_scan_status(&self, sink: impl Fn(&ScanStatus) + Send + Sync + 'static) {
        self.inner.sessions.set_listener(sink);
    }

    /// Reports each change made through [`Machine::bookkeeping`] (repositories, notes, sessions
    /// placed by hand, scan roots; not the paths of git and gh) to `sink`, from now on, in place
    /// of the listener set before: for another computer that shows the same records. `sink` is
    /// called on the thread that made the change and must not wait. The app sets none.
    pub fn listen_records(&self, sink: impl Fn(RecordsChanged) + Send + Sync + 'static) {
        *locked(&self.inner.records) = Some(Box::new(sink));
    }

    /// Holds the operations that change repositories, for a restart: none may be running (they
    /// are named otherwise), and none starts until the result is dropped (one asked for
    /// meanwhile waits). Watching can only be stopped through the result.
    ///
    /// # Errors
    /// The operations running now.
    pub fn hold_operations(&self) -> Result<OperationsHeld<'_>, Vec<RunningOperation>> {
        OperationsHeld::new(&self.inner)
    }

    /// The terminal sessions started in a terminal are resumed in: a setting of the computer in
    /// front of the person, which the app keeps in this machine's database. What a machine
    /// serves to elsewhere never offers it (see [`Served`]).
    ///
    /// # Errors
    /// Fails when the database cannot be opened or read.
    pub fn terminal(&self) -> Result<TerminalApp, String> {
        self.inner
            .with_store(|store| terminal::chosen(store).map_err(|error| error.to_string()))
    }

    /// Chooses that terminal; see [`Machine::terminal`].
    ///
    /// # Errors
    /// Fails when the database cannot be opened or written.
    pub fn set_terminal(&self, chosen: TerminalApp) -> Result<(), String> {
        self.inner
            .with_store(|store| terminal::choose(store, chosen).map_err(|error| error.to_string()))
    }

    /// Turns automatic update checks on or off: a setting of the computer in front of the person,
    /// like [`Machine::terminal`].
    ///
    /// # Errors
    /// Fails when the database cannot be opened or written.
    pub fn set_auto_check(&self, on: bool) -> Result<(), String> {
        self.inner.with_store(|store| {
            store
                .set_setting(update::AUTO_CHECK_SETTING, update::auto_check_value(on))
                .map_err(|error| error.to_string())
        })
    }

    /// The other machines the app reaches: a setting of the computer in front of the person,
    /// like [`Machine::terminal`] (never served to another computer).
    ///
    /// # Errors
    /// Fails when the database cannot be opened or read.
    pub fn other_machines(&self) -> Result<listed::Listed, String> {
        self.inner.with_store(|store| {
            let value = store
                .setting(listed::MACHINES_SETTING)
                .map_err(|error| error.to_string())?;
            Ok(listed::read(value.as_deref()))
        })
    }

    /// Changes the list of other machines with `change` and writes it, in one hold of the
    /// database; answers what `change` did and the list as it is now. Entries that could not be
    /// read are left out of what is written. A list written by a newer app is left as it is.
    ///
    /// # Errors
    /// What `change` refused, or the database could not be read or written.
    pub fn update_other_machines<T>(
        &self,
        change: impl FnOnce(&mut Vec<listed::MachineEntry>) -> Result<T, listed::MachineChangeError>,
    ) -> Result<(T, listed::Listed), listed::MachineChangeError> {
        let mut refused = None;
        let done = self.inner.with_store(|store| {
            let value = store
                .setting(listed::MACHINES_SETTING)
                .map_err(|error| error.to_string())?;
            if value.as_deref().is_some_and(listed::newer) {
                return Err(
                    "the list of machines was written by a newer version of the app".into(),
                );
            }
            let mut list = listed::read(value.as_deref());
            match change(&mut list.machines) {
                Ok(done) => {
                    store
                        .set_setting(
                            listed::MACHINES_SETTING,
                            Some(&listed::write(&list.machines)),
                        )
                        .map_err(|error| error.to_string())?;
                    list.skipped = 0;
                    Ok(Some((done, list)))
                }
                Err(error) => {
                    refused = Some(error);
                    Ok(None)
                }
            }
        });
        match (done, refused) {
            (_, Some(error)) => Err(error),
            (Ok(Some(done)), None) => Ok(done),
            (Ok(None), None) => Err(listed::MachineChangeError::Store {
                message: "nothing was changed".into(),
            }),
            (Err(message), None) => Err(listed::MachineChangeError::Store { message }),
        }
    }
}

impl Inner {
    /// Tells the listener of the records, if any, that `kind` changed.
    fn records_changed(&self, kind: RecordKind) {
        if let Some(sink) = locked(&self.records).as_ref() {
            sink(RecordsChanged { kind });
        }
    }

    fn store(&self) -> Result<Arc<Mutex<Store>>, String> {
        self.store
            .get_or_init(|| {
                Store::open(&self.data_dir)
                    .map(|store| Arc::new(Mutex::new(store)))
                    .map_err(|error| error.to_string())
            })
            .clone()
    }

    /// The database if it is open or exists on disk; never creates it. For work done in the
    /// background at startup, which must not leave a database behind in a start that had no use
    /// for one.
    fn existing_store(&self) -> Option<Arc<Mutex<Store>>> {
        if self.store.get().is_none() && !self.data_dir.join(store::DATABASE_FILE).exists() {
            return None;
        }
        self.store().ok()
    }

    fn with_store<T>(
        &self,
        work: impl FnOnce(&mut Store) -> Result<T, String>,
    ) -> Result<T, String> {
        let store = self.store()?;
        let mut store = store
            .lock()
            .map_err(|_| "the database is unusable after an earlier failure".to_owned())?;
        work(&mut store)
    }

    /// Tells the watcher which repositories are in the list (not archived); the watcher leaves
    /// out those whose folder is gone. Setting the same list again does nothing.
    ///
    /// Takes the shared database lock while holding the watcher's. At startup this only runs
    /// once an environment is in use, so a command holding the database lock while git runs is
    /// never waiting for the environment meanwhile.
    fn sync_watcher(&self) {
        let watcher = locked(&self.watcher);
        let Some(watcher) = watcher.as_ref() else {
            return;
        };
        let records = self
            .existing_store()
            .and_then(|store| locked(&store).repositories().ok())
            .unwrap_or_default();
        watcher.set_repositories(
            records
                .into_iter()
                .filter(|record| record.archived_at.is_none())
                .map(|record| WatchedRepository {
                    id: record.id,
                    path: record.path,
                })
                .collect(),
        );
    }

    /// Starts the file watcher, once: it runs git, so not before an environment is in use.
    fn start_watching(&self) {
        {
            let mut watcher = locked(&self.watcher);
            if watcher.is_some() {
                return;
            }
            let changes = Arc::clone(&self.changes);
            // Called on the watcher's own thread. It must never take the watcher's lock: stopping
            // the watcher waits for that thread while holding it.
            let started = Watcher::start(move |batch| {
                if let Some(sink) = locked(&changes).sink.as_ref() {
                    sink(batch);
                }
            });
            match started {
                Ok(started) => *watcher = Some(started),
                Err(error) => {
                    eprintln!("gitool: cannot watch for changes: {error}");
                    return;
                }
            }
        }
        self.sync_watcher();
    }

    /// Stops the file watcher (and waits for its thread).
    fn stop_watching(&self) {
        drop(locked(&self.watcher).take());
    }

    /// Repositories the old git could not read may be readable now.
    fn retry_unreadable(&self) {
        if let Some(watcher) = locked(&self.watcher).as_ref() {
            watcher.retry_unreadable();
        }
    }

    /// The environment changed after startup: the watcher tries again what git could not read,
    /// and the listener hears of it (now, or when it is set).
    fn environment_changed(&self) {
        self.retry_unreadable();
        let mut changes = locked(&self.changes);
        changes.environment_changed = true;
        if let Some(sink) = changes.sink.as_ref() {
            sink(ChangeBatch::environment_changed());
        }
    }

    /// The path of a registered repository (its main checkout). Refused for one that is
    /// archived or whose folder is gone: nothing asks git or gh about those. The database is
    /// held only for the lookup, never while git or gh runs.
    fn repository_path(&self, id: i64) -> Result<String, String> {
        let record =
            self.with_store(|store| store.repository(id).map_err(|error| error.to_string()))?;
        if record.archived_at.is_some() {
            return Err(format!("{} is archived", record.name));
        }
        if !Path::new(&record.path).is_dir() {
            return Err(format!("{} is missing", record.name));
        }
        Ok(record.path)
    }
}
