//! The lines of one file's change, as pure functions: git's zero-context diff read into
//! blocks, a version of the file put together from HEAD's lines and a choice of changed lines,
//! and which choice gives the version the index holds.
//!
//! The choice means what editing a hunk in `git add -p` means: a removed line that is not
//! chosen stays where it was, an added line that is not chosen is left out, and within one
//! change the lines kept from HEAD come before the added lines chosen (that is the order the
//! patch has them in). Any subset of the changed lines is a choice.

use std::collections::{BTreeMap, HashMap};

/// The lines of `content`, each with its line end; the last has none when the content does
/// not end in a newline.
pub(crate) fn split_lines(content: &[u8]) -> Vec<&[u8]> {
    let mut lines = Vec::new();
    let mut start = 0;
    for (at, byte) in content.iter().enumerate() {
        if *byte == b'\n' {
            lines.push(&content[start..=at]);
            start = at + 1;
        }
    }
    if start < content.len() {
        lines.push(&content[start..]);
    }
    lines
}

/// One change of a diff without context: the old version's lines `old_start..old_start +
/// removed.len()` (counting from 0) give way to `added`, which are the new version's lines
/// from `new_start`. A change that only adds lines puts them before the old version's line
/// `old_start`; one that only removes leaves the new version's line `new_start` after them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Block {
    pub old_start: usize,
    /// The removed lines as the diff has them, with their line ends.
    pub removed: Vec<Vec<u8>>,
    pub new_start: usize,
    pub added: Vec<Vec<u8>>,
}

/// Reads the hunks of one file's section of `git diff -U0` (with `--inter-hunk-context=0`,
/// so that every hunk is one change: its removed lines, then its added lines). The lines
/// before the first hunk (the header) are skipped.
pub(crate) fn parse_blocks(section: &[u8]) -> Result<Vec<Block>, String> {
    let mut blocks: Vec<Block> = Vec::new();
    // Which list the last content line went to, for a "\ No newline at end of file" after it.
    let mut last_added: Option<bool> = None;
    let mut expected = (0_usize, 0_usize);
    let mut in_hunks = false;
    let body = section.strip_suffix(b"\n").unwrap_or(section);
    for line in body.split(|byte| *byte == b'\n') {
        if line.starts_with(b"@@ ") {
            if let Some(block) = blocks.last() {
                check_counts(block, expected)?;
            }
            let (old, new) = parse_hunk_header(line)?;
            expected = (old.1, new.1);
            blocks.push(Block {
                old_start: if old.1 == 0 { old.0 } else { old.0 - 1 },
                removed: Vec::new(),
                new_start: if new.1 == 0 { new.0 } else { new.0 - 1 },
                added: Vec::new(),
            });
            in_hunks = true;
            last_added = None;
            continue;
        }
        if !in_hunks {
            continue;
        }
        let block = blocks.last_mut().expect("a hunk header came first");
        match line.first() {
            Some(b'-') => {
                let mut content = line[1..].to_vec();
                content.push(b'\n');
                block.removed.push(content);
                last_added = Some(false);
            }
            Some(b'+') => {
                let mut content = line[1..].to_vec();
                content.push(b'\n');
                block.added.push(content);
                last_added = Some(true);
            }
            Some(b'\\') => {
                let target = match last_added {
                    Some(true) => block.added.last_mut(),
                    Some(false) => block.removed.last_mut(),
                    None => None,
                }
                .ok_or_else(|| "a no-newline marker with no line before it".to_owned())?;
                target.pop();
            }
            _ => {
                return Err(format!(
                    "unexpected line in a diff without context: {:?}",
                    String::from_utf8_lossy(line)
                ));
            }
        }
    }
    if let Some(block) = blocks.last() {
        check_counts(block, expected)?;
    }
    Ok(blocks)
}

