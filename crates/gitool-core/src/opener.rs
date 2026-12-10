//! Opening a folder in Finder for the person who asked (a session's folder, say), a pull
//! request in the browser, a session in its agent's desktop app, or a session's resume script
//! in a terminal (`terminal.rs`).
//!
//! Through macOS's `open`, run by its absolute path: nothing on PATH is involved, and the
//! folder is one argument that no shell parses. Only absolute paths are taken, so a folder
//! can never be read as one of `open`'s options.
//!
//! On macOS only. Elsewhere (the core on a Linux machine) every one of these refuses with
//! `OpenError::Unsupported` once its arguments are checked, before anything runs: a program at
//! `/usr/bin/open` there, if there is one, is another program altogether.

use std::path::Path;
use std::process::{Command, Output, Stdio};

use crate::sessions::SessionLink;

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
    /// LaunchServices found no app for the link's scheme (its error -10814). Short: the page
    /// puts it after "Could not open in Claude Desktop: " (or "in the Codex app") in the status
    /// pill, which cuts long text.
    #[error("no app opens {scheme} links (not installed?)")]
    NoApp { scheme: &'static str },
    /// Offline mode (tests and self-tests) opens no app: see [`open_session_link`].
    #[error("nothing is opened in a test")]
    Offline,
    /// Not on macOS: nothing is opened (see the module comment). Never made on macOS.
    #[error("opening a folder, an address or an app is only done on macOS")]
    Unsupported,
}

/// Refuses off macOS, where there is no `open` to run (see the module comment); on macOS it
/// lets everything through. Called after the arguments are checked and right before a
/// program would run, so that the checks are the same on every platform.
///
/// # Errors
/// [`OpenError::Unsupported`] on any other platform.
pub(crate) fn macos_only() -> Result<(), OpenError> {
    if cfg!(target_os = "macos") {
        Ok(())
    } else {
        Err(OpenError::Unsupported)
    }
}

/// Runs `command` (an `open`) once [`macos_only`] lets it.
fn run(command: &mut Command) -> Result<Output, OpenError> {
    macos_only()?;
    Ok(command.output()?)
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
/// Fails when `folder` is not an absolute path to a directory, off macOS, or when `open` cannot
/// be run or reports a failure.
pub fn open_folder(folder: &Path) -> Result<(), OpenError> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(OpenError::NotAFolder(folder.display().to_string()));
    }
    let output = run(&mut open_command(folder))?;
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
/// Fails when `url` is not an https address, off macOS, or when `open` cannot be run or reports
/// a failure.
pub fn open_url(url: &str) -> Result<(), OpenError> {
    let output = run(&mut url_command(url)?)?;
    if output.status.success() {
        Ok(())
    } else {
        Err(OpenError::Failed {
            status: output.status.to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        })
    }
}

