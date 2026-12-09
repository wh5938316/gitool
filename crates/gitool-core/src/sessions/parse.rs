//! Reading the agents' records. None of these formats is documented and all of them change,
//! so every reader here is lenient: a field that is missing or of an unexpected type reads
//! as absent instead of failing the line, and only what the index needs is taken.
//!
//! Claude Code transcripts are read line by line over gigabytes, so their lines go through a
//! borrowed struct that skips every other field without building a tree. The other records
//! (a Desktop index file, the first line of a Codex rollout, the Codex title index) are
//! small and few, and are read as `serde_json::Value`.

use std::borrow::Cow;
use std::fmt;
use std::marker::PhantomData;

use serde::Deserialize;
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};

/// A JSON value kept only when it is a string. Anything else (a number, an object, null)
/// reads as absent: one field of an unexpected type must not cost the whole line.
#[derive(Debug, Default)]
pub(crate) struct Text<'a>(pub Option<Cow<'a, str>>);

impl<'a> Text<'a> {
    pub fn get(&self) -> Option<&str> {
        self.0.as_deref()
    }
}

impl<'de: 'a, 'a> Deserialize<'de> for Text<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct TextVisitor<'a>(PhantomData<&'a ()>);

        impl<'de: 'a, 'a> Visitor<'de> for TextVisitor<'a> {
            type Value = Text<'a>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("any JSON value")
            }
            fn visit_borrowed_str<E: de::Error>(self, value: &'de str) -> Result<Text<'a>, E> {
                Ok(Text(Some(Cow::Borrowed(value))))
            }
            fn visit_str<E: de::Error>(self, value: &str) -> Result<Text<'a>, E> {
                Ok(Text(Some(Cow::Owned(value.to_owned()))))
            }
            fn visit_string<E: de::Error>(self, value: String) -> Result<Text<'a>, E> {
                Ok(Text(Some(Cow::Owned(value))))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Text<'a>, E> {
                Ok(Text(None))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Text<'a>, E> {
                Ok(Text(None))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Text<'a>, E> {
                Ok(Text(None))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Text<'a>, E> {
                Ok(Text(None))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Text<'a>, E> {
                Ok(Text(None))
            }
            fn visit_none<E: de::Error>(self) -> Result<Text<'a>, E> {
                Ok(Text(None))
            }
            fn visit_some<D: Deserializer<'de>>(self, inner: D) -> Result<Text<'a>, D::Error> {
                Text::deserialize(inner)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Text<'a>, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Text(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Text<'a>, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Text(None))
            }
        }

        deserializer.deserialize_any(TextVisitor(PhantomData))
    }
}

/// A JSON value kept only when it is a boolean.
#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct Flag(pub Option<bool>);

impl<'de> Deserialize<'de> for Flag {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct FlagVisitor;

