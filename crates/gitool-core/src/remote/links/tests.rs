//! Links over connections in this process: the server on pipes, as the helper serves, with a
//! helper identity per target and failures scripted per target.

use std::collections::{BTreeMap, VecDeque};
use std::io::{Read as _, Write as _, pipe};
use std::sync::atomic::AtomicUsize;

use super::*;
use crate::machine::Served;
use crate::remote::client::Event;
use crate::remote::helper;
use crate::remote::hub::Hub;
use crate::remote::message::reasons;
use crate::remote::requests::Topic;
use crate::remote::server::{self, Farewell, Session};
use crate::remote::tests::{PATIENCE, Setup, eventually, setup};
use crate::sessions::SessionRoots;

/// A connector to servers in this process.
struct Fake {
    served: Served,
    hub: Hub,
    /// Target to the identity its helper says it has.
    identities: BTreeMap<String, String>,
    /// Failures answered first, per target.
    troubles: Mutex<BTreeMap<String, VecDeque<Trouble>>>,
    opens: Mutex<Vec<String>>,
    farewells: Mutex<Vec<Arc<Farewell>>>,
    /// While set, what the servers send is thrown away.
    frozen: Arc<AtomicBool>,
    servers_running: Arc<AtomicUsize>,
}

impl Fake {
    fn new(setup: &Setup, identities: &[(&str, &str)]) -> Arc<Self> {
        Arc::new(Self {
            served: setup.served.clone(),
            hub: setup.hub.clone(),
            identities: identities
                .iter()
                .map(|(target, identity)| ((*target).to_owned(), identity.repeat(32)))
                .collect(),
            troubles: Mutex::new(BTreeMap::new()),
            opens: Mutex::new(Vec::new()),
            farewells: Mutex::new(Vec::new()),
            frozen: Arc::new(AtomicBool::new(false)),
            servers_running: Arc::new(AtomicUsize::new(0)),
        })
    }

    fn fail(&self, target: &str, troubles: &[Trouble]) {
        locked(&self.troubles)
            .entry(target.to_owned())
            .or_default()
            .extend(troubles.iter().cloned());
    }

    fn opens(&self, target: &str) -> usize {
        locked(&self.opens)
            .iter()
            .filter(|opened| *opened == target)
            .count()
    }
}

impl Connector for Fake {
    fn open(&self, entry: &MachineEntry) -> Result<Client, Trouble> {
        locked(&self.opens).push(entry.target.clone());
        if let Some(trouble) = locked(&self.troubles)
            .get_mut(&entry.target)
            .and_then(VecDeque::pop_front)
        {
            return Err(trouble);
        }
        let identity = self
            .identities
            .get(&entry.target)
            .cloned()
            .ok_or_else(|| Trouble::new(LinkProblem::Offline))?;
        let (client_reads, relay_writes) = pipe().unwrap();
        let (relay_reads, server_writes) = pipe().unwrap();
        let (server_reads, client_writes) = pipe().unwrap();
        let session = Session::alone();
        locked(&self.farewells).push(Arc::clone(&session.farewell));
        let (served, hub, running) = (
            self.served.clone(),
            self.hub.clone(),
            Arc::clone(&self.servers_running),
        );
        running.fetch_add(1, Ordering::SeqCst);
        std::thread::spawn(move || {
            let (mut reader, mut writer) = (server_reads, server_writes);
            if let Ok(hello) = server::read_hello(&mut reader) {
                let agreed = server::agree(&hello).unwrap();
                let welcome = helper::welcome(agreed.protocol, identity, agreed.window);
                if server::welcome(&mut writer, welcome).is_ok() {
                    server::serve(reader, writer, agreed, &served, &hub, &session);
                }
            }
            running.fetch_sub(1, Ordering::SeqCst);
        });
        // Between the server and the client: passes everything on unless frozen.
        let frozen = Arc::clone(&self.frozen);
        std::thread::spawn(move || {
            let (mut from, mut to) = (relay_reads, relay_writes);
            let mut buffer = [0_u8; 64 * 1024];
            loop {
                let read = match from.read(&mut buffer) {
                    Ok(0) | Err(_) => return,
                    Ok(read) => read,
                };
                if !frozen.load(Ordering::SeqCst) && to.write_all(&buffer[..read]).is_err() {
                    return;
                }
            }
        });
        Client::connect(client_reads, client_writes, "test", limits::WINDOW_DEFAULT)
            .map_err(|error| Trouble::of(&error, false))
    }
}

