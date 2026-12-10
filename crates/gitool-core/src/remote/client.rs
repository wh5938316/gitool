//! The app's side of a connection to a helper: the handshake, then requests from any thread.
//!
//! Every call blocks until its answer. One reader thread routes what comes back by request id
//! and never waits for a caller, so a slow consumer of raw bytes holds up nobody else: the
//! helper only sends as far as the credit the consumer gave back. What the helper answers is
//! read back into the core's own types; reading it is the check of its shape, and the pictures'
//! addresses are checked again here as the app checks its own. When the helper goes away,
//! every request under way ends with [`ClientError::Gone`], with the end of its stderr.

use std::any::Any;
use std::collections::{HashMap, VecDeque};
use std::io::{BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::frame::{self, Assembler, FrameError, Kind};
use super::limits;
use super::message::{Failure, Hello, Refusal, ToClient, ToHelper, Versions, Welcome, codes};
use super::requests::{BytesRequest, Request, StreamRequest, Topic};
use super::{CLIENT_MAGIC, HELPER_MAGIC, MIN_SPOKEN, PROTOCOL};
use crate::avatars::{self, CommitAvatar, CommitAvatarAnswer};
use crate::folders::FolderLook;
use crate::guard;
use crate::machine::RecordsChanged;
use crate::sessions::ScanStatus;
use crate::watch::ChangeBatch;

/// How much of the helper's stderr is kept.
const STDERR_KEPT: usize = 64 * 1024;
/// How long a helper that closed its output is given to exit, for its status.
const EXIT_WAIT: Duration = Duration::from_secs(2);

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The helper went away.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Gone {
    /// How it ended, when this client started it and it ended in time.
    pub status: Option<ExitStatus>,
    /// The end of its stderr (untrusted text), when this client started it.
    pub stderr: String,
    /// Why the helper ended the connection, when it said so first ([`ToClient::Goodbye`];
    /// untrusted text, one of [`super::message::reasons`] from a helper of this build).
    pub goodbye: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ClientError {
    #[error("the helper is gone ({})", .0.status.map_or_else(|| "still running".to_owned(), |status| status.to_string()))]
    Gone(Gone),
    /// The helper broke the protocol (or ended the connection saying this client did): the
    /// code, ours or the helper's.
    #[error("the connection broke the protocol ({0})")]
    Protocol(String),
    /// The request failed on the helper.
    #[error("{}", .0.message)]
    Failed(Failure),
    #[error("the request was cancelled")]
    Cancelled,
    #[error("the helper refused the connection ({})", .0.code)]
    Refused(Refusal),
    /// The request could not be sent at all.
    #[error("{0}")]
    Unsent(String),
}

/// What the reader hands a request.
enum Incoming {
    Bytes { data: Vec<u8>, end: bool },
    Message(ToClient),
    Ended(ClientError),
}

struct Route {
    sender: mpsc::Sender<Incoming>,
    /// Raw bytes the helper may still send.
    credit: u64,
}

#[derive(Default)]
struct Routes {
    pending: HashMap<u32, Route>,
    ended: Option<ClientError>,
}

#[derive(Default)]
struct Tail {
    bytes: VecDeque<u8>,
}

impl Tail {
    fn add(&mut self, bytes: &[u8]) {
        self.bytes.extend(bytes);
        let over = self.bytes.len().saturating_sub(STDERR_KEPT);
        self.bytes.drain(..over);
    }

    fn text(&self) -> String {
        let bytes: Vec<u8> = self.bytes.iter().copied().collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

struct Shared {
    routes: Mutex<Routes>,
    stderr: Mutex<Tail>,
    child: Mutex<Option<Child>>,
    status: Mutex<Option<ExitStatus>>,
    goodbye: Mutex<Option<String>>,
}

impl Shared {
    fn new(child: Option<Child>) -> Arc<Self> {
        Arc::new(Self {
            routes: Mutex::new(Routes::default()),
            stderr: Mutex::new(Tail::default()),
            child: Mutex::new(child),
            status: Mutex::new(None),
            goodbye: Mutex::new(None),
        })
    }
}

impl Shared {
    fn gone(&self) -> ClientError {
        let status = *locked(&self.status);
        ClientError::Gone(Gone {
            status,
            stderr: locked(&self.stderr).text(),
            goodbye: locked(&self.goodbye).clone(),
        })
    }

    /// Writing failed: how the connection ended, as the reader saw it once it read to the end
    /// (waiting at most `within`), so that a goodbye the helper sent first is not lost (on Linux
    /// a helper that stops reading makes writing fail at once).
    fn ending(&self, within: Duration) -> ClientError {
        let deadline = Instant::now() + within;
        loop {
            if let Some(ended) = locked(&self.routes).ended.clone() {
                return ended;
            }
            if Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        self.reap(within);
        self.gone()
    }

    /// Waits a little for the helper this client started, for how it ended.
    fn reap(&self, within: Duration) {
        let deadline = Instant::now() + within;
        let mut child = locked(&self.child);
        let Some(process) = child.as_mut() else {
            return;
        };
        loop {
            match process.try_wait() {
                Ok(Some(status)) => {
                    *locked(&self.status) = Some(status);
                    return;
                }
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                _ => return,
            }
        }
    }

    fn end(&self, error: &ClientError) {
        let routes: Vec<Route> = {
            let mut state = locked(&self.routes);
            state.ended.get_or_insert_with(|| error.clone());
            state.pending.drain().map(|(_, route)| route).collect()
        };
        for route in routes {
            let _ = route.sender.send(Incoming::Ended(error.clone()));
        }
    }
}

/// See the module comment.
pub struct Client {
    shared: Arc<Shared>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    welcome: Welcome,
    noise: usize,
    next: AtomicU32,
    reader: Mutex<Option<JoinHandle<()>>>,
}

/// The writing half of a client's unix socket ([`Client::over_socket`]): dropped, it shuts
/// writing down, so that the helper reads the end. Only dropping it would not: the client's
/// reader holds a copy of the same socket.
pub struct SocketWriter(pub UnixStream);

impl Write for SocketWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.write(bytes)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

impl Drop for SocketWriter {
    fn drop(&mut self) {
        let _ = self.0.shutdown(std::net::Shutdown::Write);
    }
}

/// One event of a subscription.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Changes(ChangeBatch),
    ScanStatus(ScanStatus),
    /// Which kind of record changed; [`crate::machine::RecordKind::Other`] (a kind this build
    /// does not know): read everything again.
    Records(RecordsChanged),
    /// Events were dropped: read everything again.
    Lost,
}

impl Client {
    /// Connects over `reader` and `writer` (a helper's stdout and stdin, or a pipe in tests):
    /// says hello with `window` of credit per request, and waits for the welcome.
    ///
    /// # Errors
    /// The helper refused, broke the protocol, or went away first.
    pub fn connect(
        reader: impl Read + Send + 'static,
        writer: impl Write + Send + 'static,
        app: &str,
        window: u64,
    ) -> Result<Self, ClientError> {
        Self::handshake(Shared::new(None), reader, writer, app, window)
    }

    /// Connects over a unix socket, as [`Client::connect`].
    ///
    /// # Errors
    /// As [`Client::connect`], and a socket that cannot be copied.
    pub fn over_socket(stream: UnixStream, app: &str, window: u64) -> Result<Self, ClientError> {
        let reader = stream
            .try_clone()
            .map_err(|error| ClientError::Unsent(format!("the socket: {error}")))?;
        Self::connect(reader, SocketWriter(stream), app, window)
    }

    /// Starts `command` (the helper, with its arguments and environment already set) with
    /// piped standard streams and connects to it; its stderr is kept, the last
    /// [`STDERR_KEPT`] bytes of it.
    ///
    /// # Errors
    /// As [`Client::connect`], and a helper that cannot be started.
    pub fn spawn(command: Command, app: &str, window: u64) -> Result<Self, ClientError> {
        Self::spawn_within(command, app, window, limits::CLIENT_HANDSHAKE)
    }

    /// [`Client::spawn`], killing the helper when no welcome came within `patience`.
    ///
    /// # Errors
    /// As [`Client::spawn`].
    pub fn spawn_within(
        mut command: Command,
        app: &str,
        window: u64,
        patience: Duration,
    ) -> Result<Self, ClientError> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| ClientError::Unsent(format!("the helper did not start: {error}")))?;
        let (Some(input), Some(output), Some(mut errors)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(ClientError::Unsent("the helper's streams".into()));
        };
        let shared = Shared::new(Some(child));
        let shaken = Arc::new(AtomicBool::new(false));
        let (watching, waiting) = (Arc::downgrade(&shared), Arc::clone(&shaken));
        let _ = std::thread::Builder::new()
            .name("gitool helper handshake".into())
            .spawn(move || {
                let deadline = Instant::now() + patience;
                while Instant::now() < deadline {
                    if waiting.load(Ordering::SeqCst) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                if !waiting.load(Ordering::SeqCst)
                    && let Some(shared) = watching.upgrade()
                    && let Some(process) = locked(&shared.child).as_mut()
                {
                    let _ = process.kill();
                }
            });
        let draining = Arc::clone(&shared);
        let _ = std::thread::Builder::new()
            .name("gitool helper stderr".into())
            .spawn(move || {
                let mut buffer = [0_u8; 8192];
                while let Ok(read) = errors.read(&mut buffer) {
                    if read == 0 {
                        break;
                    }
                    locked(&draining.stderr).add(&buffer[..read]);
                }
            });
        let result = Self::handshake(Arc::clone(&shared), output, input, app, window);
        shaken.store(true, Ordering::SeqCst);
        if let Err(error) = &result {
            shared.reap(EXIT_WAIT);
            let mut child = locked(&shared.child);
            if let Some(process) = child.as_mut() {
                let _ = process.kill();
                let _ = process.wait();
            }
            drop(child);
            if matches!(error, ClientError::Gone(_)) {
                return Err(shared.gone());
            }
        }
        result
    }

    fn handshake(
        shared: Arc<Shared>,
        reader: impl Read + Send + 'static,
        mut writer: impl Write + Send + 'static,
        app: &str,
        window: u64,
    ) -> Result<Self, ClientError> {
        let hello = ToHelper::Hello(Hello {
            protocol: Versions {
                min: MIN_SPOKEN,
                max: PROTOCOL,
            },
            app: app.to_owned(),
            window,
        });
        let bytes =
            serde_json::to_vec(&hello).map_err(|error| ClientError::Unsent(error.to_string()))?;
        let sent = writer
            .write_all(&CLIENT_MAGIC)
            .and_then(|()| frame::write_all(&mut writer, &frame::frames(Kind::Json, 0, &bytes)));
        if sent.is_err() {
            shared.reap(EXIT_WAIT);
            return Err(shared.gone());
        }
        let mut reader = BufReader::with_capacity(64 * 1024, reader);
        let noise =
            match frame::read_magic_after_noise(&mut reader, &HELPER_MAGIC, limits::PREAMBLE_NOISE)
            {
                Ok(noise) => noise,
                Err(FrameError::Bad(_)) => {
                    return Err(ClientError::Protocol(codes::BAD_PREAMBLE.into()));
                }
                Err(_) => {
                    shared.reap(EXIT_WAIT);
                    return Err(shared.gone());
                }
            };
        let mut assembler = Assembler::new(limits::MESSAGE_TO_CLIENT, limits::MESSAGE_TO_CLIENT);
        let first = loop {
            match frame::read_frame(&mut reader) {
                Ok(Some(frame)) if frame.kind == Kind::Json && frame.id == 0 => {
                    match assembler.add(frame) {
                        Ok(Some(whole)) => break whole,
                        Ok(None) => {}
                        Err(_) => return Err(ClientError::Protocol(codes::TOO_LARGE.into())),
                    }
                }
                Ok(Some(_)) => return Err(ClientError::Protocol(codes::BAD_MESSAGE.into())),
                Ok(None) | Err(FrameError::Io(_) | FrameError::Truncated) => {
                    shared.reap(EXIT_WAIT);
                    return Err(shared.gone());
                }
                Err(FrameError::Bad(_)) => {
                    return Err(ClientError::Protocol(codes::BAD_FRAME.into()));
                }
            }
        };
        let welcome = match serde_json::from_slice::<ToClient>(&first) {
            Ok(ToClient::Welcome(welcome)) => welcome,
            Ok(ToClient::Refuse(refusal)) => return Err(ClientError::Refused(refusal)),
            Ok(ToClient::Fatal(failure)) => return Err(ClientError::Protocol(failure.code)),
            _ => return Err(ClientError::Protocol(codes::BAD_MESSAGE.into())),
        };
        if !(MIN_SPOKEN..=PROTOCOL).contains(&welcome.protocol) {
            return Err(ClientError::Protocol(
                "a protocol this app does not speak".into(),
            ));
        }
        let reading = Arc::clone(&shared);
        let reader = std::thread::Builder::new()
            .name("gitool helper reader".into())
            .spawn(move || read_loop(&reading, reader))
            .map_err(|error| ClientError::Unsent(error.to_string()))?;
        Ok(Self {
            shared,
            writer: Mutex::new(Some(Box::new(writer))),
            welcome,
            noise,
            next: AtomicU32::new(1),
            reader: Mutex::new(Some(reader)),
        })
    }

    /// What the helper said of itself.
    #[must_use]
    pub fn welcome(&self) -> &Welcome {
        &self.welcome
    }

    /// The bytes before the helper's first ones (what a remote shell printed), counted only.
    #[must_use]
    pub fn noise(&self) -> usize {
        self.noise
    }

    /// The process id of the helper this client started.
    #[must_use]
    pub fn helper_id(&self) -> Option<u32> {
        locked(&self.shared.child).as_ref().map(Child::id)
    }

    /// The end of the helper's stderr so far (untrusted text).
    #[must_use]
    pub fn stderr(&self) -> String {
        locked(&self.shared.stderr).text()
    }

    fn send(&self, id: u32, message: &ToHelper) -> Result<(), ClientError> {
        let bytes =
            serde_json::to_vec(message).map_err(|error| ClientError::Unsent(error.to_string()))?;
        if bytes.len() > limits::MESSAGE_TO_HELPER {
            return Err(ClientError::Unsent(format!(
                "a request longer than {} bytes",
                limits::MESSAGE_TO_HELPER
            )));
        }
        let mut writer = locked(&self.writer);
        let Some(writer) = writer.as_mut() else {
            return Err(ClientError::Unsent("the connection is closed".into()));
        };
        frame::write_all(writer, &frame::frames(Kind::Json, id, &bytes))
            .map_err(|_| self.shared.ending(EXIT_WAIT))
    }

    fn start(
        &self,
        kind: &str,
        parameters: &impl Serialize,
        bytes: bool,
    ) -> Result<(u32, mpsc::Receiver<Incoming>), ClientError> {
        let mut ask = serde_json::to_value(parameters)
            .map_err(|error| ClientError::Unsent(error.to_string()))?;
        let Some(fields) = ask.as_object_mut() else {
            return Err(ClientError::Unsent(
                "parameters that are not an object".into(),
            ));
        };
        fields.insert("kind".into(), kind.into());
        let (sender, receiver) = mpsc::channel();
        let id = {
            let mut routes = locked(&self.shared.routes);
            if let Some(ended) = &routes.ended {
                return Err(ended.clone());
            }
            let id = loop {
                let id = self.next.fetch_add(1, Ordering::Relaxed);
                if id != 0 && !routes.pending.contains_key(&id) {
                    break id;
                }
            };
            let credit = if bytes { self.welcome.limits.window } else { 0 };
            routes.pending.insert(id, Route { sender, credit });
            id
        };
        if let Err(error) = self.send(id, &ToHelper::Request { ask }) {
            locked(&self.shared.routes).pending.remove(&id);
            return Err(error);
        }
        Ok((id, receiver))
    }

    fn give_credit(&self, id: u32, bytes: usize) {
        if let Some(route) = locked(&self.shared.routes).pending.get_mut(&id) {
            route.credit = route.credit.saturating_add(bytes as u64);
        } else {
            return;
        }
        let _ = self.send(
            id,
            &ToHelper::Credit {
                bytes: bytes as u64,
            },
        );
    }

    fn cancel(&self, id: u32) {
        let _ = self.send(id, &ToHelper::Cancel);
    }

    fn receive(&self, receiver: &mpsc::Receiver<Incoming>) -> Incoming {
        receiver.recv().unwrap_or_else(|_| {
            Incoming::Ended(
                locked(&self.shared.routes)
                    .ended
                    .clone()
                    .unwrap_or_else(|| self.shared.gone()),
            )
        })
    }

    /// Asks `request` and waits for its answer.
    ///
    /// # Errors
    /// The request failed or was cancelled, or the connection ended.
    pub fn ask<R: Request>(&self, request: &R) -> Result<R::Answer, ClientError> {
        let (_, receiver) = self.start(R::KIND, request, false)?;
        match self.receive(&receiver) {
            Incoming::Message(ToClient::Answer { value }) => {
                let mut answer: R::Answer = serde_json::from_value(value)
                    .map_err(|_| ClientError::Protocol(codes::BAD_MESSAGE.into()))?;
                vet(&mut answer)?;
                Ok(answer)
            }
            other => Err(unexpected(other)),
        }
    }

    /// Asks `request` and waits for its block of raw bytes.
    ///
    /// # Errors
    /// As [`Client::ask`].
    pub fn ask_bytes<R: BytesRequest>(&self, request: &R) -> Result<Vec<u8>, ClientError> {
        let (id, receiver) = self.start(R::KIND, request, true)?;
        let mut block = Vec::new();
        let mut ended = false;
        loop {
            match self.receive(&receiver) {
                Incoming::Bytes { data, end } if !ended => {
                    if block.len() + data.len() > limits::BLOCK {
                        return Err(ClientError::Protocol(codes::TOO_LARGE.into()));
                    }
                    block.extend_from_slice(&data);
                    ended = end;
                    self.give_credit(id, data.len());
                }
                Incoming::Message(ToClient::Answer { .. }) if ended => return Ok(block),
                other => return Err(unexpected(other)),
            }
        }
    }

    /// Asks `request` and hands each slice of raw bytes to `on_slice` as it comes, with whether
    /// it ends a block (a batch of whole files); `on_slice` returning `false` stops the stream.
    /// The summary, or `None` when stopped.
    ///
    /// # Errors
    /// As [`Client::ask`].
    pub fn stream<R: StreamRequest>(
        &self,
        request: &R,
        mut on_slice: impl FnMut(&[u8], bool) -> bool,
    ) -> Result<Option<R::Summary>, ClientError> {
        let (id, receiver) = self.start(R::KIND, request, true)?;
        let mut stopped = false;
        loop {
            match self.receive(&receiver) {
                Incoming::Bytes { data, end } => {
                    if !stopped && !on_slice(&data, end) {
                        stopped = true;
                        self.cancel(id);
                    }
                    self.give_credit(id, data.len());
                }
                Incoming::Message(ToClient::Answer { value }) => {
                    if stopped {
                        return Ok(None);
                    }
                    return serde_json::from_value(value)
                        .map(Some)
                        .map_err(|_| ClientError::Protocol(codes::BAD_MESSAGE.into()));
                }
                Incoming::Message(ToClient::Cancelled) if stopped => return Ok(None),
                other => return Err(unexpected(other)),
            }
        }
    }

    /// Subscribes to `topic`; the events come through the result until it is cancelled or
    /// dropped.
    ///
    /// # Errors
    /// The connection ended.
    pub fn subscribe(&self, topic: Topic) -> Result<Subscription<'_>, ClientError> {
        let (id, receiver) =
            self.start("subscribe", &super::requests::Subscribe { topic }, false)?;
        Ok(Subscription {
            client: Holder::Borrowed(self),
            id,
            topic,
            receiver,
            ended: false,
        })
    }

    /// As [`Client::subscribe`], for a subscription that lives on its own thread: it keeps the
    /// client alive. The helper registers a subscription as it reads the request, before any
    /// request sent after it, so a read asked after this returns sees what the subscription
    /// will report from then on.
    ///
    /// # Errors
    /// The connection ended.
    pub fn subscribe_owned(
        self: &Arc<Self>,
        topic: Topic,
    ) -> Result<OwnedSubscription, ClientError> {
        let (id, receiver) =
            self.start("subscribe", &super::requests::Subscribe { topic }, false)?;
        Ok(Subscription {
            client: Holder::Owned(Arc::clone(self)),
            id,
            topic,
            receiver,
            ended: false,
        })
    }

    /// Ends the connection now, for every holder of this client: what is waiting ends with
    /// [`ClientError::Gone`], and the helper sees its input end. Waits for it as
    /// [`Client::close`] does; later calls do nothing.
    pub fn hang_up(&self) {
        self.shut();
    }

    /// Closes the connection: the helper sees its input end and leaves. Waits for it (at most a
    /// few seconds) and answers how it ended, when this client started it.
    #[must_use]
    pub fn close(self) -> Option<ExitStatus> {
        self.shut();
        *locked(&self.shared.status)
    }

    fn shut(&self) {
        locked(&self.writer).take();
        if let Some(reader) = locked(&self.reader).take() {
            let deadline = Instant::now() + limits::EXIT_GRACE * 3;
            while !reader.is_finished() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        self.shared.reap(limits::EXIT_GRACE * 2);
        let mut child = locked(&self.shared.child);
        if let Some(mut process) = child.take()
            && locked(&self.shared.status).is_none()
        {
            let _ = process.kill();
            if let Ok(status) = process.wait() {
                *locked(&self.shared.status) = Some(status);
            }
        }
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.shut();
    }
}

/// How a subscription holds its client.
enum Holder<'a> {
    Borrowed(&'a Client),
    Owned(Arc<Client>),
}

impl std::ops::Deref for Holder<'_> {
    type Target = Client;

    fn deref(&self) -> &Client {
        match self {
            Self::Borrowed(client) => client,
            Self::Owned(client) => client,
        }
    }
}

/// A subscription that holds its client ([`Client::subscribe_owned`]).
pub type OwnedSubscription = Subscription<'static>;

/// A subscription of a [`Client`].
pub struct Subscription<'a> {
    client: Holder<'a>,
    id: u32,
    topic: Topic,
    receiver: mpsc::Receiver<Incoming>,
    ended: bool,
}

impl Subscription<'_> {
    /// The next event, waiting at most `within`; `None` when none came.
    ///
    /// # Errors
    /// The subscription failed or the connection ended.
    pub fn next(&mut self, within: Duration) -> Result<Option<Event>, ClientError> {
        let incoming = match self.receiver.recv_timeout(within) {
            Ok(incoming) => incoming,
            Err(mpsc::RecvTimeoutError::Timeout) => return Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => self.client.receive(&self.receiver),
        };
        match incoming {
            Incoming::Message(ToClient::Event { lost: true, .. }) => Ok(Some(Event::Lost)),
            Incoming::Message(ToClient::Event {
                value: Some(value), ..
            }) => {
                let bad = |_| ClientError::Protocol(codes::BAD_MESSAGE.into());
                Ok(Some(match self.topic {
                    Topic::Changes => Event::Changes(serde_json::from_value(value).map_err(bad)?),
                    Topic::ScanStatus => {
                        Event::ScanStatus(serde_json::from_value(value).map_err(bad)?)
                    }
                    Topic::Records => Event::Records(serde_json::from_value(value).map_err(bad)?),
                }))
            }
            other => {
                self.ended = true;
                Err(unexpected(other))
            }
        }
    }

    /// Ends the subscription and waits for the helper to confirm it.
    ///
    /// # Errors
    /// The connection ended.
    pub fn cancel(mut self) -> Result<(), ClientError> {
        self.ended = true;
        self.client.cancel(self.id);
        loop {
            match self.client.receive(&self.receiver) {
                Incoming::Message(ToClient::Event { .. }) => {}
                Incoming::Message(ToClient::Cancelled) => return Ok(()),
                other => return Err(unexpected(other)),
            }
        }
    }
}

