//! Opening a folder in Finder for the person who asked (a session's folder, say), a pull
//! request in the browser, or a session in Claude Desktop.
//!
//! Through macOS's `open`, run by its absolute path: nothing on PATH is involved, and the
//! folder is one argument that no shell parses. Only absolute paths are taken, so a folder
//! can never be read as one of `open`'s options.

use std::path::Path;
use std::process::{Command, Stdio};

use crate::sessions::DesktopLink;

const OPEN: &str = "/usr/bin/open";

/// Why a folder or address could not be opened.
#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("{0} is not a folder")]
    NotAFolder(String),
    #[error("{0}")]
    NotAnAddress(String),
    #[error("could not run {OPEN}: {0}")]
    Run(#[from] std::io::Error),
    #[error("{OPEN} failed ({status}): {stderr}")]
    Failed { status: String, stderr: String },
    /// LaunchServices found no app for `claude://` (its error -10814). Short: the page puts it
    /// after "Could not open in Claude Desktop: " in the status pill, which cuts long text.
    #[error("no app opens claude:// links (not installed?)")]
    NoClaudeDesktop,
    /// Offline mode (tests and self-tests) opens no app: see [`open_desktop_link`].
    #[error("nothing is opened in a test")]
    Offline,
}

/// Extensions of folders macOS treats as one item (packages, bundles): `open` hands such a
/// folder to an application (it launches an `.app`, opens an `.xcodeproj` in Xcode) instead
/// of showing what is inside. The usual ones from Apple's own tools and apps; see
/// [`is_package`] for the rest.
const PACKAGE_EXTENSIONS: &[&str] = &[
    // Programs and their parts.
    "app",
    "appex",
    "bundle",
    "component",
    "framework",
    "kext",
    "mdimporter",
    "plugin",
    "prefpane",
    "qlgenerator",
    "saver",
    "service",
    "xpc",
    "wdgt",
    // Xcode.
    "xcodeproj",
    "xcworkspace",
    "xcarchive",
    "xcframework",
    "xcresult",
    "xcappdata",
    "playground",
    "docset",
    // Documents and libraries.
    "rtfd",
    "pages",
    "numbers",
    "key",
    "scptd",
    "workflow",
    "action",
    "photoslibrary",
    "musiclibrary",
    "imovielibrary",
    "fcpbundle",
    "logicx",
    "band",
    "sparsebundle",
];

/// Whether macOS would hand `folder` to an application rather than show it: its extension is
/// a known package extension, or it is laid out as a bundle (`Contents/Info.plist`), which
/// covers bundles of any extension. A folder that merely has a dot in its name (`v1.2`) is
/// shown as a folder.
fn is_package(folder: &Path) -> bool {
    let known = folder
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            PACKAGE_EXTENSIONS
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        });
    known || folder.join("Contents").join("Info.plist").is_file()
}

