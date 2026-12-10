//! In-app updates, everything but the downloading and installing itself (the shell does those
//! with Tauri's updater plugin): whether this build may update itself at all, whether its bundle
//! can be replaced, the states an update goes through and which step may follow which, when to
//! check, and the setting that turns automatic checks off.
//!
//! Two guarantees are made here by construction. **Never from an unbundled binary**: the
//! updater replaces the folder it thinks the app is in, which for a binary outside a `.app`
//! (`target/release/gitool`) would be the binary's whole folder; a [`Target`] only exists for
//! an executable inside `<name>.app/Contents/MacOS/`, in a release build (one that knows its
//! repository) that carries the update key, outside tests and self-tests. **Never with the
//! administrator password**: the plugin asks for it (AppleScript "with administrator
//! privileges") when moving the bundle is denied, so the shell only installs with a
//! [`Replaceable`], made by [`can_replace`] after checking that the bundle and its folder can be
//! written, are not on a read-only volume and are not translocated. `access(2)` and a test file
//! cannot see everything macOS may deny (App Management, a race with whoever changes the
//! permissions in between), so this narrows the case, it does not rule it out.
//!
//! Nothing here touches the network or the app bundle: [`can_replace`] creates and removes one
//! empty folder beside the bundle and nothing else.

use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::operations::Operation;

/// The setting that turns automatic checks off (`"off"`); absent or anything else is on.
pub const AUTO_CHECK_SETTING: &str = "update.autoCheck";

/// How long after launch the first automatic check waits: startup has its own work to do.
pub const FIRST_CHECK_AFTER: Duration = Duration::from_secs(60);
/// How often automatic checks run after that.
pub const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Why this build does not update itself. The page words each one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Ineligible {
    /// Built on someone's machine, not by the release workflow: it does not know which
    /// repository's releases are its own.
    LocalBuild,
    /// A release build without the update key: its releases carry no update files.
    NotConfigured,
    /// The executable is not inside an app bundle (run from `target/release`, say).
    NotInAppBundle,
    /// Tests and self-tests: nothing is checked, downloaded or installed.
    Offline,
}

/// Why the bundle cannot be replaced, though an update exists. The page words each one and
/// offers the release page instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum CannotReplace {
    /// macOS runs the app from a hidden, read-only copy (App Translocation): it was opened
    /// where it was downloaded, without being moved to Applications first.
    Translocated,
    /// The app is on a read-only volume (run from the disk image, say).
    ReadOnlyVolume,
    /// This user may not change the app or the folder it is in.
    NotWritable,
}

/// A GitHub repository, `owner/name`, as the release workflow builds it in (`github.repository`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Repository(String);

impl Repository {
    /// `owner/name` with GitHub's characters; anything else is `None`.
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        let (owner, repository) = name.split_once('/')?;
        let owner_ok = !owner.is_empty()
            && owner.len() <= 39
            && !owner.starts_with('-')
            && owner
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-');
        let repository_ok = !repository.is_empty()
            && repository.len() <= 100
            && repository != "."
            && repository != ".."
            && repository
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
        (owner_ok && repository_ok).then(|| Self(name.to_owned()))
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Where the newest release's latest.json is: GitHub sends `releases/latest/download/<file>`
    /// to the file of the release marked latest.
    #[must_use]
    pub fn manifest_url(&self) -> String {
        format!(
            "https://github.com/{}/releases/latest/download/latest.json",
            self.0
        )
    }

    /// The page of the newest release, for downloading it by hand.
    #[must_use]
    pub fn release_page(&self) -> String {
        format!("https://github.com/{}/releases/latest", self.0)
    }
}

/// An app that may update itself: a release build that knows its repository and carries the
/// update key, running from inside an app bundle, outside tests. Only [`eligibility`] makes
/// one; the shell gives the updater [`Target::executable`] and installs only into
/// [`Target::bundle`], so the two cannot disagree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    repository: Repository,
    bundle: PathBuf,
    executable: PathBuf,
}

impl Target {
    #[must_use]
    pub fn repository(&self) -> &Repository {
        &self.repository
    }

    /// The `.app` folder the update replaces.
    #[must_use]
    pub fn bundle(&self) -> &Path {
        &self.bundle
    }

    /// The executable inside it, as the updater is told (it works the bundle out from it the
    /// same way).
    #[must_use]
    pub fn executable(&self) -> &Path {
        &self.executable
    }
}

