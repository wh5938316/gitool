//! The folders in a folder of this computer, for choosing a repository's folder from another
//! computer (whose own folder picker cannot see this one): what a folder picker shows, and no
//! more. It only reads the folder and looks at the metadata of what is in it: nothing is
//! written, no process is started, git is not run. A folder holding `.git` (a folder, or a file
//! as a worktree's is) is marked as a repository; whether it can be registered is still
//! [`crate::repository::add`]'s to say. Not limited to the registered repositories: browsing
//! is the point.

use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A folder in the folder looked at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FolderEntry {
    /// Its name: never empty, never starting with a dot, never holding a slash.
    pub name: String,
    /// It holds `.git`.
    pub repository: bool,
}

/// Why a folder could not be looked at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FolderProblem {
    NotFound,
    NotAFolder,
    NoPermission,
    Other,
}

/// What was found at a path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum FolderLook {
    Listed {
        /// The folder: absolute, with `.`, `..` and repeated slashes taken out as written
        /// (links on the way are not followed for that).
        path: String,
        /// The folder it is in; none for `/`.
        parent: Option<String>,
        /// It holds `.git`.
        repository: bool,
        /// The folders in it (links to folders too), by name without regard to case; hidden
        /// ones (a name starting with a dot) and names that are not UTF-8 are left out.
        folders: Vec<FolderEntry>,
        /// Some were left out: the folder holds more than could be looked at or listed.
        truncated: bool,
    },
    Unreadable {
        /// As in `Listed`.
        path: String,
        problem: FolderProblem,
    },
}

/// How much one look reads and gives (the protocol's are in `remote::limits`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bounds {
    /// Folders listed at most.
    pub listed: usize,
    /// Entries of the folder looked at (files and hidden ones count) before stopping.
    pub looked_at: usize,
    /// The longest name listed, in bytes: a longer one is left out.
    pub name: usize,
    /// The longest path, in bytes.
    pub path: usize,
}

/// The folders in `path` (absolute).
///
/// # Errors
/// Fails when `path` is not absolute. What stops the folder from being read is an answer
/// ([`FolderLook::Unreadable`]), not a failure.
pub fn look(path: &Path, bounds: Bounds) -> Result<FolderLook, String> {
    if !path.is_absolute() {
        return Err("the path is not absolute".to_owned());
    }
    let folder = normalized(path);
    let text = folder.to_string_lossy().into_owned();
    let unreadable = |problem| {
        Ok(FolderLook::Unreadable {
            path: text.clone(),
            problem,
        })
    };
    match fs::metadata(&folder) {
        Err(error) => return unreadable(problem_of(error.kind())),
        Ok(metadata) if !metadata.is_dir() => return unreadable(FolderProblem::NotAFolder),
        Ok(_) => {}
    }
    let entries = match fs::read_dir(&folder) {
        Ok(entries) => entries,
        Err(error) => return unreadable(problem_of(error.kind())),
    };
    let mut names = Vec::new();
    let mut truncated = false;
    for (seen, entry) in entries.enumerate() {
        if seen == bounds.looked_at {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') || name.len() > bounds.name {
            continue;
        }
        if is_folder(&entry) {
            names.push(name);
        }
    }
    names.sort_by_cached_key(|name| (name.to_lowercase(), name.clone()));
    if names.len() > bounds.listed {
        names.truncate(bounds.listed);
        truncated = true;
    }
    let folders = names
        .into_iter()
        .map(|name| FolderEntry {
            repository: holds_git(&folder.join(&name)),
            name,
        })
        .collect();
    Ok(FolderLook::Listed {
        parent: folder
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned()),
        repository: holds_git(&folder),
        path: text,
        folders,
        truncated,
    })
}