        impl<'de> Visitor<'de> for FlagVisitor {
            type Value = Flag;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("any JSON value")
            }
            fn visit_bool<E: de::Error>(self, value: bool) -> Result<Flag, E> {
                Ok(Flag(Some(value)))
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Flag, E> {
                Ok(Flag(None))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Flag, E> {
                Ok(Flag(None))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Flag, E> {
                Ok(Flag(None))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Flag, E> {
                Ok(Flag(None))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Flag, E> {
                Ok(Flag(None))
            }
            fn visit_none<E: de::Error>(self) -> Result<Flag, E> {
                Ok(Flag(None))
            }
            fn visit_some<D: Deserializer<'de>>(self, inner: D) -> Result<Flag, D::Error> {
                Flag::deserialize(inner)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Flag, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Flag(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Flag, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Flag(None))
            }
        }

        deserializer.deserialize_any(FlagVisitor)
    }
}

/// One line of a Claude Code transcript: only the fields the index uses. Message lines
/// carry `sessionId`, `cwd`, `gitBranch` and `timestamp`; bookkeeping lines carry a title
/// (`custom-title`, `ai-title`, the older `summary`) or where the transcript moved
/// (`relocated`).
#[derive(Debug, Default, Deserialize)]
pub(crate) struct ClaudeLine<'a> {
    #[serde(rename = "type", default, borrow)]
    pub kind: Text<'a>,
    #[serde(rename = "sessionId", default, borrow)]
    pub session_id: Text<'a>,
    #[serde(default, borrow)]
    pub cwd: Text<'a>,
    #[serde(rename = "gitBranch", default, borrow)]
    pub git_branch: Text<'a>,
    #[serde(default, borrow)]
    pub timestamp: Text<'a>,
    #[serde(rename = "isSidechain", default)]
    pub is_sidechain: Flag,
    #[serde(default, borrow)]
    pub entrypoint: Text<'a>,
    #[serde(rename = "customTitle", default, borrow)]
    pub custom_title: Text<'a>,
    #[serde(rename = "aiTitle", default, borrow)]
    pub ai_title: Text<'a>,
    #[serde(default, borrow)]
    pub summary: Text<'a>,
    #[serde(rename = "relocatedCwd", default, borrow)]
    pub relocated_cwd: Text<'a>,
}

/// Parses one transcript line; `None` when it is not a JSON object. (A derived struct would
/// also take an array, field by field.)
pub(crate) fn claude_line(line: &[u8]) -> Option<ClaudeLine<'_>> {
    if line.trim_ascii_start().first() != Some(&b'{') {
        return None;
    }
    serde_json::from_slice(line).ok()
}

/// Titles longer than this are cut: a title is a label, and the index is not a copy of
/// anything a session wrote.
pub(crate) const TITLE_CHARS: usize = 200;

/// A title as stored: trimmed, at most [`TITLE_CHARS`] characters, `None` when empty.
pub(crate) fn clean_title(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(TITLE_CHARS).collect())
}