/// The `open` that shows `folder` in Finder. A package (see [`is_package`]) is revealed in
/// its parent instead (`-R`): `open` would launch or open it rather than show it.
fn open_command(folder: &Path) -> Command {
    let mut command = Command::new(OPEN);
    if is_package(folder) {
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

/// The `open` that shows `url` in the default browser: an https address only (see
/// `github::checked_url`; it starts with `https://`, so it can never be read as an option),
/// given to `-u` so that it is taken as an address even if it also names a file.
fn url_command(url: &str) -> Result<Command, OpenError> {
    let url = crate::github::checked_url(url).map_err(OpenError::NotAnAddress)?;
    let mut command = Command::new(OPEN);
    command
        .arg("-u")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    Ok(command)
}

/// Opens `url` (an https address, a pull request's as gh gave it) in the default browser.
///
/// # Errors
/// Fails when `url` is not an https address, or `open` cannot be run or reports a failure.
pub fn open_url(url: &str) -> Result<(), OpenError> {
    let output = url_command(url)?.output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(OpenError::Failed {
            status: output.status.to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        })
    }
}

/// The `open` that hands a session's Claude Desktop link to the app registered for
/// `claude://`. Only a [`DesktopLink`] is taken (made from a UUID, never any other address),
/// given to `-u` as one argument, as for [`url_command`].
fn desktop_link_command(link: &DesktopLink) -> Command {
    let mut command = Command::new(OPEN);
    command
        .arg("-u")
        .arg(link.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

/// What a failed `open` of `link` means, in words fit for the window. -10814 is LaunchServices'
/// "no application found" (`kLSApplicationNotFoundErr`): Claude Code's documentation gives
/// `LSOpenURLsWithRole() failed for the URL claude://resume?session=<id> with error -10814`
/// as what `open` prints when Desktop is not there. Any other failure keeps `open`'s words,
/// with the link and the session id taken out.
fn desktop_failure(status: String, stderr: &str, link: &DesktopLink) -> OpenError {
    if stderr.contains("-10814") {
        return OpenError::NoClaudeDesktop;
    }
    OpenError::Failed {
        status,
        stderr: stderr
            .trim()
            .replace(link.as_str(), "the claude:// link")
            .replace(link.session_id(), "…"),
    }
}

/// Has Claude Desktop open a session, through its link (see [`DesktopLink`] for what is known
/// of it). Returns once `open` has handed the link over, not when Desktop shows the session.
/// In offline mode (`cargo test`, self-tests) it refuses before running anything: an app
/// coming up in front of whoever is at the machine is never part of a test.
///
/// # Errors
/// Fails in offline mode, when `open` cannot be run, when no app opens `claude://` links, or
/// when `open` reports another failure.
pub fn open_desktop_link(link: &DesktopLink) -> Result<(), OpenError> {
    if crate::guard::active() {
        return Err(OpenError::Offline);
    }
    let output = desktop_link_command(link).output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(desktop_failure(
            output.status.to_string(),
            &String::from_utf8_lossy(&output.stderr),
            link,
        ))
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
    fn every_kind_of_package_is_revealed_and_plain_folders_are_opened() {
        let arguments = |path: &Path| -> Vec<String> {
            open_command(path)
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect()
        };
        for package in [
            "/w/App.xcodeproj",
            "/w/All.XCWorkspace",
            "/w/Kit.framework",
            "/w/Notes.rtfd",
            "/w/Library.photoslibrary",
        ] {
            assert_eq!(
                arguments(Path::new(package)),
                vec!["-R", package],
                "{package}"
            );
        }
        let scratch = crate::testing::scratch();
        // Laid out as a bundle, whatever its name.
        let bundle = scratch.path.join("Something.custom");
        std::fs::create_dir_all(bundle.join("Contents")).unwrap();
        std::fs::write(bundle.join("Contents/Info.plist"), "<plist/>").unwrap();
        assert_eq!(arguments(&bundle)[0], "-R");
        for plain in [
            scratch.path.join("v1.2"),
            scratch.path.join("my.project"),
            scratch.path.join("app"),
        ] {
            std::fs::create_dir_all(&plain).unwrap();
            assert_eq!(
                arguments(&plain),
                vec![plain.display().to_string()],
                "{plain:?}"
            );
        }
    }

    // Never runs `open` either: a test must not open a browser.
    #[test]
    fn only_an_https_address_is_opened_and_as_one_argument() {
        let command = url_command("https://github.com/o/r/pull/7").unwrap();
        assert_eq!(command.get_program(), OPEN);
        let arguments: Vec<_> = command.get_args().collect();
        assert_eq!(arguments, vec!["-u", "https://github.com/o/r/pull/7"]);
        for refused in [
            "http://github.com/o/r",
            "file:///etc",
            "-a Calculator",
            "/Applications/Calculator.app",
        ] {
            assert!(
                matches!(url_command(refused), Err(OpenError::NotAnAddress(_))),
                "{refused}"
            );
        }
    }

    // Never runs `open` either: a test must not bring Claude Desktop up. Synthetic ids only.
    #[test]
    fn a_desktop_link_is_one_argument_to_open_by_its_absolute_path() {
        let link = DesktopLink::for_session("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d").unwrap();
        let command = desktop_link_command(&link);
        assert_eq!(command.get_program(), OPEN);
        let arguments: Vec<_> = command.get_args().collect();
        assert_eq!(
            arguments,
            vec![
                "-u",
                "claude://resume?session=0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
            ]
        );
    }

    #[test]
    fn opening_a_desktop_link_is_refused_in_a_test() {
        let link = DesktopLink::for_session("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d").unwrap();
        assert!(matches!(open_desktop_link(&link), Err(OpenError::Offline)));
    }

    #[test]
    fn a_failed_open_of_a_desktop_link_says_why_without_the_id() {
        let id = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
        let link = DesktopLink::for_session(id).unwrap();
        // The documentation's example of `open` with no app for claude://, id made up.
        let missing = format!(
            "LSOpenURLsWithRole() failed for the URL claude://resume?session={id} with error -10814.\n"
        );
        let error = desktop_failure("exit status: 1".into(), &missing, &link);
        assert!(matches!(error, OpenError::NoClaudeDesktop));
        assert!(!error.to_string().contains(id));
        assert!(error.to_string().contains("claude://"));

        let other = format!(
            "LSOpenURLsWithRole() failed for the URL claude://resume?session={id} with error -600.\nsession {id}\n"
        );
        let error = desktop_failure("exit status: 1".into(), &other, &link);
        let OpenError::Failed { status, stderr } = &error else {
            panic!("{error:?}");
        };
        assert_eq!(status, "exit status: 1");
        assert_eq!(
            stderr,
            "LSOpenURLsWithRole() failed for the URL the claude:// link with error -600.\nsession …"
        );
        assert!(!error.to_string().contains(id));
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
