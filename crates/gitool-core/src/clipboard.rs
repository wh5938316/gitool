//! Copying text for the person, e.g. the whole of a path shown shortened.
//!
//! Through macOS's `pbcopy`, which writes the general pasteboard from any process. The
//! page's own clipboard API only writes while the window has focus and the click counts as
//! a user gesture to the webview, neither of which the app controls.
//!
//! On macOS only: elsewhere (the core on a Linux machine) copying refuses with
//! `ClipboardError::Unsupported` before anything runs.

use std::io::Write;
use std::process::{Command, Stdio};

const PBCOPY: &str = "/usr/bin/pbcopy";

/// Why the text could not be copied.
#[derive(Debug, thiserror::Error)]
pub enum ClipboardError {
    #[error("could not run {PBCOPY}: {0}")]
    Run(#[from] std::io::Error),
    #[error("{PBCOPY} failed ({status}): {stderr}")]
    Failed { status: String, stderr: String },
    /// Not on macOS: there is no `pbcopy` (see the module comment). Never made on macOS.
    #[error("copying is only done on macOS")]
    Unsupported,
}

/// The `pbcopy` to run, reading the text from its standard input.
fn pbcopy() -> Command {
    let mut command = Command::new(PBCOPY);
    // pbcopy reads its input in the locale's encoding, and an app started from Finder has
    // no locale: a path with non-ASCII characters would be pasted garbled.
    command
        .env("LANG", "en_US.UTF-8")
        .env("LC_ALL", "en_US.UTF-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

/// Puts `text` on the general pasteboard, in place of what was there.
///
/// # Errors
/// Fails off macOS, or when `pbcopy` cannot be run or reports a failure.
pub fn copy_text(text: &str) -> Result<(), ClipboardError> {
    if !cfg!(target_os = "macos") {
        return Err(ClipboardError::Unsupported);
    }
    let mut child = pbcopy().spawn()?;
    let mut stdin = child.stdin.take().expect("stdin was requested as a pipe");
    stdin.write_all(text.as_bytes())?;
    // pbcopy writes the pasteboard once its input ends.
    drop(stdin);
    let output = child.wait_with_output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(ClipboardError::Failed {
            status: output.status.to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Never runs pbcopy: a test must not replace what the person has copied.
    #[test]
    fn the_text_goes_to_pbcopy_read_as_utf_8() {
        let command = pbcopy();
        assert_eq!(command.get_program(), PBCOPY);
        assert_eq!(command.get_args().count(), 0);
        let variables: Vec<_> = command.get_envs().collect();
        assert!(variables.contains(&("LC_ALL".as_ref(), Some("en_US.UTF-8".as_ref()))));
        assert!(variables.contains(&("LANG".as_ref(), Some("en_US.UTF-8".as_ref()))));
    }

    // Off macOS only: on macOS this would replace what the person has copied.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn nothing_is_copied_off_macos() {
        let refused = copy_text("anything").unwrap_err();
        assert!(matches!(refused, ClipboardError::Unsupported), "{refused}");
        assert_eq!(refused.to_string(), "copying is only done on macOS");
    }
}
