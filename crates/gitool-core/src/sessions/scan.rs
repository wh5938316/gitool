//! Reading the agents' records into the index.
//!
//! These folders hold tens of thousands of files and gigabytes, and agents write to them
//! all the time, so a scan is incremental: each file's size, modification time and how far
//! it was read are kept (`session_files`). A file that has not changed is not opened. A file
//! that grew is read from where the last complete line ended, after checking that its first
//! bytes are still the ones read before (otherwise it was replaced and is read again whole).
//! A line still being written (no line end yet) is used if it parses, but not counted as
//! read, so it is read again once complete. A Codex rollout is never read past its first
//! line: compressed (`.jsonl.zst`) or not, only its head is decoded.
//!
//! Nothing here fails on what a file contains: lines that are not JSON, fields of the wrong
//! type, empty and half-written files are counted and passed over.
//!
//! Files are read and parsed outside any transaction; what they add is written in short
//! batches, so the database's write lock is never held while the disk is read. The scan
//! pauses between bursts of work ([`ScanLimits::duty`]) so that a first scan of gigabytes
//! never keeps a core busy for long.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::store::{Store, now_ms};

use super::db::{
    self, Applied, CodexPart, DesktopPart, FileKind, FileRow, FileState, FileUpdate, Kind, Origin,
    Outcome, SessionDelta, Span,
};
use super::parse::{self, clean_title, parse_timestamp};
use super::paths::Normalizer;
use super::{ScanProgress, ScanSummary, SessionRoot, SessionSource, SkipCounts, SourceScan};

/// How hard a scan may work.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScanLimits {
    /// The share of one core a scan keeps busy over time, from 0.05 to 1 (1: no pauses).
    /// The scan works in slices of [`SLICE`] and rests in proportion after each.
    pub duty: f64,
    /// Lines longer than this are passed over unread (counted as oversized).
    pub max_line: usize,
}

impl Default for ScanLimits {
    fn default() -> Self {
        Self {
            duty: 0.5,
            max_line: 64 << 20,
        }
    }
}

/// How long the scan works before it rests.
const SLICE: Duration = Duration::from_millis(50);
/// Bytes read from a transcript at a time.
const READ_BUFFER: usize = 1 << 20;
/// Desktop index files are a few hundred kilobytes; anything far larger is not one.
const MAX_RECORD: u64 = 16 << 20;
/// The first line of a Codex rollout is tens of kilobytes (it carries the instructions).
const MAX_FIRST_LINE: usize = 4 << 20;
/// Compressed bytes handed to the zstd decoder at a time: it stops asking once the first
/// line is out, so only about the first block of each rollout is read.
const ZSTD_INPUT: usize = 16 << 10;
/// Bytes hashed to recognize a file read before.
const HEAD_BYTES: u64 = 64;
/// Updates written per transaction, at most; and the longest a batch waits.
const BATCH_FILES: usize = 512;
const BATCH_WAIT: Duration = Duration::from_millis(250);

/// The order of `ScanSummary.sources`.
const SOURCES: [SessionSource; 3] = [
    SessionSource::ClaudeCode,
    SessionSource::ClaudeDesktop,
    SessionSource::Codex,
];

fn source_index(source: SessionSource) -> usize {
    SOURCES
        .iter()
        .position(|candidate| *candidate == source)
        .unwrap_or(0)
}

/// Scans `roots` into the index. `progress` is called as files are looked at. Errors from
/// the database stop the scan and are reported in the summary; nothing a file holds does.
pub fn scan(
    store: &mut Store,
    roots: &[SessionRoot],
    limits: &ScanLimits,
    progress: &mut dyn FnMut(&ScanProgress),
) -> ScanSummary {
    let started = Instant::now();
    let mut summary = ScanSummary {
        started_at: now_ms(),
        sources: SOURCES
            .iter()
            .map(|source| SourceScan::new(*source))
            .collect(),
        ..ScanSummary::default()
    };
    let mut scanner = Scanner {
        store,
        limits: *limits,
        throttle: Throttle::new(limits.duty),
        normalizer: Normalizer::default(),
        progress: ScanProgress::default(),
        pending: Vec::new(),
        gone: Vec::new(),
        returned: Vec::new(),
        batch_started: Instant::now(),
        touched: HashSet::new(),
        sessions_new: 0,
    };
    let mut seen_roots = HashSet::new();
    let mut result = Ok(());
    for root in roots {
        if !seen_roots.insert((root.source, root.path.clone())) {
            continue;
        }
        let stats = &mut summary.sources[source_index(root.source)];
        result = scanner.scan_root(root, stats, progress);
        if result.is_err() {
            break;
        }
    }
    if let Err(error) = result {
        summary.error = Some(format!("database error: {error}"));
    }
    summary.sessions_new = scanner.sessions_new;
    for (source, _) in &scanner.touched {
        summary.sources[source_index(*source)].sessions_touched += 1;
    }
    summary.sessions_total = db::session_count(scanner.store.connection()).unwrap_or(0);
    summary.duration_ms = started.elapsed().as_secs_f64() * 1000.0;
    summary
}