impl Drop for Subscription<'_> {
    fn drop(&mut self) {
        if !self.ended {
            self.client.cancel(self.id);
        }
    }
}

fn unexpected(incoming: Incoming) -> ClientError {
    match incoming {
        Incoming::Message(ToClient::Failed(failure)) => ClientError::Failed(failure),
        Incoming::Message(ToClient::Cancelled) => ClientError::Cancelled,
        Incoming::Ended(error) => error,
        Incoming::Bytes { .. } | Incoming::Message(_) => {
            ClientError::Protocol(codes::BAD_MESSAGE.into())
        }
    }
}

/// Checks what came from the other machine as the app checks its own: a picture's address
/// must be one the core lets through, or, in offline mode, exactly the synthetic picture this
/// side would draw for that login (anything else is drawn the local way); a look into a folder
/// must keep to the bounds the helper keeps to (anything else breaks the protocol).
fn vet(answer: &mut dyn Any) -> Result<(), ClientError> {
    if let Some(look) = answer.downcast_ref::<FolderLook>() {
        return if look.within(limits::FOLDER_LOOK) {
            Ok(())
        } else {
            Err(ClientError::Protocol(codes::BAD_MESSAGE.into()))
        };
    }
    let Some(answers) = answer.downcast_mut::<Vec<CommitAvatarAnswer>>() else {
        return Ok(());
    };
    for answer in answers {
        if let CommitAvatar::Picture { login, url } = &answer.avatar {
            let sound = avatars::allowed_picture(url).is_some()
                || (guard::active() && *url == avatars::synthetic_picture(login));
            if !sound {
                answer.avatar = CommitAvatar::NotAsked;
            }
        }
    }
    Ok(())
}