/// Whether `text` can be a session id: it ends up in a shell command the person copies, so
/// only plain characters are accepted (agents use UUIDs).
pub(crate) fn valid_id(text: &str) -> bool {
    let mut chars = text.chars();
    text.len() <= 128
        && chars
            .next()
            .is_some_and(|first| first.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// The branch a record names, when it names one that counts: not empty, not `HEAD` (a
/// detached checkout), and not `gitbutler/workspace` (GitButler's workspace branch, whose
/// work is spread over virtual branches git cannot tell apart; not supported, see
/// docs/requirements.md).
#[must_use]
pub fn usable_branch(branch: &str) -> Option<&str> {
    let branch = branch.trim();
    match branch {
        "" | "HEAD" | GITBUTLER_WORKSPACE => None,
        _ => Some(branch),
    }
}

/// GitButler's workspace branch. A session that recorded it is placed by directory only,
/// never put under a branch (docs/requirements.md).
pub(crate) const GITBUTLER_WORKSPACE: &str = "gitbutler/workspace";

/// The folder name Claude Code keeps a working directory's transcripts in: every character
/// that is not an ASCII letter or digit becomes `-`, one per UTF-16 unit (it is done in
/// JavaScript). Very long names are cut and hashed by Claude Code; those never match, and
/// the caller falls back.
pub(crate) fn claude_project_folder(cwd: &str) -> String {
    let mut name = String::with_capacity(cwd.len());
    for c in cwd.chars() {
        if c.is_ascii_alphanumeric() {
            name.push(c);
        } else {
            for _ in 0..c.len_utf16() {
                name.push('-');
            }
        }
    }
    name
}

/// Milliseconds since 1970 from an ISO 8601 time as the agents write it
/// (`2026-11-21T08:15:42.123Z`, an offset instead of `Z`, or no zone, read as UTC).
pub(crate) fn parse_timestamp(text: &str) -> Option<i64> {
    let bytes = text.trim().as_bytes();
    let number = |from: usize, to: usize| -> Option<i64> {
        let digits = bytes.get(from..to)?;
        let mut value = 0_i64;
        for digit in digits {
            if !digit.is_ascii_digit() {
                return None;
            }
            value = value * 10 + i64::from(digit - b'0');
        }
        Some(value)
    };
    let at = |index: usize, allowed: &[u8]| bytes.get(index).is_some_and(|b| allowed.contains(b));
    if !(at(4, b"-") && at(7, b"-") && at(10, b"Tt ") && at(13, b":") && at(16, b":")) {
        return None;
    }
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    let mut index = 19;
    let mut millis = 0_i64;
    if bytes.get(index) == Some(&b'.') {
        index += 1;
        let mut scale = 100;
        while let Some(digit) = bytes.get(index).filter(|b| b.is_ascii_digit()) {
            millis += i64::from(digit - b'0') * scale;
            scale /= 10;
            index += 1;
        }
    }
    let offset_minutes = match bytes.get(index) {
        None | Some(b'Z' | b'z') => 0,
        Some(sign @ (b'+' | b'-')) => {
            let hours = number(index + 1, index + 3)?;
            let rest = index + 3;
            let minutes = match bytes.get(rest) {
                Some(b':') => number(rest + 1, rest + 3)?,
                Some(_) => number(rest, rest + 2)?,
                None => 0,
            };
            let total = hours * 60 + minutes;
            if *sign == b'-' { -total } else { total }
        }
        Some(_) => return None,
    };
    let days = days_from_civil(year, month, day);
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset_minutes * 60;
    Some(seconds * 1000 + millis)
}

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's algorithm).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let shifted_month = (month + 9) % 12;
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// A string field of a JSON object.
pub(crate) fn text_field<'a>(value: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// A time field given as milliseconds since 1970 (a number) or as ISO 8601 text.
pub(crate) fn millis_field(value: &serde_json::Value, key: &str) -> Option<i64> {
    match value.get(key)? {
        serde_json::Value::Number(number) => number
            .as_i64()
            // Whole milliseconds; a fractional one is cut.
            .or_else(|| number.as_f64().map(|float| float as i64)),
        serde_json::Value::String(text) => parse_timestamp(text),
        _ => None,
    }
}

/// What a Claude Code Desktop index file (`local_<uuid>.json`) says about its session.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct DesktopRecord {
    /// The Claude Code session it runs, which `claude --resume` takes.
    pub cli_session_id: Option<String>,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub title: Option<String>,
    pub created_at: Option<i64>,
    pub last_activity_at: Option<i64>,
    pub archived: bool,
}

/// Reads a Desktop index file; `None` when it is not a JSON object.
pub(crate) fn desktop_record(bytes: &[u8]) -> Option<DesktopRecord> {
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    if !value.is_object() {
        return None;
    }
    let string = |key: &str| text_field(&value, key).map(str::to_owned);
    Some(DesktopRecord {
        cli_session_id: string("cliSessionId").filter(|id| valid_id(id)),
        // `cwd` is where the session works (its worktree, when it has one); the others are
        // what it started from, for records that lack it.
        cwd: string("cwd")
            .or_else(|| string("worktreePath"))
            .or_else(|| string("originCwd"))
            .filter(|cwd| !cwd.is_empty()),
        branch: string("branch"),
        title: text_field(&value, "title").and_then(clean_title),
        created_at: millis_field(&value, "createdAt"),
        last_activity_at: millis_field(&value, "lastActivityAt"),
        archived: value.get("isArchived").and_then(serde_json::Value::as_bool) == Some(true),
    })
}

/// What the first line of a Codex rollout (`session_meta`) says about its thread.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct CodexMeta {
    pub id: String,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub started_at: Option<i64>,
    pub originator: Option<String>,
    pub thread_source: Option<String>,
    /// The thread that started this one, when it is not a thread of its own.
    pub parent_id: Option<String>,
    /// A thread another thread started (a subagent, a review): not a session a person
    /// opened. Kept in the index, left out of what is shown.
    pub child: bool,
}

