//! The app's connections to the other machines of its list: one link per machine, each on a
//! thread of its own, connecting at start, reconnecting after a pause when a connection ends,
//! and telling one listener what happens ([`MachineEvent`]).
//!
//! A link opens its connection through a [`Connector`] (ssh to the machine, or a helper in a
//! test folder for tests and self-tests), subscribes to the helper's three topics, and proves
//! the subscriptions are in place with one more round trip before it says it is connected: a
//! read the page asks after that sees every change from then on. While connected it pings the
//! helper now and then; a ping that goes unanswered ends the connection. Why a connection
//! ended is a [`LinkProblem`]: some are waited out ([`LinkProblem::retries`]: after 2, 5, 15,
//! 30, then every 60 seconds, from the start again once a connection held a minute); the
//! others wait for the person to ask again.
//!
//! Requests of the page go through [`Links::client`]: only to a connected machine, and only to
//! the helper the page read its ids from.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::client::{Client, ClientError, Event, OwnedSubscription};
use super::listed::{Listed, MachineEntry};
use super::message::Welcome;
use super::page::{
    MachineAt, MachineEvent, MachineFailure, MachineFailureCode, MachineHappening, MachineTopic,
};
use super::requests::{self, TOPICS, Topic};
use super::ssh::{self, Ending};
use super::{HELPER_VERSION, limits};
use crate::guard;
use crate::machine::RecordKind;

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

/// What the app says it is in its hello.
#[must_use]
pub fn app_name() -> String {
    format!("gitool {HELPER_VERSION}")
}

/// Why a machine is not connected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LinkProblem {
    /// There is no `/usr/bin/ssh`.
    SshMissing,
    /// Tests and self-tests reach no other machine (or not this one).
    Offline,
    /// The host could not be found or reached.
    Unreachable,
    /// ssh does not know the host's key: the person connects once by hand to accept it.
    HostKeyUnknown,
    /// The host's key is not the one ssh knows.
    HostKeyChanged,
    /// ssh could not log in without asking (no key the agent or the configuration offers).
    AuthFailed,
    /// ssh failed otherwise.
    SshFailed,
    /// No helper in the folder named.
    HelperMissing,
    /// The helper is there but cannot run there (not executable, another platform's).
    HelperNotRunnable,
    /// The helper could not start its resident process or reach it.
    HelperUnavailable,
    /// The helper refused to run (its data folder is not safe, or its place is taken).
    HelperRefused,
    /// The helper is older than this app speaks.
    HelperTooOld,
    /// This app is older than the helper serves.
    AppTooOld,
    /// The helper serves as many connections as it may, or another one has its data.
    Busy,
    /// The helper is stopping.
    Stopping,
    /// The helper let this connection go for a newer one.
    Evicted,
    /// The helper's data folder went away.
    FolderGone,
    /// The connection ended.
    Lost,
    /// The helper did not answer in time.
    NoHeartbeat,
    /// The helper broke the protocol.
    Protocol,
    /// Another machine of the list reaches the same helper.
    SameAsOther,
    Other,
}

impl LinkProblem {
    /// Whether the link tries again by itself, after a pause; otherwise it waits for the person.
    #[must_use]
    pub fn retries(self) -> bool {
        matches!(
            self,
            Self::Unreachable
                | Self::SshFailed
                | Self::HelperUnavailable
                | Self::Busy
                | Self::Stopping
                | Self::Evicted
                | Self::FolderGone
                | Self::Lost
                | Self::NoHeartbeat
                | Self::Other
        )
    }
}

/// Why a connection could not be opened or ended: the problem, and what ssh or the helper said
/// last (untrusted text, for the page only: never logged).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Trouble {
    pub problem: LinkProblem,
    pub detail: Option<String>,
}

impl Trouble {
    #[must_use]
    pub fn new(problem: LinkProblem) -> Self {
        Self {
            problem,
            detail: None,
        }
    }

