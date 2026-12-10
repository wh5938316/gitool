//! Every limit of the protocol, in one place. A side that goes over one is told so (a failed
//! request, or the end of the connection), never trusted to stay under it.

use std::time::Duration;

use serde::{Deserialize, Serialize};

const KIB: usize = 1024;
const MIB: usize = 1024 * KIB;

/// The most payload one frame carries: bigger messages and blocks are cut, so that frames of
/// other requests get their turn.
pub const FRAME_PAYLOAD: usize = MIB;
/// The longest JSON message the helper sends (the largest known answer, a repository's 2,000
/// sessions, is about 1.5 MB).
pub const MESSAGE_TO_CLIENT: usize = 64 * MIB;
/// The longest JSON message the client sends: requests are small.
pub const MESSAGE_TO_HELPER: usize = MIB;
/// The most the client holds of JSON messages not yet complete, all requests together.
pub const CLIENT_BUFFERED: usize = 128 * MIB;
/// The longest block of raw bytes (a patch of one file, asked whole).
pub const BLOCK: usize = 256 * MIB;
/// Requests and subscriptions under way on one connection.
pub const IN_FLIGHT: usize = 32;
/// Threads answering the ordinary requests of one connection.
pub const WORKERS: usize = 8;
/// Patch streams under way at once on one connection, each on a thread of its own, so that
/// streams waiting for credit never keep an ordinary request from an answer.
pub const STREAMS: usize = 4;
/// Events a subscription holds for a client that does not read them; past that they are
/// dropped and the client is told some were lost.
pub const EVENT_QUEUE: usize = 256;
/// Messages waiting to be written; a request's answer waits for room.
pub const WRITE_QUEUE: usize = 64;
/// Slices of raw bytes waiting to be written.
pub const DATA_QUEUE: usize = 16;
/// How long the helper waits for the client's first bytes and hello.
pub const HANDSHAKE: Duration = Duration::from_secs(10);
/// How much noise the client puts up with before the helper's first bytes.
pub const PREAMBLE_NOISE: usize = 64 * KIB;
/// How long the helper waits for the requests under way when the connection ends.
pub const EXIT_GRACE: Duration = Duration::from_secs(3);

/// Connections a resident helper serves at once.
pub const CONNECTIONS: usize = 8;
/// Handshakes under way at once in a resident helper (not yet counted as connections).
pub const HANDSHAKES: usize = 16;
/// Requests being answered at once by all of a process's connections together (patch streams,
/// which wait for credit as long as their reader takes, are not counted).
pub const MACHINE_WORKERS: usize = 16;
/// Bytes of messages queued for one connection before those answering wait.
pub const QUEUED_BYTES: usize = 64 * MIB;
/// A connection that takes no byte for this long is closed.
pub const WRITE_STALL: Duration = Duration::from_secs(60);
/// How long a connection must have sent nothing to make room for a new one.
pub const QUIET_BEFORE_EVICT: Duration = Duration::from_secs(120);
/// How often a resident helper looks whether its data folder is still there.
pub const FOLDER_CHECK: Duration = Duration::from_secs(1);
/// Offline only (tests and self-tests): a resident helper with no connection for this long
/// leaves. Never applies otherwise.
pub const IDLE_EXIT_OFFLINE: Duration = Duration::from_secs(20);
/// How long a client waits for the welcome of a helper it started.
pub const CLIENT_HANDSHAKE: Duration = Duration::from_secs(30);
/// How long `connect` waits for a resident helper it started to take connections.
pub const START_WAIT: Duration = Duration::from_secs(15);
/// How many times `connect` starts a resident helper while it waits (another helper that was
/// leaving may have held the data folder).
pub const START_TRIES: u32 = 3;
/// How long `connect` passes on what the resident helper sends after its own input ended.
pub const PUMP_LINGER: Duration = Duration::from_secs(10);
/// How long a resident helper that stops waits for its connections to end, at most; then it
/// leaves anyway (a client that reads nothing is cut off with the process).
pub const STOP_DRAIN: Duration = Duration::from_secs(6);
/// How long `stop` waits for the resident helper's welcome and answer.
pub const STOP_ANSWER: Duration = Duration::from_secs(5);
/// How long `stop` waits, after the answer, for the resident helper to be gone (it drains for
/// at most [`STOP_DRAIN`]).
pub const STOP_WAIT: Duration = Duration::from_secs(10);
/// A log file is turned over once it would pass this (one older file is kept).
pub const LOG_BYTES: u64 = MIB as u64;

/// The credit of raw bytes a request starts with is the client's `window`, kept between these.
pub const WINDOW_MIN: u64 = 256 * KIB as u64;
pub const WINDOW_MAX: u64 = 64 * MIB as u64;
/// What the app's client asks for.
pub const WINDOW_DEFAULT: u64 = 4 * MIB as u64;

/// A path, a key, a branch, a revision, a message to echo.
pub const TEXT: usize = 4 * KIB;
/// A branch's note (the app itself has no limit).
pub const NOTE: usize = 64 * KIB;
/// Session roots set at once.
pub const ROOTS: usize = 64;
/// People asked about at once for pictures, the commits asked about for each, and the length
/// of an address.
pub const ASKS: usize = 500;
pub const ASK_COMMITS: usize = 100;
pub const EMAIL: usize = 320;
/// Commits on one page (the page's `MOST_AT_ONCE`), and how many may be skipped.
pub const COUNT: u32 = 500;
pub const SKIP: u32 = 10_000_000;
/// Looking into a folder of the helper's computer to choose a repository's folder: the
/// folders listed at most, the entries looked at before stopping (files and hidden ones count),
/// and the longest name listed (a longer one is left out). Its paths are [`TEXT`] at most. The
/// client checks the answer against the same.
pub const FOLDERS: usize = 2_000;
pub const FOLDER_ENTRIES: usize = 20_000;
pub const FOLDER_NAME: usize = KIB;
pub const FOLDER_LOOK: crate::folders::Bounds = crate::folders::Bounds {
    listed: FOLDERS,
    looked_at: FOLDER_ENTRIES,
    name: FOLDER_NAME,
    path: TEXT,
};
/// A patch stream's batches are kept between these.
pub const BATCH_MIN: u64 = 64 * KIB as u64;
pub const BATCH_MAX: u64 = 4 * MIB as u64;

/// The limits a client is told of in the welcome.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub frame_payload: u64,
    pub message_to_client: u64,
    pub message_to_helper: u64,
    pub block: u64,
    pub in_flight: u32,
    pub streams: u32,
    pub event_queue: u32,
    /// The credit each request that sends raw bytes starts with: the client's window, kept
    /// between [`WINDOW_MIN`] and [`WINDOW_MAX`].
    pub window: u64,
}

impl Limits {
    /// This build's limits, with the window a client asked for.
    #[must_use]
    pub fn with_window(asked: u64) -> Self {
        Self {
            frame_payload: FRAME_PAYLOAD as u64,
            message_to_client: MESSAGE_TO_CLIENT as u64,
            message_to_helper: MESSAGE_TO_HELPER as u64,
            block: BLOCK as u64,
            in_flight: IN_FLIGHT as u32,
            streams: STREAMS as u32,
            event_queue: EVENT_QUEUE as u32,
            window: asked.clamp(WINDOW_MIN, WINDOW_MAX),
        }
    }
}
