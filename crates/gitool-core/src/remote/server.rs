//! The helper's side of one connection: the handshake, then [`serve`] until the client leaves.
//!
//! The thread that calls [`serve`] reads: frames back into messages, requests checked and
//! handed on (ordinary ones to [`limits::WORKERS`] workers, each patch stream to a thread of
//! its own, subscriptions to the [`Hub`]). One writer thread owns the output: answers and
//! failures first, then the subscriptions' events, then raw bytes. Raw bytes are sent only as
//! far as the client's credit goes, so a patch stream whose reader is slow waits inside git's
//! read. A request that sent raw bytes sends its last message after them, in the same queue.
//!
//! Nothing here ends the process or touches the standard streams: the helper does that around
//! it, and tests run it on pipes.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{BufReader, BufWriter, Read, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak, mpsc};
use std::time::Instant;

use serde_json::Value;

use super::dispatch::{self, Out};
use super::frame::{self, Assembler, FrameError, Kind};
use super::hub::{EventQueue, Hub, Queued, Subscriber, Subscription};
use super::limits;
use super::message::{
    Failure, Hello, Refusal, ToClient, ToHelper, Versions, Welcome, codes, reasons,
};
use super::requests::{self, Ask, Class};
use super::{CLIENT_MAGIC, HELPER_MAGIC, HELPER_VERSION, MIN_SERVED, PROTOCOL};
use crate::machine::Served;

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What one connection agreed on in its handshake.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Agreed {
    pub protocol: u32,
    /// The credit each request that sends raw bytes starts with.
    pub window: u64,
}

/// Why a hello was not read.
#[derive(Debug)]
pub enum HelloError {
    /// The first bytes are not the protocol's (or none came): nothing is answered.
    NotTheProtocol,
    /// The first bytes are, but no hello followed: say so ([`fail_handshake`]).
    Bad(String),
}

/// Reads the client's first bytes, strictly, and its hello.
///
/// # Errors
/// See [`HelloError`].
pub fn read_hello(reader: &mut impl Read) -> Result<Hello, HelloError> {
    frame::read_magic_strict(reader, &CLIENT_MAGIC).map_err(|_| HelloError::NotTheProtocol)?;
    let mut assembler = Assembler::new(limits::MESSAGE_TO_HELPER, limits::MESSAGE_TO_HELPER);
    loop {
        let frame = match frame::read_frame(reader) {
            Ok(Some(frame)) => frame,
            Ok(None) => return Err(HelloError::Bad("the stream ended before the hello".into())),
            Err(error) => return Err(HelloError::Bad(error.to_string())),
        };
        if frame.kind != Kind::Json || frame.id != 0 {
            return Err(HelloError::Bad("the first message is not a hello".into()));
        }
        let whole = assembler
            .add(frame)
            .map_err(|why| HelloError::Bad(why.into()))?;
        let Some(whole) = whole else { continue };
        return match serde_json::from_slice::<ToHelper>(&whole) {
            Ok(ToHelper::Hello(hello)) => Ok(hello),
            _ => Err(HelloError::Bad("the first message is not a hello".into())),
        };
    }
}

/// The versions this helper serves.
#[must_use]
pub fn served_versions() -> Versions {
    Versions {
        min: MIN_SERVED,
        max: PROTOCOL,
    }
}

/// What both sides use, or the refusal's code.
///
/// # Errors
/// See [`super::message::negotiate`].
pub fn agree(hello: &Hello) -> Result<Agreed, &'static str> {
    let protocol = super::message::negotiate(hello.protocol, served_versions())?;
    Ok(Agreed {
        protocol,
        window: hello.window.clamp(limits::WINDOW_MIN, limits::WINDOW_MAX),
    })
}

fn message_frames(id: u32, message: &ToClient) -> Option<Vec<Vec<u8>>> {
    let bytes = serde_json::to_vec(message).ok()?;
    (bytes.len() <= limits::MESSAGE_TO_CLIENT).then(|| frame::frames(Kind::Json, id, &bytes))
}

fn send_first(writer: &mut impl Write, message: &ToClient) -> std::io::Result<()> {
    writer.write_all(&HELPER_MAGIC)?;
    let frames = message_frames(0, message).unwrap_or_default();
    frame::write_all(writer, &frames)
}

