//! Frames, the first bytes of each side, and putting messages back together.
//!
//! A frame is `u32` length (big-endian; everything after it, so 6 more than the payload), `u8`
//! kind, `u8` flags, `u32` request id (big-endian; 0 for the connection itself), payload. The
//! length is checked before anything is allocated.

use std::collections::HashMap;
use std::io::{self, Read, Write};

use super::limits::FRAME_PAYLOAD;

/// What a frame carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A piece of a JSON message.
    Json,
    /// A slice of a block of raw bytes.
    Bytes,
}

impl Kind {
    fn byte(self) -> u8 {
        match self {
            Self::Json => 1,
            Self::Bytes => 2,
        }
    }
}

/// The flag of the last frame of a message or a block.
const END: u8 = 1;
/// Length, kind, flags and id.
const HEADER: usize = 4 + 1 + 1 + 4;

/// One frame as read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub kind: Kind,
    pub end: bool,
    pub id: u32,
    pub payload: Vec<u8>,
}

/// Why bytes are not a frame.
#[derive(Debug, thiserror::Error)]
pub enum FrameError {
    #[error("{0}")]
    Io(#[from] io::Error),
    /// The other side stopped in the middle of a frame.
    #[error("the stream ended inside a frame")]
    Truncated,
    #[error("{0}")]
    Bad(&'static str),
}

/// Reads one frame; `None` when the other side ended cleanly, between frames.
///
/// # Errors
/// A read that fails, a stream that ends inside a frame, or a frame that breaks the format (a
/// length below the header's or above [`FRAME_PAYLOAD`], an unknown kind, a reserved flag).
pub fn read_frame(reader: &mut impl Read) -> Result<Option<Frame>, FrameError> {
    let mut length = [0_u8; 4];
    if !read_exact_or_end(reader, &mut length)? {
        return Ok(None);
    }
    let length = u32::from_be_bytes(length) as usize;
    if length < HEADER - 4 {
        return Err(FrameError::Bad("a frame shorter than its header"));
    }
    let payload_length = length - (HEADER - 4);
    if payload_length > FRAME_PAYLOAD {
        return Err(FrameError::Bad("a frame longer than the limit"));
    }
    let mut header = [0_u8; HEADER - 4];
    read_all(reader, &mut header)?;
    let kind = match header[0] {
        1 => Kind::Json,
        2 => Kind::Bytes,
        _ => return Err(FrameError::Bad("a frame of an unknown kind")),
    };
    if header[1] & !END != 0 {
        return Err(FrameError::Bad("a frame with a reserved flag set"));
    }
    let id = u32::from_be_bytes([header[2], header[3], header[4], header[5]]);
    let mut payload = vec![0_u8; payload_length];
    read_all(reader, &mut payload)?;
    Ok(Some(Frame {
        kind,
        end: header[1] & END != 0,
        id,
        payload,
    }))
}

/// Fills `buffer`; `false` when the stream ended before its first byte.
fn read_exact_or_end(reader: &mut impl Read, buffer: &mut [u8]) -> Result<bool, FrameError> {
    let mut filled = 0;
    while filled < buffer.len() {
        match reader.read(&mut buffer[filled..]) {
            Ok(0) if filled == 0 => return Ok(false),
            Ok(0) => return Err(FrameError::Truncated),
            Ok(read) => filled += read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(true)
}

fn read_all(reader: &mut impl Read, buffer: &mut [u8]) -> Result<(), FrameError> {
    if buffer.is_empty() || read_exact_or_end(reader, buffer)? {
        Ok(())
    } else {
        Err(FrameError::Truncated)
    }
}

/// One frame's bytes.
#[must_use]
pub fn encode(kind: Kind, end: bool, id: u32, payload: &[u8]) -> Vec<u8> {
    debug_assert!(payload.len() <= FRAME_PAYLOAD);
    let mut frame = Vec::with_capacity(HEADER + payload.len());
    // A payload is at most FRAME_PAYLOAD, so the length fits.
    let length = (HEADER - 4 + payload.len()) as u32;
    frame.extend_from_slice(&length.to_be_bytes());
    frame.push(kind.byte());
    frame.push(if end { END } else { 0 });
    frame.extend_from_slice(&id.to_be_bytes());
    frame.extend_from_slice(payload);
    frame
}

/// A whole message or block as frames, the last one marked as the end; an empty one is one
/// empty frame.
#[must_use]
pub fn frames(kind: Kind, id: u32, payload: &[u8]) -> Vec<Vec<u8>> {
    if payload.is_empty() {
        return vec![encode(kind, true, id, &[])];
    }
    let pieces = payload.len().div_ceil(FRAME_PAYLOAD);
    payload
        .chunks(FRAME_PAYLOAD)
        .enumerate()
        .map(|(index, piece)| encode(kind, index + 1 == pieces, id, piece))
        .collect()
}

/// Writes frames and flushes.
///
/// # Errors
/// As the writer's.
pub fn write_all(writer: &mut impl Write, frames: &[Vec<u8>]) -> io::Result<()> {
    for frame in frames {
        writer.write_all(frame)?;
    }
    writer.flush()
}

/// The helper's side: the first eight bytes must be `expected`, nothing before them.
///
/// # Errors
/// A read that fails, a stream that ends first, or other bytes.
pub fn read_magic_strict(reader: &mut impl Read, expected: &[u8; 8]) -> Result<(), FrameError> {
    let mut magic = [0_u8; 8];
    read_all(reader, &mut magic)?;
    if &magic == expected {
        Ok(())
    } else {
        Err(FrameError::Bad("not the first bytes of the protocol"))
    }
}

/// The client's side: skips at most `most_noise` bytes before `expected` (what a remote shell's
/// startup files print before the helper starts) and answers how many it skipped. The noise is
/// only counted, never kept or shown.
///
/// # Errors
/// A read that fails, a stream that ends first, or more noise than allowed.
pub fn read_magic_after_noise(
    reader: &mut impl Read,
    expected: &[u8; 8],
    most_noise: usize,
) -> Result<usize, FrameError> {
    let mut window = [0_u8; 8];
    let mut seen = 0_usize;
    let mut byte = [0_u8; 1];
    loop {
        read_all(reader, &mut byte)?;
        window.copy_within(1.., 0);
        window[7] = byte[0];
        seen += 1;
        if seen >= 8 && &window == expected {
            return Ok(seen - 8);
        }
        if seen >= 8 + most_noise {
            return Err(FrameError::Bad(
                "too much before the first bytes of the protocol",
            ));
        }
    }
}

/// Puts the pieces of JSON messages back together, per request, within limits: one message at
/// most `most_each`, all of them together at most `most_all`.
#[derive(Debug)]
pub struct Assembler {
    partial: HashMap<u32, Vec<u8>>,
    held: usize,
    most_each: usize,
    most_all: usize,
}

impl Assembler {
    #[must_use]
    pub fn new(most_each: usize, most_all: usize) -> Self {
        Self {
            partial: HashMap::new(),
            held: 0,
            most_each,
            most_all,
        }
    }

    /// Adds a JSON frame; the whole message once its last piece came.
    ///
    /// # Errors
    /// The message, or all held together, would go over the limits.
    pub fn add(&mut self, frame: Frame) -> Result<Option<Vec<u8>>, &'static str> {
        let Frame {
            id, end, payload, ..
        } = frame;
        let had = self.partial.get(&id).map_or(0, Vec::len);
        if had + payload.len() > self.most_each {
            return Err("a message longer than the limit");
        }
        if !end || had > 0 {
            if self.held + payload.len() > self.most_all {
                return Err("more of messages not yet complete than the limit");
            }
            self.held += payload.len();
        }
        if end {
            let whole = match self.partial.remove(&id) {
                Some(mut start) => {
                    start.extend_from_slice(&payload);
                    self.held -= start.len();
                    start
                }
                None => payload,
            };
            return Ok(Some(whole));
        }
        self.partial
            .entry(id)
            .or_default()
            .extend_from_slice(&payload);
        Ok(None)
    }

    /// Bytes held of messages not yet complete.
    #[must_use]
    pub fn held(&self) -> usize {
        self.held
    }
}
