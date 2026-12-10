//! The JSON messages, both ways. Each is an object whose `t` says what it is; keys are
//! camelCase, and the values of answers and events are what the app's own commands give the
//! page. Never `deny_unknown_fields`: a newer helper may add fields an older app ignores.

use serde::{Deserialize, Serialize};

use super::limits::Limits;

/// A range of protocol versions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Versions {
    pub min: u32,
    pub max: u32,
}

/// What the client sends.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum ToHelper {
    /// The first message, on id 0.
    Hello(Hello),
    /// A request, on an id of the client's choosing, not 0 and not one under way. `ask` is
    /// read in a second step (see `requests`), so that an unknown kind fails only the request.
    Request { ask: serde_json::Value },
    /// Stops the request or subscription of the frame's id.
    Cancel,
    /// More credit for the raw bytes of the frame's id.
    Credit { bytes: u64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    /// The protocol versions the client speaks.
    pub protocol: Versions,
    /// The app's version, for the helper's log.
    pub app: String,
    /// The credit each request that sends raw bytes starts with.
    pub window: u64,
}

/// What the helper sends.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum ToClient {
    /// The answer to the hello, on id 0.
    Welcome(Welcome),
    /// The hello is not taken, on id 0; the helper leaves.
    Refuse(Refusal),
    /// A request's result. For a request that sends raw bytes, after them: the summary or null.
    Answer { value: serde_json::Value },
    /// A request failed.
    Failed(Failure),
    /// A request or subscription was stopped.
    Cancelled,
    /// One event of a subscription, or word that some were dropped (read everything again).
    Event {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<serde_json::Value>,
        #[serde(default, skip_serializing_if = "is_false")]
        lost: bool,
    },
    /// The connection breaks the protocol, on id 0; the helper leaves.
    Fatal(Failure),
    /// The helper ends this connection on its own account, on id 0: the last message, before
    /// the connection closes. `reason` is one of [`reasons`] (a string, so that one added later
    /// does not break an older client's reading).
    Goodbye { reason: String },
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    /// The protocol version chosen.
    pub protocol: u32,
    /// The helper's version.
    pub helper: String,
    /// `macos-aarch64`, `linux-x86_64`.
    pub platform: String,
    /// A random id kept in the helper's data folder: the same helper, whatever path reached it.
    pub machine: String,
    /// Whether offline mode is on in the helper (tests and self-tests).
    pub offline: bool,
    /// The kinds of request it answers.
    pub requests: Vec<String>,
    /// What can be subscribed to.
    pub topics: Vec<String>,
    pub limits: Limits,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Refusal {
    /// One of [`codes::HELPER_TOO_OLD`], [`codes::APP_TOO_OLD`], [`codes::BUSY_ELSEWHERE`],
    /// [`codes::TOO_MANY_CONNECTIONS`], [`codes::STOPPING`].
    pub code: String,
    pub helper: String,
    /// The protocol versions the helper serves.
    pub protocol: Versions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub code: String,
    /// For [`codes::CORE`], the core's own words, unchanged; otherwise a fixed English sentence.
    pub message: String,
}

impl Failure {
    #[must_use]
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            message: message.into(),
        }
    }

    /// The core said no: its words, unchanged.
    #[must_use]
    pub fn core(message: String) -> Self {
        Self::new(codes::CORE, message)
    }
}

/// The codes of failures, refusals and fatal errors. Strings on the wire, so that a code added
/// later does not break an older client's reading.
pub mod codes {
    // Failures of one request.
    pub const UNKNOWN_REQUEST: &str = "unknownRequest";
    pub const BAD_REQUEST: &str = "badRequest";
    pub const DUPLICATE_ID: &str = "duplicateId";
    pub const BUSY: &str = "busy";
    pub const TOO_LARGE: &str = "tooLarge";
    pub const INTERNAL: &str = "internal";
    pub const CORE: &str = "core";
    // Refusals of a hello.
    pub const HELPER_TOO_OLD: &str = "helperTooOld";
    pub const APP_TOO_OLD: &str = "appTooOld";
    pub const BUSY_ELSEWHERE: &str = "busyElsewhere";
    /// A resident helper serves as many connections as it may, none of them quiet long enough
    /// to make room.
    pub const TOO_MANY_CONNECTIONS: &str = "tooManyConnections";
    /// The helper is ending this connection or stopping: a refusal, or a request's failure.
    pub const STOPPING: &str = "stopping";
    // The end of a connection.
    pub const BAD_PREAMBLE: &str = "badPreamble";
    pub const BAD_FRAME: &str = "badFrame";
    pub const BAD_MESSAGE: &str = "badMessage";
    pub const HANDSHAKE: &str = "handshake";
}

/// The protocol version both sides use, or the refusal's code: the higher of the two maxima
/// both speak, never below either minimum.
///
/// # Errors
/// [`codes::HELPER_TOO_OLD`] when the client needs a newer protocol than the helper serves,
/// [`codes::APP_TOO_OLD`] when the helper no longer serves what the client speaks (or the
/// client's range is empty).
pub fn negotiate(client: Versions, helper: Versions) -> Result<u32, &'static str> {
    if client.min > client.max || client.max < helper.min {
        return Err(codes::APP_TOO_OLD);
    }
    if client.min > helper.max {
        return Err(codes::HELPER_TOO_OLD);
    }
    Ok(client.max.min(helper.max))
}

/// Why the helper ended a connection on its own account ([`ToClient::Goodbye`]).
pub mod reasons {
    /// The helper stops (a client asked it to).
    pub const STOPPING: &str = "stopping";
    /// The connection was quiet for long and made room for a new one.
    pub const EVICTED: &str = "evicted";
    /// Offline only (tests): the helper had no connection for a while and leaves.
    pub const IDLE: &str = "idle";
    /// The helper's data folder is gone.
    pub const FOLDER_GONE: &str = "folderGone";
}
