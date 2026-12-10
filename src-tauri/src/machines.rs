//! The other machines the app reaches (`gitool_core::remote::links`): the list of them, a
//! setting of the computer in front of the person, and the page's requests to them. The page
//! names a machine and the helper it read from there; what it may ask is the core's list
//! (`MachineAsk`), never the protocol's own requests. Connections are opened and held by the
//! links, never by a command.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use gitool_core::diff::PatchStreamSummary;
use gitool_core::machine::Machine;
use gitool_core::remote::links::{Connector, Links, MachineList, Timing};
use gitool_core::remote::listed::{
    self, Listed, MachineChangeError, MachineEntry, MachineForm, MachineFormField,
    MachineFormProblem,
};
use gitool_core::remote::page::{
    self, MachineAsk, MachineAt, MachineEvent, MachineFailure, MachineFailureCode, MachinePatchAsk,
    MachinePatchStreamAsk,
};
use gitool_core::remote::ssh::{HelperDir, SshConnector, SshTarget};
use gitool_core::store;
use tauri::Manager;
use tauri::ipc::{Channel, InvokeResponseBody, Response};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::selftest;

/// The links to the other machines, and what keeps two changes of the list apart (managed
/// state, in an `Arc` so that commands can take it onto a blocking thread).
pub struct Machines {
    pub links: Links,
    /// Held from writing the list until the links follow it, so that they follow the lists in
    /// the order they were written.
    changing: Mutex<()>,
}

/// Starts the links to the machines of the list kept in `data_dir`: all of them connect now,
/// in the background. Read with a connection of its own, as the update settings are, so that
/// nothing at startup waits for the machine's database lock.
pub fn start(data_dir: &Path) -> Arc<Machines> {
    let value = store::setting_in(data_dir, listed::MACHINES_SETTING);
    let listed = listed::read(value.as_deref());
    Arc::new(Machines {
        links: Links::start(listed, connector(), Timing::default()),
        changing: Mutex::new(()),
    })
}

/// ssh, or in a self-test the helpers its runner set up; nothing else. In a self-test ssh is
/// never started (offline mode): a machine there not set up by the runner is down, offline.
fn connector() -> Arc<dyn Connector> {
    match selftest::helper_connector() {
        Some(Ok(connector)) => Arc::new(connector),
        Some(Err(why)) => {
            // Self-test only: the runner's own set-up, said where the runner reads.
            eprintln!("[selftest] the machines set up: {why}");
            Arc::new(SshConnector::default())
        }
        None => Arc::new(SshConnector::default()),
    }
}

fn machines(app: &tauri::AppHandle) -> Arc<Machines> {
    app.state::<Arc<Machines>>().inner().clone()
}

fn machine(app: &tauri::AppHandle) -> Machine {
    app.state::<Machine>().inner().clone()
}

/// Runs `work` off the async runtime's threads; a task that could not run fails as `failed`.
async fn blocking<T, E>(
    work: impl FnOnce() -> Result<T, E> + Send + 'static,
    lost: impl FnOnce(String) -> E,
) -> Result<T, E>
where
    T: Send + 'static,
    E: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .unwrap_or_else(|error| Err(lost(format!("background task failed: {error}"))))
}

fn store_error(message: String) -> MachineChangeError {
    MachineChangeError::Store { message }
}

fn task_failure(message: String) -> MachineFailure {
    MachineFailure {
        code: MachineFailureCode::Failed,
        message: Some(message),
    }
}

/// Changes the list with `change`, then has the links follow it.
fn change_list<T>(
    machines: &Machines,
    machine: &Machine,
    change: impl FnOnce(&mut Vec<MachineEntry>) -> Result<T, MachineChangeError>,
) -> Result<T, MachineChangeError> {
    let _changing = machines
        .changing
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let (done, listed): (T, Listed) = machine.update_other_machines(change)?;
    machines.links.replace(listed);
    Ok(done)
}

fn form(target: String, name: Option<String>, helper_dir: Option<String>) -> MachineForm {
    MachineForm {
        target,
        name,
        helper_dir,
    }
}

/// The machines of the list, each with its connection's state, in the list's order.
#[tauri::command]
pub fn machine_list(app: tauri::AppHandle) -> MachineList {
    machines(&app).links.list()
}

/// Whether the person agrees, in the system's own dialog, to what a machine `form` describes
/// makes the app do: connect with ssh to its target and run the helper in its folder there.
/// The page cannot get past it: it is the one way the page has of making the app reach out
/// and run a program on another computer. A self-test's machines are only the runner's, and
/// are never asked about. The words are the app's own, in English, as the menu bar's are.
fn confirmed(app: &tauri::AppHandle, target: &SshTarget, dir: &HelperDir, changing: bool) -> bool {
    if selftest::active() {
        return true;
    }
    let title = if changing {
        "Change how gitool reaches this machine?"
    } else {
        "Connect to another machine?"
    };
    let message = format!(
        "gitool will connect with SSH to \u{201c}{}\u{201d} and run the gitool helper in \
         \u{201c}{}\u{201d} there, now and every time it starts.\n\n\
         It uses your SSH configuration and keys, and never asks for a password.",
        target.as_str(),
        dir.written(),
    );
    let mut dialog = app
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Connect".to_owned(),
            "Cancel".to_owned(),
        ));
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    dialog.blocking_show()
}

