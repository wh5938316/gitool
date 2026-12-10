//! The startup work that finds out which git and gh to run, on a thread of its own so that
//! nothing waits for it but git calls (see `tools`).
//!
//! Starts with the PATH remembered from the last start when git runs in it, so that git calls
//! need not wait for the login shell; asks the shell all the same, and when its answer differs,
//! uses and remembers that and says the environment changed (whoever listens reads everything
//! again). Without a usable remembered PATH, git calls made meanwhile wait for the answer.
//! Watching starts as soon as an environment is in use, and not before: watching takes the
//! database's shared lock, which a command may hold while its git call waits for an
//! environment.
//!
//! The order of the steps is [`prepare`], tested with steps that only record; [`Startup`] does
//! them for real (the process-wide environment, which a test must never install).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::store::{self, StartupSettings, StoreError};
use crate::tools::{self, Remembered, Resolution, ShellEnvironment};

use super::Inner;

/// What startup does, one step at a time.
pub(super) trait Steps {
    /// The paths chosen by hand and the remembered answer, read without the database's shared
    /// connection (a command holding it may be waiting for this very environment).
    fn startup_settings(&self) -> StartupSettings;
    /// Starts with what `startup` remembered when git runs in it; whether it did.
    fn start_remembered(&self, startup: &StartupSettings) -> bool;
    /// Asks the login shell.
    fn ask_shell(&self) -> ShellEnvironment;
    /// Installs what the shell answered (see `tools::settle`).
    fn settle(&self, fresh: ShellEnvironment, startup: StartupSettings) -> Resolution;
    /// Keeps the answer for the next start, through a connection of its own.
    fn remember(&self, remembered: &Remembered) -> Result<(), StoreError>;
    fn start_watching(&self);
    /// The answer replaced the environment in use: see `Inner::environment_changed`.
    fn environment_changed(&self);
}

/// Runs startup's steps in their order. `remember`: whether the shell's answer is kept for the
/// next start (not in a self-test's throwaway data folder, deleted when it ends).
pub(super) fn prepare(steps: &impl Steps, remember: bool) {
    let startup = steps.startup_settings();
    if steps.start_remembered(&startup) {
        steps.start_watching();
    }
    let fresh = steps.ask_shell();
    let to_remember = fresh.to_remember();
    let remembered = startup.remembered.clone();
    let resolution = steps.settle(fresh, startup);
    if remember
        && let Some(answer) = to_remember
        && remembered.as_ref() != Some(&answer)
        && let Err(error) = steps.remember(&answer)
    {
        // The error is about the database; it never holds the variables themselves.
        eprintln!("gitool: could not remember PATH for the next launch: {error}");
    }
    if resolution == Resolution::Changed {
        steps.environment_changed();
    }
    steps.start_watching();
}

/// The steps for real: the process-wide environment, this machine's database and watcher.
pub(super) struct Startup {
    pub(super) inner: Arc<Inner>,
    pub(super) shell: PathBuf,
    pub(super) timeout: Duration,
}

impl Steps for Startup {
    fn startup_settings(&self) -> StartupSettings {
        store::startup_settings_in(&self.inner.data_dir)
    }

    fn start_remembered(&self, startup: &StartupSettings) -> bool {
        let Some(environment) = startup
            .remembered
            .clone()
            .and_then(|remembered| tools::provisional(remembered, startup.manual.clone()))
        else {
            return false;
        };
        tools::install(environment);
        true
    }

    fn ask_shell(&self) -> ShellEnvironment {
        tools::resolve_shell_environment(&self.shell, self.timeout)
    }

    fn settle(&self, fresh: ShellEnvironment, startup: StartupSettings) -> Resolution {
        tools::settle(fresh, startup.manual)
    }

    fn remember(&self, remembered: &Remembered) -> Result<(), StoreError> {
        store::remember_environment_in(&self.inner.data_dir, remembered)
    }

    fn start_watching(&self) {
        self.inner.start_watching();
    }

