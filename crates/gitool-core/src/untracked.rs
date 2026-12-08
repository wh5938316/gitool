//! Untracked files as patches, so that the unstaged diff shows the new files agents
//! create, without touching the index: `git add --intent-to-add` would make git print
//! them, but it writes the index, which a concurrent `git commit` may be holding.
//!
//! The sections are made here, in the shape `git diff` gives a file added with
//! `--intent-to-add` (a test compares the two byte for byte). Two git processes serve
//! every file at once: `git check-attr` (files marked `-diff` or `binary` show as
//! binary, as git would show them) and `git hash-object` (the `index` line names the
//! content, which is how the page tells a changed file from an unchanged one on reload).

use std::collections::HashMap;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use crate::git::{self, GitError};

/// The untracked, non-ignored files under `root`, relative to it. A nested repository
/// or a worktree inside the checkout is listed by git as `dir/` and is left out: it is
/// not a file, and its changes are its own.
pub(crate) fn untracked_paths(root: &Path, only: Option<&str>) -> Result<Vec<String>, GitError> {
    let mut args = vec!["ls-files", "--others", "--exclude-standard", "-z"];
    if let Some(path) = only {
        args.extend(["--", path]);
    }
    let raw = git::output(root, &args)?;
    Ok(git::nul_fields(&raw)
        .filter(|path| !path.ends_with('/'))
        .collect())
}

/// The top of the checkout that `dir` is in. Callers almost always pass the top
/// already, which a `.git` entry shows without starting git.
pub(crate) fn checkout_root(dir: &Path) -> Result<std::path::PathBuf, GitError> {
    if dir.join(".git").exists() {
        return Ok(dir.to_path_buf());
    }
    let raw = git::output(dir, &["rev-parse", "--show-toplevel"])?;
    Ok(String::from_utf8_lossy(&raw).trim_end_matches('\n').into())
}

/// One untracked file's section of the patch.
pub(crate) struct UntrackedPatch {
    pub bytes: Vec<u8>,
    /// Set when the file is over the size limit and `bytes` is its header alone: the
    /// file's size, which its patch exceeds by about one byte per line.
    pub truncated_size: Option<u64>,
}

/// git looks this far into a file for a NUL byte to decide that it is binary.
const BINARY_SNIFF_BYTES: usize = 8000;

/// The size above which an untracked file's lines are not counted for the staging list: its
/// patch in the diff is then its header alone until the page asks for the rest, and shows no
/// count either. Equal to the page's `DEFAULT_MAX_FILE_BYTES` (`src/features/diff/options.ts`),
/// the limit the Uncommitted diff loads with: change both together.
pub(crate) const COUNTED_BYTES: usize = 1_000_000;

enum Kind {
    Regular { executable: bool, size: u64 },
    Symlink(Vec<u8>),
}

struct Candidate<'a> {
    path: &'a str,
    kind: Kind,
}

/// Makes the patch of each file in `paths` (relative to `root`) and hands it to
/// `each`, in order, until `each` returns false. Files that vanish meanwhile, and
/// anything that is neither a file nor a symbolic link, are skipped. Returns false
/// when `each` asked to stop.
pub(crate) fn untracked_patches(
    root: &Path,
    paths: &[String],
    max_file_bytes: Option<usize>,
    full_index: bool,
    mut each: impl FnMut(UntrackedPatch) -> bool,
) -> Result<bool, GitError> {
    let candidates = candidates(root, paths);
    if candidates.is_empty() {
        return Ok(true);
    }
    let binary_by_attribute = binary_by_attribute(root, &candidates)?;
    let oids = object_ids(root, &candidates)?;

    for candidate in &candidates {
        let Some(oid) = oids.get(candidate.path) else {
            continue;
        };
        let forced_binary = binary_by_attribute.contains(candidate.path);
        let shown_oid = if full_index {
            oid.as_str()
        } else {
            &oid[..oid.len().min(7)]
        };
        let Some(patch) = make_patch(root, candidate, shown_oid, forced_binary, max_file_bytes)
        else {
            continue;
        };
        if !each(patch) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// What is at each of `paths` (relative to `root`): a file or a symbolic link; anything
/// else, and whatever vanished meanwhile, is left out.
fn candidates<'a>(root: &Path, paths: &'a [String]) -> Vec<Candidate<'a>> {
    paths
        .iter()
        .filter_map(|path| {
            let full = root.join(path);
            let metadata = std::fs::symlink_metadata(&full).ok()?;
            let kind = if metadata.file_type().is_symlink() {
                Kind::Symlink(
                    std::fs::read_link(&full)
                        .ok()?
                        .into_os_string()
                        .into_encoded_bytes(),
                )
            } else if metadata.is_file() {
                Kind::Regular {
                    executable: metadata.permissions().mode() & 0o100 != 0,
                    size: metadata.len(),
                }
            } else {
                return None;
            };
            Some(Candidate { path, kind })
        })
        .collect()
}

