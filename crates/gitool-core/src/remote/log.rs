//! The resident helper's log: `helper.log` in its data folder, readable by its owner only,
//! written line by line with the time in UTC, turned over to `helper.log.1` once it would pass
//! [`super::limits::LOG_BYTES`] (so at most about twice that). Once installed, the process's stdout and
//! stderr point at it too, so that a panic's words or stray output end up there; after a turn
//! over they point at the new file.
//!
//! Until a log is installed (and in every helper but the resident one), [`super::log`] writes to
//! stderr.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

/// The log's name in the data folder.
pub const LOG_FILE: &str = "helper.log";

/// `YYYY-MM-DDTHH:MM:SSZ` for `seconds` since the Unix epoch.
#[must_use]
pub fn utc(seconds: u64) -> String {
    let days = seconds / 86_400;
    let rest = seconds % 86_400;
    let (year, month, day) = civil(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

/// The date `days` after 1970-01-01 (Howard Hinnant's `civil_from_days`, for days not before
/// the epoch).
fn civil(days: u64) -> (u64, u64, u64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let day_of_era = z % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// One log file, turned over by size.
pub struct LogFile {
    path: PathBuf,
    file: File,
    limit: u64,
    /// Whether stdout and stderr follow it (only the resident helper's own log).
    takes_streams: bool,
}

fn open(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(path)?;
    // A file left by an earlier helper keeps its mode; the folder is the user's only anyway.
    file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    Ok(file)
}

impl LogFile {
    /// Opens (or creates) the log at `path`.
    ///
    /// # Errors
    /// As opening it; with `takes_streams`, as pointing stdout and stderr at it.
    pub fn open(path: &Path, limit: u64, takes_streams: bool) -> io::Result<Self> {
        let log = Self {
            path: path.to_path_buf(),
            file: open(path)?,
            limit,
            takes_streams,
        };
        log.point_streams()?;
        Ok(log)
    }

    fn point_streams(&self) -> io::Result<()> {
        if self.takes_streams {
            rustix::stdio::dup2_stdout(&self.file)?;
            rustix::stdio::dup2_stderr(&self.file)?;
        }
        Ok(())
    }

    /// Writes one line, at `seconds` since the epoch; turns the file over first when the line
    /// would take it past the limit. Errors are ignored: there is nowhere left to say them.
    pub fn line(&mut self, seconds: u64, text: &str) {
        let line = format!("{} gitool-helper: {text}\n", utc(seconds));
        // The size as the file has it: panics and stray output are written there too.
        let size = self.file.metadata().map_or(0, |metadata| metadata.len());
        if size > 0 && size + line.len() as u64 > self.limit && self.turn_over().is_ok() {
            let note = format!("{} gitool-helper: the log was turned over\n", utc(seconds));
            let _ = self.file.write_all(note.as_bytes());
        }
        let _ = self.file.write_all(line.as_bytes());
    }

    fn turn_over(&mut self) -> io::Result<()> {
        let mut older = self.path.clone().into_os_string();
        older.push(".1");
        std::fs::rename(&self.path, &older)?;
        self.file = open(&self.path)?;
        self.point_streams()
    }
}

static INSTALLED: Mutex<Option<LogFile>> = Mutex::new(None);

fn installed() -> MutexGuard<'static, Option<LogFile>> {
    INSTALLED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Makes `log` the process's log from now on.
pub fn install(log: LogFile) {
    *installed() = Some(log);
}

/// Writes `text` to the installed log; `false` when there is none.
pub(crate) fn write(text: &str) -> bool {
    match installed().as_mut() {
        Some(log) => {
            log.line(now(), text);
            true
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::scratch;

    #[test]
    fn times_are_written_in_utc() {
        for (seconds, written) in [
            (0, "1970-01-01T00:00:00Z"),
            (951_782_400, "2000-02-29T00:00:00Z"),
            (1_709_251_199, "2024-02-29T23:59:59Z"),
            (1_709_251_200, "2024-03-01T00:00:00Z"),
            (1_781_066_671, "2026-06-10T04:44:31Z"),
            (4_102_444_799, "2099-12-31T23:59:59Z"),
        ] {
            assert_eq!(utc(seconds), written);
        }
    }

    #[test]
    fn the_log_is_the_owners_and_turns_over_into_one_older_file() {
        let scratch = scratch();
        let path = scratch.path.join(LOG_FILE);
        let older = scratch.path.join("helper.log.1");
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        std::fs::write(&path, "left by an earlier one\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        let mut log = LogFile::open(&path, 400, false).unwrap();
        assert_eq!(mode(&path), 0o600);
        log.line(0, "first");
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            text.ends_with("1970-01-01T00:00:00Z gitool-helper: first\n"),
            "{text}"
        );
        assert!(!older.exists());
        for n in 0..40 {
            log.line(60, &format!("line {n:02} {}", "x".repeat(20)));
        }
        let newer = std::fs::read_to_string(&path).unwrap();
        let old = std::fs::read_to_string(&older).unwrap();
        assert!(newer.len() <= 400, "{}", newer.len());
        assert!(old.len() <= 400, "{}", old.len());
        assert!(newer.ends_with("gitool-helper: line 39 xxxxxxxxxxxxxxxxxxxx\n"));
        assert!(newer.contains("the log was turned over"));
        assert!(
            !old.contains("left by an earlier one"),
            "only one older file is kept"
        );
        assert_eq!((mode(&path), mode(&older)), (0o600, 0o600));
    }
}