    /// What `error` says, after a welcome or not.
    #[must_use]
    pub fn of(error: &ClientError, welcomed: bool) -> Self {
        let ending = Ending::of(error, welcomed);
        Self {
            problem: ssh::classify(&ending),
            detail: ssh::detail(&ending.stderr),
        }
    }
}

/// What a helper said it is, when it welcomed the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HelperFacts {
    /// Made up by the helper once for its data folder: the same helper whatever name or path
    /// reaches it.
    pub identity: String,
    pub version: String,
    pub platform: String,
    pub protocol: u32,
    /// The helper runs as in tests: no network, no login shell, data only in a temporary
    /// folder.
    pub offline: bool,
}

impl HelperFacts {
    #[must_use]
    pub fn of(welcome: &Welcome) -> Self {
        Self {
            identity: welcome.machine.clone(),
            version: welcome.helper.clone(),
            platform: welcome.platform.clone(),
            protocol: welcome.protocol,
            offline: welcome.offline,
        }
    }
}

/// A link's state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum LinkState {
    /// Not tried yet.
    Waiting,
    /// Trying, the `attempt`th time since the last connection that held.
    Connecting { attempt: u32 },
    Connected {
        helper: HelperFacts,
        /// Milliseconds since 1970.
        #[ts(type = "number")]
        since: i64,
    },
    Down {
        problem: LinkProblem,
        /// What ssh or the helper said last (untrusted text).
        detail: Option<String>,
        /// Milliseconds since 1970.
        #[ts(type = "number")]
        since: i64,
        /// When it tries again by itself; `None`: when the person asks.
        #[ts(type = "number | null")]
        retry_at: Option<i64>,
    },
}

/// A machine of the list and its link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MachineStatus {
    pub entry: MachineEntry,
    pub state: LinkState,
    /// The helper last connected to, kept while down.
    pub last_helper: Option<HelperFacts>,
}

/// The list of machines, each with its link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MachineList {
    pub machines: Vec<MachineStatus>,
    /// Entries of the stored list that could not be used.
    pub skipped: u32,
}

/// How long links wait.
#[derive(Debug, Clone)]
pub struct Timing {
    /// The pauses before trying again, one after another; the last repeats.
    pub backoff: Vec<Duration>,
    /// A connection that held this long starts the pauses from the first again.
    pub stable: Duration,
    /// How often a connected helper is pinged.
    pub heartbeat: Duration,
    /// How long a ping may take.
    pub heartbeat_patience: Duration,
    /// The least time between two focuses that count for a machine.
    pub focus_gap: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            backoff: [2, 5, 15, 30, 60].map(Duration::from_secs).to_vec(),
            stable: Duration::from_secs(60),
            heartbeat: Duration::from_secs(60),
            heartbeat_patience: Duration::from_secs(15),
            focus_gap: Duration::from_secs(10),
        }
    }
}

/// Opens a connection to a machine's helper.
pub trait Connector: Send + Sync {
    /// Connects to the helper `entry` names, through the handshake.
    ///
    /// # Errors
    /// Why not.
    fn open(&self, entry: &MachineEntry) -> Result<Client, Trouble>;

    /// Whether `target` can be reached at all (a self-test offers only its own).
    fn accepts(&self, _target: &str) -> bool {
        true
    }
}

type Sink = Box<dyn Fn(MachineEvent) + Send + Sync>;

/// One machine's link.
struct Link {
    id: String,
    state: Mutex<LinkInner>,
    poke: Condvar,
}

struct LinkInner {
    entry: MachineEntry,
    state: LinkState,
    last_helper: Option<HelperFacts>,
    /// While connected.
    client: Option<Arc<Client>>,
    /// Removed, changed beyond a new name, or the app is leaving.
    stop: bool,
    /// The person asked to try again now.
    retry: bool,
    /// How the connection ended, as the first to see it saw it.
    ended: Option<ClientError>,
    last_focus: Option<Instant>,
}

impl LinkInner {
    fn status(&self) -> MachineStatus {
        MachineStatus {
            entry: self.entry.clone(),
            state: self.state.clone(),
            last_helper: self.last_helper.clone(),
        }
    }
}