/// Reads the first line of a Codex rollout; `None` when it is not a `session_meta` line with
/// a usable thread id.
pub(crate) fn codex_meta(line: &[u8]) -> Option<CodexMeta> {
    let value: serde_json::Value = serde_json::from_slice(line).ok()?;
    if text_field(&value, "type") != Some("session_meta") {
        return None;
    }
    let payload = value.get("payload")?;
    let id = text_field(payload, "id")
        .filter(|id| valid_id(id))?
        .to_owned();
    let string = |key: &str| text_field(payload, key).map(str::to_owned);
    let parent_id = string("parent_thread_id").filter(|parent| *parent != id);
    let thread_source = string("thread_source");
    let spawned = payload
        .get("source")
        .and_then(serde_json::Value::as_object)
        .is_some_and(|source| source.contains_key("subagent"));
    let child = parent_id.is_some()
        || spawned
        || matches!(
            thread_source.as_deref(),
            Some("subagent" | "guardian_review")
        );
    Some(CodexMeta {
        cwd: string("cwd").filter(|cwd| !cwd.is_empty()),
        branch: payload
            .get("git")
            .and_then(|git| text_field(git, "branch"))
            .map(str::to_owned),
        started_at: millis_field(payload, "timestamp")
            .or_else(|| millis_field(&value, "timestamp")),
        originator: string("originator"),
        thread_source,
        parent_id,
        child,
        id,
    })
}