/// The helper's first bytes and its welcome.
///
/// # Errors
/// As the writer's.
pub fn welcome(writer: &mut impl Write, welcome: Welcome) -> std::io::Result<()> {
    send_first(writer, &ToClient::Welcome(welcome))
}

/// The helper's first bytes and a refusal with `code`.
///
/// # Errors
/// As the writer's.
pub fn refuse(writer: &mut impl Write, code: &str) -> std::io::Result<()> {
    send_first(
        writer,
        &ToClient::Refuse(Refusal {
            code: code.to_owned(),
            helper: HELPER_VERSION.to_owned(),
            protocol: served_versions(),
        }),
    )
}

/// The helper's first bytes and word that the handshake failed.
///
/// # Errors
/// As the writer's.
pub fn fail_handshake(writer: &mut impl Write, why: &str) -> std::io::Result<()> {
    send_first(
        writer,
        &ToClient::Fatal(Failure::new(codes::HANDSHAKE, why)),
    )
}

/// How a connection ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ending {
    /// The client closed its side.
    Closed,
    /// Writing to the client failed.
    WriterGone,
    /// The client broke the protocol: the fatal error's code (it was sent).
    Fatal(&'static str),
    /// The helper ended the connection on its own account ([`Farewell`]): the goodbye's reason
    /// (it was sent, unless the client had left).
    Farewell(&'static str),
}

/// Ends one connection on the helper's own account: no request is taken any more, those under
/// way are stopped, and a goodbye with the reason is the last message.
#[derive(Default)]
pub struct Farewell {
    reason: Mutex<Option<&'static str>>,
    wake: Mutex<Option<Box<dyn Fn() + Send>>>,
}

impl Farewell {
    #[must_use]
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// What makes the connection's reader stop waiting (shutting down the reading side of its
    /// socket); called at once when the farewell was said already.
    pub fn on_say(&self, wake: impl Fn() + Send + 'static) {
        // Kept before looking, so that a farewell said meanwhile wakes it (perhaps twice).
        *locked(&self.wake) = Some(Box::new(wake));
        if self.said().is_some()
            && let Some(wake) = locked(&self.wake).as_ref()
        {
            wake();
        }
    }

    /// Ends the connection with `reason` (one of [`reasons`]); the first reason stands.
    pub fn say(&self, reason: &'static str) {
        locked(&self.reason).get_or_insert(reason);
        if let Some(wake) = locked(&self.wake).as_ref() {
            wake();
        }
    }

    #[must_use]
    pub fn said(&self) -> Option<&'static str> {
        *locked(&self.reason)
    }
}

/// How many requests may be answered at once; shared by every connection of a process.
pub struct Permits {
    free: Mutex<usize>,
    freed: Condvar,
    size: usize,
}

impl Permits {
    #[must_use]
    pub fn new(size: usize) -> Arc<Self> {
        Arc::new(Self {
            free: Mutex::new(size),
            freed: Condvar::new(),
            size,
        })
    }

    /// Waits for a permit; it is given back when the result is dropped.
    #[must_use]
    pub fn take(self: &Arc<Self>) -> Permit {
        self.take_unless(|| false)
            .expect("a wait that never gives up ends with a permit")
    }

    /// Waits for a permit until `give_up` says so (looked at every few milliseconds): a request
    /// that was cancelled, or whose connection ended, stops waiting; `None` then.
    #[must_use]
    pub fn take_unless(self: &Arc<Self>, give_up: impl Fn() -> bool) -> Option<Permit> {
        let mut free = locked(&self.free);
        while *free == 0 {
            if give_up() {
                return None;
            }
            free = self
                .freed
                .wait_timeout(free, PERMIT_LOOK)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        *free -= 1;
        Some(Permit(Arc::clone(self)))
    }

    /// Permits taken now.
    #[must_use]
    pub fn in_use(&self) -> usize {
        self.size - *locked(&self.free)
    }
}

/// See [`Permits::take`].
pub struct Permit(Arc<Permits>);

impl Drop for Permit {
    fn drop(&mut self) {
        *locked(&self.0.free) += 1;
        // All of them: the one woken might be giving up.
        self.0.freed.notify_all();
    }
}

/// How often a request waiting for a permit looks whether to give up.
const PERMIT_LOOK: std::time::Duration = std::time::Duration::from_millis(20);

/// What one connection shares with whatever runs it ([`serve`]).
#[derive(Clone)]
pub struct Session {
    /// Ends this connection on the helper's own account.
    pub farewell: Arc<Farewell>,
    /// When a frame last came from the client: milliseconds since `epoch`.
    pub heard: Arc<AtomicU64>,
    pub epoch: Instant,
    /// Requests answered at once, by all the process's connections together.
    pub permits: Arc<Permits>,
    /// Called once writing to the client failed (it left, or took nothing for too long), so
    /// that reading stops too: a resident helper shuts the socket down here.
    pub writer_gone: Arc<dyn Fn() + Send + Sync>,
    /// Called when a client asked the helper to stop ([`requests::Shutdown`]), once that
    /// request was answered.
    pub shutdown: Arc<dyn Fn() + Send + Sync>,
}

impl Session {
    /// The one connection of its process (`gitool-helper serve`): asked to stop, it ends.
    #[must_use]
    pub fn alone() -> Self {
        let farewell = Farewell::new();
        let ending = Arc::clone(&farewell);
        Self {
            farewell,
            heard: Arc::new(AtomicU64::new(0)),
            epoch: Instant::now(),
            permits: Permits::new(limits::MACHINE_WORKERS),
            writer_gone: Arc::new(|| {}),
            shutdown: Arc::new(move || ending.say(reasons::STOPPING)),
        }
    }