impl Link {
    fn lock(&self) -> MutexGuard<'_, LinkInner> {
        locked(&self.state)
    }

    /// Notes how the connection ended, once, and wakes the link.
    fn end_with(&self, error: ClientError) {
        let mut inner = self.lock();
        if inner.ended.is_none() {
            inner.ended = Some(error);
        }
        self.poke.notify_all();
    }
}

struct Shared {
    connector: Arc<dyn Connector>,
    timing: Timing,
    links: Mutex<Vec<Arc<Link>>>,
    skipped: AtomicU32,
    sink: Mutex<Option<Sink>>,
    closing: AtomicBool,
}

impl Shared {
    fn emit(&self, event: MachineEvent) {
        if let Some(sink) = &*locked(&self.sink) {
            sink(event);
        }
    }

    /// Tells the listener `link`'s state; called with the link's lock held, so that states
    /// reach the listener in the order they were taken.
    fn emit_status(&self, inner: &LinkInner) {
        if !inner.stop {
            self.emit(MachineEvent::status(inner.status()));
        }
    }
}

/// The links to every machine of the list.
pub struct Links {
    shared: Arc<Shared>,
}

impl Links {
    /// Starts a link for each machine of `listed`; each connects at once.
    #[must_use]
    pub fn start(listed: Listed, connector: Arc<dyn Connector>, timing: Timing) -> Self {
        let links = Self {
            shared: Arc::new(Shared {
                connector,
                timing,
                links: Mutex::new(Vec::new()),
                skipped: AtomicU32::new(0),
                sink: Mutex::new(None),
                closing: AtomicBool::new(false),
            }),
        };
        links.replace(listed);
        links
    }

    /// Hands every event to `sink` from now on, in place of the one before.
    pub fn listen(&self, sink: impl Fn(MachineEvent) + Send + Sync + 'static) {
        *locked(&self.shared.sink) = Some(Box::new(sink));
    }

    /// Whether `target` can be reached at all.
    #[must_use]
    pub fn accepts(&self, target: &str) -> bool {
        self.shared.connector.accepts(target)
    }

    /// Follows a changed list: a machine whose target or folder changed is connected anew, one
    /// that was only renamed keeps its connection, one taken away is let go.
    pub fn replace(&self, listed: Listed) {
        let mut links = locked(&self.shared.links);
        self.shared.skipped.store(listed.skipped, Ordering::Relaxed);
        let mut next = Vec::with_capacity(listed.machines.len());
        for entry in listed.machines {
            let kept = links
                .iter()
                .position(|link| link.id == entry.id)
                .map(|index| links.remove(index));
            match kept {
                Some(link) => {
                    let mut inner = link.lock();
                    if same_place(&inner.entry, &entry) {
                        if inner.entry != entry {
                            inner.entry = entry;
                            self.shared.emit_status(&inner);
                        }
                        drop(inner);
                        next.push(link);
                    } else {
                        stop(&link, inner);
                        next.push(self.spawn(entry));
                    }
                }
                None => next.push(self.spawn(entry)),
            }
        }
        for gone in links.drain(..) {
            let inner = gone.lock();
            stop(&gone, inner);
        }
        *links = next;
    }

    fn spawn(&self, entry: MachineEntry) -> Arc<Link> {
        let link = Arc::new(Link {
            id: entry.id.clone(),
            state: Mutex::new(LinkInner {
                entry,
                state: LinkState::Waiting,
                last_helper: None,
                client: None,
                stop: false,
                retry: false,
                ended: None,
                last_focus: None,
            }),
            poke: Condvar::new(),
        });
        if !self.shared.closing.load(Ordering::SeqCst) {
            let shared = Arc::clone(&self.shared);
            let running = Arc::clone(&link);
            let started = std::thread::Builder::new()
                .name("gitool-link".into())
                .spawn(move || run(&shared, &running));
            if started.is_err() {
                let mut inner = link.lock();
                inner.state = down(Trouble::new(LinkProblem::Other), None);
            }
        }
        link
    }

