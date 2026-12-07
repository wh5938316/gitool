//! Runs one program for an operation (git or gh) the way nothing can make it wait for a
//! person: in a session of its own (no controlling terminal, so ssh, gpg's pinentry and hooks
//! cannot open `/dev/tty`), stdin either closed or fed from memory, its output passed on line
//! by line as it comes, and stopped when it runs past its time limit or is cancelled.
//!
//! Stopping sends SIGTERM to the whole process group first (git removes its lock files on
//! SIGTERM), then SIGKILL after [`KILL_AFTER`]. A program the run started in the background
//! can keep the output pipes open after the program itself is gone; once it has exited the
//! pipes are given [`DRAIN_AFTER_EXIT`] and then left, so that never holds the run up.

use std::io::{Read, Write};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use process_wrap::std::{CommandWrap, ProcessSession};
use serde::Serialize;
use ts_rs::TS;

/// How long a stopped program has between SIGTERM and SIGKILL.
const KILL_AFTER: Duration = Duration::from_secs(3);
/// How long the output pipes are read after the program exited.
const DRAIN_AFTER_EXIT: Duration = Duration::from_secs(1);
/// How much of each stream is kept for the result (the end of it).
const KEPT_BYTES: usize = 256 * 1024;

/// Asks a running operation to stop. Cloned to whoever may cancel (the page's button); only
/// steps that use the network look at it.
#[derive(Debug, Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// Which of a program's output streams a line came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Stream {
    Stdout,
    Stderr,
}

/// One line of output. `transient` when it ended in a carriage return: a progress line that
/// the next one replaces.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OutputLine {
    pub stream: Stream,
    pub text: String,
    pub transient: bool,
}

/// How a program's run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ended {
    Exited(ExitStatus),
    TimedOut,
    Cancelled,
}

/// What a finished program left: how it ended and the end of each output stream.
#[derive(Debug)]
pub(crate) struct Finished {
    pub ended: Ended,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl Finished {
    /// Exited with status 0.
    pub fn succeeded(&self) -> bool {
        matches!(self.ended, Ended::Exited(status) if status.success())
    }

    /// The exit code, when it exited on its own with one.
    pub fn code(&self) -> Option<i32> {
        match self.ended {
            Ended::Exited(status) => status.code(),
            Ended::TimedOut | Ended::Cancelled => None,
        }
    }

    /// stderr, else stdout, as text and trimmed: the program's own words about what happened.
    pub fn words(&self) -> String {
        let pick = if self.stderr.iter().any(|byte| !byte.is_ascii_whitespace()) {
            &self.stderr
        } else {
            &self.stdout
        };
        String::from_utf8_lossy(pick).trim().to_owned()
    }
}

/// What to run and within which limits.
pub(crate) struct Invocation<'a> {
    pub command: Command,
    /// Written to stdin, which is then closed; `None` leaves stdin closed from the start.
    pub input: Option<Vec<u8>>,
    pub timeout: Duration,
    /// Looked at only when given: a step that must not be interrupted gets `None`.
    pub cancel: Option<&'a Cancel>,
}

enum Message {
    Chunk(Stream, Vec<u8>),
    Closed(Stream),
}

/// Splits a stream's bytes into lines at `\n` and `\r`, holding back an unfinished one.
#[derive(Default)]
struct Lines {
    pending: Vec<u8>,
}

impl Lines {
    fn feed(&mut self, bytes: &[u8], mut emit: impl FnMut(String, bool)) {
        for &byte in bytes {
            match byte {
                b'\n' | b'\r' => {
                    // "\r\n" ends one line, not two.
                    if byte == b'\n' && self.pending.is_empty() {
                        continue;
                    }
                    let text = String::from_utf8_lossy(&self.pending).into_owned();
                    self.pending.clear();
                    emit(text, byte == b'\r');
                }
                _ => self.pending.push(byte),
            }
        }
    }