/// The `.app` folder `executable` is the program of (`<name>.app/Contents/MacOS/<program>`),
/// if it is one. Every part must be a plain name: no `..`, no root in their place.
#[must_use]
pub fn bundle_of(executable: &Path) -> Option<PathBuf> {
    let mut parts = executable.components().rev();
    let program = parts.next()?;
    let macos = parts.next()?;
    let contents = parts.next()?;
    let app = parts.next()?;
    let normal = |part: Component<'_>, name: Option<&str>| match part {
        Component::Normal(text) => name.is_none_or(|name| text == name),
        _ => false,
    };
    let is_app = matches!(app, Component::Normal(text)
        if Path::new(text).extension().is_some_and(|extension| extension == "app")
            && text.len() > ".app".len());
    if !executable.is_absolute()
        || !normal(program, None)
        || !normal(macos, Some("MacOS"))
        || !normal(contents, Some("Contents"))
        || !is_app
        || executable
            .components()
            .any(|part| part == Component::ParentDir)
    {
        return None;
    }
    executable.ancestors().nth(3).map(Path::to_path_buf)
}

/// Whether this process may update itself, and from where. `repository` is what the release
/// workflow built in (absent in a local build), `configured` whether the update key is in the
/// app's configuration, `executable` this process's program (resolved, no symbolic links),
/// `offline` whether this is a test or a self-test. Offline wins over everything, so that a
/// self-test of a real release bundle checks nothing. App bundles are macOS's: off macOS no
/// executable is in one, whatever its path looks like, so nothing there updates itself this
/// way.
///
/// # Errors
/// Says why not, in this order: offline, local build, not configured, not in an app bundle
/// (always, off macOS).
pub fn eligibility(
    repository: Option<&str>,
    configured: bool,
    executable: &Path,
    offline: bool,
) -> Result<Target, Ineligible> {
    if offline {
        return Err(Ineligible::Offline);
    }
    let repository = repository
        .and_then(Repository::parse)
        .ok_or(Ineligible::LocalBuild)?;
    if !configured {
        return Err(Ineligible::NotConfigured);
    }
    // Not a reason of its own: `Ineligible` is what the page words, and the page only ever
    // runs on macOS.
    let bundle = bundle_of(executable)
        .filter(|_| cfg!(target_os = "macos"))
        .ok_or(Ineligible::NotInAppBundle)?;
    Ok(Target {
        repository,
        bundle,
        executable: executable.to_path_buf(),
    })
}

/// A bundle found replaceable just now (see [`can_replace`]). The shell installs only with one.
#[derive(Debug)]
pub struct Replaceable<'a> {
    target: &'a Target,
}

impl Replaceable<'_> {
    #[must_use]
    pub fn target(&self) -> &Target {
        self.target
    }
}

/// Whether the updater can move a new bundle into `target`'s place without asking for the
/// administrator password: not translocated, not on a read-only volume, and this user may
/// write the bundle and the folder it is in (checked with `access(2)` and by creating and
/// removing an empty folder there, which also sees ACLs and locked folders).
///
/// # Errors
/// Says why not.
pub fn can_replace(target: &Target) -> Result<Replaceable<'_>, CannotReplace> {
    let bundle = target.bundle();
    if is_translocated(bundle) {
        return Err(CannotReplace::Translocated);
    }
    let Some(folder) = bundle.parent() else {
        return Err(CannotReplace::NotWritable);
    };
    if read_only_volume(bundle) {
        return Err(CannotReplace::ReadOnlyVolume);
    }
    let writable = |path: &Path| rustix::fs::access(path, rustix::fs::Access::WRITE_OK).is_ok();
    if !writable(bundle) || !writable(folder) || !can_create_in(folder) {
        return Err(CannotReplace::NotWritable);
    }
    Ok(Replaceable { target })
}

/// macOS's App Translocation runs a quarantined app opened from where it was downloaded from
/// a random read-only mount under `/private/var/folders/…/AppTranslocation/`.
fn is_translocated(bundle: &Path) -> bool {
    bundle
        .components()
        .any(|part| part == Component::Normal("AppTranslocation".as_ref()))
}

fn read_only_volume(path: &Path) -> bool {
    rustix::fs::statvfs(path)
        .is_ok_and(|stats| stats.f_flag.contains(rustix::fs::StatVfsMountFlags::RDONLY))
}