    /// Every machine of the list with its link's state, in the list's order.
    #[must_use]
    pub fn list(&self) -> MachineList {
        let links = locked(&self.shared.links);
        MachineList {
            machines: links.iter().map(|link| link.lock().status()).collect(),
            skipped: self.shared.skipped.load(Ordering::Relaxed),
        }
    }

    fn find(&self, id: &str) -> Option<Arc<Link>> {
        locked(&self.shared.links)
            .iter()
            .find(|link| link.id == id)
            .cloned()
    }

    /// Tries `id` again now, when it is down.
    ///
    /// # Errors
    /// No machine with that id.
    pub fn retry(&self, id: &str) -> Result<(), MachineFailure> {
        let link = self
            .find(id)
            .ok_or_else(|| MachineFailure::of(MachineFailureCode::UnknownMachine))?;
        let mut inner = link.lock();
        inner.retry = true;
        link.poke.notify_all();
        Ok(())
    }

    /// Someone looks (the window came forward): a machine that is down and waiting to try again
    /// tries now, and a connected helper is told, as this machine's core is (sessions are
    /// scanned when the schedule says so). At most once per [`Timing::focus_gap`] a machine.
    pub fn focused(&self) {
        let now = Instant::now();
        for link in locked(&self.shared.links).iter() {
            let mut inner = link.lock();
            if inner
                .last_focus
                .is_some_and(|at| now.duration_since(at) < self.shared.timing.focus_gap)
            {
                continue;
            }
            inner.last_focus = Some(now);
            match &inner.state {
                LinkState::Down { problem, .. } if problem.retries() => {
                    inner.retry = true;
                    link.poke.notify_all();
                }
                LinkState::Connected { .. } => {
                    if let Some(client) = inner.client.clone() {
                        let _ = std::thread::Builder::new()
                            .name("gitool-link-focus".into())
                            .spawn(move || {
                                let _ = client.ask(&requests::Focused {});
                            });
                    }
                }
                _ => {}
            }
        }
    }

    /// The connection to the helper `at` names.
    ///
    /// # Errors
    /// No such machine, not connected, or connected to another helper.
    pub fn client(&self, at: &MachineAt) -> Result<Arc<Client>, MachineFailure> {
        let link = self
            .find(&at.machine)
            .ok_or_else(|| MachineFailure::of(MachineFailureCode::UnknownMachine))?;
        let inner = link.lock();
        let LinkState::Connected { helper, .. } = &inner.state else {
            return Err(MachineFailure::of(MachineFailureCode::Down));
        };
        if helper.identity != at.helper {
            return Err(MachineFailure::of(MachineFailureCode::HelperChanged));
        }
        inner
            .client
            .clone()
            .ok_or_else(|| MachineFailure::of(MachineFailureCode::Down))
    }

    /// Lets every connection go, for the app leaving: each helper sees its input end. Waits for
    /// them together, at most [`limits::EXIT_GRACE`]; links stop trying.
    pub fn close_all(&self) {
        self.shared.closing.store(true, Ordering::SeqCst);
        let links: Vec<Arc<Link>> = locked(&self.shared.links).clone();
        let (done, finished) = mpsc::channel();
        let mut waiting = 0;
        for link in &links {
            let client = {
                let mut inner = link.lock();
                inner.stop = true;
                link.poke.notify_all();
                inner.client.take()
            };
            if let Some(client) = client {
                let done = done.clone();
                if std::thread::Builder::new()
                    .name("gitool-link-close".into())
                    .spawn(move || {
                        client.hang_up();
                        let _ = done.send(());
                    })
                    .is_ok()
                {
                    waiting += 1;
                }
            }
        }
        let deadline = Instant::now() + limits::EXIT_GRACE;
        for _ in 0..waiting {
            let left = deadline.saturating_duration_since(Instant::now());
            if finished.recv_timeout(left).is_err() {
                break;
            }
        }
    }
}

impl Drop for Links {
    fn drop(&mut self) {
        let links: Vec<Arc<Link>> = locked(&self.shared.links).drain(..).collect();
        for link in links {
            let inner = link.lock();
            stop(&link, inner);
        }
    }
}