/// One line of Codex's `session_index.jsonl`: a thread's name.
pub(crate) fn codex_thread_name(line: &[u8]) -> Option<(String, String, Option<i64>)> {
    let value: serde_json::Value = serde_json::from_slice(line).ok()?;
    let id = text_field(&value, "id").filter(|id| valid_id(id))?;
    let name = text_field(&value, "thread_name").and_then(clean_title)?;
    Some((id.to_owned(), name, millis_field(&value, "updated_at")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_in_the_shapes_agents_write() {
        assert_eq!(parse_timestamp("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_timestamp("2026-11-21T08:15:42.123Z"),
            Some(1_795_248_942_123)
        );
        assert_eq!(
            parse_timestamp("2026-11-21T08:15:42.1234567Z"),
            Some(1_795_248_942_123)
        );
        assert_eq!(
            parse_timestamp("2026-11-21T09:15:42.123+01:00"),
            Some(1_795_248_942_123)
        );
        assert_eq!(
            parse_timestamp("2026-11-21T03:15:42.123-0500"),
            Some(1_795_248_942_123)
        );
        assert_eq!(
            parse_timestamp("2026-11-21 08:15:42"),
            Some(1_795_248_942_000)
        );
        assert_eq!(
            parse_timestamp("2000-02-29T00:00:00Z"),
            Some(951_782_400_000)
        );
        for bad in [
            "",
            "yesterday",
            "2026-13-01T00:00:00Z",
            "2026-11-21T08:15",
            "2026-11-21T08:15:42Q",
        ] {
            assert_eq!(parse_timestamp(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_transcript_line_with_odd_field_types_still_reads() {
        let line = br#"{"type":"user","sessionId":"abc-1","cwd":42,"gitBranch":{"x":[1,2]},"timestamp":"2026-01-01T00:00:00Z","isSidechain":"no","message":{"content":[{"type":"text","text":"x"}]},"extra":null}"#;
        let parsed = claude_line(line).unwrap();
        assert_eq!(parsed.kind.get(), Some("user"));
        assert_eq!(parsed.session_id.get(), Some("abc-1"));
        assert_eq!(parsed.cwd.get(), None);
        assert_eq!(parsed.git_branch.get(), None);
        assert_eq!(parsed.is_sidechain.0, None);
        assert!(claude_line(b"{not json").is_none());
        assert!(claude_line(b"[1,2]").is_none());
        assert!(claude_line(br#"{"cwd":"/a\"b"}"#).unwrap().cwd.get() == Some("/a\"b"));
    }

    #[test]
    fn branch_names_that_count_as_no_branch() {
        assert_eq!(usable_branch("feat/x"), Some("feat/x"));
        for none in ["", "  ", "HEAD", "gitbutler/workspace"] {
            assert_eq!(usable_branch(none), None);
        }
    }

    #[test]
    fn ids_that_can_go_into_a_shell_command() {
        assert!(valid_id("0b9e2c4e-1d2f-4c3b-9a8e-7f6d5c4b3a21"));
        assert!(valid_id("thread_1.a"));
        for bad in ["", "-rf", "a b", "$(x)", "a;b", "a'b", &"a".repeat(129)] {
            assert!(!valid_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn project_folder_names_follow_claude_code() {
        assert_eq!(
            claude_project_folder("/Users/a/my.repo"),
            "-Users-a-my-repo"
        );
        assert_eq!(claude_project_folder("/w/\u{65e5}"), "-w--");
        assert_eq!(
            claude_project_folder("/w/\u{1f600}"),
            "-w---",
            "two UTF-16 units"
        );
    }

    #[test]
    fn desktop_records_and_codex_heads() {
        let record = desktop_record(
            br#"{"sessionId":"local_x","cliSessionId":"c-1","cwd":"/w/a","originCwd":"/w","branch":"feat/a","title":"  T  ","createdAt":1000,"lastActivityAt":2000.5,"isArchived":true,"other":{"k":1}}"#,
        )
        .unwrap();
        assert_eq!(record.cli_session_id.as_deref(), Some("c-1"));
        assert_eq!(record.cwd.as_deref(), Some("/w/a"));
        assert_eq!(record.title.as_deref(), Some("T"));
        assert_eq!(
            (record.created_at, record.last_activity_at),
            (Some(1000), Some(2000))
        );
        assert!(record.archived);
        let bare = desktop_record(br#"{"originCwd":"/w","cliSessionId":"$(boom)"}"#).unwrap();
        assert_eq!(bare.cli_session_id, None);
        assert_eq!(bare.cwd.as_deref(), Some("/w"));
        assert!(desktop_record(b"[]").is_none());

        let head = codex_meta(
            br#"{"timestamp":"2026-01-01T00:00:01Z","type":"session_meta","payload":{"id":"t-1","cwd":"/w","git":{"branch":"main"},"originator":"codex_cli_rs","source":"cli","timestamp":"2026-01-01T00:00:00Z"}}"#,
        )
        .unwrap();
        assert_eq!(head.id, "t-1");
        assert_eq!(head.branch.as_deref(), Some("main"));
        assert_eq!(head.started_at, Some(1_767_225_600_000));
        assert!(!head.child);
        let spawned = codex_meta(
            br#"{"type":"session_meta","payload":{"id":"t-2","cwd":"/w","source":{"subagent":{"x":1}}}}"#,
        )
        .unwrap();
        assert!(spawned.child);
        let review = codex_meta(
            br#"{"type":"session_meta","payload":{"id":"t-3","parent_thread_id":"t-1","thread_source":"guardian_review"}}"#,
        )
        .unwrap();
        assert!(review.child);
        assert_eq!(review.parent_id.as_deref(), Some("t-1"));
        assert!(codex_meta(br#"{"type":"response_item","payload":{"id":"t"}}"#).is_none());
        assert!(codex_meta(br#"{"type":"session_meta","payload":"x"}"#).is_none());
        assert_eq!(
            codex_thread_name(
                br#"{"id":"t-1","thread_name":"Name","updated_at":"2026-01-01T00:00:00Z"}"#
            ),
            Some(("t-1".into(), "Name".into(), Some(1_767_225_600_000)))
        );
        assert_eq!(
            codex_thread_name(br#"{"id":"t-1","thread_name":"  "}"#),
            None
        );
    }
}