/// Creates and removes an empty folder in `folder`: what the updater does there (its temporary
/// folders) when the system temporary folder is on another volume.
fn can_create_in(folder: &Path) -> bool {
    let probe = folder.join(format!(".gitool-update-probe-{}", std::process::id()));
    match std::fs::create_dir(&probe) {
        Ok(()) => std::fs::remove_dir(&probe).is_ok(),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            std::fs::remove_dir(&probe).is_ok()
        }
        Err(_) => false,
    }
}

/// Whether `offered` is a newer release than `current`: both `MAJOR.MINOR.PATCH` with digits
/// (what releases are made with); anything else is never newer, so nothing odd is installed.
#[must_use]
pub fn is_newer(current: &str, offered: &str) -> bool {
    match (parse_version(current), parse_version(offered)) {
        (Some(current), Some(offered)) => offered > current,
        _ => false,
    }
}

fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.split('.');
    let mut next = || {
        let part = parts.next()?;
        let digits = !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
        let leading_zero = part.len() > 1 && part.starts_with('0');
        if digits && !leading_zero {
            part.parse().ok()
        } else {
            None
        }
    };
    let version = (next()?, next()?, next()?);
    parts.next().is_none().then_some(version)
}

/// A newer release, as its latest.json describes it. `notes` is free text written by whoever
/// made the release (commit subjects): shown as plain text, never as markup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateRelease {
    pub version: String,
    pub notes: Option<String>,
    /// When it was published, RFC 3339, if latest.json says.
    pub date: Option<String>,
}

/// Which step failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum UpdateStep {
    Check,
    Download,
    Install,
}

/// Why a step failed, as a code the page words; the error's own text is `detail`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum UpdateFailReason {
    /// No connection, a timeout, a server error.
    Network,
    /// No latest.json where the newest release should have one.
    NoManifest,
    /// latest.json or the download is not what the updater understands.
    BadManifest,
    /// The download's signature does not match the key this app was built with.
    BadSignature,
    /// The new bundle could not be moved into place.
    Install,
    /// Anything else.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateFailure {
    pub step: UpdateStep,
    pub reason: UpdateFailReason,
    /// The error as the updater said it, for the tooltip; may be empty.
    pub detail: String,
}

/// Where updating stands. The page draws exactly this; it changes only through [`apply`]
/// (and, in self-tests, by being set whole).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum UpdateState {
    /// This build does not update itself.
    Disabled {
        reason: Ineligible,
    },
    /// Nothing checked yet in this launch.
    Idle,
    Checking,
    /// The last check found nothing newer, at `checked_at` (ms since 1970).
    UpToDate {
        #[ts(type = "number")]
        checked_at: i64,
    },
    /// A newer release, not downloaded yet.
    Available {
        release: UpdateRelease,
    },
    /// `received` of `total` bytes (`total` when the server said).
    Downloading {
        release: UpdateRelease,
        #[ts(type = "number")]
        received: u64,
        #[ts(type = "number | null")]
        total: Option<u64>,
    },
    /// Downloaded; the signature is being checked.
    Verifying {
        release: UpdateRelease,
    },
    /// Downloaded and checked: installed when the person restarts.
    Ready {
        release: UpdateRelease,
    },
    /// Being moved into place; the app restarts next.
    Installing {
        release: UpdateRelease,
    },
    /// A step failed; `release` is the update it was for, if one was found.
    Failed {
        failure: UpdateFailure,
        release: Option<UpdateRelease>,
    },
    /// A newer release exists, but this copy of the app cannot be replaced.
    CannotReplace {
        reason: CannotReplace,
        release: UpdateRelease,
    },
}

/// What Settings shows about this build and its updates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateInfo {
    /// The app's version.
    pub version: String,
    /// The commit the release workflow built from; `None` in a local build.
    pub commit: Option<String>,
    /// That commit's date, RFC 3339.
    pub built: Option<String>,
    /// Whether updates are checked for by themselves.
    pub auto_check: bool,
    /// Whether there is a release page to send the person to (the build knows its repository).
    pub release_page: bool,
    pub state: UpdateState,
}