    fn finish(&mut self, mut emit: impl FnMut(String, bool)) {
        if !self.pending.is_empty() {
            let text = String::from_utf8_lossy(&self.pending).into_owned();
            self.pending.clear();
            emit(text, false);
        }
    }
}

fn keep_tail(kept: &mut Vec<u8>, bytes: &[u8]) {
    kept.extend_from_slice(bytes);
    if kept.len() > KEPT_BYTES {
        let cut = kept.len() - KEPT_BYTES;
        kept.drain(..cut);
    }
}

/// Runs `invocation`, passing each output line to `on_line` as it arrives.
///
/// # Errors
/// Fails when the program cannot be started.
pub(crate) fn run(
    invocation: Invocation<'_>,
    on_line: &mut dyn FnMut(OutputLine),
) -> std::io::Result<Finished> {
    let Invocation {
        mut command,
        input,
        timeout,
        cancel,
    } = invocation;
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut wrapped = CommandWrap::from(command);
    wrapped.wrap(ProcessSession);
    let mut child = wrapped.spawn()?;

    if let (Some(input), Some(mut stdin)) = (input, child.stdin().take()) {
        // Its own thread: the program may fill its output pipes before reading all of it.
        std::thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
    }
    let (sender, receiver) = mpsc::channel();
    for (stream, reader) in [
        (
            Stream::Stdout,
            child
                .stdout()
                .take()
                .map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
        ),
        (
            Stream::Stderr,
            child
                .stderr()
                .take()
                .map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
        ),
    ] {
        let Some(mut reader) = reader else { continue };
        let sender = sender.clone();
        std::thread::spawn(move || {
            let mut chunk = [0_u8; 8192];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => {
                        if sender
                            .send(Message::Chunk(stream, chunk[..read].to_vec()))
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
            let _ = sender.send(Message::Closed(stream));
        });
    }
    drop(sender);

    let started = Instant::now();
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut lines = [Lines::default(), Lines::default()];
    let mut open_streams = 2;
    let mut stopping: Option<(Ended, Instant)> = None;
    let mut killed = false;
    let mut exited: Option<(ExitStatus, Instant)> = None;

    let mut take = |message: Message,
                    stdout: &mut Vec<u8>,
                    stderr: &mut Vec<u8>,
                    open: &mut i32,
                    on_line: &mut dyn FnMut(OutputLine)| {
        match message {
            Message::Chunk(stream, bytes) => {
                let (kept, splitter) = match stream {
                    Stream::Stdout => (stdout, &mut lines[0]),
                    Stream::Stderr => (stderr, &mut lines[1]),
                };
                keep_tail(kept, &bytes);
                splitter.feed(&bytes, |text, transient| {
                    on_line(OutputLine {
                        stream,
                        text,
                        transient,
                    });
                });
            }
            Message::Closed(stream) => {
                *open -= 1;
                let splitter = match stream {
                    Stream::Stdout => &mut lines[0],
                    Stream::Stderr => &mut lines[1],
                };
                splitter.finish(|text, transient| {
                    on_line(OutputLine {
                        stream,
                        text,
                        transient,
                    });
                });
            }
        }
    };

    loop {
        match receiver.recv_timeout(Duration::from_millis(25)) {
            Ok(message) => take(
                message,
                &mut stdout,
                &mut stderr,
                &mut open_streams,
                on_line,
            ),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => open_streams = 0,
        }
        let now = Instant::now();
        if exited.is_none()
            && let Ok(Some(status)) = child.try_wait()
        {
            exited = Some((status, now));
        }
        if let Some((_, at)) = exited
            && (open_streams == 0 || now.duration_since(at) >= DRAIN_AFTER_EXIT)
        {
            break;
        }
        if exited.is_some() {
            continue;
        }
        match stopping {
            None => {
                let why = if cancel.is_some_and(Cancel::is_cancelled) {
                    Some(Ended::Cancelled)
                } else if now.duration_since(started) >= timeout {
                    Some(Ended::TimedOut)
                } else {
                    None
                };
                if let Some(why) = why {
                    let _ = child.signal(libc_sigterm());
                    stopping = Some((why, now));
                }
            }
            Some((_, since)) if !killed && now.duration_since(since) >= KILL_AFTER => {
                let _ = child.start_kill();
                killed = true;
            }
            Some(_) => {}
        }
    }
    // Whatever is already in the channel belongs to the output too.
    while let Ok(message) = receiver.try_recv() {
        take(
            message,
            &mut stdout,
            &mut stderr,
            &mut open_streams,
            on_line,
        );
    }
    let status = match exited {
        Some((status, _)) => status,
        None => child.wait()?,
    };
    let ended = match stopping {
        Some((why, _)) => why,
        None => Ended::Exited(status),
    };
    Ok(Finished {
        ended,
        stdout,
        stderr,
    })
}

/// SIGTERM's number, which `ChildWrapper::signal` takes as a plain integer.
const fn libc_sigterm() -> i32 {
    15
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(script);
        command
    }

    fn collect(invocation: Invocation<'_>) -> (Finished, Vec<OutputLine>) {
        let mut lines = Vec::new();
        let finished = run(invocation, &mut |line| lines.push(line)).unwrap();
        (finished, lines)
    }

    #[test]
    fn output_comes_line_by_line_from_both_streams() {
        let (finished, lines) = collect(Invocation {
            command: sh("printf 'one\\ntwo'; printf 'oops\\n' >&2; printf '10%%\\r20%%\\r\\n'"),
            input: None,
            timeout: Duration::from_secs(10),
            cancel: None,
        });
        assert!(finished.succeeded());
        let out: Vec<(&str, bool)> = lines
            .iter()
            .filter(|line| line.stream == Stream::Stdout)
            .map(|line| (line.text.as_str(), line.transient))
            .collect();
        assert_eq!(out, vec![("one", false), ("two10%", true), ("20%", true),]);
        assert!(
            lines
                .iter()
                .any(|line| line.stream == Stream::Stderr && line.text == "oops")
        );
        assert_eq!(finished.words(), "oops");
    }

    #[test]
    fn input_is_written_and_there_is_no_terminal() {
        let (finished, lines) = collect(Invocation {
            command: sh(
                "cat; if (exec 3</dev/tty) 2>/dev/null; then echo has-tty; else echo no-tty; fi",
            ),
            input: Some(b"--title from stdin\n".to_vec()),
            timeout: Duration::from_secs(10),
            cancel: None,
        });
        assert!(finished.succeeded());
        let texts: Vec<&str> = lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(texts, vec!["--title from stdin", "no-tty"]);
    }

    #[test]
    fn a_program_that_hangs_is_stopped_with_everything_it_started() {
        let started = Instant::now();
        // The child ignores SIGTERM: only SIGKILL to the group ends it.
        let (finished, _) = collect(Invocation {
            command: sh("trap '' TERM; sleep 30 & sleep 30; wait"),
            input: None,
            timeout: Duration::from_millis(300),
            cancel: None,
        });
        assert_eq!(finished.ended, Ended::TimedOut);
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn cancelling_stops_it_and_says_so() {
        let cancel = Cancel::new();
        let trigger = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            trigger.cancel();
        });
        let (finished, _) = collect(Invocation {
            command: sh("sleep 30"),
            input: None,
            timeout: Duration::from_secs(60),
            cancel: Some(&cancel),
        });
        assert_eq!(finished.ended, Ended::Cancelled);
        assert_eq!(finished.code(), None);
    }

    #[test]
    fn a_background_child_holding_the_pipes_does_not_hold_up_the_run() {
        let started = Instant::now();
        let (finished, lines) = collect(Invocation {
            command: sh("(setsid sleep 5 2>/dev/null || sleep 5) & echo done"),
            input: None,
            timeout: Duration::from_secs(30),
            cancel: None,
        });
        assert!(finished.succeeded());
        assert!(lines.iter().any(|line| line.text == "done"));
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "{:?}",
            started.elapsed()
        );
    }
}
