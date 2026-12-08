//! What a checkout's index holds, as a short stamp: the same stamp for the same entries (path,
//! mode, object, stage and the flags that change what git reports), whatever their file times
//! and sizes say. Read straight from the index file, which is only read.
//!
//! The page uses it to tell whether the watcher's report of an index change is one it has
//! already read: the list of uncommitted changes carries the stamp of the index it was read
//! from (`staging::Uncommitted::index_stamp`), and a report of a change to nothing but the index
//! carries the stamp of the index as it is then (`watch::IndexOnly`). Equal stamps: nothing the
//! list shows has changed.
//!
//! Why not the file's time, size or trailing checksum: the file is rewritten without a change
//! to what it holds whenever someone refreshes the files' recorded times (an agent's or a
//! terminal's `git status`; a porcelain `git diff`, gitool's reads included, when they are stale,
//! the known issue in `diff.rs`), and such a rewrite says nothing about the list. An index
//! written with `index.skipHash` has no checksum at all. And two changes within one second need
//! not change its time.
//!
//! Anything not fully understood is no stamp at all (`None`), so that the page reads as it
//! always did: an unknown version, a split index (its entries are partly in another file), a
//! file that does not parse to its end.

use std::hash::{DefaultHasher, Hasher};
use std::path::Path;

/// The stamp of the index at `index` (a file `git rev-parse --git-path index` names), whose
/// objects are named in `object_format` (`sha1` or `sha256`, as `--show-object-format` says).
/// An index file that does not exist holds no entries.
#[must_use]
pub(crate) fn of(index: &Path, object_format: &str) -> Option<String> {
    let hash_len = match object_format {
        "sha1" => 20,
        "sha256" => 32,
        _ => return None,
    };
    let bytes = match std::fs::read(index) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(_) => return None,
    };
    // Two hashers seeded apart: 128 bits, so that two different indexes are never taken for
    // one. Both live only as long as the app does (the page compares stamps made by one run).
    let mut first = DefaultHasher::new();
    let mut second = DefaultHasher::new();
    second.write_u8(0xA5);
    let mut count = 0_u64;
    if !bytes.is_empty() {
        walk(&bytes, hash_len, |entry| {
            count += 1;
            for hasher in [&mut first, &mut second] {
                hasher.write_u32(entry.mode);
                hasher.write(entry.object);
                hasher.write_u16(entry.flags);
                hasher.write_u16(entry.extended);
                hasher.write_usize(entry.path.len());
                hasher.write(entry.path);
            }
        })?;
    }
    first.write_u64(count);
    second.write_u64(count);
    Some(format!("{:016x}{:016x}", first.finish(), second.finish()))
}

/// One entry of an index, as far as what git reports depends on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry<'a> {
    pub mode: u32,
    pub object: &'a [u8],
    /// Assume-valid and the stage (the name's length left out).
    pub flags: u16,
    /// Skip-worktree and intent-to-add; 0 when the entry has no extended flags.
    pub extended: u16,
    pub path: &'a [u8],
}

const ASSUME_VALID: u16 = 0x8000;
const EXTENDED: u16 = 0x4000;
const STAGE: u16 = 0x3000;
const NAME_LENGTH: u16 = 0x0fff;
/// The stat fields before the object name: times, device, inode, mode, owner, size.
const STAT_BYTES: usize = 40;
const MODE_AT: usize = 24;

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

/// git's variable-length number of index version 4 (`varint.c`); with where it ends.
fn varint(bytes: &[u8], mut at: usize) -> Option<(usize, usize)> {
    let mut byte = *bytes.get(at)?;
    at += 1;
    let mut value = usize::from(byte & 0x7f);
    while byte & 0x80 != 0 {
        value = value.checked_add(1)?.checked_mul(128)?;
        byte = *bytes.get(at)?;
        at += 1;
        value = value.checked_add(usize::from(byte & 0x7f))?;
    }
    Some((value, at))
}

