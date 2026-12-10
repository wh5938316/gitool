//! The machine's three listeners (the watcher's reports, the scan status, changes to the
//! records), taken once and handed on to every subscriber: one per subscription of each
//! connection. A subscriber is offered each event as JSON text and must not wait; one
//! that does not keep up drops what it holds and says so ([`EventQueue`]).

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak};

use serde::Serialize;

use super::requests::Topic;
use crate::machine::Served;

/// Takes the events of one subscription.
pub trait Subscriber: Send + Sync {
    /// One event as JSON text. Called on the watcher's or the indexer's thread: must not wait.
    fn offer(&self, event: &str);
}

type Entry = (u64, Topic, Arc<dyn Subscriber>);

#[derive(Default)]
struct Inner {
    next: AtomicU64,
    subscribers: Mutex<Vec<Entry>>,
}

impl Inner {
    fn publish(&self, topic: Topic, value: &impl Serialize) {
        let Ok(text) = serde_json::to_string(value) else {
            return;
        };
        let takers: Vec<Arc<dyn Subscriber>> = self
            .subscribers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .filter(|(_, of, _)| *of == topic)
            .map(|(_, _, subscriber)| Arc::clone(subscriber))
            .collect();
        for subscriber in takers {
            subscriber.offer(&text);
        }
    }
}

/// See the module comment. One per machine: it takes the machine's listeners.
#[derive(Clone)]
pub struct Hub {
    inner: Arc<Inner>,
}

impl Hub {
    /// Takes `served`'s three listeners (in place of any set before).
    #[must_use]
    pub fn new(served: &Served) -> Self {
        let hub = Self::detached();
        let inner = Arc::clone(&hub.inner);
        served.listen_changes(move |batch| inner.publish(Topic::Changes, &batch));
        let inner = Arc::clone(&hub.inner);
        served.listen_scan_status(move |status| inner.publish(Topic::ScanStatus, status));
        let inner = Arc::clone(&hub.inner);
        served.listen_records(move |change| inner.publish(Topic::Records, &change));
        hub
    }

    /// A hub that hears nothing until [`Hub::publish`] is called: for tests.
    #[must_use]
    pub fn detached() -> Self {
        Self {
            inner: Arc::new(Inner::default()),
        }
    }

    /// Hands `value` to every subscriber of `topic`.
    pub fn publish(&self, topic: Topic, value: &impl Serialize) {
        self.inner.publish(topic, value);
    }

    /// Sends the events of `topic` to `subscriber` until the result is dropped.
    #[must_use]
    pub fn subscribe(&self, topic: Topic, subscriber: Arc<dyn Subscriber>) -> Subscription {
        let id = self.inner.next.fetch_add(1, Ordering::Relaxed);
        self.inner
            .subscribers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push((id, topic, subscriber));
        Subscription {
            hub: Arc::downgrade(&self.inner),
            id,
        }
    }
}

/// A subscription; dropping it ends it.
pub struct Subscription {
    hub: Weak<Inner>,
    id: u64,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        if let Some(hub) = self.hub.upgrade() {
            hub.subscribers
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .retain(|(id, _, _)| *id != self.id);
        }
    }
}

/// What a subscription holds for its reader.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Queued {
    Event(String),
    /// Events were dropped here: read everything again.
    Lost,
}

/// The events one subscription holds, at most `capacity`: when full, all it holds is dropped
/// and replaced by one [`Queued::Lost`].
#[derive(Debug)]
pub struct EventQueue {
    items: VecDeque<Queued>,
    capacity: usize,
}

impl EventQueue {
    #[must_use]
    pub fn new(capacity: usize) -> Self {
        Self {
            items: VecDeque::new(),
            capacity,
        }
    }

    pub fn push(&mut self, event: String) {
        if self.items.len() >= self.capacity {
            self.items.clear();
            self.items.push_back(Queued::Lost);
        }
        self.items.push_back(Queued::Event(event));
    }

    pub fn pop(&mut self) -> Option<Queued> {
        self.items.pop_front()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.items.len()
    }
}
