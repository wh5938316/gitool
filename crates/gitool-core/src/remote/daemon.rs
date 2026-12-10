//! A resident helper's connections: each one handed in ([`Daemon::admit`]) gets a thread of its
//! own that does the handshake and serves it ([`server::serve`]), all of them over the one
//! machine, one hub and one pool of permits.
//!
//! What it keeps to: a fixed number of connections, where a new one takes the place of the one
//! quiet the longest when that one was quiet long enough, and is refused otherwise; a
//! handshake within its time; a client that takes no byte for a while is closed; and, once
//! asked to stop ([`Daemon::stop`]), every connection gets a goodbye with the reason as its last
//! message. Offline (tests and self-tests) it also stops when nobody was connected for a
//! while, and in any mode when its data folder is gone.
//!
//! Listening, the socket's file, and checking who connects are the caller's (the resident
//! helper's own loop, which also decides when to call [`Daemon::wait`] and [`Daemon::drain`]).
//! What is logged: counts, codes, reasons, and the app's version from the hello (cut short and
//! made printable); nothing else a client sent.

use std::collections::BTreeMap;
use std::io::{self, Read};
use std::net::Shutdown;
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use super::hub::Hub;
use super::limits;
use super::message::{codes, reasons};
use super::server::{self, Ending, Farewell, HelloError, Permits, Session};
use crate::guard;
use crate::machine::Served;

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How a resident helper keeps its connections; [`Settings::standard`] outside tests.
#[derive(Debug, Clone)]
pub struct Settings {
    /// Connections served at once.
    pub connections: usize,
    /// Handshakes under way at once; one more is closed at once.
    pub handshakes: usize,
    /// How long a connection must have sent nothing to make room for a new one.
    pub quiet_before_evict: Duration,
    /// How long a handshake may take, all of it.
    pub handshake: Duration,
    /// A connection that takes no byte for this long is closed.
    pub write_stall: Duration,
    /// With nobody connected for this long, stop: offline only.
    pub idle_exit: Option<Duration>,
    /// A file in the data folder (the lock file): when it is gone, or another file has its
    /// name, the folder was removed or moved, and the helper stops.
    pub watch: Option<PathBuf>,
    /// How often the two above are looked at.
    pub check_every: Duration,
}

impl Settings {
    /// The limits of [`limits`]; leaving when idle only in offline mode.
    #[must_use]
    pub fn standard(watch: Option<PathBuf>) -> Self {
        Self::for_mode(guard::active(), watch)
    }

    /// [`Settings::standard`] for a process that is offline or not.
    #[must_use]
    pub fn for_mode(offline: bool, watch: Option<PathBuf>) -> Self {
        Self {
            connections: limits::CONNECTIONS,
            handshakes: limits::HANDSHAKES,
            quiet_before_evict: limits::QUIET_BEFORE_EVICT,
            handshake: limits::HANDSHAKE,
            write_stall: limits::WRITE_STALL,
            idle_exit: offline.then_some(limits::IDLE_EXIT_OFFLINE),
            watch,
            check_every: limits::FOLDER_CHECK,
        }
    }
}

/// See the module comment.
#[derive(Clone)]
pub struct Daemon {
    inner: Arc<Inner>,
}

struct Inner {
    served: Served,
    hub: Hub,
    machine_id: String,
    settings: Settings,
    permits: Arc<Permits>,
    /// What every connection's `heard` counts from.
    epoch: Instant,
    state: Mutex<State>,
    changed: Condvar,
}

struct State {
    next: u64,
    connections: BTreeMap<u64, Entry>,
    handshakes: usize,
    stopping: Option<&'static str>,
    /// Since when nobody is connected (handshakes count as connected).
    idle_since: Option<Instant>,
}

struct Entry {
    farewell: Arc<Farewell>,
    heard: Arc<AtomicU64>,
    /// Told to make room: no longer counted.
    leaving: bool,
}