fn quick() -> Timing {
    Timing {
        backoff: vec![Duration::from_millis(30)],
        stable: Duration::from_secs(60),
        heartbeat: Duration::from_millis(100),
        // Generous: a ping slow on a busy machine must not end a connection here.
        heartbeat_patience: Duration::from_secs(5),
        focus_gap: Duration::from_millis(200),
    }
}

fn entry(id: &str, target: &str) -> MachineEntry {
    MachineEntry {
        id: format!("m-{id:0>12}"),
        name: target.to_owned(),
        target: target.to_owned(),
        helper_dir: None,
    }
}

fn listed(entries: &[MachineEntry]) -> Listed {
    Listed {
        machines: entries.to_vec(),
        skipped: 0,
    }
}

type Events = Arc<Mutex<Vec<MachineEvent>>>;

fn listening(links: &Links) -> Events {
    let events: Events = Arc::default();
    let sink = Arc::clone(&events);
    links.listen(move |event| locked(&sink).push(event));
    events
}

fn state_of(links: &Links, id: &str) -> LinkState {
    links
        .list()
        .machines
        .into_iter()
        .find(|status| status.entry.id == id)
        .map(|status| status.state)
        .unwrap()
}

fn connected(links: &Links, id: &str) -> bool {
    matches!(state_of(links, id), LinkState::Connected { .. })
}

fn down_with(links: &Links, id: &str) -> Option<(LinkProblem, Option<i64>)> {
    match state_of(links, id) {
        LinkState::Down {
            problem, retry_at, ..
        } => Some((problem, retry_at)),
        _ => None,
    }
}

fn at(links: &Links, id: &str) -> MachineAt {
    let LinkState::Connected { helper, .. } = state_of(links, id) else {
        panic!("{id} is not connected");
    };
    MachineAt {
        machine: id.to_owned(),
        helper: helper.identity,
    }
}

#[test]
fn a_link_connects_and_hands_on_events_with_its_machine_and_helper() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a")]);
    let alpha = entry("1", "alpha");
    let links = Links::start(listed(std::slice::from_ref(&alpha)), fake.clone(), quick());
    let events = listening(&links);
    eventually("connected", || connected(&links, &alpha.id));
    let at = at(&links, &alpha.id);
    assert_eq!(at.helper, "a".repeat(32));
    let LinkState::Connected { helper, .. } = state_of(&links, &alpha.id) else {
        unreachable!()
    };
    assert!(helper.offline);
    assert_eq!(helper.version, HELPER_VERSION);

    // A change on that machine reaches the listener, naming the machine and the helper.
    setup
        .machine
        .bookkeeping()
        .set_session_roots(Some(Vec::new()))
        .unwrap();
    eventually("the records event", || {
        locked(&events).iter().any(|event| {
            event.machine == alpha.id
                && event.helper.as_deref() == Some(at.helper.as_str())
                && event.happening
                    == MachineHappening::Records {
                        records: Some(RecordKind::SessionRoots),
                    }
        })
    });

    // Requests go to that helper only.
    let client = links.client(&at).unwrap();
    assert_eq!(
        super::super::page::answer(&client, super::super::page::MachineAsk::SessionRoots).unwrap()
            ["roots"],
        serde_json::json!([])
    );
    let wrong = MachineAt {
        helper: "b".repeat(32),
        ..at.clone()
    };
    assert_eq!(
        links.client(&wrong).err().map(|failure| failure.code),
        Some(MachineFailureCode::HelperChanged)
    );
    let unknown = MachineAt {
        machine: "m-ffffffffffff".into(),
        ..at.clone()
    };
    assert_eq!(
        links.client(&unknown).err().map(|failure| failure.code),
        Some(MachineFailureCode::UnknownMachine)
    );
    assert_eq!(fake.opens("alpha"), 1);
    links.close_all();
    eventually("the server ended", || {
        fake.servers_running.load(Ordering::SeqCst) == 0
    });
    assert_eq!(
        links.client(&at).err().map(|failure| failure.code),
        Some(MachineFailureCode::Down)
    );
}