fn check_counts(block: &Block, (removed, added): (usize, usize)) -> Result<(), String> {
    if block.removed.len() == removed && block.added.len() == added {
        Ok(())
    } else {
        Err(format!(
            "a hunk announced -{removed} +{added} lines and had -{} +{}",
            block.removed.len(),
            block.added.len()
        ))
    }
}

/// Where one side of a hunk starts and how many lines it has.
type HunkSide = (usize, usize);

/// `@@ -a[,b] +c[,d] @@ ...`: the start and count of each side (a missing count is 1).
fn parse_hunk_header(line: &[u8]) -> Result<(HunkSide, HunkSide), String> {
    let text = String::from_utf8_lossy(line);
    let unparsed = || format!("unexpected hunk header {text:?}");
    let mut parts = text.split(' ');
    let (Some("@@"), Some(old), Some(new)) = (parts.next(), parts.next(), parts.next()) else {
        return Err(unparsed());
    };
    let side = |part: &str, sign: char| -> Option<(usize, usize)> {
        let rest = part.strip_prefix(sign)?;
        Some(match rest.split_once(',') {
            Some((start, count)) => (start.parse().ok()?, count.parse().ok()?),
            None => (rest.parse().ok()?, 1),
        })
    };
    match (side(old, '-'), side(new, '+')) {
        (Some(old), Some(new)) => Ok((old, new)),
        _ => Err(unparsed()),
    }
}

/// Whether the removed lines of `blocks` are the old version's lines where the blocks say.
pub(crate) fn blocks_match(old: &[&[u8]], blocks: &[Block]) -> bool {
    blocks.iter().all(|block| {
        old.get(block.old_start..block.old_start + block.removed.len())
            .is_some_and(|lines| {
                lines
                    .iter()
                    .zip(&block.removed)
                    .all(|(line, removed)| *line == removed.as_slice())
            })
    })
}

/// Which changed lines are chosen, block by block: for a removed line, chosen means left out
/// of the version put together; for an added line, put in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Selection {
    pub removed: Vec<Vec<bool>>,
    pub added: Vec<Vec<bool>>,
}

impl Selection {
    /// Nothing chosen: the old version.
    pub fn none(blocks: &[Block]) -> Self {
        Self {
            removed: blocks
                .iter()
                .map(|block| vec![false; block.removed.len()])
                .collect(),
            added: blocks
                .iter()
                .map(|block| vec![false; block.added.len()])
                .collect(),
        }
    }

    /// Everything chosen: the new version.
    pub fn all(blocks: &[Block]) -> Self {
        Self {
            removed: blocks
                .iter()
                .map(|block| vec![true; block.removed.len()])
                .collect(),
            added: blocks
                .iter()
                .map(|block| vec![true; block.added.len()])
                .collect(),
        }
    }

    /// How many removed and added lines are chosen.
    pub fn counts(&self) -> (usize, usize) {
        let count = |sides: &[Vec<bool>]| sides.iter().flatten().filter(|chosen| **chosen).count();
        (count(&self.removed), count(&self.added))
    }

    pub fn is_none(&self) -> bool {
        self.counts() == (0, 0)
    }

    pub fn is_all(&self) -> bool {
        self.removed.iter().flatten().all(|chosen| *chosen)
            && self.added.iter().flatten().all(|chosen| *chosen)
    }

    /// The chosen lines as runs of line numbers counting from 1, removed (old side) and added
    /// (new side): `(first, last)`, both included.
    pub fn ranges(&self, blocks: &[Block]) -> (Vec<Run>, Vec<Run>) {
        let mut removed = Ranges::default();
        let mut added = Ranges::default();
        for (index, block) in blocks.iter().enumerate() {
            for (offset, chosen) in self.removed[index].iter().enumerate() {
                if *chosen {
                    removed.push(block.old_start + offset + 1);
                }
            }
            for (offset, chosen) in self.added[index].iter().enumerate() {
                if *chosen {
                    added.push(block.new_start + offset + 1);
                }
            }
        }
        (removed.0, added.0)
    }
}