impl State {
    fn counted(&self) -> usize {
        self.connections
            .values()
            .filter(|entry| !entry.leaving)
            .count()
    }

    fn touch(&mut self) {
        self.idle_since = (self.connections.is_empty() && self.handshakes == 0).then(Instant::now);
    }
}

impl Daemon {
    /// Serves `served` (whose listeners the hub takes); `machine_id` goes into each welcome.
    #[must_use]
    pub fn start(served: Served, machine_id: String, settings: Settings) -> Self {
        let hub = Hub::new(&served);
        let inner = Arc::new(Inner {
            served,
            hub,
            machine_id,
            permits: Permits::new(limits::MACHINE_WORKERS),
            epoch: Instant::now(),
            state: Mutex::new(State {
                next: 1,
                connections: BTreeMap::new(),
                handshakes: 0,
                stopping: None,
                idle_since: Some(Instant::now()),
            }),
            changed: Condvar::new(),
            settings,
        });
        let watched = settings_watch(&inner.settings);
        if inner.settings.idle_exit.is_some() || watched.is_some() {
            let weak = Arc::downgrade(&inner);
            let every = inner.settings.check_every;
            let started = std::thread::Builder::new()
                .name("gitool-helper checks".into())
                .spawn(move || checks(&weak, watched, every));
            if started.is_err() {
                super::log("cannot start the checks");
            }
        }
        Self { inner }
    }

    /// Takes a connection that was just accepted (and, where the platform tells, checked to be
    /// the same user's): a thread of its own does the handshake and serves it. One beyond the
    /// handshakes allowed at once is closed without a word.
    pub fn admit(&self, stream: UnixStream) {
        {
            let mut state = locked(&self.inner.state);
            if state.handshakes >= self.inner.settings.handshakes {
                drop(state);
                let _ = stream.shutdown(Shutdown::Both);
                return;
            }
            state.handshakes += 1;
            state.touch();
        }
        let inner = Arc::clone(&self.inner);
        let started = std::thread::Builder::new()
            .name("gitool-helper connection".into())
            .spawn(move || connection(&inner, stream));
        if started.is_err() {
            super::log("cannot start a connection's thread");
            let mut state = locked(&self.inner.state);
            state.handshakes -= 1;
            state.touch();
            self.inner.changed.notify_all();
        }
    }

    /// Stops: no connection is taken any more, and every one is told `reason` (one of
    /// [`reasons`]) and closed. The first reason stands.
    pub fn stop(&self, reason: &'static str) {
        self.inner.stop(reason);
    }