/// What happened, fed to [`apply`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    CheckStarted,
    Found(UpdateRelease),
    NothingNewer { at: i64 },
    DownloadStarted,
    Progress { received: u64, total: Option<u64> },
    Downloaded,
    Verified,
    InstallStarted,
    Unreplaceable(CannotReplace),
    Failed(UpdateFailure),
}

impl UpdateState {
    /// The newer release this state is about, if any.
    #[must_use]
    pub fn release(&self) -> Option<&UpdateRelease> {
        match self {
            Self::Available { release }
            | Self::Downloading { release, .. }
            | Self::Verifying { release }
            | Self::Ready { release }
            | Self::Installing { release }
            | Self::CannotReplace { release, .. } => Some(release),
            Self::Failed { release, .. } => release.as_ref(),
            Self::Disabled { .. } | Self::Idle | Self::Checking | Self::UpToDate { .. } => None,
        }
    }

    /// Whether a check may start now: not while one runs, while downloading or installing, and
    /// not once an update is ready (it is the one installed on restart; the next launch checks
    /// again).
    #[must_use]
    pub fn may_check(&self) -> bool {
        matches!(
            self,
            Self::Idle
                | Self::UpToDate { .. }
                | Self::Available { .. }
                | Self::Failed { .. }
                | Self::CannotReplace { .. }
        )
    }

    /// Whether an automatic check runs from this state: as [`Self::may_check`], but not when the
    /// last one found an update this copy cannot install (it would only find it again).
    #[must_use]
    pub fn checks_by_itself(&self) -> bool {
        self.may_check() && !matches!(self, Self::CannotReplace { .. })
    }
}

/// The state after `event`, or `None` when the event does not belong in `state` (a progress
/// report after a failure, a second check while one runs): the caller keeps the state it had.
#[must_use]
pub fn apply(state: &UpdateState, event: Event) -> Option<UpdateState> {
    use UpdateState as S;
    Some(match (state, event) {
        (state, Event::CheckStarted) if state.may_check() => S::Checking,
        (S::Checking, Event::Found(release)) => S::Available { release },
        (S::Checking, Event::NothingNewer { at }) => S::UpToDate { checked_at: at },
        (S::Checking | S::Available { .. } | S::Ready { .. }, Event::Unreplaceable(reason)) => {
            S::CannotReplace {
                reason,
                release: state.release()?.clone(),
            }
        }
        (S::Available { release }, Event::DownloadStarted) => S::Downloading {
            release: release.clone(),
            received: 0,
            total: None,
        },
        (
            S::Failed {
                failure,
                release: Some(release),
            },
            Event::DownloadStarted,
        ) if failure.step != UpdateStep::Check => S::Downloading {
            release: release.clone(),
            received: 0,
            total: None,
        },
        (S::Downloading { release, .. }, Event::Progress { received, total }) => S::Downloading {
            release: release.clone(),
            received,
            total,
        },
        (S::Downloading { release, .. }, Event::Downloaded) => S::Verifying {
            release: release.clone(),
        },
        (S::Verifying { release }, Event::Verified) => S::Ready {
            release: release.clone(),
        },
        (S::Ready { release }, Event::InstallStarted) => S::Installing {
            release: release.clone(),
        },
        (S::Checking, Event::Failed(failure)) if failure.step == UpdateStep::Check => S::Failed {
            failure,
            release: None,
        },
        (S::Downloading { release, .. } | S::Verifying { release }, Event::Failed(failure))
            if failure.step == UpdateStep::Download =>
        {
            S::Failed {
                failure,
                release: Some(release.clone()),
            }
        }
        (S::Installing { release }, Event::Failed(failure))
            if failure.step == UpdateStep::Install =>
        {
            S::Failed {
                failure,
                release: Some(release.clone()),
            }
        }
        _ => return None,
    })
}

/// When the next automatic check is due (ms since 1970): [`FIRST_CHECK_AFTER`] after
/// `started`, then [`CHECK_EVERY`] after the last check finished. `None` with automatic checks
/// off.
#[must_use]
pub fn next_check(started: i64, last_finished: Option<i64>, auto: bool) -> Option<i64> {
    if !auto {
        return None;
    }
    let after = |at: i64, wait: Duration| at.saturating_add(millis(wait));
    Some(match last_finished {
        None => after(started, FIRST_CHECK_AFTER),
        Some(at) => after(at, CHECK_EVERY),
    })
}