/// Line numbers `(first, last)`, both included.
pub(crate) type Run = (u32, u32);

#[derive(Default)]
struct Ranges(Vec<Run>);

impl Ranges {
    fn push(&mut self, line: usize) {
        let line = u32::try_from(line).unwrap_or(u32::MAX);
        match self.0.last_mut() {
            Some((_, last)) if *last + 1 == line => *last = line,
            _ => self.0.push((line, line)),
        }
    }
}

/// Which side of the diff a line number counts on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LineSide {
    /// HEAD's version: a removed line.
    Old,
    /// The folder's version: an added line.
    New,
}

/// The block and the place in it of line `number` (counting from 1) of `side`, when that
/// line is one the diff changed.
pub(crate) fn locate(blocks: &[Block], side: LineSide, number: u32) -> Option<(usize, usize)> {
    let at = usize::try_from(number).ok()?.checked_sub(1)?;
    let start = |block: &Block| match side {
        LineSide::Old => block.old_start,
        LineSide::New => block.new_start,
    };
    let length = |block: &Block| match side {
        LineSide::Old => block.removed.len(),
        LineSide::New => block.added.len(),
    };
    // Blocks are in order on both sides with at least one unchanged line between two of them,
    // so only the last one starting at or before the line can hold it.
    let index = blocks
        .partition_point(|block| start(block) <= at)
        .checked_sub(1)?;
    let block = &blocks[index];
    (at < start(block) + length(block)).then(|| (index, at - start(block)))
}

/// Why a choice of lines cannot be put together.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BuildError {
    /// A line without a line end (the old or new version's last line) would be followed by
    /// another line, which would join the two.
    JoinsLines,
}

/// The version made of the old version's lines with `selection`'s changes applied (see the
/// module comment).
pub(crate) fn build(
    old: &[&[u8]],
    blocks: &[Block],
    selection: &Selection,
) -> Result<Vec<u8>, BuildError> {
    let mut out = Vec::with_capacity(old.iter().map(|line| line.len()).sum());
    let mut open = false;
    let mut push = |line: &[u8], out: &mut Vec<u8>| -> Result<(), BuildError> {
        if open {
            return Err(BuildError::JoinsLines);
        }
        out.extend_from_slice(line);
        open = !line.ends_with(b"\n");
        Ok(())
    };
    let mut next = 0;
    for (index, block) in blocks.iter().enumerate() {
        for line in &old[next..block.old_start] {
            push(line, &mut out)?;
        }
        for (offset, line) in old[block.old_start..block.old_start + block.removed.len()]
            .iter()
            .enumerate()
        {
            if !selection.removed[index][offset] {
                push(line, &mut out)?;
            }
        }
        for (offset, line) in block.added.iter().enumerate() {
            if selection.added[index][offset] {
                push(line, &mut out)?;
            }
        }
        next = block.old_start + block.removed.len();
    }
    for line in &old[next..] {
        push(line, &mut out)?;
    }
    Ok(out)
}

/// What [`detect`] found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Detected {
    /// This choice puts the wanted version together (check it with [`build`]).
    Choice(Selection),
    /// No choice of the changed lines gives it.
    NoChoice,
    /// Telling would take too long (very many equal lines); treated as no choice.
    TooComplex,
}

/// Line comparisons [`detect`] may make before it gives up.
const DETECT_BUDGET: u64 = 40_000_000;
/// Ways of lining the wanted version up with the blocks it keeps open at once.
const MAX_OPEN: usize = 64;

struct Budget(u64);

impl Budget {
    fn spend(&mut self, amount: usize) -> bool {
        self.0 = self.0.saturating_sub(amount as u64);
        self.0 > 0
    }
}