impl FolderLook {
    /// Whether it keeps to `bounds` and to what a look gives: the other computer's answer is
    /// checked with this before it is used.
    #[must_use]
    pub fn within(&self, bounds: Bounds) -> bool {
        let absolute =
            |path: &str| path.starts_with('/') && path.len() <= bounds.path && !path.contains('\0');
        match self {
            Self::Listed {
                path,
                parent,
                folders,
                ..
            } => {
                absolute(path)
                    && parent.as_deref().is_none_or(absolute)
                    && folders.len() <= bounds.listed
                    && folders.iter().all(|folder| {
                        !folder.name.is_empty()
                            && folder.name.len() <= bounds.name
                            && !folder.name.starts_with('.')
                            && !folder.name.contains(['/', '\0'])
                    })
            }
            Self::Unreadable { path, .. } => absolute(path),
        }
    }
}

/// `path` with `.`, `..` and repeated slashes taken out as written: `..` takes away the name
/// before it, never more than the root.
fn normalized(path: &Path) -> PathBuf {
    let mut folder = PathBuf::from("/");
    for component in path.components() {
        match component {
            Component::Normal(name) => folder.push(name),
            Component::ParentDir => {
                folder.pop();
            }
            Component::RootDir | Component::CurDir | Component::Prefix(_) => {}
        }
    }
    folder
}

fn problem_of(kind: ErrorKind) -> FolderProblem {
    match kind {
        // A file on the way (`/a/file/b`): nothing is there by that path.
        ErrorKind::NotFound | ErrorKind::NotADirectory => FolderProblem::NotFound,
        ErrorKind::PermissionDenied => FolderProblem::NoPermission,
        _ => FolderProblem::Other,
    }
}

/// A folder, or a link to one.
fn is_folder(entry: &fs::DirEntry) -> bool {
    let Ok(kind) = entry.file_type() else {
        return false;
    };
    kind.is_dir()
        || (kind.is_symlink() && fs::metadata(entry.path()).is_ok_and(|target| target.is_dir()))
}