#[test]
fn a_subscription_is_in_place_for_whatever_is_asked_after_it() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a")]);
    let client = Arc::new(fake.open(&entry("1", "alpha")).unwrap());
    for round in 0..20 {
        let mut subscription = client.subscribe_owned(Topic::Records).unwrap();
        // Asked at once, on the same connection: the change must be reported.
        let roots = if round % 2 == 0 {
            Some(Vec::new())
        } else {
            None
        };
        let _: SessionRoots = client.ask(&requests::SetSessionRoots { roots }).unwrap();
        match subscription.next(PATIENCE).unwrap() {
            Some(Event::Records(changed)) => assert_eq!(changed.kind, RecordKind::SessionRoots),
            other => panic!("round {round}: {other:?}"),
        }
        subscription.cancel().unwrap();
    }
    // An owned subscription keeps the client: it outlives every other holder.
    let mut subscription = client.subscribe_owned(Topic::Records).unwrap();
    let waiting = std::thread::spawn(move || subscription.next(PATIENCE));
    client.hang_up();
    assert!(matches!(waiting.join().unwrap(), Err(ClientError::Gone(_))));
    client.hang_up();
}

#[test]
fn a_connection_that_ends_is_down_then_tried_again_after_its_pause() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a")]);
    let alpha = entry("1", "alpha");
    let mut timing = quick();
    timing.backoff = vec![Duration::from_millis(300)];
    let links = Links::start(listed(std::slice::from_ref(&alpha)), fake.clone(), timing);
    let events = listening(&links);
    eventually("connected", || connected(&links, &alpha.id));
    locked(&fake.farewells)[0].say(reasons::EVICTED);
    // Read from what the listener was told: the link may be connected again already.
    let downs = || -> Vec<(LinkProblem, Option<i64>)> {
        locked(&events)
            .iter()
            .filter_map(|event| match &event.happening {
                MachineHappening::Status { status } => match status.state {
                    LinkState::Down {
                        problem, retry_at, ..
                    } => Some((problem, retry_at)),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    };
    eventually("down", || !downs().is_empty());
    let (problem, retry_at) = downs()[0];
    assert_eq!(problem, LinkProblem::Evicted);
    assert!(retry_at.is_some());
    eventually("connected again", || connected(&links, &alpha.id));
    assert_eq!(fake.opens("alpha"), 2);
    // The states in the order they were taken.
    let states: Vec<&'static str> = locked(&events)
        .iter()
        .filter_map(|event| match &event.happening {
            MachineHappening::Status { status } => Some(match status.state {
                LinkState::Waiting => "waiting",
                LinkState::Connecting { .. } => "connecting",
                LinkState::Connected { .. } => "connected",
                LinkState::Down { .. } => "down",
            }),
            _ => None,
        })
        .collect();
    assert!(
        states.ends_with(&["connected", "down", "connecting", "connected"]),
        "{states:?}"
    );
    links.close_all();
}

#[test]
fn what_the_person_has_to_fix_waits_for_them_and_pauses_follow_the_list() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a"), ("beta", "b")]);
    let (alpha, beta) = (entry("1", "alpha"), entry("2", "beta"));
    fake.fail(
        "alpha",
        &[Trouble {
            problem: LinkProblem::AuthFailed,
            detail: Some("Permission denied (publickey).".into()),
        }],
    );
    let unreachable = Trouble::new(LinkProblem::Unreachable);
    fake.fail(
        "beta",
        &[unreachable.clone(), unreachable.clone(), unreachable],
    );
    let mut timing = quick();
    timing.backoff = [40, 80, 120].map(Duration::from_millis).to_vec();
    let links = Links::start(listed(&[alpha.clone(), beta.clone()]), fake.clone(), timing);
    let events = listening(&links);
    eventually("alpha down", || down_with(&links, &alpha.id).is_some());
    let LinkState::Down {
        problem,
        detail,
        retry_at,
        ..
    } = state_of(&links, &alpha.id)
    else {
        unreachable!()
    };
    assert_eq!(
        (problem, detail.as_deref(), retry_at),
        (
            LinkProblem::AuthFailed,
            Some("Permission denied (publickey)."),
            None
        )
    );
    eventually("beta connected", || connected(&links, &beta.id));
    // Beta's pauses, one after another.
    let pauses: Vec<i64> = locked(&events)
        .iter()
        .filter(|event| event.machine == beta.id)
        .filter_map(|event| match &event.happening {
            MachineHappening::Status { status } => match status.state {
                LinkState::Down {
                    since,
                    retry_at: Some(at),
                    ..
                } => Some(at - since),
                _ => None,
            },
            _ => None,
        })
        .collect();
    assert_eq!(pauses, [40, 80, 120]);
    // Alpha waits: no other try in a while, then one when asked.
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(fake.opens("alpha"), 1);
    links.retry(&alpha.id).unwrap();
    eventually("alpha connected", || connected(&links, &alpha.id));
    assert_eq!(fake.opens("alpha"), 2);
    assert_eq!(
        links
            .retry("m-ffffffffffff")
            .err()
            .map(|failure| failure.code),
        Some(MachineFailureCode::UnknownMachine)
    );
    links.close_all();
}

#[test]
fn a_helper_that_stops_answering_is_let_go() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a")]);
    let alpha = entry("1", "alpha");
    let mut timing = quick();
    timing.backoff = vec![Duration::from_secs(60)];
    // The whole patience: the first ping is held to it too, and must not fail on a busy
    // machine before the freeze.
    let links = Links::start(listed(std::slice::from_ref(&alpha)), fake.clone(), timing);
    eventually("connected", || connected(&links, &alpha.id));
    let at = at(&links, &alpha.id);
    fake.frozen.store(true, Ordering::SeqCst);
    eventually("down", || down_with(&links, &alpha.id).is_some());
    assert_eq!(
        down_with(&links, &alpha.id).unwrap().0,
        LinkProblem::NoHeartbeat
    );
    // While down, the page's requests are refused as such.
    assert_eq!(
        links.client(&at).err().map(|failure| failure.code),
        Some(MachineFailureCode::Down)
    );
    eventually("the server ended", || {
        fake.servers_running.load(Ordering::SeqCst) == 0
    });
    links.close_all();
}

