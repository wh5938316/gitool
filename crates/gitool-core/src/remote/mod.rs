//! Serving a machine to another computer: the protocol, the server that answers it with a
//! [`crate::machine::Served`], the client the app talks it with, and the helper program that
//! runs the server on the machine with the repositories (`gitool-helper`, `src/bin`).
//!
//! The bytes: each side first sends eight bytes of its own (`GITOOL`, the frame format's
//! version, `C` or `H`); the client puts up with some noise before the helper's (what a remote
//! shell's startup files may print). Then frames ([`frame`]): a length, a kind (JSON or raw
//! bytes), flags (the end of a message or of a block), a request id and at most
//! [`limits::FRAME_PAYLOAD`] of payload; frames of different requests may interleave.
//!
//! The messages ([`message`]): the client says hello (the protocol versions it speaks), the
//! helper welcomes it (the version chosen, what it is) or refuses it. Each request
//! ([`requests::Ask`], the whole list of what may be asked) ends with exactly one of an answer,
//! a failure or a cancellation; raw bytes come before the answer, and only they wait for the
//! client's credit, so a slow reader stops git rather than filling memory. A subscription is a
//! request whose events carry its id, until it is cancelled.
//!
//! The helper's stdout belongs to the protocol alone: it takes its standard input and output
//! for the protocol before anything else, and points the process's own at `/dev/null` and
//! stderr, so a stray print or a child that inherits them can only reach stderr.

pub mod client;
pub mod daemon;
#[cfg(test)]
mod daemon_tests;
mod dispatch;
pub mod frame;
pub mod helper;
pub mod hub;
pub mod limits;
pub mod links;
pub mod listed;
pub mod log;
pub mod message;
pub mod page;
pub mod place;
pub mod requests;
pub mod resident;
pub mod server;
pub mod ssh;
#[cfg(test)]
mod tests;

/// The protocol this build speaks and serves. A helper serves `MIN_SERVED..=PROTOCOL`: within
/// that range it only adds (requests, fields of answers); a change an older app cannot read (a
/// new value of an enum in an answer, a field taken away or meaning something else) raises
/// `MIN_SERVED`, and that app is updated first. See the shape test in `tests.rs`.
pub const PROTOCOL: u32 = 1;
/// The oldest protocol a helper of this build answers.
pub const MIN_SERVED: u32 = 1;
/// The oldest protocol a client of this build speaks: an app meeting an older helper upgrades
/// it rather than speaking its older shapes.
pub const MIN_SPOKEN: u32 = PROTOCOL;

/// What the client sends first: `GITOOL`, the frame format's version, `C`.
pub const CLIENT_MAGIC: [u8; 8] = *b"GITOOL\x01C";
/// What the helper sends first: `GITOOL`, the frame format's version, `H`.
pub const HELPER_MAGIC: [u8; 8] = *b"GITOOL\x01H";

/// The helper's version: the crate's, which is the workspace's (one of the five places).
pub const HELPER_VERSION: &str = env!("CARGO_PKG_VERSION");

/// The platform this build runs on, as the welcome names it (`macos-aarch64`,
/// `linux-x86_64`).
#[must_use]
pub fn platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

/// Writes one line of the helper's log to stderr, ignoring a failure: stderr may be a pipe
/// whose reader left, where `eprintln!` would panic.
pub(crate) fn log(line: &str) {
    use std::io::Write as _;
    if log::write(line) {
        return;
    }
    // The test harness captures only the print macros: unit tests would show every line.
    if cfg!(test) {
        return;
    }
    let _ = writeln!(std::io::stderr().lock(), "gitool-helper: {line}");
}
