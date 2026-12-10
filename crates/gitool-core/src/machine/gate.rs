//! The operations that change repositories running now, and the gate a restart (into an update
//! of the app, later of a helper) holds so that none is cut off halfway and none starts under an
//! install. Every operation [`super::Operations`] runs passes through it: there is no other way
//! to run one.

use std::sync::{Mutex, MutexGuard};

use crate::update::RunningOperation;

use super::{Inner, locked};

#[derive(Default)]
pub(super) struct Gate {
    busy: Mutex<Busy>,
}

#[derive(Default)]
struct Busy {
    next: u64,
    running: Vec<(u64, RunningOperation)>,
}

/// An operation running, from [`Gate::enter`] until dropped.
pub(super) struct Entered<'a> {
    gate: &'a Gate,
    id: u64,
}

impl Drop for Entered<'_> {
    fn drop(&mut self) {
        locked(&self.gate.busy)
            .running
            .retain(|(id, _)| *id != self.id);
    }
}

impl Gate {
    /// Marks `operation` as running until the result is dropped. Waits while the operations are
    /// held (a restart installing, which then ends the process).
    pub(super) fn enter(&self, operation: RunningOperation) -> Entered<'_> {
        let mut busy = locked(&self.busy);
        busy.next += 1;
        let id = busy.next;
        busy.running.push((id, operation));
        Entered { gate: self, id }
    }

    /// Holds the gate when nothing runs; otherwise names what runs.
    fn hold(&self) -> Result<MutexGuard<'_, Busy>, Vec<RunningOperation>> {
        let busy = locked(&self.busy);
        if busy.running.is_empty() {
            Ok(busy)
        } else {
            Err(busy
                .running
                .iter()
                .map(|(_, operation)| *operation)
                .collect())
        }
    }
}

/// The operations held for a restart: none runs, and one asked for waits until this is dropped.
/// The file watcher is stopped just before installing and started again when installing fails.
pub struct OperationsHeld<'a> {
    inner: &'a Inner,
    _busy: MutexGuard<'a, Busy>,
}

impl<'a> OperationsHeld<'a> {
    pub(super) fn new(inner: &'a Inner) -> Result<Self, Vec<RunningOperation>> {
        Ok(Self {
            _busy: inner.gate.hold()?,
            inner,
        })
    }

    /// Stops the file watcher (and waits for its thread): just before installing.
    pub fn stop_watching(&self) {
        self.inner.stop_watching();
    }

    /// Starts the file watcher again: installing failed and the app goes on.
    pub fn start_watching(&self) {
        self.inner.start_watching();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    use super::*;

    #[test]
    fn the_gate_names_what_runs_and_holds_only_when_nothing_does() {
        let gate = Gate::default();
        assert!(gate.hold().is_ok());
        let fetch = gate.enter(RunningOperation::Fetch);
        let commit = gate.enter(RunningOperation::Commit);
        assert_eq!(
            gate.hold().err(),
            Some(vec![RunningOperation::Fetch, RunningOperation::Commit])
        );
        drop(fetch);
        assert_eq!(gate.hold().err(), Some(vec![RunningOperation::Commit]));
        drop(commit);
        assert!(gate.hold().is_ok());
    }

    #[test]
    fn an_operation_asked_for_while_the_gate_is_held_waits_for_it() {
        let gate = Arc::new(Gate::default());
        let held = gate.hold().unwrap();
        let entered = Arc::new(AtomicBool::new(false));
        let waiting = {
            let gate = Arc::clone(&gate);
            let entered = Arc::clone(&entered);
            std::thread::spawn(move || {
                let _running = gate.enter(RunningOperation::Stage);
                entered.store(true, Ordering::SeqCst);
            })
        };
        std::thread::sleep(Duration::from_millis(200));
        assert!(!entered.load(Ordering::SeqCst), "entered under a held gate");
        drop(held);
        waiting.join().unwrap();
        assert!(entered.load(Ordering::SeqCst));
        assert!(gate.hold().is_ok());
    }
}