#[test]
fn two_machines_reaching_one_helper_connect_once() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a"), ("alias", "a")]);
    let (alpha, alias) = (entry("1", "alpha"), entry("2", "alias"));
    let links = Links::start(listed(&[alpha.clone(), alias.clone()]), fake, quick());
    eventually("one connected, one the same", || {
        let states = [state_of(&links, &alpha.id), state_of(&links, &alias.id)];
        states
            .iter()
            .filter(|state| matches!(state, LinkState::Connected { .. }))
            .count()
            == 1
            && states.iter().any(|state| {
                matches!(
                    state,
                    LinkState::Down {
                        problem: LinkProblem::SameAsOther,
                        retry_at: None,
                        ..
                    }
                )
            })
    });
    links.close_all();
}

#[test]
fn a_changed_list_renames_in_place_reconnects_what_moved_and_lets_go_what_left() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a"), ("beta", "b"), ("gamma", "c")]);
    let (alpha, beta) = (entry("1", "alpha"), entry("2", "beta"));
    let links = Links::start(
        listed(&[alpha.clone(), beta.clone()]),
        fake.clone(),
        quick(),
    );
    let events = listening(&links);
    eventually("both connected", || {
        connected(&links, &alpha.id) && connected(&links, &beta.id)
    });
    let renamed = MachineEntry {
        name: "first".into(),
        ..alpha.clone()
    };
    let moved = MachineEntry {
        target: "gamma".into(),
        ..beta.clone()
    };
    links.replace(listed(&[renamed.clone(), moved.clone()]));
    // Renamed: told, still connected, not opened again.
    assert!(locked(&events).iter().any(|event| matches!(
        &event.happening,
        MachineHappening::Status { status } if status.entry == renamed
    )));
    assert!(connected(&links, &alpha.id));
    eventually(
        "moved and connected",
        || matches!(state_of(&links, &beta.id), LinkState::Connected { helper, .. } if helper.identity == "c".repeat(32)),
    );
    assert_eq!(
        (fake.opens("alpha"), fake.opens("beta"), fake.opens("gamma")),
        (1, 1, 1)
    );
    assert_eq!(
        links
            .list()
            .machines
            .iter()
            .map(|status| status.entry.name.as_str())
            .collect::<Vec<_>>(),
        ["first", "beta"]
    );
    // Taken away: its connection ends, and nothing is said of it any more.
    links.replace(listed(std::slice::from_ref(&moved)));
    eventually("two servers left", || {
        fake.servers_running.load(Ordering::SeqCst) == 1
    });
    let before = locked(&events).len();
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        locked(&events)[before..]
            .iter()
            .all(|event| event.machine != alpha.id)
    );
    assert_eq!(links.list().machines.len(), 1);
    links.close_all();
    eventually("no server left", || {
        fake.servers_running.load(Ordering::SeqCst) == 0
    });
    // After closing, nothing tries again.
    let opens = locked(&fake.opens).len();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(locked(&fake.opens).len(), opens);
}