/// The `open` that hands a session's link to the app registered for its scheme (`claude://`,
/// `codex://`). Only a [`SessionLink`] is taken (made in the core from a UUID, never any other
/// address), given to `-u` as one argument, as for [`url_command`].
fn session_link_command(link: &SessionLink) -> Command {
    let mut command = Command::new(OPEN);
    command
        .arg("-u")
        .arg(link.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

/// What a failed `open` of `link` means, in words fit for the window. The link and the session
/// id are taken out of `open`'s words first (then nothing in the id can be read as an error
/// code). -10814 is LaunchServices' "no application found" (`kLSApplicationNotFoundErr`):
/// Claude Code's documentation gives `LSOpenURLsWithRole() failed for the URL
/// claude://resume?session=<id> with error -10814` as what `open` prints when Desktop is not
/// there; the same holds for any scheme. Any other failure keeps `open`'s words.
fn link_failure(status: String, stderr: &str, link: &SessionLink) -> OpenError {
    let words = stderr
        .trim()
        .replace(link.as_str(), &format!("the {} link", link.scheme()))
        .replace(link.session_id(), "…");
    if words.contains("-10814") {
        return OpenError::NoApp {
            scheme: link.scheme(),
        };
    }
    OpenError::Failed {
        status,
        stderr: words,
    }
}

/// Has the session's app open it, through its link (see [`SessionLink`] for what is known of
/// each). Returns once `open` has handed the link over, not when the app shows the session. In
/// offline mode (`cargo test`, self-tests) it refuses before running anything: an app coming
/// up in front of whoever is at the machine is never part of a test.
///
/// # Errors
/// Fails in offline mode, off macOS, when `open` cannot be run, when no app opens the link's
/// scheme, or when `open` reports another failure.
pub fn open_session_link(link: &SessionLink) -> Result<(), OpenError> {
    if crate::guard::active() {
        return Err(OpenError::Offline);
    }
    let output = run(&mut session_link_command(link))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(link_failure(
            output.status.to_string(),
            &String::from_utf8_lossy(&output.stderr),
            link,
        ))
    }
}

/// The `open` that gives `script` to the terminal app at `app`: `open -a <app> <script>`, each
/// an absolute path (so neither can be read as an option) and one argument.
fn terminal_command(app: &Path, script: &Path) -> Command {
    let mut command = Command::new(OPEN);
    command
        .arg("-a")
        .arg(app)
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

/// Gives the script `terminal::launch` wrote to the terminal app at `app`, which runs it.
/// Returns once `open` has handed it over. `open`'s words on a failure name the script by its
/// path, which holds nothing of the session (its name is random). Refuses in offline mode, as
/// [`open_session_link`] does.
///
/// # Errors
/// Fails in offline mode, when either path is not absolute, off macOS, when `open` cannot be
/// run, or when it reports a failure.
pub(crate) fn open_in_terminal(app: &Path, script: &Path) -> Result<(), OpenError> {
    if crate::guard::active() {
        return Err(OpenError::Offline);
    }
    if !app.is_absolute() || !script.is_absolute() {
        return Err(OpenError::NotAFolder(app.display().to_string()));
    }
    let output = run(&mut terminal_command(app, script))?;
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

    // Never runs `open`: a test must not bring a terminal up.
    #[test]
    fn a_script_goes_to_the_terminal_by_absolute_paths_one_argument_each() {
        let command = terminal_command(
            Path::new("/Applications/Warp.app"),
            Path::new("/tmp/gitool-resume/resume-0123456789abcdef.command"),
        );
        assert_eq!(command.get_program(), OPEN);
        let arguments: Vec<_> = command.get_args().collect();
        assert_eq!(
            arguments,
            vec![
                "-a",
                "/Applications/Warp.app",
                "/tmp/gitool-resume/resume-0123456789abcdef.command"
            ]
        );
        assert!(matches!(
            open_in_terminal(
                Path::new("/Applications/Warp.app"),
                Path::new("/tmp/gitool-resume/resume-0123456789abcdef.command")
            ),
            Err(OpenError::Offline)
        ));
    }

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

    // Never runs `open` either: a test must not bring Claude Desktop or the Codex app up.
    // Synthetic ids only.
    #[test]
    fn a_session_link_is_one_argument_to_open_by_its_absolute_path() {
        let id = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
        for (link, expected) in [
            (
                SessionLink::claude_desktop(id).unwrap(),
                "claude://resume?session=0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
            ),
            (
                SessionLink::codex_app(id).unwrap(),
                "codex://threads/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
            ),
        ] {
            let command = session_link_command(&link);
            assert_eq!(command.get_program(), OPEN);
            let arguments: Vec<_> = command.get_args().collect();
            assert_eq!(arguments, vec!["-u", expected]);
        }
    }

    #[test]
    fn opening_a_session_link_is_refused_in_a_test() {
        let id = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
        for link in [
            SessionLink::claude_desktop(id).unwrap(),
            SessionLink::codex_app(id).unwrap(),
        ] {
            assert!(matches!(open_session_link(&link), Err(OpenError::Offline)));
        }
    }

    #[test]
    fn a_failed_open_of_a_session_link_says_why_without_the_id() {
        // The last group starts with 10814: only open's own error code may count.
        for id in [
            "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
            "0a1b2c3d-4e5f-4a6b-8c7d-108149e0f1a2",
        ] {
            for link in [
                SessionLink::claude_desktop(id).unwrap(),
                SessionLink::codex_app(id).unwrap(),
            ] {
                let scheme = link.scheme();
                // The documentation's example of `open` with no app for the scheme, id made up.
                let missing = format!(
                    "LSOpenURLsWithRole() failed for the URL {} with error -10814.\n",
                    link.as_str()
                );
                let error = link_failure("exit status: 1".into(), &missing, &link);
                assert!(
                    matches!(error, OpenError::NoApp { scheme: s } if s == scheme),
                    "{error:?}"
                );
                assert_eq!(
                    error.to_string(),
                    format!("no app opens {scheme} links (not installed?)")
                );

                let other = format!(
                    "LSOpenURLsWithRole() failed for the URL {} with error -600.\nsession {id}\n",
                    link.as_str()
                );
                let error = link_failure("exit status: 1".into(), &other, &link);
                let OpenError::Failed { status, stderr } = &error else {
                    panic!("{id} {scheme}: {error:?}");
                };
                assert_eq!(status, "exit status: 1");
                assert_eq!(
                    stderr,
                    &format!(
                        "LSOpenURLsWithRole() failed for the URL the {scheme} link with error -600.\nsession …"
                    )
                );
                assert!(!error.to_string().contains(id));
            }
        }
    }

    // Never runs `open` on macOS (only the gate is asked there); elsewhere every way in is
    // refused before anything runs, after the same checks as on macOS.
    #[test]
    fn nothing_is_opened_off_macos() {
        if cfg!(target_os = "macos") {
            assert!(macos_only().is_ok());
            return;
        }
        assert!(matches!(macos_only(), Err(OpenError::Unsupported)));
        let scratch = crate::testing::scratch();
        assert!(matches!(
            open_folder(&scratch.path),
            Err(OpenError::Unsupported)
        ));
        assert!(matches!(
            open_url("https://github.com/o/r/pull/7"),
            Err(OpenError::Unsupported)
        ));
        assert!(matches!(
            open_url("http://github.com/o/r"),
            Err(OpenError::NotAnAddress(_))
        ));
        assert_eq!(
            OpenError::Unsupported.to_string(),
            "opening a folder, an address or an app is only done on macOS"
        );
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