/// An untracked file as staging sees it: its mode and the blob `git add` would make of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UntrackedEntry {
    pub path: String,
    pub mode: &'static str,
    pub oid: String,
    /// How many lines its patch adds, as the diff shows it (see [`added_lines`]); `None` for a
    /// binary or empty file, one over the limit, or when not counted.
    pub lines: Option<u32>,
}

/// The mode and blob id of each untracked file in `paths` (relative to `root`), filters
/// applied, nothing written, and with `count_up_to` how many lines each one's patch adds (files
/// larger than that are not counted). Files that vanished meanwhile are left out.
pub(crate) fn untracked_entries(
    root: &Path,
    paths: &[String],
    count_up_to: Option<usize>,
) -> Result<Vec<UntrackedEntry>, GitError> {
    let candidates = candidates(root, paths);
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    let oids = object_ids(root, &candidates)?;
    // Which files git shows as binary whatever their content: only asked when counting.
    let binary_by_attribute = match count_up_to {
        Some(_) => binary_by_attribute(root, &candidates)?,
        None => Default::default(),
    };
    Ok(candidates
        .iter()
        .filter_map(|candidate| {
            let oid = oids.get(candidate.path)?;
            Some(UntrackedEntry {
                path: candidate.path.to_owned(),
                mode: mode_of(&candidate.kind),
                oid: oid.clone(),
                lines: count_up_to.and_then(|limit| {
                    added_lines(
                        root,
                        candidate,
                        binary_by_attribute.contains(candidate.path),
                        limit,
                    )
                }),
            })
        })
        .collect())
}

/// How many lines `make_patch` adds for a file, by the same rules: none for an empty file,
/// one larger than `limit` (its patch is its header alone), or a binary one (by content or by
/// attribute); otherwise every line of its content (a symbolic link's target is one line). The
/// staging list shows this, and it must equal the count in the file's header in the diff.
fn added_lines(
    root: &Path,
    candidate: &Candidate<'_>,
    forced_binary: bool,
    limit: usize,
) -> Option<u32> {
    let content = match &candidate.kind {
        Kind::Symlink(target) => target.clone(),
        Kind::Regular { size, .. } => {
            if *size == 0 || *size > limit as u64 {
                return None;
            }
            std::fs::read(root.join(candidate.path)).ok()?
        }
    };
    if content.is_empty() || forced_binary || looks_binary(&content) {
        return None;
    }
    Some(u32::try_from(line_count(&content)).unwrap_or(u32::MAX))
}

/// How many lines `content` (not empty) has: a last line without a line end counts.
fn line_count(content: &[u8]) -> usize {
    hunk_body(content).split(|byte| *byte == b'\n').count()
}

/// `content` without its last line end, if it has one: what the hunk's lines are cut from.
fn hunk_body(content: &[u8]) -> &[u8] {
    content.strip_suffix(b"\n").unwrap_or(content)
}

fn mode_of(kind: &Kind) -> &'static str {
    match kind {
        Kind::Symlink(_) => "120000",
        Kind::Regular {
            executable: true, ..
        } => "100755",
        Kind::Regular { .. } => "100644",
    }
}

