//! The list of other machines the app reaches, kept as one setting of the computer in front of
//! the person (`machines.list` in the settings table: no new table, no migration), and the
//! checks of what a person types to add or change one.
//!
//! An entry has an id made up here (never used again, what the page's routes name a machine
//! by), a name for the page, the ssh target and the helper's folder as written (`None`: the
//! default). A list that cannot be read counts as empty, entries that no longer pass the checks
//! are left out (and counted), and the list is written back only when a person changes it.

use std::collections::HashSet;
use std::io::Read as _;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::ssh::{HelperDir, SshTarget};

/// The settings key the list is kept under.
pub const MACHINES_SETTING: &str = "machines.list";
/// The version of the stored list's shape.
pub const LIST_VERSION: u32 = 1;
/// The longest name, in characters.
pub const NAME_MAX: usize = 64;

/// One machine of the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MachineEntry {
    /// Made up when added (`m-` and 12 hex digits); never used for another machine.
    pub id: String,
    /// What the page calls it; the target when none was given.
    pub name: String,
    /// The ssh target, checked ([`SshTarget`]).
    pub target: String,
    /// The helper's folder as written (`~/…` or `/…`); `None` for the default.
    pub helper_dir: Option<String>,
}

/// Which part of a machine's form a problem is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MachineFormField {
    Target,
    Name,
    HelperDir,
    /// The machine itself (one that is not in the list).
    Machine,
}

/// What is wrong with a value of a machine's form: a code, the page says it in words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MachineFormProblem {
    Empty,
    TooLong,
    /// Starts with `-`, which ssh would read as an option.
    LeadingDash,
    /// Holds a character it may not.
    Character,
    /// A target with more than one `@`.
    TwoAts,
    /// A folder that is neither `~/…` nor `/…`.
    NotAbsolute,
    /// The home folder or the root itself.
    NoFolder,
    /// A folder with a `..` in it.
    ParentStep,
    /// Another machine has this name, or this target and folder.
    Taken,
    /// No machine with this id.
    Unknown,
    /// A self-test offers only the machines its runner set up.
    NotOffered,
}

/// Why adding, changing or removing a machine failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, thiserror::Error)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum MachineChangeError {
    #[error("the {field:?} is not right: {problem:?}")]
    Form {
        field: MachineFormField,
        problem: MachineFormProblem,
    },
    /// The database could not be read or written.
    #[error("{message}")]
    Store { message: String },
}

impl MachineChangeError {
    #[must_use]
    pub fn form(field: MachineFormField, problem: MachineFormProblem) -> Self {
        Self::Form { field, problem }
    }
}

/// What a person typed to add or change a machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MachineForm {
    pub target: String,
    /// Empty or `None`: the target.
    pub name: Option<String>,
    /// Empty or `None`: the default folder.
    pub helper_dir: Option<String>,
}

/// The list as read.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Listed {
    pub machines: Vec<MachineEntry>,
    /// Entries left out: unreadable, failing the checks, or a second one with the same id.
    pub skipped: u32,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    version: u32,
    machines: Vec<serde_json::Value>,
}

/// Reads the setting's value (`None`: never set).
#[must_use]
pub fn read(value: Option<&str>) -> Listed {
    let Some(value) = value else {
        return Listed::default();
    };
    let Ok(stored) = serde_json::from_str::<Stored>(value) else {
        return Listed {
            machines: Vec::new(),
            skipped: 1,
        };
    };
    if stored.version != LIST_VERSION {
        return Listed {
            machines: Vec::new(),
            skipped: u32::try_from(stored.machines.len())
                .unwrap_or(u32::MAX)
                .max(1),
        };
    }
    let mut listed = Listed::default();
    let mut ids = HashSet::new();
    for value in stored.machines {
        let entry = serde_json::from_value::<MachineEntry>(value)
            .ok()
            .filter(|entry| {
                sound_id(&entry.id)
                    && check(&MachineForm {
                        target: entry.target.clone(),
                        name: Some(entry.name.clone()),
                        helper_dir: entry.helper_dir.clone(),
                    })
                    .is_ok()
                    && ids.insert(entry.id.clone())
            });
        match entry {
            Some(entry) => listed.machines.push(entry),
            None => listed.skipped += 1,
        }
    }
    listed
}

/// Whether the setting's value was written by a newer app (a later version of its shape),
/// which this one must not write over.
#[must_use]
pub fn newer(value: &str) -> bool {
    serde_json::from_str::<Stored>(value).is_ok_and(|stored| stored.version > LIST_VERSION)
}

/// The setting's value for `machines`.
#[must_use]
pub fn write(machines: &[MachineEntry]) -> String {
    let stored = Stored {
        version: LIST_VERSION,
        machines: machines
            .iter()
            .filter_map(|entry| serde_json::to_value(entry).ok())
            .collect(),
    };
    serde_json::to_string(&stored).unwrap_or_default()
}

