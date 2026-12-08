//! Directory paths as the agents wrote them, made comparable with the paths git reports,
//! and what resumes a session: the shell command, and the link Claude Desktop opens.

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

/// Makes a recorded directory comparable with registered repositories and git's worktree
/// paths, which are canonical: an agent may have written `/var/...` for `/private/var/...`,
/// or gone through a symbolic link. The directory itself may be gone (a deleted worktree),
/// so the deepest part of it that still exists is made canonical and the rest is appended
/// as written. A relative path is only tidied.
#[must_use]
pub fn normalize(path: &str) -> String {
    let tidy = lexical(path);
    if !tidy.starts_with('/') {
        return tidy;
    }
    let mut base = PathBuf::from(&tidy);
    let mut rest = Vec::new();
    loop {
        if let Ok(canonical) = std::fs::canonicalize(&base) {
            let mut out = canonical;
            for part in rest.iter().rev() {
                out.push(part);
            }
            return out.to_string_lossy().into_owned();
        }
        match (base.file_name(), base.parent()) {
            (Some(name), Some(parent)) => {
                rest.push(name.to_owned());
                base = parent.to_path_buf();
            }
            _ => return tidy,
        }
    }
}

/// `normalize`, remembering answers: a scan or a query sees the same few directories many
/// times.
#[derive(Default)]
pub(crate) struct Normalizer {
    known: HashMap<String, String>,
}

impl Normalizer {
    pub fn get(&mut self, path: &str) -> String {
        if let Some(found) = self.known.get(path) {
            return found.clone();
        }
        let normalized = normalize(path);
        self.known.insert(path.to_owned(), normalized.clone());
        normalized
    }
}

/// Removes `.`, empty parts and a trailing slash, and resolves `..` without asking the disk.
fn lexical(path: &str) -> String {
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => parts.push(part.to_str().unwrap_or_default()),
            Component::ParentDir => {
                if parts.pop().is_none() && !absolute {
                    parts.push("..");
                }
            }
            Component::RootDir | Component::CurDir | Component::Prefix(_) => {}
        }
    }
    let joined = parts.join("/");
    if absolute {
        format!("/{joined}")
    } else {
        joined
    }
}

/// Whether `path` is `root` or inside it. Both normalized.
#[must_use]
pub fn is_within(path: &str, root: &str) -> bool {
    if root == "/" {
        return path.starts_with('/');
    }
    path.strip_prefix(root)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// `text` as one word for a POSIX shell (bash, zsh): as it is when it holds only characters
/// no shell treats specially, otherwise in single quotes, with each `'` written `'\''`.
/// Spaces, quotes, `$`, `~` and non-ASCII text all end up quoted.
#[must_use]
pub fn shell_quote(text: &str) -> Cow<'_, str> {
    let plain = !text.is_empty()
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_@%+=:,./-".contains(c));
    if plain {
        Cow::Borrowed(text)
    } else {
        Cow::Owned(format!("'{}'", text.replace('\'', r"'\''")))
    }
}

/// Which program resumes a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resumer {
    Claude,
    Codex,
}

/// The command a person pastes into a terminal to resume a session in `directory`:
/// `cd <directory> && claude --resume <id>` or `cd <directory> && codex resume <id>`.
/// `config_root` is the configuration directory the session was found in when it is not the
/// program's default (`~/.claude`, `~/.codex`): the program must be pointed at it
/// (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) or it will not find the session.
#[must_use]
pub fn resume_command(
    resumer: Resumer,
    id: &str,
    directory: &str,
    config_root: Option<&str>,
) -> String {
    let (variable, program) = match resumer {
        Resumer::Claude => ("CLAUDE_CONFIG_DIR", "claude --resume"),
        Resumer::Codex => ("CODEX_HOME", "codex resume"),
    };
    let environment = config_root
        .map(|root| format!("{variable}={} ", shell_quote(root)))
        .unwrap_or_default();
    format!(
        "cd {} && {environment}{program} {}",
        shell_quote(directory),
        shell_quote(id)
    )
}

/// The link that has Claude Desktop open a Claude Code session: `claude://resume?session=<id>`,
/// with the id `claude --resume` takes (Desktop's index calls it `cliSessionId`; not the index's
/// own `local_<uuid>`).
///
/// Not a documented interface. The owner found that it opens the session in Desktop; Claude
/// Code's documentation mentions it only in the example of one error message ("Couldn't open
/// Claude Desktop"), with no parameters, versions or promise that it stays. It looks like the
/// link `/desktop` and `claude --desktop --resume <id>` hand to Desktop (a guess: nothing says
/// so). Whatever app registered `claude://` gets it, so a session another configuration folder
/// holds (a second Desktop started with `CLAUDE_CONFIG_DIR`) gets no link.
///
/// Built only from an id shaped like a UUID (8-4-4-4-12 hex digits): nothing else (`&`, `#`, a
/// second parameter) can get into the link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopLink {
    link: String,
    id_at: usize,
}