/// Whether two entries reach the same helper: the same target and folder, the folder compared
/// as the links compare it (the default written out is the default).
fn same_place(a: &MachineEntry, b: &MachineEntry) -> bool {
    a.target == b.target
        && HelperDir::parse(a.helper_dir.as_deref()).ok()
            == HelperDir::parse(b.helper_dir.as_deref()).ok()
}

/// Checks `form` as the list would take it (`change` on a copy of the list), then asks the
/// person ([`confirmed`]), then makes the change: `None` when they declined, and nothing
/// changed. What is wrong with the form is said before anything is asked. A change that keeps
/// the machine's target and folder (a new name alone) reaches nothing new, and is not asked
/// about (the owner's call, 2026-12-10).
fn confirm_and_change(
    app: &tauri::AppHandle,
    machines: &Machines,
    machine: &Machine,
    form: &MachineForm,
    changing: bool,
    change: impl Fn(&mut Vec<MachineEntry>) -> Result<MachineEntry, MachineChangeError>,
) -> Result<Option<MachineEntry>, MachineChangeError> {
    if !machines.links.accepts(&form.target) {
        return Err(MachineChangeError::form(
            MachineFormField::Target,
            MachineFormProblem::NotOffered,
        ));
    }
    let (target, _, dir) = listed::check(form)?;
    let before: Vec<MachineEntry> = machines
        .links
        .list()
        .machines
        .into_iter()
        .map(|status| status.entry)
        .collect();
    let mut copy = before.clone();
    let after = change(&mut copy)?;
    let reached_as_before = before
        .iter()
        .any(|entry| entry.id == after.id && same_place(entry, &after));
    if !reached_as_before && !confirmed(app, &target, &dir, changing) {
        return Ok(None);
    }
    change_list(machines, machine, change).map(Some)
}

/// Adds a machine (`target` as one would type it after `ssh`; the helper's folder `~/…` or
/// `/…`, the default when empty), once the person confirms; it connects at once. `None`: they
/// declined.
#[tauri::command]
pub async fn machine_add(
    app: tauri::AppHandle,
    target: String,
    name: Option<String>,
    helper_dir: Option<String>,
) -> Result<Option<MachineEntry>, MachineChangeError> {
    let (machines, machine) = (machines(&app), machine(&app));
    blocking(
        move || {
            let form = form(target, name, helper_dir);
            confirm_and_change(&app, &machines, &machine, &form, false, |list| {
                listed::add(list, &form)
            })
        },
        store_error,
    )
    .await
}

/// Changes a machine; a new target or folder is asked about first and connects it anew, a new
/// name alone is neither. `None`: they declined.
#[tauri::command]
pub async fn machine_edit(
    app: tauri::AppHandle,
    id: String,
    target: String,
    name: Option<String>,
    helper_dir: Option<String>,
) -> Result<Option<MachineEntry>, MachineChangeError> {
    let (machines, machine) = (machines(&app), machine(&app));
    blocking(
        move || {
            let form = form(target, name, helper_dir);
            confirm_and_change(&app, &machines, &machine, &form, true, |list| {
                listed::edit(list, &id, &form)
            })
        },
        store_error,
    )
    .await
}

/// Takes a machine out of the list and lets its connection go.
#[tauri::command]
pub async fn machine_remove(app: tauri::AppHandle, id: String) -> Result<(), MachineChangeError> {
    let (machines, machine) = (machines(&app), machine(&app));
    blocking(
        move || change_list(&machines, &machine, |list| listed::remove(list, &id)),
        store_error,
    )
    .await
}

/// Tries a machine that is down again now.
#[tauri::command]
pub fn machine_retry(app: tauri::AppHandle, id: String) -> Result<(), MachineFailure> {
    machines(&app).links.retry(&id)
}

/// Calls `on_event` with what happens on and to every machine from now on: their states, and
/// their watchers', indexers' and records' events. One subscription per page: a second
/// replaces the first.
#[tauri::command]
pub fn machine_subscribe(app: tauri::AppHandle, on_event: Channel<MachineEvent>) {
    machines(&app).links.listen(move |event| {
        let _ = on_event.send(event);
    });
}

/// Asks the helper `at` names; answers as the app's own command of that kind would.
#[tauri::command]
pub async fn machine_ask(
    app: tauri::AppHandle,
    at: MachineAt,
    ask: MachineAsk,
) -> Result<serde_json::Value, MachineFailure> {
    let client = machines(&app).links.client(&at)?;
    blocking(move || page::answer(&client, ask), task_failure).await
}

/// One file's patch (or the whole patch) on the machine `at` names, as raw bytes.
#[tauri::command]
pub async fn machine_patch(
    app: tauri::AppHandle,
    at: MachineAt,
    ask: MachinePatchAsk,
) -> Result<Response, MachineFailure> {
    let client = machines(&app).links.client(&at)?;
    blocking(move || page::patch(&client, ask), task_failure)
        .await
        .map(Response::new)
}

/// Streams the patch on the machine `at` names in batches of whole files, as the app's own
/// stream does; a batch the page can no longer receive stops it.
#[tauri::command]
pub async fn machine_patch_stream(
    app: tauri::AppHandle,
    at: MachineAt,
    ask: MachinePatchStreamAsk,
    on_batch: Channel<InvokeResponseBody>,
) -> Result<PatchStreamSummary, MachineFailure> {
    let client = machines(&app).links.client(&at)?;
    blocking(
        move || {
            page::patch_batches(&client, ask, |batch| {
                on_batch.send(InvokeResponseBody::Raw(batch)).is_ok()
            })
        },
        task_failure,
    )
    .await
}