    fn hear(&self) {
        let now = u64::try_from(self.epoch.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.heard.store(now, Ordering::Relaxed);
    }
}

/// What waits to be written.
struct OutState {
    control: VecDeque<Vec<Vec<u8>>>,
    /// Bytes in `control`, held to [`limits::QUEUED_BYTES`].
    control_bytes: usize,
    events: BTreeMap<u32, EventQueue>,
    data: VecDeque<Vec<Vec<u8>>>,
    /// Written after everything else, once closed: the goodbye.
    last: Option<Vec<Vec<u8>>>,
    closed: bool,
    gone: bool,
}

fn size(frames: &[Vec<u8>]) -> usize {
    frames.iter().map(Vec::len).sum()
}

struct Outbox {
    state: Mutex<OutState>,
    changed: Condvar,
}

impl Outbox {
    fn new() -> Self {
        Self {
            state: Mutex::new(OutState {
                control: VecDeque::new(),
                control_bytes: 0,
                events: BTreeMap::new(),
                data: VecDeque::new(),
                last: None,
                closed: false,
                gone: false,
            }),
            changed: Condvar::new(),
        }
    }

    fn wait<'a>(&self, state: MutexGuard<'a, OutState>) -> MutexGuard<'a, OutState> {
        self.changed
            .wait(state)
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn control(&self, frames: Vec<Vec<u8>>) {
        let bytes = size(&frames);
        let mut state = locked(&self.state);
        // One message always fits, however large (it is within the message limit).
        while !state.gone
            && !state.control.is_empty()
            && (state.control.len() >= limits::WRITE_QUEUE
                || state.control_bytes + bytes > limits::QUEUED_BYTES)
        {
            state = self.wait(state);
        }
        if !state.gone {
            state.control.push_back(frames);
            state.control_bytes += bytes;
            self.changed.notify_all();
        }
    }

    /// Sets what is written last, once everything else was and the box is closed.
    fn last(&self, frames: Vec<Vec<u8>>) {
        locked(&self.state).last = Some(frames);
        self.changed.notify_all();
    }

    fn data(&self, frames: Vec<Vec<u8>>) {
        let mut state = locked(&self.state);
        while state.data.len() >= limits::DATA_QUEUE && !state.gone {
            state = self.wait(state);
        }
        if !state.gone {
            state.data.push_back(frames);
            self.changed.notify_all();
        }
    }

    /// Never waits: called on the watcher's or the indexer's thread.
    fn event(&self, id: u32, text: &str) {
        let mut state = locked(&self.state);
        if let Some(queue) = state.events.get_mut(&id) {
            queue.push(text.to_owned());
            self.changed.notify_all();
        }
    }

    fn open_events(&self, id: u32) {
        locked(&self.state)
            .events
            .insert(id, EventQueue::new(limits::EVENT_QUEUE));
    }

    fn close_events(&self, id: u32) {
        locked(&self.state).events.remove(&id);
    }

    fn is_gone(&self) -> bool {
        locked(&self.state).gone
    }

    fn close(&self) {
        locked(&self.state).closed = true;
        self.changed.notify_all();
    }