fn make_patch(
    root: &Path,
    candidate: &Candidate<'_>,
    short_oid: &str,
    forced_binary: bool,
    max_file_bytes: Option<usize>,
) -> Option<UntrackedPatch> {
    let path = candidate.path;
    let mode = mode_of(&candidate.kind);
    let new_side = quoted("b/", path);
    // The missing side as long as the id shown: seven zeros, or the full id's length.
    let zeros = "0".repeat(short_oid.len());
    let mut bytes = format!(
        "diff --git {} {new_side}\nnew file mode {mode}\nindex {zeros}..{short_oid}\n",
        quoted("a/", path)
    )
    .into_bytes();

    let (content, size) = match &candidate.kind {
        Kind::Symlink(target) => (Some(target.clone()), target.len() as u64),
        Kind::Regular { size, .. } => {
            let over_limit = max_file_bytes.is_some_and(|limit| *size > limit as u64);
            // Over the limit only the start is read, enough to tell binary from text.
            let content = if over_limit {
                None
            } else {
                Some(std::fs::read(root.join(path)).ok()?)
            };
            (content, *size)
        }
    };
    if size == 0 {
        // An empty file: git prints no `---`/`+++` lines and no hunk.
        return Some(UntrackedPatch {
            bytes,
            truncated_size: None,
        });
    }
    let binary = forced_binary
        || match &content {
            Some(content) => looks_binary(content),
            None => looks_binary(&read_start(&root.join(path))?),
        };
    if binary {
        bytes.extend_from_slice(
            format!("Binary files /dev/null and {new_side} differ\n").as_bytes(),
        );
        return Some(UntrackedPatch {
            bytes,
            truncated_size: None,
        });
    }
    // Like GNU diff, git ends the `+++` line with a tab when the name holds a space.
    let tab = if path.contains(' ') { "\t" } else { "" };
    bytes.extend_from_slice(format!("--- /dev/null\n+++ {new_side}{tab}\n").as_bytes());
    let Some(content) = content else {
        return Some(UntrackedPatch {
            bytes,
            truncated_size: Some(size),
        });
    };
    push_hunk(&mut bytes, &content);
    Some(UntrackedPatch {
        bytes,
        truncated_size: None,
    })
}

fn looks_binary(content: &[u8]) -> bool {
    content[..content.len().min(BINARY_SNIFF_BYTES)].contains(&0)
}

fn read_start(path: &Path) -> Option<Vec<u8>> {
    let mut start = Vec::with_capacity(BINARY_SNIFF_BYTES);
    std::fs::File::open(path)
        .ok()?
        .take(BINARY_SNIFF_BYTES as u64)
        .read_to_end(&mut start)
        .ok()?;
    Some(start)
}

/// One hunk adding every line of `content`.
fn push_hunk(out: &mut Vec<u8>, content: &[u8]) {
    let ends_with_newline = content.last() == Some(&b'\n');
    let body = hunk_body(content);
    let lines = line_count(content);
    if lines == 1 {
        out.extend_from_slice(b"@@ -0,0 +1 @@\n");
    } else {
        out.extend_from_slice(format!("@@ -0,0 +1,{lines} @@\n").as_bytes());
    }
    for line in body.split(|byte| *byte == b'\n') {
        out.push(b'+');
        out.extend_from_slice(line);
        out.push(b'\n');
    }
    if !ends_with_newline {
        out.extend_from_slice(b"\\ No newline at end of file\n");
    }
}