/// Rests in proportion to the time worked, so the scan keeps at most `duty` of a core busy.
struct Throttle {
    duty: f64,
    since: Instant,
}

impl Throttle {
    fn new(duty: f64) -> Self {
        Self {
            duty: duty.clamp(0.05, 1.0),
            since: Instant::now(),
        }
    }

    fn tick(&mut self) {
        if self.duty >= 1.0 {
            return;
        }
        let busy = self.since.elapsed();
        if busy >= SLICE {
            std::thread::sleep(busy.mul_f64((1.0 - self.duty) / self.duty));
            self.since = Instant::now();
        }
    }
}

/// A file found under a root.
struct Found {
    path: PathBuf,
    kind: FileKind,
    size: u64,
    mtime_ms: i64,
}

struct Scanner<'a> {
    store: &'a mut Store,
    limits: ScanLimits,
    throttle: Throttle,
    normalizer: Normalizer,
    progress: ScanProgress,
    pending: Vec<(SessionSource, FileUpdate)>,
    gone: Vec<String>,
    returned: Vec<String>,
    batch_started: Instant,
    touched: HashSet<(SessionSource, i64)>,
    sessions_new: u32,
}

impl Scanner<'_> {
    fn scan_root(
        &mut self,
        root: &SessionRoot,
        stats: &mut SourceScan,
        progress: &mut dyn FnMut(&ScanProgress),
    ) -> rusqlite::Result<()> {
        stats.roots += 1;
        let known = db::file_rows(self.store.connection(), &root.path)?;
        let found = list_files(root).unwrap_or_else(|| {
            stats.roots_missing += 1;
            Vec::new()
        });
        let mut seen = HashSet::with_capacity(found.len());
        for file in found {
            let key = file.path.to_string_lossy().into_owned();
            stats.files += 1;
            self.progress.files_seen += 1;
            let row = known.get(&key);
            if let Some(row) = row
                && row.size == file.size
                && row.mtime_ms == file.mtime_ms
            {
                stats.files_unchanged += 1;
                if row.missing_since.is_some() {
                    self.returned.push(key.clone());
                }
                seen.insert(key);
                continue;
            }
            stats.files_read += 1;
            self.progress.files_read += 1;
            if let Some(update) = self.read(root, &file, &key, row, stats) {
                self.pending.push((root.source, update));
            }
            seen.insert(key);
            self.throttle.tick();
            if self.pending.len() >= BATCH_FILES || self.batch_started.elapsed() >= BATCH_WAIT {
                self.flush(stats)?;
                progress(&self.progress);
            }
        }
        for (path, row) in &known {
            if row.missing_since.is_none() && !seen.contains(path) {
                stats.files_gone += 1;
                self.gone.push(path.clone());
            }
        }
        self.flush(stats)?;
        progress(&self.progress);
        Ok(())
    }

    fn flush(&mut self, stats: &mut SourceScan) -> rusqlite::Result<()> {
        if !self.pending.is_empty() || !self.gone.is_empty() || !self.returned.is_empty() {
            let (sources, updates): (Vec<SessionSource>, Vec<FileUpdate>) =
                std::mem::take(&mut self.pending).into_iter().unzip();
            let applied = db::apply(
                self.store.connection_mut(),
                &updates,
                &std::mem::take(&mut self.gone),
                &std::mem::take(&mut self.returned),
            )?;
            for (
                source,
                Applied {
                    session,
                    new_session,
                    unknown_deletion,
                },
            ) in sources.into_iter().zip(applied)
            {
                if let Some(session) = session {
                    self.touched.insert((source, session));
                }
                self.sessions_new += u32::from(new_session);
                stats.skipped.unknown_deletions += u32::from(unknown_deletion);
            }
        }
        self.batch_started = Instant::now();
        Ok(())
    }

    /// Reads a new or changed file. `None`: nothing to record now (it could not be opened,
    /// or a rollout's first line is not complete yet); it is tried again next scan.
    fn read(
        &mut self,
        root: &SessionRoot,
        file: &Found,
        key: &str,
        row: Option<&FileRow>,
        stats: &mut SourceScan,
    ) -> Option<FileUpdate> {
        let update = |offset: u64, head: i64, state: FileState, outcome: Outcome| FileUpdate {
            path: key.to_owned(),
            root: root.path.clone(),
            kind: file.kind,
            size: file.size,
            mtime_ms: file.mtime_ms,
            offset,
            head,
            state,
            outcome,
        };
        match file.kind {
            FileKind::ClaudeTranscript => self.read_transcript(root, file, row, stats, &update),
            FileKind::DesktopRecord => self.read_desktop(file, stats, &update),
            FileKind::DesktopDeletion => {
                let uuid = file_name(&file.path)?.strip_prefix("deleted_")?.to_owned();
                // The marker holds when it was deleted, in milliseconds; else its own time.
                let at = std::fs::read(&file.path)
                    .ok()
                    .filter(|bytes| bytes.len() <= 64)
                    .and_then(|bytes| String::from_utf8(bytes).ok())
                    .and_then(|text| text.trim().parse::<i64>().ok())
                    .unwrap_or(file.mtime_ms);
                stats.bytes_read += file.size.min(64);
                Some(update(
                    file.size,
                    0,
                    FileState::Indexed,
                    Outcome::Deleted { uuid, at },
                ))
            }
            FileKind::CodexRollout => self.read_rollout(root, file, row, stats, &update),
            FileKind::CodexIndex => self.read_thread_names(file, row, stats, &update),
        }
    }

    /// Where to start reading a file read before: where the last complete line ended, or
    /// the start when it shrank or its first bytes changed (it was replaced).
    fn resume_offset(
        &mut self,
        path: &Path,
        size: u64,
        row: Option<&FileRow>,
        stats: &mut SourceScan,
    ) -> u64 {
        let Some(row) = row else { return 0 };
        if row.offset == 0 || row.offset > size {
            return 0;
        }
        let length = row.offset.min(HEAD_BYTES);
        stats.bytes_verified += length;
        match head_hash(path, length) {
            Ok(hash) if hash == row.head => row.offset,
            _ => 0,
        }
    }

    fn read_transcript(
        &mut self,
        root: &SessionRoot,
        file: &Found,
        row: Option<&FileRow>,
        stats: &mut SourceScan,
        update: &dyn Fn(u64, i64, FileState, Outcome) -> FileUpdate,
    ) -> Option<FileUpdate> {
        let stem = file_name(&file.path)?.strip_suffix(".jsonl")?.to_owned();
        let folder = file_name(file.path.parent()?)?.to_owned();
        if !parse::valid_id(&stem) {
            stats.skipped.unrecognized_files += u32::from(row.is_none());
            return Some(update(
                file.size,
                0,
                FileState::Unrecognized,
                Outcome::Nothing,
            ));
        }
        let from = self.resume_offset(&file.path, file.size, row, stats);
        let mut reading = Transcript::new(&stem, &folder);
        let normalizer = &mut self.normalizer;
        let skipped = &mut stats.skipped;
        let read = read_lines(
            &file.path,
            from,
            file.size,
            self.limits.max_line,
            &mut self.throttle,
            &mut |line, complete, skipped| reading.line(line, complete, normalizer, skipped),
            skipped,
        );
        let Ok(read) = read else {
            stats.skipped.unreadable_files += 1;
            return None;
        };
        stats.bytes_read += read.bytes;
        let head = head_hash(&file.path, read.offset.min(HEAD_BYTES)).unwrap_or(0);
        let was_indexed = row.is_some_and(|row| row.state == "indexed");
        if reading.recognized {
            let delta = reading.into_delta(root, file.mtime_ms);
            return Some(update(
                read.offset,
                head,
                FileState::Indexed,
                Outcome::Session(Box::new(delta)),
            ));
        }
        if was_indexed {
            return Some(update(
                read.offset,
                head,
                FileState::Indexed,
                Outcome::Nothing,
            ));
        }
        if file.size == 0 {
            stats.skipped.empty_files += u32::from(row.is_none());
        } else if from == 0 {
            stats.skipped.unrecognized_files += 1;
        }
        Some(update(
            read.offset,
            head,
            FileState::Unrecognized,
            Outcome::Nothing,
        ))
    }

    fn read_desktop(
        &mut self,
        file: &Found,
        stats: &mut SourceScan,
        update: &dyn Fn(u64, i64, FileState, Outcome) -> FileUpdate,
    ) -> Option<FileUpdate> {
        let uuid = file_name(&file.path)?
            .strip_prefix("local_")?
            .strip_suffix(".json")?
            .to_owned();
        if file.size > MAX_RECORD {
            stats.skipped.unrecognized_files += 1;
            return Some(update(
                file.size,
                0,
                FileState::Unrecognized,
                Outcome::Nothing,
            ));
        }
        let Ok(bytes) = std::fs::read(&file.path) else {
            stats.skipped.unreadable_files += 1;
            return None;
        };
        stats.bytes_read += bytes.len() as u64;
        self.throttle.tick();
        let Some(record) = parse::desktop_record(&bytes) else {
            stats.skipped.unrecognized_files += 1;
            return Some(update(
                file.size,
                0,
                FileState::Unrecognized,
                Outcome::Nothing,
            ));
        };
        let Some(session_id) = record.cli_session_id.clone() else {
            stats.skipped.records_without_session_id += 1;
            return Some(update(
                file.size,
                0,
                FileState::Unrecognized,
                Outcome::Nothing,
            ));
        };
        let mut delta = SessionDelta::new(Kind::Claude, session_id, Origin::Index);
        let mut span = Span::at(record.created_at);
        span.extend(record.last_activity_at);
        let span = span.or(file.mtime_ms);
        delta.span = span;
        if let Some(cwd) = &record.cwd {
            let branch = record.branch.clone().unwrap_or_default();
            delta.places.push((self.normalizer.get(cwd), branch, span));
        }
        delta.desktop = Some(DesktopPart {
            uuid,
            title: record.title,
            cwd: record.cwd,
            archived: record.archived,
        });
        Some(update(
            file.size,
            0,
            FileState::Indexed,
            Outcome::Session(Box::new(delta)),
        ))
    }

    fn read_rollout(
        &mut self,
        root: &SessionRoot,
        file: &Found,
        row: Option<&FileRow>,
        stats: &mut SourceScan,
        update: &dyn Fn(u64, i64, FileState, Outcome) -> FileUpdate,
    ) -> Option<FileUpdate> {
        let length = file.size.min(HEAD_BYTES);
        let head = head_hash(&file.path, length).ok();
        if let Some(row) = row {
            stats.bytes_verified += length;
            if head == Some(row.head) {
                // Grown (or touched), not replaced: only the head matters, and it is known.
                let outcome = match row.session {
                    Some(session) => Outcome::Touch {
                        session,
                        at: file.mtime_ms,
                    },
                    None => Outcome::Nothing,
                };
                let state = match row.state.as_str() {
                    "indexed" => FileState::Indexed,
                    "unreadable" => FileState::Unreadable,
                    _ => FileState::Unrecognized,
                };
                return Some(update(row.offset, row.head, state, outcome));
            }
        }
        let head = head?;
        let compressed = file.path.to_string_lossy().ends_with(".zst");
        let first = first_line(&file.path, compressed);
        self.throttle.tick();
        let (line, consumed) = match first {
            Ok(found) => found,
            Err(_) => {
                stats.skipped.unreadable_files += 1;
                return Some(update(
                    file.size,
                    head,
                    FileState::Unreadable,
                    Outcome::Nothing,
                ));
            }
        };
        stats.bytes_read += consumed;
        let line = match line {
            FirstLine::Complete(line) => line,
            FirstLine::Incomplete => {
                stats.skipped.empty_files += 1;
                return None;
            }
            FirstLine::TooLong => {
                stats.skipped.oversized_lines += 1;
                return Some(update(
                    file.size,
                    head,
                    FileState::Unrecognized,
                    Outcome::Nothing,
                ));
            }
        };
        let Some(meta) = parse::codex_meta(&line) else {
            stats.skipped.unrecognized_files += 1;
            return Some(update(
                file.size,
                head,
                FileState::Unrecognized,
                Outcome::Nothing,
            ));
        };
        if meta.child {
            stats.skipped.child_threads += 1;
        }
        let archived = file
            .path
            .starts_with(Path::new(&root.path).join("archived_sessions"));
        let mut delta = SessionDelta::new(Kind::Codex, meta.id, Origin::Record);
        let mut span = Span::at(meta.started_at);
        span.extend(Some(file.mtime_ms));
        delta.span = span;
        delta.config_root = Some(root.path.clone());
        delta.entrypoint = meta.originator;
        if let Some(cwd) = meta.cwd {
            let branch = meta.branch.unwrap_or_default();
            delta.places.push((self.normalizer.get(&cwd), branch, span));
            delta.resume_cwd = Some(cwd);
            delta.resume_preferred = true;
        }
        delta.codex = Some(CodexPart {
            child: meta.child,
            thread_source: meta.thread_source,
            parent_id: meta.parent_id,
            archived,
        });
        Some(update(
            file.size,
            head,
            FileState::Indexed,
            Outcome::Session(Box::new(delta)),
        ))
    }

    fn read_thread_names(
        &mut self,
        file: &Found,
        row: Option<&FileRow>,
        stats: &mut SourceScan,
        update: &dyn Fn(u64, i64, FileState, Outcome) -> FileUpdate,
    ) -> Option<FileUpdate> {
        let from = self.resume_offset(&file.path, file.size, row, stats);
        let mut names = Vec::new();
        let read = read_lines(
            &file.path,
            from,
            file.size,
            self.limits.max_line,
            &mut self.throttle,
            &mut |line, complete, skipped| {
                let line = line.trim_ascii();
                if line.is_empty() {
                    return;
                }
                match parse::codex_thread_name(line) {
                    Some(name) => names.push(name),
                    None if complete => skipped.bad_lines += 1,
                    None => skipped.partial_lines += 1,
                }
            },
            &mut stats.skipped,
        );
        let Ok(read) = read else {
            stats.skipped.unreadable_files += 1;
            return None;
        };
        stats.bytes_read += read.bytes;
        let head = head_hash(&file.path, read.offset.min(HEAD_BYTES)).unwrap_or(0);
        Some(update(
            read.offset,
            head,
            FileState::Indexed,
            Outcome::ThreadNames(names),
        ))
    }
}