    fn gone(&self) {
        let mut state = locked(&self.state);
        state.gone = true;
        state.control.clear();
        state.control_bytes = 0;
        state.last = None;
        state.events.clear();
        state.data.clear();
        self.changed.notify_all();
    }

    /// The next frames to write; `None` once closed and empty, or gone.
    fn next(&self) -> Option<Vec<Vec<u8>>> {
        let mut state = locked(&self.state);
        loop {
            if state.gone {
                return None;
            }
            if let Some(frames) = state.control.pop_front() {
                state.control_bytes -= size(&frames);
                self.changed.notify_all();
                return Some(frames);
            }
            let ready = state
                .events
                .iter_mut()
                .find(|(_, queue)| !queue.is_empty())
                .and_then(|(id, queue)| Some((*id, queue.pop()?)));
            if let Some((id, queued)) = ready {
                let message = match queued {
                    Queued::Event(text) => {
                        format!(r#"{{"t":"event","value":{text}}}"#).into_bytes()
                    }
                    Queued::Lost => br#"{"t":"event","lost":true}"#.to_vec(),
                };
                return Some(frame::frames(Kind::Json, id, &message));
            }
            if let Some(frames) = state.data.pop_front() {
                self.changed.notify_all();
                return Some(frames);
            }
            if state.closed {
                return state.last.take();
            }
            state = self.wait(state);
        }
    }
}

/// The client's credit for each request that sends raw bytes.
struct Credits {
    state: Mutex<HashMap<u32, Credit>>,
    changed: Condvar,
}

struct Credit {
    available: u64,
    stopped: bool,
}

impl Credits {
    fn open(&self, id: u32, window: u64) {
        locked(&self.state).insert(
            id,
            Credit {
                available: window,
                stopped: false,
            },
        );
    }

    fn add(&self, id: u32, bytes: u64) {
        if let Some(credit) = locked(&self.state).get_mut(&id) {
            credit.available = credit.available.saturating_add(bytes);
            self.changed.notify_all();
        }
    }

    fn stop(&self, id: u32) {
        if let Some(credit) = locked(&self.state).get_mut(&id) {
            credit.stopped = true;
            self.changed.notify_all();
        }
    }

    fn stop_all(&self) {
        for credit in locked(&self.state).values_mut() {
            credit.stopped = true;
        }
        self.changed.notify_all();
    }

    fn close(&self, id: u32) {
        locked(&self.state).remove(&id);
    }

    /// Up to `want` bytes of credit, waiting for some; `None` once the request is stopped.
    fn take(&self, id: u32, want: usize) -> Option<usize> {
        let mut state = locked(&self.state);
        loop {
            let credit = state.get_mut(&id)?;
            if credit.stopped {
                return None;
            }
            if credit.available > 0 {
                let granted = usize::try_from(credit.available)
                    .unwrap_or(usize::MAX)
                    .min(want);
                credit.available -= granted as u64;
                return Some(granted);
            }
            state = self
                .changed
                .wait(state)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }
}

/// A request under way.
struct Flight {
    stop: Arc<AtomicBool>,
    stream: bool,
    subscription: Option<Subscription>,
}

struct Job {
    id: u32,
    ask: Ask,
    stop: Arc<AtomicBool>,
}

#[derive(Default)]
struct Jobs {
    queue: VecDeque<Job>,
    closed: bool,
    /// Requests being answered now (by workers and stream threads).
    running: usize,
}

struct Conn {
    out: Outbox,
    credits: Credits,
    flights: Mutex<HashMap<u32, Flight>>,
    jobs: Mutex<Jobs>,
    jobs_changed: Condvar,
    agreed: Agreed,
    session: Session,
}

impl Conn {
    fn fail(&self, id: u32, code: &str, message: impl Into<String>) {
        if let Some(frames) = message_frames(id, &ToClient::Failed(Failure::new(code, message))) {
            self.out.control(frames);
        }
    }

    /// Sends a request's last message (after its raw bytes, when it has any) and forgets it.
    fn finish(&self, id: u32, class: Class, message: &ToClient) {
        locked(&self.flights).remove(&id);
        // Before the last message goes: a client may use the id again as soon as it has it.
        self.credits.close(id);
        let frames = message_frames(id, message).unwrap_or_else(|| {
            frame::frames(
                Kind::Json,
                id,
                &serde_json::to_vec(&ToClient::Failed(Failure::new(
                    codes::TOO_LARGE,
                    format!(
                        "the answer is longer than {} bytes",
                        limits::MESSAGE_TO_CLIENT
                    ),
                )))
                .unwrap_or_default(),
            )
        });
        match class {
            Class::Bytes | Class::Stream => self.out.data(frames),
            Class::Json | Class::Subscribe => self.out.control(frames),
        }
    }