fn millis(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

/// Whether automatic checks are on, from the setting's stored value (absent: on).
#[must_use]
pub fn auto_check_from(value: Option<&str>) -> bool {
    value != Some("off")
}

/// The value stored for automatic checks on or off (`None`: back to the default, on).
#[must_use]
pub fn auto_check_value(on: bool) -> Option<&'static str> {
    if on { None } else { Some("off") }
}

/// An operation that changes a repository, as the restart names what it waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RunningOperation {
    Fetch,
    Pull,
    Push,
    Merge,
    OpenPullRequest,
    Stage,
    Unstage,
    Commit,
}

impl RunningOperation {
    #[must_use]
    pub fn of(operation: &Operation) -> Self {
        match operation {
            Operation::Fetch => Self::Fetch,
            Operation::Pull { .. } => Self::Pull,
            Operation::Push { .. } => Self::Push,
            Operation::Merge { .. } => Self::Merge,
            Operation::OpenPullRequest { .. } => Self::OpenPullRequest,
            Operation::Stage { .. } => Self::Stage,
            Operation::Unstage { .. } => Self::Unstage,
            Operation::Commit { .. } => Self::Commit,
        }
    }
}

/// What asking to restart into the update did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum RestartAnswer {
    /// Installing; the app quits and starts again (the page may not hear this).
    Restarting,
    /// Not now: these operations are running and would be cut off.
    Busy { operations: Vec<RunningOperation> },
    /// No update is ready.
    NotReady,
    /// The bundle cannot be replaced after all (the state says why).
    CannotReplace,
    /// Installing failed; the state says why, the app keeps running.
    Failed,
    /// Self-test: everything a restart checks passed; nothing was installed or restarted.
    Rehearsed,
}