/// What reading a Claude Code transcript (or the part of it added since) found.
struct Transcript<'a> {
    /// The session id: the file's name, which is what `claude --resume` looks up.
    id: &'a str,
    /// The project folder the transcript is in, named after a working directory.
    folder: &'a str,
    places: HashMap<(String, String), Span>,
    span: Span,
    last_time: Option<i64>,
    entrypoint: Option<String>,
    custom_title: Option<String>,
    ai_title: Option<String>,
    summary: Option<String>,
    /// The latest directory whose project folder is the one the transcript is in: where
    /// `claude --resume` finds it.
    resume_match: Option<String>,
    first_cwd: Option<String>,
    recognized: bool,
}

impl<'a> Transcript<'a> {
    fn new(id: &'a str, folder: &'a str) -> Self {
        Self {
            id,
            folder,
            places: HashMap::new(),
            span: Span::default(),
            last_time: None,
            entrypoint: None,
            custom_title: None,
            ai_title: None,
            summary: None,
            resume_match: None,
            first_cwd: None,
            recognized: false,
        }
    }

    fn line(
        &mut self,
        bytes: &[u8],
        complete: bool,
        normalizer: &mut Normalizer,
        skipped: &mut SkipCounts,
    ) {
        let bytes = bytes.trim_ascii();
        if bytes.is_empty() {
            return;
        }
        let Some(line) = parse::claude_line(bytes) else {
            if complete {
                skipped.bad_lines += 1;
            } else {
                skipped.partial_lines += 1;
            }
            return;
        };
        if let Some(id) = line.session_id.get() {
            // A resumed or forked session starts with lines carried over from the one it
            // came from, still under that one's id and times.
            if id != self.id {
                skipped.foreign_lines += 1;
                return;
            }
            self.recognized = true;
        }
        let time = line.timestamp.get().and_then(parse_timestamp);
        if time.is_some() {
            self.span.extend(time);
            self.last_time = time;
        }
        if self.entrypoint.is_none() {
            self.entrypoint = line.entrypoint.get().map(str::to_owned);
        }
        if line.kind.get() == Some("summary")
            && let Some(summary) = line.summary.get().and_then(clean_title)
        {
            self.summary = Some(summary);
        }
        if let Some(title) = line.custom_title.get().and_then(clean_title) {
            self.custom_title = Some(title);
        }
        if let Some(title) = line.ai_title.get().and_then(clean_title) {
            self.ai_title = Some(title);
        }
        if let Some(cwd) = line.relocated_cwd.get() {
            self.consider_resume(cwd);
        }
        if line.is_sidechain.0 == Some(true) {
            skipped.sidechain_lines += 1;
            return;
        }
        let Some(cwd) = line.cwd.get().filter(|cwd| !cwd.is_empty()) else {
            return;
        };
        self.recognized = true;
        if self.first_cwd.is_none() {
            self.first_cwd = Some(cwd.to_owned());
        }
        self.consider_resume(cwd);
        let branch = line.git_branch.get().unwrap_or_default().trim().to_owned();
        self.places
            .entry((normalizer.get(cwd), branch))
            .or_default()
            .extend(time.or(self.last_time));
    }