/// The choice of changed lines that turns `old` into `wanted`, if there is one. When several
/// do (equal lines on both sides of a change), the one that keeps the most of the old version
/// is taken; each gives the same bytes.
///
/// The context lines between the blocks are always kept, so `wanted` must have each run of
/// them in order; what lies between two runs is one block's kept removed lines followed by its
/// chosen added lines. Positions in `wanted` where each run may start are carried from block
/// to block, so lines that could belong to a block or to the context after it are settled by
/// what follows.
pub(crate) fn detect(old: &[&[u8]], wanted: &[&[u8]], blocks: &[Block]) -> Detected {
    let mut budget = Budget(DETECT_BUDGET);
    let context = |k: usize| -> &[&[u8]] {
        let start = if k == 0 {
            0
        } else {
            blocks[k - 1].old_start + blocks[k - 1].removed.len()
        };
        let end = if k == blocks.len() {
            old.len()
        } else {
            blocks[k].old_start
        };
        &old[start..end]
    };
    let first = context(0);
    if wanted.len() < first.len() || wanted[..first.len()] != *first {
        return Detected::NoChoice;
    }
    if blocks.is_empty() {
        return if wanted.len() == first.len() {
            Detected::Choice(Selection::none(blocks))
        } else {
            Detected::NoChoice
        };
    }
    let mut open = vec![first.len()];
    // For each block: where the context after it ends in `wanted` -> (where the block
    // starts, how many lines of `wanted` it covers).
    let mut back: Vec<HashMap<usize, (usize, usize)>> = Vec::with_capacity(blocks.len());
    for (k, block) in blocks.iter().enumerate() {
        let after = context(k + 1);
        let last = k + 1 == blocks.len();
        let mut next: BTreeMap<usize, (usize, usize)> = BTreeMap::new();
        for &start in &open {
            let rest = wanted.len() - start;
            if rest < after.len() {
                continue;
            }
            let most = (block.removed.len() + block.added.len()).min(rest - after.len());
            let window = &wanted[start..start + most];
            let kept = prefix_in(window, &block.removed);
            if !budget.spend(block.removed.len() + most) {
                return Detected::TooComplex;
            }
            // After the last block the context runs to the end, so its length is fixed.
            let lengths = if last {
                let length = rest - after.len();
                length..=length.min(most)
            } else {
                0..=most
            };
            for length in lengths {
                let at = start + length;
                if !budget.spend(1) {
                    return Detected::TooComplex;
                }
                if !after.is_empty() && wanted[at] != after[0] {
                    continue;
                }
                if !budget.spend(after.len()) {
                    return Detected::TooComplex;
                }
                if wanted[at..at + after.len()] != *after {
                    continue;
                }
                if !budget.spend(block.added.len() + length) {
                    return Detected::TooComplex;
                }
                let chosen = suffix_in(&wanted[start..at], &block.added);
                if kept.min(length) + chosen >= length {
                    next.entry(at + after.len()).or_insert((start, length));
                }
            }
        }
        if next.is_empty() {
            return Detected::NoChoice;
        }
        if next.len() > MAX_OPEN {
            return Detected::TooComplex;
        }
        open = next.keys().copied().collect();
        back.push(next.into_iter().collect());
    }
    if !open.contains(&wanted.len()) {
        return Detected::NoChoice;
    }
    let mut selection = Selection::none(blocks);
    let mut end = wanted.len();
    for k in (0..blocks.len()).rev() {
        let (start, length) = back[k][&end];
        choose(
            &wanted[start..start + length],
            &blocks[k],
            k,
            &mut selection,
        );
        end = start;
    }
    Detected::Choice(selection)
}

/// How many of `lines`, from the first, appear in order in `pool`.
fn prefix_in(lines: &[&[u8]], pool: &[Vec<u8>]) -> usize {
    let mut matched = 0;
    for candidate in pool {
        if matched < lines.len() && lines[matched] == candidate.as_slice() {
            matched += 1;
        }
    }
    matched
}

/// How many of `lines`, from the last, appear in order in `pool`.
fn suffix_in(lines: &[&[u8]], pool: &[Vec<u8>]) -> usize {
    let mut left = lines.len();
    for candidate in pool.iter().rev() {
        if left > 0 && lines[left - 1] == candidate.as_slice() {
            left -= 1;
        }
    }
    lines.len() - left
}