    fn execute(&self, served: &Served, id: u32, ask: Ask, stop: &AtomicBool) {
        let (class, kind) = (ask.class(), ask.kind());
        // A patch stream waits for credit as long as its reader takes: it holds no permit.
        let permit = if class == Class::Stream {
            None
        } else {
            // Waiting stops with the request: cancelled, its connection ended or ending.
            let given_up = || {
                stop.load(Ordering::SeqCst)
                    || self.out.is_gone()
                    || self.session.farewell.said().is_some()
            };
            match self.session.permits.take_unless(given_up) {
                Some(permit) => Some(permit),
                None => return self.finish(id, class, &ToClient::Cancelled),
            }
        };
        let mut out = Bytes {
            conn: self,
            id,
            stop,
            permit,
        };
        let result = catch_unwind(AssertUnwindSafe(|| dispatch::run(served, ask, &mut out)));
        // Given back before the answer is queued, which waits when the client reads nothing.
        drop(out);
        let message = match result {
            _ if stop.load(Ordering::SeqCst) => ToClient::Cancelled,
            Ok(Ok(value)) => ToClient::Answer { value },
            Ok(Err(failure)) => ToClient::Failed(failure),
            Err(_) => {
                super::log(&format!("answering a request ({kind}) panicked"));
                ToClient::Failed(Failure::new(
                    codes::INTERNAL,
                    "the helper failed while answering",
                ))
            }
        };
        self.finish(id, class, &message);
    }

    fn started(&self) {
        locked(&self.jobs).running += 1;
    }

    fn ended(&self) {
        locked(&self.jobs).running -= 1;
        self.jobs_changed.notify_all();
    }

    fn cancel(&self, id: u32) {
        let mut flights = locked(&self.flights);
        let Some(flight) = flights.get(&id) else {
            return;
        };
        if flight.subscription.is_some() {
            let flight = flights.remove(&id);
            drop(flights);
            drop(flight);
            self.out.close_events(id);
            if let Some(frames) = message_frames(id, &ToClient::Cancelled) {
                self.out.control(frames);
            }
        } else {
            flight.stop.store(true, Ordering::SeqCst);
            drop(flights);
            self.credits.stop(id);
        }
    }

    /// Takes a request, or fails it at once.
    fn accept(self: &Arc<Self>, id: u32, ask: Value, served: &Served, hub: &Hub) {
        if id == 0 {
            return self.fail(0, codes::BAD_REQUEST, "a request needs an id other than 0");
        }
        if self.session.farewell.said().is_some() {
            return self.fail(id, codes::STOPPING, "the helper is ending this connection");
        }
        {
            let flights = locked(&self.flights);
            if flights.contains_key(&id) {
                drop(flights);
                return self.fail(
                    id,
                    codes::DUPLICATE_ID,
                    "a request with this id is under way",
                );
            }
            if flights.len() >= limits::IN_FLIGHT {
                drop(flights);
                return self.fail(
                    id,
                    codes::BUSY,
                    format!("{} requests are under way", limits::IN_FLIGHT),
                );
            }
        }
        let ask = match requests::read(ask, self.agreed.protocol) {
            Ok(ask) => ask,
            Err((code, message)) => return self.fail(id, code, message),
        };
        let stop = Arc::new(AtomicBool::new(false));
        match ask {
            Ask::Shutdown(_) => {
                if let Some(frames) = message_frames(id, &ToClient::Answer { value: Value::Null }) {
                    self.out.control(frames);
                }
                (self.session.shutdown)();
            }
            Ask::Subscribe(subscribe) => {
                self.out.open_events(id);
                let subscriber: Arc<dyn Subscriber> = Arc::new(Sink {
                    conn: Arc::downgrade(self),
                    id,
                });
                let subscription = hub.subscribe(subscribe.topic, subscriber);
                locked(&self.flights).insert(
                    id,
                    Flight {
                        stop,
                        stream: false,
                        subscription: Some(subscription),
                    },
                );
            }
            ask if ask.class() == Class::Stream => {
                {
                    let mut flights = locked(&self.flights);
                    if flights.values().filter(|flight| flight.stream).count() >= limits::STREAMS {
                        drop(flights);
                        return self.fail(
                            id,
                            codes::BUSY,
                            format!("{} streams are under way", limits::STREAMS),
                        );
                    }
                    flights.insert(
                        id,
                        Flight {
                            stop: Arc::clone(&stop),
                            stream: true,
                            subscription: None,
                        },
                    );
                }
                self.credits.open(id, self.agreed.window);
                self.started();
                let (conn, served) = (Arc::clone(self), served.clone());
                let spawned = std::thread::Builder::new()
                    .name("gitool-helper stream".into())
                    .spawn(move || {
                        conn.execute(&served, id, ask, &stop);
                        conn.ended();
                    });
                if spawned.is_err() {
                    self.ended();
                    self.finish(
                        id,
                        Class::Json,
                        &ToClient::Failed(Failure::new(codes::INTERNAL, "no thread for a stream")),
                    );
                }
            }
            ask => {
                if ask.class() == Class::Bytes {
                    self.credits.open(id, self.agreed.window);
                }
                locked(&self.flights).insert(
                    id,
                    Flight {
                        stop: Arc::clone(&stop),
                        stream: false,
                        subscription: None,
                    },
                );
                locked(&self.jobs).queue.push_back(Job { id, ask, stop });
                self.jobs_changed.notify_all();
            }
        }
    }