impl DesktopLink {
    const PREFIX: &'static str = "claude://resume?session=";

    /// The link for the session `id`; `None` unless `id` is a UUID.
    #[must_use]
    pub fn for_session(id: &str) -> Option<Self> {
        is_uuid(id).then(|| Self {
            link: format!("{}{id}", Self::PREFIX),
            id_at: Self::PREFIX.len(),
        })
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.link
    }

    /// The session id in it.
    #[must_use]
    pub fn session_id(&self) -> &str {
        &self.link[self.id_at..]
    }
}

/// Whether `text` is a UUID as Claude Code writes its session ids: 8-4-4-4-12 hexadecimal
/// digits (either case), nothing before or after.
fn is_uuid(text: &str) -> bool {
    const DASHES: [usize; 4] = [8, 13, 18, 23];
    text.len() == 36
        && text.bytes().enumerate().all(|(at, byte)| {
            if DASHES.contains(&at) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::scratch;

    #[test]
    fn a_recorded_directory_is_made_canonical_as_far_as_it_exists() {
        let scratch = scratch();
        let real = scratch.path.join("real");
        std::fs::create_dir_all(real.join("sub")).unwrap();
        let link = scratch.path.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let real_text = real.to_str().unwrap();
        assert_eq!(
            normalize(link.join("sub").to_str().unwrap()),
            format!("{real_text}/sub")
        );
        // Gone below the link: the existing part is resolved, the rest kept as written.
        assert_eq!(
            normalize(&format!("{}/gone/deeper/", link.display())),
            format!("{real_text}/gone/deeper")
        );
        assert_eq!(
            normalize(&format!("{real_text}/./sub/../sub")),
            format!("{real_text}/sub")
        );
        assert_eq!(normalize("relative/./x"), "relative/x");
        // The temporary directory's own spelling: /var is a link to /private/var on macOS.
        let tmp = std::env::temp_dir();
        assert_eq!(
            normalize(tmp.join("gitool-no-such-dir").to_str().unwrap()),
            format!(
                "{}/gitool-no-such-dir",
                tmp.canonicalize().unwrap().display()
            )
        );
    }

    #[test]
    fn within_compares_whole_parts() {
        assert!(is_within("/a/b", "/a/b"));
        assert!(is_within("/a/b/c", "/a/b"));
        assert!(!is_within("/a/bc", "/a/b"));
        assert!(!is_within("/a", "/a/b"));
        assert!(is_within("/a", "/"));
    }

    #[test]
    fn quoting_for_the_shell() {
        assert_eq!(shell_quote("/Users/a/repo-1.x"), "/Users/a/repo-1.x");
        assert_eq!(shell_quote("/w/my repo"), "'/w/my repo'");
        assert_eq!(shell_quote("/w/it's"), r"'/w/it'\''s'");
        assert_eq!(shell_quote("/w/\u{65e5}\u{672c}"), "'/w/\u{65e5}\u{672c}'");
        assert_eq!(shell_quote("$(x)"), "'$(x)'");
        assert_eq!(shell_quote("~/x"), "'~/x'");
        assert_eq!(shell_quote(""), "''");
    }

    #[test]
    fn resume_commands() {
        assert_eq!(
            resume_command(Resumer::Claude, "abc-1", "/w/my repo", None),
            "cd '/w/my repo' && claude --resume abc-1"
        );
        assert_eq!(
            resume_command(
                Resumer::Claude,
                "abc-1",
                "/w/r",
                Some("/Users/a/.claude-work")
            ),
            "cd /w/r && CLAUDE_CONFIG_DIR=/Users/a/.claude-work claude --resume abc-1"
        );
        assert_eq!(
            resume_command(Resumer::Codex, "t-1", "/w/\"q\"", Some("/x/codex home")),
            "cd '/w/\"q\"' && CODEX_HOME='/x/codex home' codex resume t-1"
        );
    }

    // Synthetic ids only.
    #[test]
    fn a_desktop_link_is_made_from_a_uuid_and_nothing_else() {
        let id = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
        let link = DesktopLink::for_session(id).unwrap();
        assert_eq!(
            link.as_str(),
            "claude://resume?session=0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
        );
        assert_eq!(link.session_id(), id);
        assert!(DesktopLink::for_session("0A1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D").is_some());
        for refused in [
            "",
            "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d&x=1",
            "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c&x",
            "local_0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
            "local_0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b",
            "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d0",
            "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4",
            "0a1b2c3d4e5f-4a6b-8c7d-9e0f1a2b3c4d-",
            "0a1b2c3g-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
            "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4\u{e9}",
            " 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4",
            "s-a",
        ] {
            assert_eq!(DesktopLink::for_session(refused), None, "{refused:?}");
        }
    }
}