    fn consider_resume(&mut self, cwd: &str) {
        if parse::claude_project_folder(cwd) == self.folder {
            self.resume_match = Some(cwd.to_owned());
        }
    }

    fn into_delta(self, root: &SessionRoot, mtime_ms: i64) -> SessionDelta {
        let mut delta = SessionDelta::new(Kind::Claude, self.id.to_owned(), Origin::Record);
        delta.config_root = Some(root.path.clone());
        delta.entrypoint = self.entrypoint;
        delta.span = self.span;
        delta.custom_title = self.custom_title;
        delta.ai_title = self.ai_title;
        delta.summary = self.summary;
        delta.resume_preferred = self.resume_match.is_some();
        delta.resume_cwd = self.resume_match.or(self.first_cwd);
        delta.places = self
            .places
            .into_iter()
            .map(|((cwd, branch), span)| (cwd, branch, span.or(mtime_ms)))
            .collect();
        delta
    }
}

struct LinesRead {
    /// Just past the last complete line.
    offset: u64,
    bytes: u64,
}

/// Reads `path` from `from` up to `size` (what it was when listed: a writer may be adding
/// to it meanwhile) and calls `each` with every complete line, then once with a last line
/// that has no line end yet (`complete` false). Lines longer than `max_line` are passed
/// over without being kept in memory.
fn read_lines(
    path: &Path,
    from: u64,
    size: u64,
    max_line: usize,
    throttle: &mut Throttle,
    each: &mut dyn FnMut(&[u8], bool, &mut SkipCounts),
    skipped: &mut SkipCounts,
) -> io::Result<LinesRead> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(from))?;
    let mut reader = BufReader::with_capacity(READ_BUFFER, file.take(size.saturating_sub(from)));
    let mut line: Vec<u8> = Vec::new();
    let mut line_length = 0_u64;
    let mut oversized = false;
    let mut offset = from;
    let mut bytes = 0_u64;
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            break;
        }
        let (chunk, complete) = match memchr::memchr(b'\n', buffer) {
            Some(end) => (&buffer[..=end], true),
            None => (buffer, false),
        };
        let length = chunk.len();
        if !oversized {
            if line.len() + length > max_line {
                oversized = true;
                line = Vec::new();
            } else {
                line.extend_from_slice(chunk);
            }
        }
        reader.consume(length);
        bytes += length as u64;
        line_length += length as u64;
        if complete {
            if oversized {
                skipped.oversized_lines += 1;
            } else {
                each(&line, true, skipped);
            }
            offset += line_length;
            line.clear();
            line_length = 0;
            oversized = false;
            throttle.tick();
        }
    }
    if line_length > 0 && !oversized {
        each(&line, false, skipped);
    }
    Ok(LinesRead { offset, bytes })
}