    /// Waits until the helper is to stop; why.
    #[must_use]
    pub fn wait(&self) -> &'static str {
        let mut state = locked(&self.inner.state);
        loop {
            if let Some(reason) = state.stopping {
                return reason;
            }
            state = self
                .inner
                .changed
                .wait(state)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// After [`Daemon::stop`]: waits up to `within` for every connection and handshake to end;
    /// whether they all did.
    #[must_use]
    pub fn drain(&self, within: Duration) -> bool {
        let deadline = Instant::now() + within;
        let mut state = locked(&self.inner.state);
        while !state.connections.is_empty() || state.handshakes > 0 {
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return false;
            };
            state = self
                .inner
                .changed
                .wait_timeout(state, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        true
    }

    /// Connections served now (also those told to make room and not yet gone).
    #[must_use]
    pub fn connections(&self) -> usize {
        locked(&self.inner.state).connections.len()
    }

    /// Permits taken now, by all connections together.
    #[must_use]
    pub fn permits_in_use(&self) -> usize {
        self.inner.permits.in_use()
    }

    #[cfg(test)]
    pub(super) fn hub(&self) -> &Hub {
        &self.inner.hub
    }
}

impl Inner {
    fn stop(&self, reason: &'static str) {
        let mut state = locked(&self.state);
        if state.stopping.is_some() {
            return;
        }
        state.stopping = Some(reason);
        for entry in state.connections.values() {
            entry.farewell.say(reason);
        }
        self.changed.notify_all();
        drop(state);
        super::log(&format!("stopping ({reason})"));
    }

    fn now(&self) -> u64 {
        u64::try_from(self.epoch.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}

fn settings_watch(settings: &Settings) -> Option<(PathBuf, (u64, u64))> {
    let path = settings.watch.clone()?;
    match std::fs::metadata(&path) {
        Ok(metadata) => Some((path, (metadata.dev(), metadata.ino()))),
        Err(error) => {
            super::log(&format!("cannot watch the data folder: {error}"));
            None
        }
    }
}

/// Looks, every `every`, whether nobody was connected for too long (offline) and whether the
/// data folder is still there; ends when the helper stops.
fn checks(inner: &Weak<Inner>, watched: Option<(PathBuf, (u64, u64))>, every: Duration) {
    loop {
        std::thread::sleep(every);
        let Some(inner) = inner.upgrade() else {
            return;
        };
        if let Some((path, identity)) = &watched {
            let now = std::fs::metadata(path)
                .ok()
                .map(|metadata| (metadata.dev(), metadata.ino()));
            if now != Some(*identity) {
                inner.stop(reasons::FOLDER_GONE);
            }
        }
        let state = locked(&inner.state);
        if state.stopping.is_some() {
            return;
        }
        let idle = inner
            .settings
            .idle_exit
            .zip(state.idle_since)
            .is_some_and(|(limit, since)| since.elapsed() >= limit);
        drop(state);
        if idle {
            inner.stop(reasons::IDLE);
        }
    }
}

/// Reads from a stream until a deadline, all reads together.
struct UntilDeadline<'a> {
    stream: &'a UnixStream,
    deadline: Instant,
}

impl Read for UntilDeadline<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let left = self.deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(left))?;
        let mut stream = self.stream;
        stream.read(buffer)
    }
}

/// The app's version from a hello, fit for the log: printable ASCII, at most 64 characters.
fn loggable(app: &str) -> String {
    app.chars()
        .take(64)
        .map(|c| {
            if c.is_ascii_graphic() || c == ' ' {
                c
            } else {
                '?'
            }
        })
        .collect()
}

/// One connection's thread: the handshake, then serving it.
fn connection(inner: &Arc<Inner>, stream: UnixStream) {
    let admitted = handshake(inner, &stream);
    let mut state = locked(&inner.state);
    state.handshakes -= 1;
    if admitted.is_none() {
        state.touch();
        inner.changed.notify_all();
    }
    drop(state);
    let Some((id, agreed, session)) = admitted else {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    };
    let began = Instant::now();
    let ending = match stream.try_clone() {
        Ok(writer) => server::serve(&stream, writer, agreed, &inner.served, &inner.hub, &session),
        Err(_) => Ending::WriterGone,
    };
    let _ = stream.shutdown(Shutdown::Both);
    let mut state = locked(&inner.state);
    state.connections.remove(&id);
    state.touch();
    inner.changed.notify_all();
    drop(state);
    let said = match ending {
        Ending::Closed => "the client left".to_owned(),
        Ending::WriterGone => "the client took nothing, or left".to_owned(),
        Ending::Fatal(code) => format!("broke the protocol ({code})"),
        Ending::Farewell(reason) => format!("ended by the helper ({reason})"),
    };
    super::log(&format!(
        "connection {id}: {said}, after {} s",
        began.elapsed().as_secs()
    ));
}