/// Calls `each` with every entry of the index `bytes`, in order. `None` for anything not
/// understood: then nothing can be said of the index.
pub(crate) fn walk(bytes: &[u8], hash_len: usize, mut each: impl FnMut(Entry<'_>)) -> Option<()> {
    if bytes.get(..4)? != b"DIRC" {
        return None;
    }
    let version = u32_at(bytes, 4)?;
    if !(2..=4).contains(&version) {
        return None;
    }
    let count = u32_at(bytes, 8)?;
    let end = bytes.len().checked_sub(hash_len)?;
    let mut at = 12;
    // Version 4 names each path by what it keeps of the one before.
    let mut previous: Vec<u8> = Vec::new();
    for _ in 0..count {
        let start = at;
        let mode = u32_at(bytes, start + MODE_AT)?;
        let object = bytes.get(start + STAT_BYTES..start + STAT_BYTES + hash_len)?;
        let raw_flags = u16_at(bytes, start + STAT_BYTES + hash_len)?;
        at = start + STAT_BYTES + hash_len + 2;
        let extended = if raw_flags & EXTENDED == 0 {
            0
        } else {
            if version < 3 {
                return None;
            }
            let extended = u16_at(bytes, at)?;
            at += 2;
            extended
        };
        let path = if version == 4 {
            let (drop, after) = varint(bytes, at)?;
            let rest = bytes.get(after..end)?;
            let length = rest.iter().position(|byte| *byte == 0)?;
            previous.truncate(previous.len().checked_sub(drop)?);
            previous.extend_from_slice(&rest[..length]);
            at = after + length + 1;
            previous.as_slice()
        } else {
            let rest = bytes.get(at..end)?;
            let length = rest.iter().position(|byte| *byte == 0)?;
            let named = usize::from(raw_flags & NAME_LENGTH);
            if named != usize::from(NAME_LENGTH) && named != length {
                return None;
            }
            let path = &rest[..length];
            // Padded with NULs to a multiple of eight bytes, at least one.
            let size = at - start + length;
            at = start + ((size + 8) & !7);
            if at > end || bytes[start + size..at].iter().any(|byte| *byte != 0) {
                return None;
            }
            path
        };
        if path.is_empty() {
            return None;
        }
        each(Entry {
            mode,
            object,
            flags: raw_flags & (ASSUME_VALID | STAGE),
            extended,
            path,
        });
    }
    // Extensions to the end: a split index keeps entries in another file.
    while at < end {
        let signature = bytes.get(at..at + 4)?;
        if signature == b"link" {
            return None;
        }
        let size = usize::try_from(u32_at(bytes, at + 4)?).ok()?;
        at = at.checked_add(8)?.checked_add(size)?;
    }
    (at == end).then_some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{git, repo_with_commit, scratch, write};
    use std::path::PathBuf;

    fn index_of(repo: &Path) -> PathBuf {
        PathBuf::from(
            git(
                repo,
                &["rev-parse", "--path-format=absolute", "--git-path", "index"],
            )
            .trim(),
        )
    }

    /// The entries as `git ls-files --stage` prints them.
    fn listed(repo: &Path) -> Vec<String> {
        git(repo, &["ls-files", "--stage", "-z"])
            .split('\0')
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect()
    }

    /// The entries as `walk` reads them, printed as `ls-files --stage` does.
    fn walked(repo: &Path, hash_len: usize) -> Vec<String> {
        let bytes = std::fs::read(index_of(repo)).unwrap();
        let mut entries = Vec::new();
        walk(&bytes, hash_len, |entry| {
            let object: String = entry.object.iter().map(|b| format!("{b:02x}")).collect();
            entries.push(format!(
                "{:06o} {object} {}\t{}",
                entry.mode,
                (entry.flags & STAGE) >> 12,
                String::from_utf8_lossy(entry.path)
            ));
        })
        .expect("the index is understood");
        entries
    }

    fn sample(repo: &Path) {
        write(repo, "b.txt", "b\n");
        write(repo, "deep/er/c.rs", "fn c() {}\n");
        write(repo, "deep/d.sh", "echo d\n");
        write(
            repo,
            "a-much-longer-name-than-the-others/to-check-the-padding.txt",
            "x\n",
        );
        git(repo, &["add", "--all"]);
        git(repo, &["update-index", "--chmod=+x", "deep/d.sh"]);
    }

    fn stamp(repo: &Path) -> String {
        of(&index_of(repo), "sha1").expect("a stamp")
    }

    #[test]
    fn entries_are_what_ls_files_says_in_every_version() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        sample(&repo);
        assert_eq!(walked(&repo, 20), listed(&repo), "version 2");
        let two = stamp(&repo);
        // An intent to add sets an extended flag: version 3.
        write(&repo, "later.txt", "later\n");
        git(&repo, &["add", "--intent-to-add", "later.txt"]);
        assert_eq!(walked(&repo, 20), listed(&repo), "version 3");
        let three = stamp(&repo);
        assert_ne!(
            three, two,
            "an intent to add is part of what the index holds"
        );
        git(&repo, &["update-index", "--index-version", "4"]);
        assert_eq!(walked(&repo, 20), listed(&repo), "version 4");
        assert_eq!(
            stamp(&repo),
            three,
            "the version is not part of what it holds"
        );
        git(&repo, &["update-index", "--index-version", "2"]);
        git(&repo, &["rm", "--cached", "--quiet", "later.txt"]);
        assert_eq!(stamp(&repo), two);
    }

    #[test]
    fn a_sha256_repository_and_a_linked_worktree_are_read() {
        let scratch = scratch();
        let repo = scratch.path.join("wide");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "--quiet", "--object-format=sha256"]);
        sample(&repo);
        assert_eq!(walked(&repo, 32), listed(&repo));
        assert!(of(&index_of(&repo), "sha256").is_some());
        assert_eq!(
            of(&index_of(&repo), "sha1"),
            None,
            "the wrong object format"
        );

        let main = repo_with_commit(&scratch);
        sample(&main);
        git(&main, &["commit", "--quiet", "-m", "sample"]);
        let linked = scratch.path.join("linked");
        git(
            &main,
            &[
                "worktree",
                "add",
                "--quiet",
                "-b",
                "feat",
                linked.to_str().unwrap(),
            ],
        );
        assert_ne!(index_of(&linked), index_of(&main));
        assert_eq!(walked(&linked, 20), listed(&linked));
    }

    #[test]
    fn a_conflict_is_read_with_its_stages() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        git(&repo, &["switch", "--quiet", "-c", "other"]);
        write(&repo, "a.txt", "other\n");
        git(&repo, &["commit", "--quiet", "-am", "other"]);
        git(&repo, &["switch", "--quiet", "main"]);
        write(&repo, "a.txt", "main\n");
        git(&repo, &["commit", "--quiet", "-am", "main"]);
        let merge = std::process::Command::new("git")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"])
            .arg("-C")
            .arg(&repo)
            .args(["merge", "--quiet", "other"])
            .output()
            .unwrap();
        assert!(!merge.status.success(), "the merge stops on a conflict");
        let walked = walked(&repo, 20);
        assert_eq!(walked, listed(&repo));
        assert_eq!(walked.len(), 3, "stages 1, 2 and 3 of a.txt");
    }

    #[test]
    fn new_times_on_the_same_entries_keep_the_stamp() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        sample(&repo);
        let before = stamp(&repo);
        let bytes = std::fs::read(index_of(&repo)).unwrap();
        // The files' times move; a refresh writes them into the index.
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        for path in ["a.txt", "b.txt", "deep/er/c.rs"] {
            let file = std::fs::File::options()
                .write(true)
                .open(repo.join(path))
                .unwrap();
            file.set_modified(later).unwrap();
        }
        // As an agent's `git status` does (d.sh's mode differs, so `update-index --refresh`
        // would stop).
        git(&repo, &["status", "--porcelain"]);
        assert_ne!(
            std::fs::read(index_of(&repo)).unwrap(),
            bytes,
            "the index file was written"
        );
        assert_eq!(stamp(&repo), before);
    }

    #[test]
    fn every_change_of_what_it_holds_changes_the_stamp_however_soon() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        let mut seen = vec![stamp(&repo)];
        // Within one second: the file's time may not move, the stamp does.
        for content in ["one\n", "two\n", "three\n", "one\n"] {
            write(&repo, "a.txt", content);
            git(&repo, &["add", "a.txt"]);
            seen.push(stamp(&repo));
        }
        git(&repo, &["update-index", "--chmod=+x", "a.txt"]);
        seen.push(stamp(&repo));
        git(&repo, &["update-index", "--skip-worktree", "a.txt"]);
        seen.push(stamp(&repo));
        // "one" staged again holds what the index held when it was staged first; every other
        // step holds something else.
        assert_eq!(seen[1], seen[4]);
        let distinct: std::collections::HashSet<&String> = seen.iter().collect();
        assert_eq!(distinct.len(), seen.len() - 1);
    }

    #[test]
    fn no_index_file_holds_nothing_and_a_split_index_is_not_known() {
        let scratch = scratch();
        let repo = scratch.path.join("fresh");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "--quiet"]);
        assert!(!index_of(&repo).exists());
        let none = stamp(&repo);
        git(&repo, &["read-tree", "--empty"]);
        assert!(index_of(&repo).exists());
        assert_eq!(stamp(&repo), none, "an empty index holds what none does");

        let other = crate::testing::scratch();
        let split = repo_with_commit(&other);
        git(&split, &["update-index", "--split-index"]);
        assert_eq!(of(&index_of(&split), "sha1"), None);
    }

    #[test]
    fn a_damaged_index_is_not_known() {
        let scratch = scratch();
        let repo = repo_with_commit(&scratch);
        sample(&repo);
        let bytes = std::fs::read(index_of(&repo)).unwrap();
        let entries = |bytes: &[u8]| walk(bytes, 20, |_| {});
        assert!(entries(&bytes).is_some());
        assert!(entries(&bytes[..bytes.len() - 1]).is_none(), "cut short");
        assert!(entries(&bytes[..40]).is_none(), "cut in an entry");
        let mut other = bytes.clone();
        other[0] = b'X';
        assert!(entries(&other).is_none(), "not an index");
        let mut later = bytes;
        later[7] = 9;
        assert!(entries(&later).is_none(), "a version not known");
    }
}