fn sound_id(id: &str) -> bool {
    id.strip_prefix("m-")
        .is_some_and(|hex| hex.len() == 12 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// A form's values, checked: the target, the name (the target when empty) and the folder.
///
/// # Errors
/// The first value that is not right.
pub fn check(form: &MachineForm) -> Result<(SshTarget, String, HelperDir), MachineChangeError> {
    let target = SshTarget::parse(&form.target)
        .map_err(|problem| MachineChangeError::form(MachineFormField::Target, problem))?;
    let name = match form.name.as_deref() {
        Some(name) if !name.trim().is_empty() => name.trim().to_owned(),
        _ => target.as_str().to_owned(),
    };
    if name.chars().count() > NAME_MAX {
        return Err(MachineChangeError::form(
            MachineFormField::Name,
            MachineFormProblem::TooLong,
        ));
    }
    if name.chars().any(char::is_control) {
        return Err(MachineChangeError::form(
            MachineFormField::Name,
            MachineFormProblem::Character,
        ));
    }
    let dir = HelperDir::parse(form.helper_dir.as_deref())
        .map_err(|problem| MachineChangeError::form(MachineFormField::HelperDir, problem))?;
    Ok((target, name, dir))
}

/// The entry `form` makes, with `id`: the folder kept as written only when it is not the
/// default.
fn entry_of(form: &MachineForm, id: String) -> Result<MachineEntry, MachineChangeError> {
    let (target, name, dir) = check(form)?;
    let default = HelperDir::parse(None).ok();
    Ok(MachineEntry {
        id,
        name,
        target: target.as_str().to_owned(),
        helper_dir: (Some(&dir) != default.as_ref()).then(|| dir.written()),
    })
}

/// The same machine as far as reaching it goes: target and folder.
fn same_place(a: &MachineEntry, b: &MachineEntry) -> bool {
    a.target == b.target
        && HelperDir::parse(a.helper_dir.as_deref()).ok()
            == HelperDir::parse(b.helper_dir.as_deref()).ok()
}

fn clash(list: &[MachineEntry], entry: &MachineEntry) -> Result<(), MachineChangeError> {
    for other in list.iter().filter(|other| other.id != entry.id) {
        if other.name == entry.name {
            return Err(MachineChangeError::form(
                MachineFormField::Name,
                MachineFormProblem::Taken,
            ));
        }
        if same_place(other, entry) {
            return Err(MachineChangeError::form(
                MachineFormField::Target,
                MachineFormProblem::Taken,
            ));
        }
    }
    Ok(())
}

/// Adds the machine `form` describes to `list`, under a new id.
///
/// # Errors
/// A value that is not right, or a name or place another machine has.
pub fn add(
    list: &mut Vec<MachineEntry>,
    form: &MachineForm,
) -> Result<MachineEntry, MachineChangeError> {
    let taken: HashSet<&str> = list.iter().map(|entry| entry.id.as_str()).collect();
    let id = loop {
        let id = new_id();
        if !taken.contains(id.as_str()) {
            break id;
        }
    };
    let entry = entry_of(form, id)?;
    clash(list, &entry)?;
    list.push(entry.clone());
    Ok(entry)
}

/// Changes the machine `id` in `list` to what `form` describes, in its place.
///
/// # Errors
/// As [`add`], and an id not in the list.
pub fn edit(
    list: &mut [MachineEntry],
    id: &str,
    form: &MachineForm,
) -> Result<MachineEntry, MachineChangeError> {
    let unknown =
        || MachineChangeError::form(MachineFormField::Machine, MachineFormProblem::Unknown);
    let index = list
        .iter()
        .position(|entry| entry.id == id)
        .ok_or_else(unknown)?;
    let entry = entry_of(form, id.to_owned())?;
    clash(list, &entry)?;
    list[index] = entry.clone();
    Ok(entry)
}

/// Takes the machine `id` out of `list`.
///
/// # Errors
/// An id not in the list.
pub fn remove(list: &mut Vec<MachineEntry>, id: &str) -> Result<(), MachineChangeError> {
    let before = list.len();
    list.retain(|entry| entry.id != id);
    if list.len() == before {
        return Err(MachineChangeError::form(
            MachineFormField::Machine,
            MachineFormProblem::Unknown,
        ));
    }
    Ok(())
}

/// A new id: `m-` and 12 random hex digits.
fn new_id() -> String {
    let mut random = [0_u8; 6];
    let read =
        std::fs::File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut random));
    if read.is_err() {
        // Never fails in practice; the clock keeps ids apart well enough then.
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        random.copy_from_slice(&nanos.to_le_bytes()[..6]);
    }
    let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("m-{hex}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(target: &str, name: Option<&str>, dir: Option<&str>) -> MachineForm {
        MachineForm {
            target: target.into(),
            name: name.map(str::to_owned),
            helper_dir: dir.map(str::to_owned),
        }
    }

    #[test]
    fn machines_are_added_changed_and_removed_with_their_checks() {
        let mut list = Vec::new();
        let alpha = add(&mut list, &form("alpha-host", Some(" alpha "), None)).unwrap();
        assert!(sound_id(&alpha.id), "{}", alpha.id);
        assert_eq!(
            (alpha.name.as_str(), alpha.helper_dir.as_deref()),
            ("alpha", None)
        );
        // The default folder written out is the default.
        let beta = add(
            &mut list,
            &form("me@beta", None, Some("~/.local/share/gitool-helper/")),
        )
        .unwrap();
        assert_eq!(
            (beta.name.as_str(), beta.helper_dir.as_deref()),
            ("me@beta", None)
        );
        assert_ne!(alpha.id, beta.id);
        let taken = |field| MachineChangeError::form(field, MachineFormProblem::Taken);
        assert_eq!(
            add(&mut list, &form("other", Some("alpha"), None)),
            Err(taken(MachineFormField::Name))
        );
        assert_eq!(
            add(
                &mut list,
                &form(
                    "alpha-host",
                    Some("again"),
                    Some("~/.local/share/gitool-helper")
                )
            ),
            Err(taken(MachineFormField::Target))
        );
        // The same host with another folder is another helper.
        let gamma = add(
            &mut list,
            &form("alpha-host", Some("gamma"), Some("/data/helper")),
        )
        .unwrap();
        assert_eq!(gamma.helper_dir.as_deref(), Some("/data/helper"));
        assert_eq!(
            add(&mut list, &form("-x", None, None)),
            Err(MachineChangeError::form(
                MachineFormField::Target,
                MachineFormProblem::LeadingDash
            ))
        );
        assert_eq!(
            add(&mut list, &form("delta", None, Some("/it's"))),
            Err(MachineChangeError::form(
                MachineFormField::HelperDir,
                MachineFormProblem::Character
            ))
        );
        assert_eq!(
            add(
                &mut list,
                &form("delta", Some(&"n".repeat(NAME_MAX + 1)), None)
            ),
            Err(MachineChangeError::form(
                MachineFormField::Name,
                MachineFormProblem::TooLong
            ))
        );
        assert_eq!(list.len(), 3);

        // Changed in its place, keeping its id; its own name is no clash.
        let changed = edit(
            &mut list,
            &alpha.id,
            &form("alpha-host", Some("alpha"), Some("~/tools")),
        )
        .unwrap();
        assert_eq!(
            (changed.id.as_str(), changed.helper_dir.as_deref()),
            (alpha.id.as_str(), Some("~/tools"))
        );
        assert_eq!(list[0], changed);
        assert_eq!(
            edit(&mut list, "m-000000000000", &form("x", None, None)),
            Err(MachineChangeError::form(
                MachineFormField::Machine,
                MachineFormProblem::Unknown
            ))
        );
        remove(&mut list, &beta.id).unwrap();
        assert_eq!(
            remove(&mut list, &beta.id),
            Err(MachineChangeError::form(
                MachineFormField::Machine,
                MachineFormProblem::Unknown
            ))
        );
        assert_eq!(
            list.iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            ["alpha", "gamma"]
        );

        // Written and read back as it was.
        assert_eq!(
            read(Some(&write(&list))),
            Listed {
                machines: list,
                skipped: 0
            }
        );
    }

    #[test]
    fn a_list_that_cannot_be_read_counts_as_empty_and_bad_entries_are_left_out() {
        assert_eq!(read(None), Listed::default());
        assert_eq!(read(Some("not json")).machines, Vec::new());
        assert_eq!(read(Some("not json")).skipped, 1);
        assert_eq!(read(Some(r#"{"version":2,"machines":[{},{}]}"#)).skipped, 2);
        let good = r#"{"id":"m-0123456789ab","name":"alpha","target":"alpha","helperDir":null}"#;
        let text = format!(
            r#"{{"version":1,"machines":[{good},
                {{"id":"m-0123456789ab","name":"again","target":"again","helperDir":null}},
                {{"id":"x","name":"bad id","target":"b","helperDir":null}},
                {{"id":"m-111111111111","name":"bad target","target":"-oProxyCommand=x","helperDir":null}},
                {{"id":"m-222222222222","name":"bad folder","target":"c","helperDir":"/a/../b"}},
                {{"id":"m-333333333333"}},
                {{"id":"m-444444444444","name":"later","target":"d","helperDir":null,"more":1}}]}}"#
        );
        let listed = read(Some(&text));
        assert_eq!(
            listed
                .machines
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            ["alpha", "later"]
        );
        assert_eq!(listed.skipped, 5);
    }
}