    fn environment_changed(&self) {
        self.inner.environment_changed();
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;
    use crate::tools::PathSource;

    /// Steps that only record what was done, in order.
    struct Record {
        startup: StartupSettings,
        remembered_usable: bool,
        answer: ShellEnvironment,
        resolution: Resolution,
        done: RefCell<Vec<String>>,
    }

    impl Record {
        fn new(startup: StartupSettings, answer: ShellEnvironment, resolution: Resolution) -> Self {
            Self {
                remembered_usable: startup.remembered.is_some(),
                startup,
                answer,
                resolution,
                done: RefCell::new(Vec::new()),
            }
        }

        fn note(&self, step: &str) {
            self.done.borrow_mut().push(step.to_owned());
        }

        fn done(&self) -> Vec<String> {
            self.done.borrow().clone()
        }
    }

    impl Steps for Record {
        fn startup_settings(&self) -> StartupSettings {
            self.note("read settings");
            self.startup.clone()
        }

        fn start_remembered(&self, _startup: &StartupSettings) -> bool {
            if self.remembered_usable {
                self.note("install remembered");
            }
            self.remembered_usable
        }

        fn ask_shell(&self) -> ShellEnvironment {
            self.note("ask shell");
            self.answer.clone()
        }

        fn settle(&self, _fresh: ShellEnvironment, _startup: StartupSettings) -> Resolution {
            self.note("settle");
            self.resolution
        }

        fn remember(&self, remembered: &Remembered) -> Result<(), StoreError> {
            self.note(&format!("remember {}", remembered.variables[0].1));
            Ok(())
        }

        fn start_watching(&self) {
            self.note("watch");
        }

        fn environment_changed(&self) {
            self.note("changed");
        }
    }

    fn shell_answer(path: &str) -> ShellEnvironment {
        ShellEnvironment {
            source: PathSource::LoginShell {
                shell: "/bin/sh".into(),
            },
            variables: vec![("PATH".into(), path.into())],
        }
    }

    fn remembered(path: &str) -> StartupSettings {
        StartupSettings {
            remembered: Some(Remembered {
                shell: "/bin/sh".into(),
                variables: vec![("PATH".into(), path.into())],
            }),
            ..StartupSettings::default()
        }
    }

    #[test]
    fn without_a_remembered_path_watching_waits_for_the_shell() {
        let steps = Record::new(
            StartupSettings::default(),
            shell_answer("/a"),
            Resolution::First,
        );
        prepare(&steps, true);
        assert_eq!(
            steps.done(),
            [
                "read settings",
                "ask shell",
                "settle",
                "remember /a",
                "watch"
            ]
        );
    }

    #[test]
    fn a_remembered_path_is_used_and_watched_before_the_shell_answers() {
        let steps = Record::new(remembered("/a"), shell_answer("/a"), Resolution::Confirmed);
        prepare(&steps, true);
        // The same answer is not written again; watching, already started, is asked once more
        // (it starts only once).
        assert_eq!(
            steps.done(),
            [
                "read settings",
                "install remembered",
                "watch",
                "ask shell",
                "settle",
                "watch"
            ]
        );
    }

    #[test]
    fn a_different_answer_is_remembered_and_said_to_have_changed_the_environment() {
        let steps = Record::new(remembered("/a"), shell_answer("/b"), Resolution::Changed);
        prepare(&steps, true);
        assert_eq!(
            steps.done(),
            [
                "read settings",
                "install remembered",
                "watch",
                "ask shell",
                "settle",
                "remember /b",
                "changed",
                "watch"
            ]
        );
    }

    #[test]
    fn a_throwaway_start_remembers_nothing() {
        let steps = Record::new(remembered("/a"), shell_answer("/b"), Resolution::Changed);
        prepare(&steps, false);
        assert!(!steps.done().iter().any(|step| step.starts_with("remember")));
        assert!(steps.done().contains(&"changed".to_owned()));
    }

    #[test]
    fn a_shell_that_could_not_be_asked_is_neither_remembered_nor_a_change() {
        let fallback = ShellEnvironment {
            source: PathSource::Fallback {
                shell: "/bin/sh".into(),
                reason: "no answer".into(),
            },
            variables: vec![("PATH".into(), "/usr/bin".into())],
        };
        let steps = Record::new(remembered("/a"), fallback, Resolution::KeptRemembered);
        prepare(&steps, true);
        assert_eq!(
            steps.done(),
            [
                "read settings",
                "install remembered",
                "watch",
                "ask shell",
                "settle",
                "watch"
            ]
        );
    }
}