/// A path as git writes it in a patch header: in double quotes with C escapes when it
/// holds a quote, a backslash or a control character. Other bytes, non-ASCII included,
/// stay as they are (`core.quotePath=false`).
fn quoted(prefix: &str, path: &str) -> String {
    let needs_quotes = path
        .chars()
        .any(|c| c == '"' || c == '\\' || c.is_ascii_control());
    if !needs_quotes {
        return format!("{prefix}{path}");
    }
    let mut out = String::from("\"");
    for c in prefix.chars().chain(path.chars()) {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{7}' => out.push_str("\\a"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{b}' => out.push_str("\\v"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            c if c.is_ascii_control() => out.push_str(&format!("\\{:03o}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The files whose `diff` attribute is unset (`-diff`, or the `binary` macro): git shows
/// them as binary whatever their content.
fn binary_by_attribute<'a>(
    root: &Path,
    candidates: &[Candidate<'a>],
) -> Result<std::collections::HashSet<&'a str>, GitError> {
    let mut input = Vec::new();
    for candidate in candidates {
        input.extend_from_slice(candidate.path.as_bytes());
        input.push(0);
    }
    let raw = git::output_with_input(root, &["check-attr", "-z", "--stdin", "diff"], &input)?;
    let fields: Vec<String> = git::nul_fields(&raw).collect();
    let unset: std::collections::HashSet<String> = fields
        .chunks(3)
        .filter(|triple| triple.len() == 3 && triple[2] == "unset")
        .map(|triple| triple[0].clone())
        .collect();
    Ok(candidates
        .iter()
        .map(|candidate| candidate.path)
        .filter(|path| unset.contains(*path))
        .collect())
}

/// The blob id of every candidate: what `git add` would store, filters applied. Regular
/// files go through one `git hash-object --stdin-paths`; a symbolic link's blob is its
/// target. A file that cannot be hashed (it vanished meanwhile) has no entry.
fn object_ids<'a>(
    root: &Path,
    candidates: &[Candidate<'a>],
) -> Result<HashMap<&'a str, String>, GitError> {
    let mut oids = HashMap::new();
    // `--stdin-paths` reads one path per line, so a name with a line break is hashed
    // on its own.
    let (batch, single): (Vec<&Candidate<'_>>, Vec<&Candidate<'_>>) = candidates
        .iter()
        .filter(|candidate| matches!(candidate.kind, Kind::Regular { .. }))
        .partition(|candidate| !candidate.path.contains('\n'));
    let mut input = Vec::new();
    for candidate in &batch {
        input.extend_from_slice(candidate.path.as_bytes());
        input.push(b'\n');
    }
    let batched = if batch.is_empty() {
        Ok(Vec::new())
    } else {
        git::output_with_input(root, &["hash-object", "--stdin-paths"], &input)
    };
    match batched {
        Ok(raw) => {
            let text = String::from_utf8_lossy(&raw);
            for (candidate, oid) in batch.iter().zip(text.lines()) {
                oids.insert(candidate.path, oid.to_owned());
            }
        }
        // One file vanished between listing and hashing, and git stopped there: hash
        // the rest one by one, skipping whatever is gone.
        Err(_) => {
            for candidate in &batch {
                if let Ok(raw) = git::output(root, &["hash-object", "--", candidate.path]) {
                    oids.insert(
                        candidate.path,
                        String::from_utf8_lossy(&raw).trim().to_owned(),
                    );
                }
            }
        }
    }
    for candidate in single {
        if let Ok(raw) = git::output(root, &["hash-object", "--", candidate.path]) {
            oids.insert(
                candidate.path,
                String::from_utf8_lossy(&raw).trim().to_owned(),
            );
        }
    }
    for candidate in candidates {
        if let Kind::Symlink(target) = &candidate.kind {
            let raw = git::output_with_input(root, &["hash-object", "--stdin"], target)?;
            oids.insert(
                candidate.path,
                String::from_utf8_lossy(&raw).trim().to_owned(),
            );
        }
    }
    Ok(oids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{git, repo_with_commit, scratch, write};

    fn collect(root: &Path, paths: &[String], limit: Option<usize>) -> Vec<UntrackedPatch> {
        let mut patches = Vec::new();
        untracked_patches(root, paths, limit, false, |patch| {
            patches.push(patch);
            true
        })
        .unwrap();
        patches
    }

    #[test]
    fn quoting_matches_git() {
        assert_eq!(quoted("a/", "plain name.txt"), "a/plain name.txt");
        assert_eq!(
            quoted("b/", "\u{6587}\u{4ef6}.txt"),
            "b/\u{6587}\u{4ef6}.txt"
        );
        assert_eq!(quoted("a/", "we\tird\"x\\"), "\"a/we\\tird\\\"x\\\\\"");
        assert_eq!(quoted("a/", "bell\u{1}"), "\"a/bell\\001\"");
    }

    #[test]
    fn hunks_count_lines_and_mark_a_missing_final_newline() {
        let hunk = |content: &[u8]| {
            let mut out = Vec::new();
            push_hunk(&mut out, content);
            String::from_utf8(out).unwrap()
        };
        assert_eq!(hunk(b"x\n"), "@@ -0,0 +1 @@\n+x\n");
        assert_eq!(
            hunk(b"x\ny"),
            "@@ -0,0 +1,2 @@\n+x\n+y\n\\ No newline at end of file\n"
        );
        assert_eq!(hunk(b"\n"), "@@ -0,0 +1 @@\n+\n");
        assert_eq!(hunk(b"a\r\nb\r\n"), "@@ -0,0 +1,2 @@\n+a\r\n+b\r\n");
    }

    /// The sections made here must be what `git diff` prints for the same files once
    /// they are added with `--intent-to-add` (done here only, in a throwaway repository).
    #[test]
    fn sections_are_what_git_prints_for_intent_to_add_files() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, ".gitattributes", "*.lock -diff\n");
        crate::testing::commit_all(&repo, "attributes");
        write(
            &repo,
            "src/new.ts",
            "export const a = 1\nexport const b = 2\n",
        );
        write(&repo, "no-newline.txt", "x\ny");
        write(&repo, "empty.txt", "");
        write(&repo, "image.bin", b"\x89PNG\0\x01\x02");
        write(&repo, "yarn.lock", "looks like text\n");
        write(
            &repo,
            "\u{65b0}\u{3057}\u{3044}/\u{30d5}\u{30a1}\u{30a4}\u{30eb}.md",
            "# \u{898b}\u{51fa}\u{3057}\n",
        );
        write(&repo, "we\tird \"name\".txt", "tab\n");
        write(&repo, "crlf.txt", "a\r\nb\r\n");
        write(&repo, "with space.txt", "s\n");
        write(&repo, "run.sh", "#!/bin/sh\necho hi\n");
        std::fs::set_permissions(repo.join("run.sh"), std::fs::Permissions::from_mode(0o755))
            .unwrap();
        std::os::unix::fs::symlink("src/new.ts", repo.join("link")).unwrap();
        let nested = repo.join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        git(&nested, &["init", "--quiet"]);

        let paths = untracked_paths(&repo, None).unwrap();
        assert!(
            !paths.iter().any(|path| path.starts_with("nested")),
            "{paths:?}"
        );
        assert_eq!(paths.len(), 11);
        let ours: Vec<u8> = collect(&repo, &paths, None)
            .into_iter()
            .flat_map(|patch| patch.bytes)
            .collect();

        let mut add = vec!["add", "--intent-to-add", "--"];
        add.extend(paths.iter().map(String::as_str));
        git(&repo, &add);
        let theirs = git(
            &repo,
            &["-c", "core.abbrev=7", "diff", "--no-color", "--no-ext-diff"],
        );
        let section = |text: &str| -> Vec<String> {
            let mut sections: Vec<String> = text
                .split("diff --git ")
                .filter(|part| !part.is_empty())
                .map(str::to_owned)
                .collect();
            sections.sort();
            sections
        };
        assert_eq!(section(&String::from_utf8(ours).unwrap()), section(&theirs));
    }

    #[test]
    fn with_full_ids_the_sections_are_what_git_prints_with_full_index() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, "plain.txt", "a\nb\n");
        write(&repo, "empty.txt", "");
        write(&repo, "image.bin", b"\x89PNG\0\x01");
        std::os::unix::fs::symlink("plain.txt", repo.join("link")).unwrap();
        let paths = untracked_paths(&repo, None).unwrap();
        let mut ours = Vec::new();
        untracked_patches(&repo, &paths, None, true, |patch| {
            ours.extend(patch.bytes);
            true
        })
        .unwrap();
        let mut add = vec!["add", "--intent-to-add", "--"];
        add.extend(paths.iter().map(String::as_str));
        git(&repo, &add);
        let theirs = git(
            &repo,
            &["diff", "--no-color", "--no-ext-diff", "--full-index"],
        );
        assert_eq!(String::from_utf8(ours).unwrap(), theirs);
    }

    #[test]
    fn a_file_over_the_limit_is_its_header_and_its_size() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let big: String = (0..2000).map(|n| format!("line {n}\n")).collect();
        write(&repo, "big.txt", &big);
        write(
            &repo,
            "big.bin",
            [vec![0_u8; 10], vec![1_u8; 5000]].concat(),
        );
        write(&repo, "small.txt", "s\n");
        let paths = untracked_paths(&repo, None).unwrap();
        let patches = collect(&repo, &paths, Some(1000));
        let by_name = |name: &str| {
            patches
                .iter()
                .find(|patch| {
                    String::from_utf8_lossy(&patch.bytes).contains(&format!("b/{name}\n"))
                })
                .unwrap()
        };
        let big_patch = by_name("big.txt");
        assert_eq!(big_patch.truncated_size, Some(big.len() as u64));
        let text = String::from_utf8_lossy(&big_patch.bytes);
        assert!(text.ends_with("--- /dev/null\n+++ b/big.txt\n"), "{text}");
        let binary = String::from_utf8_lossy(&by_name("big.bin").bytes).into_owned();
        assert!(
            binary.contains("Binary files"),
            "a binary file is small whatever its size"
        );
        assert_eq!(by_name("small.txt").truncated_size, None);
    }

    #[test]
    fn vanished_files_are_skipped() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        write(&repo, "kept.txt", "k\n");
        let paths = vec!["kept.txt".to_owned(), "gone.txt".to_owned()];
        let patches = collect(&repo, &paths, None);
        assert_eq!(patches.len(), 1);
        assert!(String::from_utf8_lossy(&patches[0].bytes).contains("+k\n"));
    }

    #[test]
    fn the_checkout_root_is_found_from_inside() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        std::fs::create_dir_all(repo.join("sub")).unwrap();
        assert_eq!(checkout_root(&repo).unwrap(), repo);
        assert_eq!(checkout_root(&repo.join("sub")).unwrap(), repo);
    }
}