/// Whether two entries reach the same helper.
fn same_place(a: &MachineEntry, b: &MachineEntry) -> bool {
    a.target == b.target
        && ssh::HelperDir::parse(a.helper_dir.as_deref()).ok()
            == ssh::HelperDir::parse(b.helper_dir.as_deref()).ok()
}

/// Stops `link`: its thread leaves, and its connection is let go (on a thread of its own: a
/// helper that does not leave at once must not hold up the caller).
fn stop(link: &Link, mut inner: MutexGuard<'_, LinkInner>) {
    inner.stop = true;
    link.poke.notify_all();
    if let Some(client) = inner.client.take() {
        let _ = std::thread::Builder::new()
            .name("gitool-link-close".into())
            .spawn(move || client.hang_up());
    }
}

fn down(trouble: Trouble, pause: Option<Duration>) -> LinkState {
    let since = now_ms();
    LinkState::Down {
        problem: trouble.problem,
        detail: trouble.detail,
        since,
        retry_at: pause.map(|pause| {
            since.saturating_add(i64::try_from(pause.as_millis()).unwrap_or(i64::MAX))
        }),
    }
}

/// A link's thread: connect, serve, and after a pause (or when asked), again.
fn run(shared: &Arc<Shared>, link: &Arc<Link>) {
    let backoff = &shared.timing.backoff;
    let mut failures = 0_usize;
    let mut attempt = 0_u32;
    loop {
        attempt = attempt.saturating_add(1);
        let entry = {
            let mut inner = link.lock();
            if inner.stop {
                return;
            }
            inner.retry = false;
            inner.state = LinkState::Connecting { attempt };
            shared.emit_status(&inner);
            inner.entry.clone()
        };
        let (trouble, held) = match shared.connector.open(&entry) {
            Err(trouble) => (trouble, Duration::ZERO),
            Ok(client) => {
                let client = Arc::new(client);
                let started = Instant::now();
                let mut trouble = serve(shared, link, &client);
                client.hang_up();
                if trouble.detail.is_none()
                    && matches!(
                        trouble.problem,
                        LinkProblem::Lost | LinkProblem::NoHeartbeat
                    )
                {
                    trouble.detail = ssh::detail(&client.stderr());
                }
                (trouble, started.elapsed())
            }
        };
        if held >= shared.timing.stable {
            failures = 0;
            attempt = 0;
        }
        let pause = trouble
            .problem
            .retries()
            .then(|| backoff.get(failures).or(backoff.last()).copied())
            .flatten();
        failures = failures.saturating_add(1);
        let mut inner = link.lock();
        if inner.stop {
            return;
        }
        inner.client = None;
        inner.ended = None;
        inner.retry = false;
        inner.state = down(trouble, pause);
        shared.emit_status(&inner);
        let deadline = pause.map(|pause| Instant::now() + pause);
        loop {
            if inner.stop {
                return;
            }
            if inner.retry {
                break;
            }
            inner = match deadline {
                None => link
                    .poke
                    .wait(inner)
                    .unwrap_or_else(PoisonError::into_inner),
                Some(deadline) => {
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    link.poke
                        .wait_timeout(inner, left)
                        .unwrap_or_else(PoisonError::into_inner)
                        .0
                }
            };
        }
    }
}