fn holds_git(folder: &Path) -> bool {
    fs::metadata(folder.join(".git")).is_ok_and(|git| git.is_dir() || git.is_file())
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;
    use crate::testing::{path_text, scratch};

    const WIDE: Bounds = Bounds {
        listed: 100,
        looked_at: 1000,
        name: 255,
        path: 4096,
    };

    fn listed(look: FolderLook) -> (String, Option<String>, bool, Vec<(String, bool)>, bool) {
        match look {
            FolderLook::Listed {
                path,
                parent,
                repository,
                folders,
                truncated,
            } => (
                path,
                parent,
                repository,
                folders
                    .into_iter()
                    .map(|folder| (folder.name, folder.repository))
                    .collect(),
                truncated,
            ),
            FolderLook::Unreadable { problem, .. } => panic!("unreadable: {problem:?}"),
        }
    }

    fn names(look: FolderLook) -> Vec<String> {
        listed(look).3.into_iter().map(|(name, _)| name).collect()
    }

    fn mkdir(path: &Path) {
        fs::create_dir_all(path).unwrap();
    }

    #[test]
    fn only_folders_are_listed_and_not_hidden_ones_and_links_to_folders_are_folders() {
        let scratch = scratch();
        let root = scratch.path.join("root");
        mkdir(&root.join("plain"));
        mkdir(&root.join(".hidden"));
        fs::write(root.join("file.txt"), "x").unwrap();
        fs::write(root.join(".hidden-file"), "x").unwrap();
        mkdir(&scratch.path.join("elsewhere"));
        symlink(scratch.path.join("elsewhere"), root.join("linked")).unwrap();
        symlink(root.join("file.txt"), root.join("link-to-file")).unwrap();
        symlink(scratch.path.join("nothing"), root.join("broken")).unwrap();
        symlink(scratch.path.join("elsewhere"), root.join(".hidden-link")).unwrap();
        let (path, parent, repository, folders, truncated) = listed(look(&root, WIDE).unwrap());
        assert_eq!(path, path_text(&root));
        assert_eq!(parent, Some(path_text(&scratch.path)));
        assert!(!repository);
        assert_eq!(
            folders,
            [("linked".to_owned(), false), ("plain".to_owned(), false)]
        );
        assert!(!truncated);
    }

    #[test]
    fn a_folder_holding_git_is_a_repository_whether_it_is_a_folder_or_a_file() {
        let scratch = scratch();
        let root = scratch.path.join("root");
        mkdir(&root.join("main/.git"));
        mkdir(&root.join("worktree"));
        fs::write(root.join("worktree/.git"), "gitdir: /elsewhere\n").unwrap();
        mkdir(&root.join("plain/sub/.git"));
        let (_, _, repository, folders, _) = listed(look(&root, WIDE).unwrap());
        assert!(!repository);
        assert_eq!(
            folders,
            [
                ("main".to_owned(), true),
                ("plain".to_owned(), false),
                ("worktree".to_owned(), true),
            ]
        );
        let (_, _, repository, folders, _) = listed(look(&root.join("main"), WIDE).unwrap());
        assert!(repository);
        // `.git` itself is hidden.
        assert!(folders.is_empty());
    }

    #[test]
    fn folders_are_in_order_of_their_names_without_regard_to_case() {
        let scratch = scratch();
        let root = scratch.path.join("root");
        // No two names differ only in case: a Mac's disk usually takes them for one.
        for name in ["beta", "Alpha", "gamma", "Delta", "10", "9", "épée"] {
            mkdir(&root.join(name));
        }
        assert_eq!(
            names(look(&root, WIDE).unwrap()),
            ["10", "9", "Alpha", "beta", "Delta", "gamma", "épée"]
        );
    }

    #[test]
    fn a_folder_holding_too_much_is_cut_and_says_so() {
        let scratch = scratch();
        let root = scratch.path.join("root");
        for n in 0..6 {
            mkdir(&root.join(format!("f{n}")));
        }
        fs::write(root.join("a-file"), "x").unwrap();
        let listed_four = Bounds { listed: 4, ..WIDE };
        let (_, _, _, folders, truncated) = listed(look(&root, listed_four).unwrap());
        // The first four by name, whatever order the folder gives them in.
        assert_eq!(
            folders
                .iter()
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>(),
            ["f0", "f1", "f2", "f3"]
        );
        assert!(truncated);
        let all_six = Bounds { listed: 6, ..WIDE };
        assert!(!listed(look(&root, all_six).unwrap()).4);
        // Seven entries, three looked at: at most three listed, and cut.
        let three_looked_at = Bounds {
            looked_at: 3,
            ..WIDE
        };
        let (_, _, _, folders, truncated) = listed(look(&root, three_looked_at).unwrap());
        assert!(folders.len() <= 3);
        assert!(truncated);
        let seven_looked_at = Bounds {
            looked_at: 7,
            ..WIDE
        };
        assert!(!listed(look(&root, seven_looked_at).unwrap()).4);
    }

    #[test]
    fn a_name_longer_than_its_bound_is_left_out() {
        let scratch = scratch();
        let root = scratch.path.join("root");
        mkdir(&root.join("short"));
        mkdir(&root.join("x".repeat(40)));
        let bounds = Bounds { name: 39, ..WIDE };
        assert_eq!(names(look(&root, bounds).unwrap()), ["short"]);
        assert_eq!(names(look(&root, WIDE).unwrap()).len(), 2);
    }

    // A Mac's disk refuses a name that is not UTF-8; Linux keeps one.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_name_that_is_not_utf8_is_left_out() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;
        let scratch = scratch();
        let root = scratch.path.join("root");
        mkdir(&root.join("fine"));
        mkdir(&root.join(OsStr::from_bytes(b"bad\xff")));
        assert_eq!(names(look(&root, WIDE).unwrap()), ["fine"]);
    }

    #[test]
    fn what_cannot_be_looked_at_says_why() {
        let scratch = scratch();
        let file = scratch.path.join("file.txt");
        fs::write(&file, "x").unwrap();
        let problem = |path: &Path| match look(path, WIDE).unwrap() {
            FolderLook::Unreadable { path, problem } => (path, problem),
            FolderLook::Listed { .. } => panic!("listed"),
        };
        let missing = scratch.path.join("missing");
        assert_eq!(
            problem(&missing),
            (path_text(&missing), FolderProblem::NotFound)
        );
        assert_eq!(
            problem(&file),
            (path_text(&file), FolderProblem::NotAFolder)
        );
        assert_eq!(problem(&file.join("below")).1, FolderProblem::NotFound);
        // Without the right to read (the Linux server runs the tests as root, which has every
        // right, so the mapping is what is tested).
        assert_eq!(
            problem_of(ErrorKind::PermissionDenied),
            FolderProblem::NoPermission
        );
        assert_eq!(
            problem_of(ErrorKind::NotADirectory),
            FolderProblem::NotFound
        );
        assert_eq!(problem_of(ErrorKind::Interrupted), FolderProblem::Other);
    }

    #[test]
    fn a_relative_path_is_refused() {
        assert!(look(Path::new("relative/folder"), WIDE).is_err());
        assert!(look(Path::new(""), WIDE).is_err());
    }

    #[test]
    fn the_path_is_given_back_without_dots_and_repeated_slashes_and_the_root_has_no_parent() {
        let scratch = scratch();
        let root = scratch.path.join("root");
        mkdir(&root.join("a"));
        let written = format!("{}//a/./../a/", path_text(&root));
        let (path, parent, ..) = listed(look(Path::new(&written), WIDE).unwrap());
        assert_eq!(path, path_text(&root.join("a")));
        assert_eq!(parent, Some(path_text(&root)));
        let (path, parent, ..) = listed(look(Path::new("/.."), WIDE).unwrap());
        assert_eq!(path, "/");
        assert_eq!(parent, None);
        assert_eq!(normalized(Path::new("/a/b/../../../c")), Path::new("/c"));
    }

    #[test]
    fn an_answer_is_checked_against_the_bounds_and_what_a_look_gives() {
        let scratch = scratch();
        let root = scratch.path.join("root");
        mkdir(&root.join("one"));
        assert!(look(&root, WIDE).unwrap().within(WIDE));
        let entry = |name: &str| FolderEntry {
            name: name.to_owned(),
            repository: false,
        };
        let answer =
            |path: &str, parent: Option<&str>, folders: Vec<FolderEntry>| FolderLook::Listed {
                path: path.to_owned(),
                parent: parent.map(str::to_owned),
                repository: false,
                folders,
                truncated: false,
            };
        assert!(answer("/a", Some("/"), vec![entry("b")]).within(WIDE));
        assert!(answer("/", None, Vec::new()).within(WIDE));
        for bad in [
            answer("a", None, Vec::new()),
            answer("/a", Some("rel"), Vec::new()),
            answer(&format!("/{}", "x".repeat(4096)), None, Vec::new()),
            answer("/a", None, vec![entry("")]),
            answer("/a", None, vec![entry(".hidden")]),
            answer("/a", None, vec![entry("b/c")]),
            answer("/a", None, vec![entry("b\0")]),
            answer("/a", None, vec![entry(&"x".repeat(256))]),
            answer("/a", None, vec![entry("b"); 101]),
        ] {
            assert!(!bad.within(WIDE), "{bad:?}");
        }
        assert!(
            FolderLook::Unreadable {
                path: "/gone".into(),
                problem: FolderProblem::NotFound
            }
            .within(WIDE)
        );
        assert!(
            !FolderLook::Unreadable {
                path: "gone".into(),
                problem: FolderProblem::Other
            }
            .within(WIDE)
        );
    }
}
