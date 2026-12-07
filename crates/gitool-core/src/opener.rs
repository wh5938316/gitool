//! Opening a folder in Finder for the person who asked (a session's folder, say).
//!
//! Through macOS's `open`, run by its absolute path: nothing on PATH is involved, and the
//! folder is one argument that no shell parses. Only absolute paths are taken, so a folder
//! can never be read as one of `open`'s options.

use std::path::Path;
use std::process::{Command, Stdio};

const OPEN: &str = "/usr/bin/open";

/// Why a folder could not be opened.
#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("{0} is not a folder")]
    NotAFolder(String),
    #[error("could not run {OPEN}: {0}")]
    Run(#[from] std::io::Error),
    #[error("{OPEN} failed ({status}): {stderr}")]
    Failed { status: String, stderr: String },
}

/// The `open` that shows `folder` in Finder. A folder named like an application (`*.app`)
/// is revealed in its parent instead (`-R`): `open` would launch it rather than show it.
fn open_command(folder: &Path) -> Command {
    let mut command = Command::new(OPEN);
    let launches = folder
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("app"));
    if launches {
        command.arg("-R");
    }
    command
        .arg(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

/// Shows `folder` in a Finder window.
///
/// # Errors
/// Fails when `folder` is not an absolute path to a directory, or `open` cannot be run or
/// reports a failure.
pub fn open_folder(folder: &Path) -> Result<(), OpenError> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(OpenError::NotAFolder(folder.display().to_string()));
    }
    let output = open_command(folder).output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(OpenError::Failed {
            status: output.status.to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Never runs `open`: a test must not put a Finder window in front of anyone.
    #[test]
    fn the_folder_is_one_argument_to_open_by_its_absolute_path() {
        let command = open_command(Path::new("/w/a folder; rm -rf ~"));
        assert_eq!(command.get_program(), OPEN);
        let arguments: Vec<_> = command.get_args().collect();
        assert_eq!(arguments, vec!["/w/a folder; rm -rf ~"]);
    }

    #[test]
    fn an_application_folder_is_revealed_not_launched() {
        let command = open_command(Path::new("/w/Tool.APP"));
        let arguments: Vec<_> = command.get_args().collect();
        assert_eq!(arguments, vec!["-R", "/w/Tool.APP"]);
    }

    #[test]
    fn only_an_absolute_path_to_a_directory_is_opened() {
        assert!(matches!(
            open_folder(Path::new("relative/folder")),
            Err(OpenError::NotAFolder(_))
        ));
        assert!(matches!(
            open_folder(Path::new("/nonexistent/gitool/folder")),
            Err(OpenError::NotAFolder(_))
        ));
        let scratch = crate::testing::scratch();
        let file = scratch.path.join("a-file");
        std::fs::write(&file, "x").unwrap();
        assert!(matches!(open_folder(&file), Err(OpenError::NotAFolder(_))));
    }
}
