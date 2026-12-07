//! Where the agents keep their records: a list of directories, one source each, kept in the
//! settings. Without a list of its own the defaults apply, worked out from the home folder.

use std::path::{Path, PathBuf};

use crate::store::{Store, StoreError};

use super::paths::normalize;
use super::{SessionRoot, SessionRootStatus, SessionRoots, SessionSource};

/// The settings key the list is kept under, as JSON. Absent: the defaults.
pub const ROOTS_SETTING: &str = "sessions.roots";

/// Claude Code's configuration directory, where it is not `~/.claude`.
const CLAUDE_CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";
/// Codex's home directory, where it is not `~/.codex`.
const CODEX_HOME: &str = "CODEX_HOME";

/// The default configuration directory of a source, which needs no variable to be found.
pub(crate) fn default_config_dir(home: &Path, source: SessionSource) -> Option<PathBuf> {
    match source {
        SessionSource::ClaudeCode => Some(home.join(".claude")),
        SessionSource::Codex => Some(home.join(".codex")),
        SessionSource::ClaudeDesktop => None,
    }
}

/// The directories scanned when no list was chosen:
/// - Claude Code: `~/.claude`, `$CLAUDE_CONFIG_DIR` when this process has it, and every
///   `~/.claude-*` folder holding a `projects` folder (another configuration directory,
///   kept for a second account or a tool that sets `CLAUDE_CONFIG_DIR` itself).
/// - Claude Code Desktop: its session index, `~/Library/Application Support/Claude/claude-code-sessions`.
/// - Codex: `~/.codex` (its `sessions`, `archived_sessions` and `session_index.jsonl`), and
///   `$CODEX_HOME` when this process has it.
///
/// An app started from Finder does not have the shell's variables, so the folders found in
/// the home folder are what usually counts.
#[must_use]
pub fn default_roots(home: &Path, variable: &dyn Fn(&str) -> Option<String>) -> Vec<SessionRoot> {
    let mut roots = Vec::new();
    let mut push = |source: SessionSource, path: PathBuf| {
        roots.push(SessionRoot {
            source,
            path: path.to_string_lossy().into_owned(),
        });
    };
    push(SessionSource::ClaudeCode, home.join(".claude"));
    if let Some(dir) = variable(CLAUDE_CONFIG_DIR).filter(|dir| dir.starts_with('/')) {
        push(SessionSource::ClaudeCode, PathBuf::from(dir));
    }
    let mut others: Vec<PathBuf> = std::fs::read_dir(home)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with(".claude-"))
                && entry.path().join("projects").is_dir()
        })
        .map(|entry| entry.path())
        .collect();
    others.sort();
    for dir in others {
        push(SessionSource::ClaudeCode, dir);
    }
    push(
        SessionSource::ClaudeDesktop,
        home.join("Library/Application Support/Claude/claude-code-sessions"),
    );
    push(SessionSource::Codex, home.join(".codex"));
    if let Some(dir) = variable(CODEX_HOME).filter(|dir| dir.starts_with('/')) {
        push(SessionSource::Codex, PathBuf::from(dir));
    }
    deduplicated(roots)
}

/// The list without repeats: the same source and the same directory, however spelled.
fn deduplicated(roots: Vec<SessionRoot>) -> Vec<SessionRoot> {
    let mut seen = std::collections::HashSet::new();
    roots
        .into_iter()
        .filter(|root| seen.insert((root.source, normalize(&root.path))))
        .collect()
}