    fn work(&self, served: &Served) {
        loop {
            let job = {
                let mut jobs = locked(&self.jobs);
                loop {
                    if let Some(job) = jobs.queue.pop_front() {
                        jobs.running += 1;
                        break job;
                    }
                    if jobs.closed {
                        return;
                    }
                    jobs = self
                        .jobs_changed
                        .wait(jobs)
                        .unwrap_or_else(PoisonError::into_inner);
                }
            };
            self.execute(served, job.id, job.ask, &job.stop);
            self.ended();
        }
    }

    /// Stops everything under way and waits a little for it.
    fn wind_down(&self) {
        let flights: Vec<Flight> = locked(&self.flights).drain().map(|(_, f)| f).collect();
        for flight in &flights {
            flight.stop.store(true, Ordering::SeqCst);
        }
        drop(flights);
        self.credits.stop_all();
        let deadline = Instant::now() + limits::EXIT_GRACE;
        let mut jobs = locked(&self.jobs);
        jobs.closed = true;
        jobs.queue.clear();
        self.jobs_changed.notify_all();
        while jobs.running > 0 {
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            jobs = self
                .jobs_changed
                .wait_timeout(jobs, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
}

/// Raw bytes of one request, as far as the client's credit goes.
struct Bytes<'a> {
    conn: &'a Conn,
    id: u32,
    stop: &'a AtomicBool,
    /// Held while the bytes are made, given back before waiting for credit.
    permit: Option<Permit>,
}

impl Out for Bytes<'_> {
    fn block(&mut self, bytes: &[u8]) -> bool {
        self.permit = None;
        if bytes.is_empty() {
            if self.stop.load(Ordering::SeqCst) {
                return false;
            }
            self.conn
                .out
                .data(vec![frame::encode(Kind::Bytes, true, self.id, &[])]);
            return true;
        }
        let mut rest = bytes;
        while !rest.is_empty() {
            let Some(granted) = self
                .conn
                .credits
                .take(self.id, rest.len().min(limits::FRAME_PAYLOAD))
            else {
                return false;
            };
            let end = granted == rest.len();
            self.conn.out.data(vec![frame::encode(
                Kind::Bytes,
                end,
                self.id,
                &rest[..granted],
            )]);
            if self.conn.out.is_gone() {
                return false;
            }
            rest = &rest[granted..];
        }
        !self.stop.load(Ordering::SeqCst)
    }
}

/// A subscription's events, into the connection's queue for it.
struct Sink {
    conn: Weak<Conn>,
    id: u32,
}

impl Subscriber for Sink {
    fn offer(&self, event: &str) {
        if let Some(conn) = self.conn.upgrade() {
            conn.out.event(self.id, event);
        }
    }
}

/// Serves one client until it leaves or breaks the protocol, after the handshake (see
/// [`read_hello`], [`agree`], [`welcome`]). Returns once everything under way was stopped and
/// waited for (at most [`limits::EXIT_GRACE`]) and what was queued was written (as long again
/// at most); threads that still run then are left to the caller, which ends the process.
pub fn serve<R, W>(
    reader: R,
    writer: W,
    agreed: Agreed,
    served: &Served,
    hub: &Hub,
    session: &Session,
) -> Ending
where
    R: Read,
    W: Write + Send + 'static,
{
    let conn = Arc::new(Conn {
        out: Outbox::new(),
        credits: Credits {
            state: Mutex::new(HashMap::new()),
            changed: Condvar::new(),
        },
        flights: Mutex::new(HashMap::new()),
        jobs: Mutex::new(Jobs::default()),
        jobs_changed: Condvar::new(),
        agreed,
        session: session.clone(),
    });
    let (written, done) = mpsc::channel::<()>();
    let writing = Arc::clone(&conn);
    let writer_started = std::thread::Builder::new()
        .name("gitool-helper writer".into())
        .spawn(move || {
            let mut writer = BufWriter::with_capacity(64 * 1024, writer);
            while let Some(frames) = writing.out.next() {
                if frame::write_all(&mut writer, &frames).is_err() {
                    writing.out.gone();
                    writing.credits.stop_all();
                    (writing.session.writer_gone)();
                    break;
                }
            }
            let _ = writer.flush();
            let _ = written.send(());
        });
    if writer_started.is_err() {
        return Ending::WriterGone;
    }
    for _ in 0..limits::WORKERS {
        let (conn, served) = (Arc::clone(&conn), served.clone());
        let _ = std::thread::Builder::new()
            .name("gitool-helper worker".into())
            .spawn(move || conn.work(&served));
    }

    let mut ending = read_loop(&conn, reader, served, hub);
    if let Ending::Fatal(code) = &ending {
        super::log(&format!("the connection broke the protocol ({code})"));
    }
    conn.wind_down();
    if let Some(reason) = session.farewell.said()
        && !matches!(ending, Ending::Fatal(_))
    {
        let goodbye = ToClient::Goodbye {
            reason: reason.to_owned(),
        };
        if let Some(frames) = message_frames(0, &goodbye) {
            conn.out.last(frames);
        }
        ending = Ending::Farewell(reason);
    }
    conn.out.close();
    let _ = done.recv_timeout(limits::EXIT_GRACE);
    if conn.out.is_gone() && matches!(ending, Ending::Closed) {
        return Ending::WriterGone;
    }
    ending
}

fn read_loop(conn: &Arc<Conn>, reader: impl Read, served: &Served, hub: &Hub) -> Ending {
    let mut reader = BufReader::with_capacity(64 * 1024, reader);
    let mut assembler = Assembler::new(limits::MESSAGE_TO_HELPER, limits::MESSAGE_TO_HELPER * 4);
    let fatal = |code: &'static str, why: &str| {
        if let Some(frames) = message_frames(0, &ToClient::Fatal(Failure::new(code, why))) {
            conn.out.control(frames);
        }
        Ending::Fatal(code)
    };
    loop {
        let frame = match frame::read_frame(&mut reader) {
            Ok(Some(frame)) => frame,
            Ok(None) | Err(FrameError::Io(_)) => return Ending::Closed,
            Err(error) => return fatal(codes::BAD_FRAME, &error.to_string()),
        };
        conn.session.hear();
        if conn.out.is_gone() {
            return Ending::WriterGone;
        }
        if frame.kind == Kind::Bytes {
            return fatal(codes::BAD_FRAME, "the client sends no raw bytes");
        }
        let id = frame.id;
        let whole = match assembler.add(frame) {
            Ok(Some(whole)) => whole,
            Ok(None) => continue,
            Err(why) => return fatal(codes::TOO_LARGE, why),
        };
        match serde_json::from_slice::<ToHelper>(&whole) {
            Ok(ToHelper::Request { ask }) => conn.accept(id, ask, served, hub),
            Ok(ToHelper::Cancel) => conn.cancel(id),
            Ok(ToHelper::Credit { bytes }) => conn.credits.add(id, bytes),
            Ok(ToHelper::Hello(_)) => return fatal(codes::BAD_MESSAGE, "a second hello"),
            Err(_) => return fatal(codes::BAD_MESSAGE, "not a message of the protocol"),
        }
        if conn.session.farewell.said().is_some() {
            return Ending::Closed;
        }
    }
}