enum FirstLine {
    Complete(Vec<u8>),
    /// The file ends before the first line does: still being written.
    Incomplete,
    TooLong,
}

/// Counts the bytes a reader hands out, while another owner holds it.
struct Counted<R> {
    inner: R,
    count: Rc<Cell<u64>>,
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buffer)?;
        self.count.set(self.count.get() + read as u64);
        Ok(read)
    }
}

/// The first line of a rollout, decoding a compressed one only as far as needed, and how
/// many bytes of the file that took.
fn first_line(path: &Path, compressed: bool) -> io::Result<(FirstLine, u64)> {
    let count = Rc::new(Cell::new(0));
    let file = Counted {
        inner: File::open(path)?,
        count: Rc::clone(&count),
    };
    let mut reader: Box<dyn BufRead> = if compressed {
        let input = BufReader::with_capacity(ZSTD_INPUT, file);
        Box::new(BufReader::new(zstd::stream::read::Decoder::with_buffer(
            input,
        )?))
    } else {
        Box::new(BufReader::with_capacity(64 << 10, file))
    };
    let mut line = Vec::new();
    let found = loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            break FirstLine::Incomplete;
        }
        if let Some(end) = memchr::memchr(b'\n', buffer) {
            line.extend_from_slice(&buffer[..end]);
            break FirstLine::Complete(line);
        }
        let length = buffer.len();
        line.extend_from_slice(buffer);
        reader.consume(length);
        if line.len() > MAX_FIRST_LINE {
            break FirstLine::TooLong;
        }
    };
    drop(reader);
    Ok((found, count.get()))
}