/// The reader thread: routes frames by request id until the helper's output ends.
fn read_loop(shared: &Arc<Shared>, mut reader: BufReader<impl Read>) {
    let mut assembler = Assembler::new(limits::MESSAGE_TO_CLIENT, limits::CLIENT_BUFFERED);
    let ending = loop {
        let frame = match frame::read_frame(&mut reader) {
            Ok(Some(frame)) => frame,
            Ok(None) | Err(FrameError::Io(_) | FrameError::Truncated) => break None,
            Err(FrameError::Bad(_)) => break Some(codes::BAD_FRAME.to_owned()),
        };
        let id = frame.id;
        if frame.kind == Kind::Bytes {
            let mut routes = locked(&shared.routes);
            let Some(route) = routes.pending.get_mut(&id) else {
                break Some("raw bytes for no request".to_owned());
            };
            let length = frame.payload.len() as u64;
            if length > route.credit {
                break Some("raw bytes beyond the credit".to_owned());
            }
            route.credit -= length;
            let _ = route.sender.send(Incoming::Bytes {
                data: frame.payload,
                end: frame.end,
            });
            continue;
        }
        let whole = match assembler.add(frame) {
            Ok(Some(whole)) => whole,
            Ok(None) => continue,
            Err(_) => break Some(codes::TOO_LARGE.to_owned()),
        };
        let Ok(message) = serde_json::from_slice::<ToClient>(&whole) else {
            break Some(codes::BAD_MESSAGE.to_owned());
        };
        if id == 0 {
            match message {
                ToClient::Fatal(failure) => break Some(failure.code),
                ToClient::Goodbye { reason } => {
                    *locked(&shared.goodbye) = Some(reason);
                    continue;
                }
                _ => break Some(codes::BAD_MESSAGE.to_owned()),
            }
        }
        let terminal = matches!(
            message,
            ToClient::Answer { .. } | ToClient::Failed(_) | ToClient::Cancelled
        );
        let mut routes = locked(&shared.routes);
        let route = if terminal {
            routes.pending.remove(&id)
        } else {
            routes.pending.get(&id).map(|route| Route {
                sender: route.sender.clone(),
                credit: 0,
            })
        };
        drop(routes);
        let Some(route) = route else {
            break Some("a message for no request".to_owned());
        };
        let _ = route.sender.send(Incoming::Message(message));
    };
    let error = match ending {
        None => {
            shared.reap(EXIT_WAIT);
            shared.gone()
        }
        Some(code) => ClientError::Protocol(code),
    };
    shared.end(&error);
}