/// What a self-test has the offline updater do instead of asking the network: what the next
/// check finds, and how the next download ends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Rehearsal {
    pub check: RehearsedCheck,
    pub download: RehearsedDownload,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum RehearsedCheck {
    NothingNewer,
    Found {
        release: UpdateRelease,
    },
    Fails {
        reason: UpdateFailReason,
        detail: String,
    },
    /// The update is found but this copy "cannot be replaced" for `reason`.
    Unreplaceable {
        release: UpdateRelease,
        reason: CannotReplace,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum RehearsedDownload {
    /// `total` bytes in `chunks` equal steps, then a good signature.
    Completes {
        #[ts(type = "number")]
        total: u64,
        chunks: u32,
    },
    Fails {
        reason: UpdateFailReason,
        detail: String,
    },
}

impl Default for Rehearsal {
    fn default() -> Self {
        Self {
            check: RehearsedCheck::NothingNewer,
            download: RehearsedDownload::Completes {
                total: 1,
                chunks: 1,
            },
        }
    }
}

impl Rehearsal {
    /// The events a rehearsed check ends with, after `CheckStarted`.
    #[must_use]
    pub fn check_events(&self, now: i64) -> Vec<Event> {
        match &self.check {
            RehearsedCheck::NothingNewer => vec![Event::NothingNewer { at: now }],
            RehearsedCheck::Found { release } => vec![Event::Found(release.clone())],
            RehearsedCheck::Fails { reason, detail } => vec![Event::Failed(UpdateFailure {
                step: UpdateStep::Check,
                reason: *reason,
                detail: detail.clone(),
            })],
            RehearsedCheck::Unreplaceable { release, reason } => {
                vec![Event::Found(release.clone()), Event::Unreplaceable(*reason)]
            }
        }
    }

    /// The events a rehearsed download goes through, after `DownloadStarted`.
    #[must_use]
    pub fn download_events(&self) -> Vec<Event> {
        match &self.download {
            RehearsedDownload::Completes { total, chunks } => {
                let chunks = u64::from((*chunks).max(1));
                let mut events: Vec<Event> = (1..=chunks)
                    .map(|n| Event::Progress {
                        received: total * n / chunks,
                        total: Some(*total),
                    })
                    .collect();
                events.extend([Event::Downloaded, Event::Verified]);
                events
            }
            RehearsedDownload::Fails { reason, detail } => vec![Event::Failed(UpdateFailure {
                step: UpdateStep::Download,
                reason: *reason,
                detail: detail.clone(),
            })],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use crate::testing::scratch;

    fn release(version: &str) -> UpdateRelease {
        UpdateRelease {
            version: version.into(),
            notes: Some("Changes since v1.0.0:\n\n- something".into()),
            date: None,
        }
    }

    fn failure(step: UpdateStep) -> UpdateFailure {
        UpdateFailure {
            step,
            reason: UpdateFailReason::Network,
            detail: "timed out".into(),
        }
    }

    const APP: &str = "/Applications/gitool.app/Contents/MacOS/gitool";

    #[test]
    fn only_a_program_inside_an_app_bundle_has_a_bundle() {
        assert_eq!(
            bundle_of(Path::new(APP)),
            Some(PathBuf::from("/Applications/gitool.app"))
        );
        for path in [
            "/repo/target/release/gitool",
            "/Applications/gitool/Contents/MacOS/gitool",
            "/Applications/.app/Contents/MacOS/gitool",
            "/Applications/gitool.app/Contents/Resources/gitool",
            "/Applications/gitool.app/MacOS/gitool",
            "gitool.app/Contents/MacOS/gitool",
            "/x/../gitool.app/Contents/MacOS/gitool",
            "/gitool.app/Contents/MacOS/..",
            "/Contents/MacOS/gitool",
            "/",
        ] {
            assert_eq!(bundle_of(Path::new(path)), None, "{path}");
        }
    }

    #[test]
    fn eligibility_needs_a_release_build_with_the_key_in_a_bundle_and_not_offline() {
        let app = Path::new(APP);
        if cfg!(target_os = "macos") {
            let target = eligibility(Some("someone/something"), true, app, false).unwrap();
            assert_eq!(target.bundle(), Path::new("/Applications/gitool.app"));
            assert_eq!(target.executable(), app);
            assert_eq!(
                target.repository().manifest_url(),
                "https://github.com/someone/something/releases/latest/download/latest.json"
            );
            assert_eq!(
                target.repository().release_page(),
                "https://github.com/someone/something/releases/latest"
            );
        } else {
            // No app bundles off macOS, whatever the path looks like.
            assert_eq!(
                eligibility(Some("someone/something"), true, app, false),
                Err(Ineligible::NotInAppBundle)
            );
        }
        let unbundled = Path::new("/repo/target/release/gitool");
        let cases = [
            (
                Some("someone/something"),
                true,
                app,
                true,
                Ineligible::Offline,
            ),
            (None, false, unbundled, true, Ineligible::Offline),
            (None, true, app, false, Ineligible::LocalBuild),
            (Some(""), true, app, false, Ineligible::LocalBuild),
            (Some("not a repo"), true, app, false, Ineligible::LocalBuild),
            (
                Some("someone/something"),
                false,
                app,
                false,
                Ineligible::NotConfigured,
            ),
            (
                Some("someone/something"),
                true,
                unbundled,
                false,
                Ineligible::NotInAppBundle,
            ),
        ];
        for (repository, configured, executable, offline, reason) in cases {
            assert_eq!(
                eligibility(repository, configured, executable, offline),
                Err(reason),
                "{repository:?} {configured} {executable:?} {offline}"
            );
        }
    }

    #[test]
    fn a_repository_is_owner_and_name_only() {
        for good in ["someone/something", "a-b/c.d_e", "A1/x"] {
            assert!(Repository::parse(good).is_some(), "{good}");
        }
        for bad in [
            "someone", "a/b/c", "-a/b", "a/..", "a/.", "a/b c", "", "/b", "a/", "a/b?x", "a/b#x",
        ] {
            assert!(Repository::parse(bad).is_none(), "{bad}");
        }
    }

    // This and the next need a `Target`, which only exists on macOS (see `eligibility`).
    #[cfg(target_os = "macos")]
    #[test]
    fn a_writable_bundle_can_be_replaced_and_a_locked_one_cannot() {
        use std::os::unix::fs::PermissionsExt;
        let scratch = scratch();
        let folder = scratch.path.join("Apps");
        let program = folder.join("gitool.app/Contents/MacOS/gitool");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, "").unwrap();
        let target = eligibility(Some("someone/something"), true, &program, false).unwrap();
        assert_eq!(can_replace(&target).unwrap().target(), &target);
        // The probe leaves nothing behind.
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        let permissions = |mode| std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(&folder, permissions(0o555)).unwrap();
        let locked_folder = can_replace(&target).map(|_| ());
        std::fs::set_permissions(&folder, permissions(0o755)).unwrap();
        std::fs::set_permissions(target.bundle(), permissions(0o555)).unwrap();
        let locked_bundle = can_replace(&target).map(|_| ());
        std::fs::set_permissions(target.bundle(), permissions(0o755)).unwrap();
        assert_eq!(locked_folder, Err(CannotReplace::NotWritable));
        assert_eq!(locked_bundle, Err(CannotReplace::NotWritable));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_translocated_bundle_cannot_be_replaced() {
        let program = Path::new(
            "/private/var/folders/xx/T/AppTranslocation/0000/d/gitool.app/Contents/MacOS/gitool",
        );
        let target = eligibility(Some("someone/something"), true, program, false).unwrap();
        assert_eq!(
            can_replace(&target).map(|_| ()),
            Err(CannotReplace::Translocated)
        );
    }

    #[test]
    fn only_a_higher_release_version_is_newer() {
        assert!(is_newer("1.2.3", "1.2.4"));
        assert!(is_newer("1.2.3", "1.10.0"));
        assert!(is_newer("1.9.9", "2.0.0"));
        assert!(!is_newer("1.2.3", "1.2.3"));
        assert!(!is_newer("1.2.3", "1.2.2"));
        for odd in [
            "1.2",
            "1.2.3.4",
            "1.2.3-beta",
            "01.2.3",
            "v1.2.4",
            "",
            "1..3",
            "a.b.c",
        ] {
            assert!(!is_newer("1.2.3", odd), "{odd}");
            assert!(!is_newer(odd, "9.9.9"), "{odd}");
        }
    }

    #[test]
    fn an_update_goes_from_check_to_ready_and_on_to_installing() {
        let mut state = UpdateState::Idle;
        let events = [
            Event::CheckStarted,
            Event::Found(release("1.1.0")),
            Event::DownloadStarted,
            Event::Progress {
                received: 10,
                total: Some(20),
            },
            Event::Progress {
                received: 20,
                total: Some(20),
            },
            Event::Downloaded,
            Event::Verified,
            Event::InstallStarted,
        ];
        let mut seen = Vec::new();
        for event in events {
            state =
                apply(&state, event.clone()).unwrap_or_else(|| panic!("{event:?} in {state:?}"));
            seen.push(state.clone());
        }
        assert_eq!(
            seen[3],
            UpdateState::Downloading {
                release: release("1.1.0"),
                received: 10,
                total: Some(20)
            }
        );
        assert_eq!(
            seen[6],
            UpdateState::Ready {
                release: release("1.1.0")
            }
        );
        assert_eq!(
            state,
            UpdateState::Installing {
                release: release("1.1.0")
            }
        );
    }

    #[test]
    fn events_out_of_place_change_nothing() {
        let ready = UpdateState::Ready {
            release: release("1.1.0"),
        };
        let disabled = UpdateState::Disabled {
            reason: Ineligible::LocalBuild,
        };
        let downloading = UpdateState::Downloading {
            release: release("1.1.0"),
            received: 1,
            total: None,
        };
        // No check while one runs, while downloading, once ready, or in a build without updates.
        for state in [&UpdateState::Checking, &downloading, &ready, &disabled] {
            assert_eq!(apply(state, Event::CheckStarted), None, "{state:?}");
        }
        assert_eq!(
            apply(&UpdateState::Idle, Event::Found(release("1.1.0"))),
            None
        );
        assert_eq!(apply(&UpdateState::Idle, Event::Verified), None);
        assert_eq!(apply(&ready, Event::DownloadStarted), None);
        assert_eq!(
            apply(&ready, Event::Failed(failure(UpdateStep::Download))),
            None
        );
        assert_eq!(apply(&downloading, Event::InstallStarted), None);
        // A failure of another step than the one under way does not count.
        assert_eq!(
            apply(
                &UpdateState::Checking,
                Event::Failed(failure(UpdateStep::Install))
            ),
            None
        );
        assert_eq!(
            apply(&disabled, Event::Unreplaceable(CannotReplace::Translocated)),
            None
        );
    }

    #[test]
    fn a_failure_keeps_the_release_it_was_for_and_a_retry_downloads_it_again() {
        let failed = apply(
            &UpdateState::Downloading {
                release: release("1.1.0"),
                received: 3,
                total: Some(9),
            },
            Event::Failed(failure(UpdateStep::Download)),
        )
        .unwrap();
        assert_eq!(failed.release(), Some(&release("1.1.0")));
        assert!(matches!(
            apply(&failed, Event::DownloadStarted),
            Some(UpdateState::Downloading { received: 0, .. })
        ));
        // A failed check has nothing to download; it checks again.
        let check_failed = apply(
            &UpdateState::Checking,
            Event::Failed(failure(UpdateStep::Check)),
        )
        .unwrap();
        assert_eq!(apply(&check_failed, Event::DownloadStarted), None);
        assert_eq!(
            apply(&check_failed, Event::CheckStarted),
            Some(UpdateState::Checking)
        );
    }

    #[test]
    fn an_update_this_copy_cannot_install_is_said_and_not_checked_for_by_itself() {
        let available = UpdateState::Available {
            release: release("1.1.0"),
        };
        let cannot = apply(
            &available,
            Event::Unreplaceable(CannotReplace::ReadOnlyVolume),
        )
        .unwrap();
        assert_eq!(
            cannot,
            UpdateState::CannotReplace {
                reason: CannotReplace::ReadOnlyVolume,
                release: release("1.1.0")
            }
        );
        assert!(cannot.may_check());
        assert!(!cannot.checks_by_itself());
        // Found unreplaceable while still checking: there is no release yet to name.
        assert_eq!(
            apply(
                &UpdateState::Checking,
                Event::Unreplaceable(CannotReplace::Translocated)
            ),
            None
        );
    }

    #[test]
    fn checks_are_due_a_minute_after_launch_then_every_six_hours_unless_turned_off() {
        let started = 1_000_000;
        assert_eq!(next_check(started, None, true), Some(started + 60_000));
        assert_eq!(
            next_check(started, Some(5_000_000), true),
            Some(5_000_000 + 6 * 3_600_000)
        );
        assert_eq!(next_check(started, None, false), None);
        assert_eq!(next_check(started, Some(5_000_000), false), None);
        assert_eq!(next_check(i64::MAX, None, true), Some(i64::MAX));
    }

    #[test]
    fn automatic_checks_are_on_unless_turned_off() {
        assert!(auto_check_from(None));
        assert!(auto_check_from(Some("on")));
        assert!(!auto_check_from(Some("off")));
        assert!(auto_check_from(auto_check_value(true)));
        assert!(!auto_check_from(auto_check_value(false)));
    }

    #[test]
    fn a_rehearsal_goes_through_the_same_steps() {
        let rehearsal = Rehearsal {
            check: RehearsedCheck::Found {
                release: release("1.1.0"),
            },
            download: RehearsedDownload::Completes {
                total: 10,
                chunks: 3,
            },
        };
        let mut state = UpdateState::Idle;
        let events = std::iter::once(Event::CheckStarted)
            .chain(rehearsal.check_events(5))
            .chain([Event::DownloadStarted])
            .chain(rehearsal.download_events());
        let mut received = Vec::new();
        for event in events {
            state = apply(&state, event).unwrap();
            if let UpdateState::Downloading { received: now, .. } = state {
                received.push(now);
            }
        }
        assert_eq!(received, [0, 3, 6, 10]);
        assert_eq!(
            state,
            UpdateState::Ready {
                release: release("1.1.0")
            }
        );
        let unreplaceable = Rehearsal {
            check: RehearsedCheck::Unreplaceable {
                release: release("1.1.0"),
                reason: CannotReplace::Translocated,
            },
            ..Rehearsal::default()
        };
        let state = unreplaceable
            .check_events(5)
            .into_iter()
            .try_fold(UpdateState::Checking, |state, event| apply(&state, event));
        assert!(matches!(state, Some(UpdateState::CannotReplace { .. })));
    }

    #[test]
    fn states_reach_the_page_tagged_and_in_camel_case() {
        let state = UpdateState::UpToDate { checked_at: 7 };
        assert_eq!(
            serde_json::to_value(&state).unwrap(),
            serde_json::json!({ "state": "upToDate", "checkedAt": 7 })
        );
        let state = UpdateState::Disabled {
            reason: Ineligible::NotInAppBundle,
        };
        assert_eq!(
            serde_json::to_value(&state).unwrap(),
            serde_json::json!({ "state": "disabled", "reason": "notInAppBundle" })
        );
    }
}