/// Why a list of roots was refused.
#[derive(Debug, thiserror::Error)]
pub enum RootsError {
    #[error("{0:?} is not an absolute path")]
    NotAbsolute(String),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// The list in use: the one chosen, or the defaults (`custom` false).
///
/// # Errors
/// Fails when the settings cannot be read. A stored list that cannot be read is ignored
/// (the defaults apply), so one bad write never stops scanning.
pub fn roots(
    store: &Store,
    home: &Path,
    variable: &dyn Fn(&str) -> Option<String>,
) -> Result<(Vec<SessionRoot>, bool), StoreError> {
    let stored = store
        .setting(ROOTS_SETTING)?
        .and_then(|text| serde_json::from_str::<Vec<SessionRoot>>(&text).ok());
    Ok(match stored {
        Some(list) => (list, true),
        None => (default_roots(home, variable), false),
    })
}

/// Chooses the list (`None`: back to the defaults). Paths must be absolute; repeats are
/// dropped. An empty list is a choice too: nothing is scanned.
///
/// # Errors
/// Fails when a path is not absolute or the settings cannot be written.
pub fn set_roots(store: &Store, roots: Option<Vec<SessionRoot>>) -> Result<(), RootsError> {
    let Some(roots) = roots else {
        store.set_setting(ROOTS_SETTING, None)?;
        return Ok(());
    };
    if let Some(bad) = roots.iter().find(|root| !root.path.starts_with('/')) {
        return Err(RootsError::NotAbsolute(bad.path.clone()));
    }
    let roots: Vec<SessionRoot> = deduplicated(
        roots
            .into_iter()
            .map(|root| SessionRoot {
                path: root.path.trim_end_matches('/').to_owned(),
                ..root
            })
            .collect(),
    );
    let text = serde_json::to_string(&roots).expect("roots serialize");
    store.set_setting(ROOTS_SETTING, Some(&text))?;
    Ok(())
}

/// The list with whether each directory exists, for the page.
#[must_use]
pub fn describe(roots: Vec<SessionRoot>, custom: bool) -> SessionRoots {
    SessionRoots {
        roots: roots
            .into_iter()
            .map(|root| SessionRootStatus {
                exists: Path::new(&root.path).is_dir(),
                source: root.source,
                path: root.path,
            })
            .collect(),
        custom,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::scratch;

    #[test]
    fn defaults_come_from_the_home_folder_and_the_variables() {
        let scratch = scratch();
        let home = scratch.path.join("home");
        std::fs::create_dir_all(home.join(".claude-second/projects")).unwrap();
        std::fs::create_dir_all(home.join(".claude-no-projects")).unwrap();
        let none = |_: &str| None;
        let roots = default_roots(&home, &none);
        let listed: Vec<(SessionSource, String)> = roots
            .iter()
            .map(|r| {
                (
                    r.source,
                    r.path
                        .strip_prefix(home.to_str().unwrap())
                        .unwrap()
                        .to_owned(),
                )
            })
            .collect();
        assert_eq!(
            listed,
            vec![
                (SessionSource::ClaudeCode, "/.claude".into()),
                (SessionSource::ClaudeCode, "/.claude-second".into()),
                (
                    SessionSource::ClaudeDesktop,
                    "/Library/Application Support/Claude/claude-code-sessions".into()
                ),
                (SessionSource::Codex, "/.codex".into()),
            ]
        );
        let config = format!("{}/elsewhere", scratch.path.display());
        let same_codex = format!("{}/.codex/", home.display());
        let variables = move |name: &str| match name {
            "CLAUDE_CONFIG_DIR" => Some(config.clone()),
            "CODEX_HOME" => Some(same_codex.clone()),
            _ => None,
        };
        let roots = default_roots(&home, &variables);
        assert_eq!(
            roots.len(),
            5,
            "the variable adds one; CODEX_HOME is the default again"
        );
        assert!(roots[1].path.ends_with("/elsewhere"));
    }

    #[test]
    fn a_chosen_list_replaces_the_defaults_until_cleared() {
        let store = Store::open_in_memory().unwrap();
        let home = Path::new("/nonexistent-home");
        let none = |_: &str| None;
        let (defaults, custom) = roots(&store, home, &none).unwrap();
        assert!(!custom);
        assert_eq!(defaults.len(), 3);
        let chosen = vec![
            SessionRoot {
                source: SessionSource::Codex,
                path: "/x/codex/".into(),
            },
            SessionRoot {
                source: SessionSource::Codex,
                path: "/x/codex".into(),
            },
            SessionRoot {
                source: SessionSource::ClaudeCode,
                path: "/x/codex".into(),
            },
        ];
        set_roots(&store, Some(chosen)).unwrap();
        let (list, custom) = roots(&store, home, &none).unwrap();
        assert!(custom);
        assert_eq!(
            list.len(),
            2,
            "the same directory twice for one source is kept once"
        );
        assert_eq!(list[0].path, "/x/codex");
        assert!(matches!(
            set_roots(
                &store,
                Some(vec![SessionRoot {
                    source: SessionSource::Codex,
                    path: "relative".into()
                }])
            ),
            Err(RootsError::NotAbsolute(_))
        ));
        set_roots(&store, Some(Vec::new())).unwrap();
        assert_eq!(roots(&store, home, &none).unwrap(), (Vec::new(), true));
        set_roots(&store, None).unwrap();
        assert!(!roots(&store, home, &none).unwrap().1);
        // A setting nobody can read is not a reason to stop scanning.
        store.set_setting(ROOTS_SETTING, Some("{broken")).unwrap();
        assert!(!roots(&store, home, &none).unwrap().1);
    }
}