#[test]
fn a_focus_tries_a_waiting_machine_now_and_counts_once_in_a_while() {
    let setup = setup();
    let fake = Fake::new(&setup, &[("alpha", "a")]);
    let alpha = entry("1", "alpha");
    let unreachable = Trouble::new(LinkProblem::Unreachable);
    fake.fail("alpha", &[unreachable.clone(), unreachable]);
    let mut timing = quick();
    timing.backoff = vec![Duration::from_secs(60)];
    timing.focus_gap = Duration::from_secs(60);
    let links = Links::start(listed(std::slice::from_ref(&alpha)), fake.clone(), timing);
    eventually("down", || down_with(&links, &alpha.id).is_some());
    links.focused();
    eventually("tried again", || fake.opens("alpha") == 2);
    eventually("down again", || down_with(&links, &alpha.id).is_some());
    // Within the gap, a focus does nothing.
    links.focused();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(fake.opens("alpha"), 2);
    links.close_all();
}

#[test]
fn a_helper_connector_is_only_for_a_helper_by_an_absolute_path_in_offline_mode() {
    let home = Path::new("/tmp/home");
    let make = |program: &str| {
        HelperConnector::new(
            Path::new(program),
            home,
            Path::new("/tmp"),
            OsString::from("/usr/bin:/bin"),
            BTreeMap::from([
                (
                    "alpha".to_owned(),
                    HelperPlace::Data(PathBuf::from("/tmp/d")),
                ),
                ("gamma".to_owned(), HelperPlace::Missing),
            ]),
        )
    };
    assert!(make("gitool-helper").is_err());
    assert!(make("bin/gitool-helper").is_err());
    assert!(make("/bin/sh").is_err());
    assert!(make("/x/gitool-helper-other").is_err());
    let connector = make("/x/gitool-helper").unwrap();
    assert!(connector.accepts("alpha") && connector.accepts("gamma"));
    assert!(!connector.accepts("beta"));
    assert_eq!(
        connector.open(&entry("2", "beta")).err(),
        Some(Trouble::new(LinkProblem::Offline))
    );
    assert_eq!(
        connector.open(&entry("3", "gamma")).err(),
        Some(Trouble::new(LinkProblem::HelperMissing))
    );
    let command = connector.command(Path::new("/tmp/d"));
    assert_eq!(command.get_program(), "/x/gitool-helper");
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        ["connect", "--data-dir", "/tmp/d"]
    );
    let mut envs: Vec<_> = command
        .get_envs()
        .map(|(name, value)| (name.to_owned(), value.map(ToOwned::to_owned)))
        .collect();
    envs.sort();
    assert_eq!(
        envs,
        [
            ("GITOOL_SELFTEST".into(), Some("1".into())),
            ("HOME".into(), Some("/tmp/home".into())),
            ("PATH".into(), Some("/usr/bin:/bin".into())),
            ("TMPDIR".into(), Some("/tmp".into())),
        ]
    );
}