/// Serves one connection until it ends: subscribes, says it is connected, forwards events and
/// pings. Answers why it ended.
fn serve(shared: &Arc<Shared>, link: &Arc<Link>, client: &Arc<Client>) -> Trouble {
    let facts = HelperFacts::of(client.welcome());
    let mut subscriptions = Vec::with_capacity(TOPICS.len());
    for topic in TOPICS {
        match client.subscribe_owned(topic) {
            Ok(subscription) => subscriptions.push((topic, subscription)),
            Err(error) => return Trouble::of(&error, true),
        }
    }
    // The helper registers a subscription as it reads it, before what was sent after it: this
    // answer proves all three are in place.
    let patience = shared.timing.heartbeat_patience;
    match ping_within(client, "subscribed", patience) {
        Ok(()) => {}
        Err(None) => return Trouble::new(LinkProblem::NoHeartbeat),
        Err(Some(error)) => {
            // The helper may be ending the connection: its goodbye, which says why, follows.
            let ended = subscriptions
                .first_mut()
                .and_then(|(_, subscription)| end_of(subscription, patience));
            return Trouble::of(ended.as_ref().unwrap_or(&error), true);
        }
    }
    {
        // Under the list's lock: two links reaching one helper cannot both pass.
        let links = locked(&shared.links);
        let taken = links.iter().filter(|other| other.id != link.id).any(|other| {
            matches!(&other.lock().state, LinkState::Connected { helper, .. } if helper.identity == facts.identity)
        });
        if taken {
            return Trouble::new(LinkProblem::SameAsOther);
        }
        let mut inner = link.lock();
        if inner.stop {
            return Trouble::new(LinkProblem::Other);
        }
        inner.ended = None;
        inner.client = Some(Arc::clone(client));
        inner.last_helper = Some(facts.clone());
        inner.state = LinkState::Connected {
            helper: facts.clone(),
            since: now_ms(),
        };
        shared.emit_status(&inner);
    }
    let mut forwarders = Vec::with_capacity(subscriptions.len());
    for (topic, subscription) in subscriptions {
        let shared = Arc::clone(shared);
        let forwarding = Arc::clone(link);
        let identity = facts.identity.clone();
        let started = std::thread::Builder::new()
            .name("gitool-link-events".into())
            .spawn(move || forward(&shared, &forwarding, &identity, topic, subscription));
        match started {
            Ok(forwarder) => forwarders.push(forwarder),
            Err(_) => link.end_with(ClientError::Unsent("no thread for events".into())),
        }
    }
    let trouble = heartbeat(shared, link, client);
    client.hang_up();
    for forwarder in forwarders {
        let _ = forwarder.join();
    }
    trouble
}

/// Hands a subscription's events to the listener until the connection ends.
fn forward(
    shared: &Shared,
    link: &Link,
    identity: &str,
    topic: Topic,
    mut subscription: OwnedSubscription,
) {
    loop {
        match subscription.next(Duration::from_secs(1)) {
            Ok(None) => {}
            Ok(Some(event)) => {
                if link.lock().stop {
                    continue;
                }
                let happening = match event {
                    Event::Changes(batch) => MachineHappening::Changes { batch },
                    Event::ScanStatus(status) => MachineHappening::ScanStatus { status },
                    Event::Records(changed) => MachineHappening::Records {
                        records: (changed.kind != RecordKind::Other).then_some(changed.kind),
                    },
                    Event::Lost => MachineHappening::Lost {
                        topic: MachineTopic::from(topic),
                    },
                };
                shared.emit(MachineEvent {
                    machine: link.id.clone(),
                    helper: Some(identity.to_owned()),
                    happening,
                });
            }
            Err(error) => {
                link.end_with(error);
                return;
            }
        }
    }
}