/// FNV-1a over the first `length` bytes: enough to tell whether a file was replaced.
fn head_hash(path: &Path, length: u64) -> io::Result<i64> {
    let mut buffer = Vec::with_capacity(usize::try_from(length).unwrap_or(64));
    File::open(path)?.take(length).read_to_end(&mut buffer)?;
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in buffer {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    Ok(i64::from_ne_bytes(hash.to_ne_bytes()))
}

fn file_name(path: &Path) -> Option<&str> {
    path.file_name()?.to_str()
}

/// Every file of interest under a root; `None` when the root is not a directory.
fn list_files(root: &SessionRoot) -> Option<Vec<Found>> {
    let base = Path::new(&root.path);
    if !base.is_dir() {
        return None;
    }
    let mut found = Vec::new();
    match root.source {
        SessionSource::ClaudeCode => {
            // `projects/<folder>/<id>.jsonl` only: subagents are one level further down
            // (`<id>/subagents/`) and are not sessions of their own.
            for folder in entries(&base.join("projects")) {
                if folder.is_dir() {
                    for path in entries(&folder) {
                        if file_name(&path).is_some_and(|name| name.ends_with(".jsonl")) {
                            push_file(&mut found, path, FileKind::ClaudeTranscript);
                        }
                    }
                }
            }
        }
        SessionSource::ClaudeDesktop => walk(base, 3, &mut |path| {
            let name = file_name(path).unwrap_or_default();
            if name.starts_with("local_") && name.ends_with(".json") {
                push_file(&mut found, path.to_path_buf(), FileKind::DesktopRecord);
            } else if name.starts_with("deleted_") {
                push_file(&mut found, path.to_path_buf(), FileKind::DesktopDeletion);
            }
        }),
        SessionSource::Codex => {
            let mut rollout = |path: &Path| {
                let name = file_name(path).unwrap_or_default();
                if name.ends_with(".jsonl") || name.ends_with(".jsonl.zst") {
                    push_file(&mut found, path.to_path_buf(), FileKind::CodexRollout);
                }
            };
            walk(&base.join("sessions"), 4, &mut rollout);
            walk(&base.join("archived_sessions"), 2, &mut rollout);
            let names = base.join("session_index.jsonl");
            if names.is_file() {
                push_file(&mut found, names, FileKind::CodexIndex);
            }
        }
    }
    Some(found)
}

fn entries(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .collect()
}

/// Calls `visit` with every regular file at most `depth` levels below `dir`.
fn walk(dir: &Path, depth: usize, visit: &mut dyn FnMut(&Path)) {
    for path in entries(dir) {
        let Ok(metadata) = std::fs::metadata(&path) else {
            continue;
        };
        if metadata.is_file() {
            visit(&path);
        } else if metadata.is_dir() && depth > 1 {
            walk(&path, depth - 1, visit);
        }
    }
}

fn push_file(found: &mut Vec<Found>, path: PathBuf, kind: FileKind) {
    let Ok(metadata) = std::fs::metadata(&path) else {
        return;
    };
    if !metadata.is_file() {
        return;
    }
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        });
    found.push(Found {
        path,
        kind,
        size: metadata.len(),
        mtime_ms,
    });
}