/// Reads the hello and answers it; the connection's id, what was agreed and its session when
/// it is welcomed (and registered).
fn handshake(inner: &Arc<Inner>, stream: &UnixStream) -> Option<(u64, server::Agreed, Session)> {
    let mut reader = UntilDeadline {
        stream,
        deadline: Instant::now() + inner.settings.handshake,
    };
    let mut writer = stream;
    // Answering waits no longer than reading did.
    let _ = stream.set_write_timeout(Some(inner.settings.handshake));
    let hello = match server::read_hello(&mut reader) {
        Ok(hello) => hello,
        Err(HelloError::NotTheProtocol) => return None,
        Err(HelloError::Bad(why)) => {
            let _ = server::fail_handshake(&mut writer, &why);
            return None;
        }
    };
    let app = loggable(&hello.app);
    let agreed = match server::agree(&hello) {
        Ok(agreed) => agreed,
        Err(code) => {
            super::log(&format!("a connection from {app}: refused ({code})"));
            let _ = server::refuse(&mut writer, code);
            return None;
        }
    };
    let farewell = Farewell::new();
    let heard = Arc::new(AtomicU64::new(inner.now()));
    let id = {
        let mut state = locked(&inner.state);
        let refusal = if state.stopping.is_some() {
            Some(codes::STOPPING)
        } else if state.counted() >= inner.settings.connections && !make_room(inner, &mut state) {
            Some(codes::TOO_MANY_CONNECTIONS)
        } else {
            None
        };
        if let Some(code) = refusal {
            drop(state);
            super::log(&format!("a connection from {app}: refused ({code})"));
            let _ = server::refuse(&mut writer, code);
            return None;
        }
        let id = state.next;
        state.next += 1;
        state.connections.insert(
            id,
            Entry {
                farewell: Arc::clone(&farewell),
                heard: Arc::clone(&heard),
                leaving: false,
            },
        );
        state.touch();
        id
    };
    let welcome = super::helper::welcome(agreed.protocol, inner.machine_id.clone(), agreed.window);
    let _ = stream.set_read_timeout(None);
    let _ = stream.set_write_timeout(Some(inner.settings.write_stall));
    if server::welcome(&mut writer, welcome).is_err() {
        let mut state = locked(&inner.state);
        state.connections.remove(&id);
        state.touch();
        inner.changed.notify_all();
        return None;
    }
    super::log(&format!(
        "connection {id} from {app}, protocol {}",
        agreed.protocol
    ));
    let session = session(inner, stream, farewell, heard);
    Some((id, agreed, session))
}

/// Tells the connection quiet the longest to make room, when it was quiet long enough.
fn make_room(inner: &Inner, state: &mut State) -> bool {
    let now = inner.now();
    let quiet = u64::try_from(inner.settings.quiet_before_evict.as_millis()).unwrap_or(u64::MAX);
    let quietest = state
        .connections
        .iter_mut()
        .filter(|(_, entry)| !entry.leaving)
        .min_by_key(|(_, entry)| entry.heard.load(Ordering::Relaxed));
    let Some((id, entry)) = quietest else {
        return false;
    };
    if now.saturating_sub(entry.heard.load(Ordering::Relaxed)) < quiet {
        return false;
    }
    entry.leaving = true;
    entry.farewell.say(reasons::EVICTED);
    super::log(&format!("connection {id}: makes room"));
    true
}

fn session(
    inner: &Arc<Inner>,
    stream: &UnixStream,
    farewell: Arc<Farewell>,
    heard: Arc<AtomicU64>,
) -> Session {
    // Shutting the reading side down ends the connection's read loop, which then says goodbye.
    if let Ok(socket) = stream.try_clone() {
        farewell.on_say(move || {
            let _ = socket.shutdown(Shutdown::Read);
        });
    }
    let gone = stream.try_clone().ok();
    let stopping = Arc::downgrade(inner);
    Session {
        farewell,
        heard,
        epoch: inner.epoch,
        permits: Arc::clone(&inner.permits),
        writer_gone: Arc::new(move || {
            if let Some(socket) = &gone {
                let _ = socket.shutdown(Shutdown::Both);
            }
        }),
        shutdown: Arc::new(move || {
            if let Some(inner) = stopping.upgrade() {
                inner.stop(reasons::STOPPING);
            }
        }),
    }
}