/// Marks in `selection` the choice that makes block `index` give `covered`: as many of its
/// lines as possible kept from the old version, the rest chosen from the added lines.
fn choose(covered: &[&[u8]], block: &Block, index: usize, selection: &mut Selection) {
    let kept = prefix_in(covered, &block.removed).min(covered.len());
    let mut matched = 0;
    for (offset, line) in block.removed.iter().enumerate() {
        let keep = matched < kept && covered[matched] == line.as_slice();
        if keep {
            matched += 1;
        }
        selection.removed[index][offset] = !keep;
    }
    for (offset, line) in block.added.iter().enumerate() {
        let take = matched < covered.len() && covered[matched] == line.as_slice();
        if take {
            matched += 1;
        }
        selection.added[index][offset] = take;
    }
    debug_assert_eq!(matched, covered.len());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(old_start: usize, removed: &[&str], new_start: usize, added: &[&str]) -> Block {
        Block {
            old_start,
            removed: removed
                .iter()
                .map(|line| line.as_bytes().to_vec())
                .collect(),
            new_start,
            added: added.iter().map(|line| line.as_bytes().to_vec()).collect(),
        }
    }

    #[test]
    fn lines_keep_their_ends_and_the_last_may_have_none() {
        assert_eq!(split_lines(b"a\nb"), vec![&b"a\n"[..], &b"b"[..]]);
        assert_eq!(split_lines(b"a\r\n\n"), vec![&b"a\r\n"[..], &b"\n"[..]]);
        assert!(split_lines(b"").is_empty());
    }

    #[test]
    fn hunks_become_blocks() {
        let section = b"diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -2 +2 @@ a\n-b\n+B\n@@ -3,0 +4 @@ c\n+d\n@@ -9,2 +9,0 @@\n-x\n-y\n\\ No newline at end of file\n";
        let blocks = parse_blocks(section).unwrap();
        assert_eq!(
            blocks,
            vec![
                block(1, &["b\n"], 1, &["B\n"]),
                block(3, &[], 3, &["d\n"]),
                block(8, &["x\n", "y"], 9, &[]),
            ]
        );
        assert!(parse_blocks(b"@@ -1 +1 @@\n context\n").is_err());
        assert!(parse_blocks(b"@@ -1,2 +1 @@\n-a\n+b\n").is_err());
    }

    #[test]
    fn a_choice_builds_what_git_add_p_would() {
        // old: a b c d ; new: a B c D e
        let old = split_lines(b"a\nb\nc\nd\n");
        let blocks = vec![
            block(1, &["b\n"], 1, &["B\n"]),
            block(3, &["d\n"], 3, &["D\n", "e\n"]),
        ];
        let mut choice = Selection::none(&blocks);
        assert_eq!(build(&old, &blocks, &choice).unwrap(), b"a\nb\nc\nd\n");
        choice.added[1][1] = true;
        // d kept, e added after it.
        assert_eq!(build(&old, &blocks, &choice).unwrap(), b"a\nb\nc\nd\ne\n");
        choice.removed[0][0] = true;
        assert_eq!(build(&old, &blocks, &choice).unwrap(), b"a\nc\nd\ne\n");
        assert_eq!(
            build(&old, &blocks, &Selection::all(&blocks)).unwrap(),
            b"a\nB\nc\nD\ne\n"
        );
    }

    #[test]
    fn a_line_without_an_end_cannot_be_followed() {
        let old = split_lines(b"a\nx");
        let blocks = vec![block(1, &["x"], 1, &["x\n", "y\n"])];
        let mut choice = Selection::none(&blocks);
        choice.added[0][1] = true;
        assert_eq!(build(&old, &blocks, &choice), Err(BuildError::JoinsLines));
        choice.removed[0][0] = true;
        assert_eq!(build(&old, &blocks, &choice).unwrap(), b"a\ny\n");
    }

    #[test]
    fn detect_finds_the_choice_and_build_agrees() {
        let old = split_lines(b"1\n2\n3\n4\n5\n");
        let blocks = vec![
            block(1, &["2\n", "3\n"], 1, &["two\n", "three\n"]),
            block(4, &["5\n"], 3, &["five\n", "six\n"]),
        ];
        let mut every = Vec::new();
        for bits in 0..(1_u32 << 7) {
            let mut choice = Selection::none(&blocks);
            let mut bit = 0;
            for side in [&mut choice.removed, &mut choice.added] {
                for lines in side.iter_mut() {
                    for chosen in lines.iter_mut() {
                        *chosen = bits & (1 << bit) != 0;
                        bit += 1;
                    }
                }
            }
            every.push(choice);
        }
        for choice in every {
            let wanted = build(&old, &blocks, &choice).unwrap();
            let Detected::Choice(found) = detect(&old, &split_lines(&wanted), &blocks) else {
                panic!("no choice found for {choice:?}");
            };
            assert_eq!(build(&old, &blocks, &found).unwrap(), wanted);
            // Every line differs here, so the choice is the one that was made.
            assert_eq!(found, choice);
        }
    }

    #[test]
    fn detect_says_when_no_choice_gives_the_version() {
        let old = split_lines(b"a\nb\n");
        let blocks = vec![block(1, &["b\n"], 1, &["c\n"])];
        // "z" is in neither version.
        assert_eq!(
            detect(&old, &split_lines(b"a\nz\n"), &blocks),
            Detected::NoChoice
        );
        // The context line went missing.
        assert_eq!(
            detect(&old, &split_lines(b"c\n"), &blocks),
            Detected::NoChoice
        );
        // Added before kept is not an order a choice can give.
        let blocks = vec![block(0, &["a\n", "b\n"], 0, &["c\n", "d\n"])];
        assert_eq!(
            detect(&old, &split_lines(b"c\nb\n"), &blocks),
            Detected::NoChoice
        );
        assert!(matches!(
            detect(&old, &split_lines(b"b\nc\n"), &blocks),
            Detected::Choice(_)
        ));
    }

    #[test]
    fn equal_lines_on_both_sides_are_settled_by_what_follows() {
        // old: x | y ; new: x x | y — the added "x" could be the context "x" or not.
        let old = split_lines(b"x\ny\n");
        let blocks = vec![block(1, &[], 1, &["x\n"])];
        let Detected::Choice(choice) = detect(&old, &split_lines(b"x\nx\ny\n"), &blocks) else {
            panic!()
        };
        assert_eq!(choice.added, vec![vec![true]]);
        let Detected::Choice(choice) = detect(&old, &split_lines(b"x\ny\n"), &blocks) else {
            panic!()
        };
        assert!(choice.is_none());
    }

    #[test]
    fn line_numbers_are_found_on_their_side() {
        let blocks = vec![
            block(1, &["b\n"], 1, &["B\n"]),
            block(3, &[], 3, &["d\n"]),
            block(8, &["x\n", "y\n"], 9, &[]),
        ];
        assert_eq!(locate(&blocks, LineSide::Old, 2), Some((0, 0)));
        assert_eq!(locate(&blocks, LineSide::New, 2), Some((0, 0)));
        assert_eq!(locate(&blocks, LineSide::New, 4), Some((1, 0)));
        assert_eq!(locate(&blocks, LineSide::Old, 4), None, "context");
        assert_eq!(locate(&blocks, LineSide::Old, 10), Some((2, 1)));
        assert_eq!(locate(&blocks, LineSide::New, 10), None);
        assert_eq!(locate(&blocks, LineSide::Old, 0), None);
        let mut choice = Selection::none(&blocks);
        choice.removed[2] = vec![true, true];
        choice.added[1][0] = true;
        assert_eq!(choice.ranges(&blocks), (vec![(9, 10)], vec![(4, 4)]));
    }
}