/// Pings the helper every [`Timing::heartbeat`] until the connection ends or the link stops.
fn heartbeat(shared: &Shared, link: &Link, client: &Arc<Client>) -> Trouble {
    let timing = &shared.timing;
    loop {
        {
            let deadline = Instant::now() + timing.heartbeat;
            let mut inner = link.lock();
            loop {
                if inner.stop {
                    return Trouble::new(LinkProblem::Other);
                }
                if let Some(error) = inner.ended.take() {
                    return Trouble::of(&error, true);
                }
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    break;
                }
                inner = link
                    .poke
                    .wait_timeout(inner, left)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0;
            }
        }
        let error = match ping_within(client, "heartbeat", timing.heartbeat_patience) {
            Ok(()) => continue,
            Err(None) => return Trouble::new(LinkProblem::NoHeartbeat),
            Err(Some(error)) => error,
        };
        // The helper may be ending the connection: the events' side sees its goodbye, which
        // says why.
        let deadline = Instant::now() + timing.heartbeat_patience;
        let mut inner = link.lock();
        loop {
            if let Some(ended) = inner.ended.take() {
                return Trouble::of(&ended, true);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if inner.stop || left.is_zero() {
                return Trouble::of(&error, true);
            }
            inner = link
                .poke
                .wait_timeout(inner, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
}

/// How the connection of `subscription` ended, when it ends within `patience`.
fn end_of(subscription: &mut OwnedSubscription, patience: Duration) -> Option<ClientError> {
    let deadline = Instant::now() + patience;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return None;
        }
        if let Err(error) = subscription.next(left) {
            return Some(error);
        }
    }
}

/// Pings the helper, on a thread of its own so that a helper that never answers is noticed
/// within `patience`: the error, or `None` when no answer came in time.
fn ping_within(
    client: &Arc<Client>,
    message: &str,
    patience: Duration,
) -> Result<(), Option<ClientError>> {
    let (answered, answer) = mpsc::channel();
    let pinging = Arc::clone(client);
    let message = message.to_owned();
    std::thread::Builder::new()
        .name("gitool-link-ping".into())
        .spawn(move || {
            let _ = answered.send(pinging.ask(&requests::Ping { message }));
        })
        .map_err(|_| None)?;
    match answer.recv_timeout(patience) {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(error)) => Err(Some(error)),
        Err(_) => Err(None),
    }
}

/// Where a self-test's machine is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HelperPlace {
    /// A helper with its data in this folder (a temporary one).
    Data(PathBuf),
    /// No helper there: answers as a helper missing in its folder would.
    Missing,
}

/// Reaches the machines of a self-test: helpers of this build in temporary folders, started as
/// tests start them (an emptied environment, offline mode). Only in offline mode, only the
/// program named `gitool-helper` by an absolute path, and only the targets it was set up with.
pub struct HelperConnector {
    program: PathBuf,
    home: PathBuf,
    tmp: PathBuf,
    path: OsString,
    machines: BTreeMap<String, HelperPlace>,
}

impl HelperConnector {
    /// # Errors
    /// Not in offline mode, or not a helper's program by an absolute path.
    pub fn new(
        program: &Path,
        home: &Path,
        tmp: &Path,
        path: OsString,
        machines: BTreeMap<String, HelperPlace>,
    ) -> Result<Self, String> {
        if !guard::active() {
            return Err("helpers in folders are only for tests and self-tests".into());
        }
        if !program.is_absolute() || program.file_name() != Some(ssh::HELPER_FILE.as_ref()) {
            return Err(format!(
                "the helper must be named {} by an absolute path",
                ssh::HELPER_FILE
            ));
        }
        Ok(Self {
            program: program.to_path_buf(),
            home: home.to_path_buf(),
            tmp: tmp.to_path_buf(),
            path,
            machines,
        })
    }

    /// The command that reaches the helper with its data in `data`.
    fn command(&self, data: &Path) -> Command {
        let mut command = Command::new(&self.program);
        command
            .env_clear()
            .env("PATH", &self.path)
            .env("HOME", &self.home)
            .env("TMPDIR", &self.tmp)
            .env("GITOOL_SELFTEST", "1")
            .arg("connect")
            .arg("--data-dir")
            .arg(data);
        command
    }
}

impl Connector for HelperConnector {
    fn open(&self, entry: &MachineEntry) -> Result<Client, Trouble> {
        if !guard::active() {
            return Err(Trouble::new(LinkProblem::Offline));
        }
        match self.machines.get(&entry.target) {
            None => Err(Trouble::new(LinkProblem::Offline)),
            Some(HelperPlace::Missing) => Err(Trouble::new(LinkProblem::HelperMissing)),
            Some(HelperPlace::Data(data)) => {
                Client::spawn(self.command(data), &app_name(), limits::WINDOW_DEFAULT)
                    .map_err(|error| Trouble::of(&error, false))
            }
        }
    }

    fn accepts(&self, target: &str) -> bool {
        self.machines.contains_key(target)
    }
}

#[cfg(test)]
mod tests;
