import { locationLabel } from "@/features/branches/model"
import { lastPart } from "@/features/paths/short-path"
import { perLanguage, t } from "@/i18n"
import type { Location } from "@/lib/bindings/Location"
import type { OpenWith } from "@/lib/bindings/OpenWith"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { SessionEntry } from "@/lib/bindings/SessionEntry"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"
import type { SessionOpened } from "@/lib/bindings/SessionOpened"
import type { SessionSource } from "@/lib/bindings/SessionSource"
import type { TerminalApp } from "@/lib/bindings/TerminalApp"

/**
 * What the session pages show, worked out from what the backend answered. A session is only
 * a link (source, id, folder, branches, times, title): nothing a session said is ever used.
 */

/** Each source by name (its mark, in SessionBits, shows the name on hover). */
export const SOURCES: Record<SessionSource, { name: string }> = {
  claudeCode: { name: "Claude Code" },
  claudeDesktop: { name: "Claude Code Desktop" },
  codex: { name: "Codex" },
}

export const SOURCE_ORDER: ReadonlyArray<SessionSource> = ["claudeCode", "claudeDesktop", "codex"]

/**
 * A terminal by name: macOS's own Terminal in the interface's language (终端 in Chinese),
 * any other by the name the backend gives ("Warp").
 */
export const terminalName = (terminal: TerminalApp | null, name: string | null) =>
  terminal === "terminal" ? t("sessions.terminal.system") : name

/**
 * What a session's name says a click on it will do, when it opens the session. A terminal
 * session's says no terminal's name: the one chosen in Settings may change while it shows.
 * The Codex app may be called ChatGPT on the machine (its desktop app keeps `codex://`), so
 * "the Codex app" is what cannot be wrong.
 */
export const openHint = (target: OpenWith) =>
  target === "terminal"
    ? t("sessions.open.hintTerminal")
    : target === "codexApp"
      ? t("sessions.open.hintCodexApp")
      : t("sessions.open.hintClaudeDesktop")

/**
 * What the status pill says once "Open session" has handed the session over: to the app, or
 * to the terminal by its name ("Warp").
 */
export const openedText = (
  opened: Pick<SessionOpened, "opensWith" | "terminalName"> & { terminal?: TerminalApp | null }
) => {
  const terminal = terminalName(opened.terminal ?? null, opened.terminalName)
  if (terminal !== null) return t("sessions.open.handedToTerminal", { terminal })
  if (opened.opensWith === "terminal") return t("sessions.open.handedToATerminal")
  if (opened.opensWith === "codexApp") return t("sessions.open.handedToCodexApp")
  return t("sessions.open.handedToClaudeDesktop")
}

/**
 * Whether "Open session" can be done now: not when the agent deleted the session's record,
 * nor, for a terminal, when its folder is gone (the menu item is greyed out, and a click on
 * the name copies the resume command instead).
 */
export const canOpenNow = (info: SessionInfo) =>
  info.opensWith !== null &&
  !info.recordMissing &&
  !(info.opensWith === "terminal" && !info.directoryExists)

/** What the status pill says when "Open session" failed, with the backend's words (English). */
export const notOpenedText = (target: OpenWith, reason: string) =>
  target === "terminal"
    ? t("sessions.open.failedTerminal", { reason })
    : target === "codexApp"
      ? t("sessions.open.failedCodexApp", { reason })
      : t("sessions.open.failedClaudeDesktop", { reason })

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const SHORT_UNITS = [
  ["time.short.years", 365 * DAY],
  ["time.short.months", 30 * DAY],
  ["time.short.weeks", 7 * DAY],
  ["time.short.days", DAY],
  ["time.short.hours", HOUR],
  ["time.short.minutes", MINUTE],
] as const

/** "3 h ago" for a time in milliseconds since 1970, measured from `nowMs`; short for rows. */
export function shortAgo(ms: number, nowMs: number): string {
  const elapsed = nowMs - ms
  if (elapsed < MINUTE) return t("time.relative.justNow")
  for (const [unit, size] of SHORT_UNITS)
    if (elapsed >= size) return t(unit, { n: Math.floor(elapsed / size) })
  return t("time.relative.justNow")
}

// A date and a time formatted apart and joined here: how ICU joins them ("at" or a comma)
// differs between versions, and a name made from them should read the same everywhere.
// Each in the interface's language (English as it always was: "en").
const fullDate = perLanguage(
  "en",
  (locale) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" })
)
const fullTime = perLanguage(
  "en",
  (locale) => new Intl.DateTimeFormat(locale, { timeStyle: "short" })
)
const shortDate = perLanguage(
  "en",
  (locale) => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" })
)
const shortDateWithYear = perLanguage(
  "en",
  (locale) => new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" })
)
const clock = perLanguage(
  "en",
  (locale) =>
    new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
)

/** The time in full, for a tooltip: "Dec 6, 2026, 3:04 PM". */
export const exactTime = (ms: number) =>
  t("time.format.exact", { date: fullDate().format(ms), clock: fullTime().format(ms) })

const yearOf = (time: number) => new Date(time).getFullYear()

/** "Nov 20, 10:41", with the year when it is not this one. */
export function shortDateTime(ms: number, nowMs: number): string {
  const date = (yearOf(ms) === yearOf(nowMs) ? shortDate : shortDateWithYear)().format(ms)
  return t("time.format.dateAndClock", { date, clock: clock().format(ms) })
}

/**
 * What a session is called: the title its agent (or a person, in the agent) gave it, else a
 * name made of its source, its folder and when it started. Nothing it said is used.
 */
export function sessionName(info: SessionInfo, nowMs: number): string {
  if (info.title !== null && info.title.trim() !== "") return info.title
  const folder = info.directory === "" ? t("sessions.name.unknownFolder") : lastPart(info.directory)
  const source = SOURCES[info.source].name
  const started = info.startedAt ?? info.lastActiveAt
  return started === null
    ? t("sessions.name.untimed", { source, folder })
    : t("sessions.name.timed", { source, folder, time: shortDateTime(started, nowMs) })
}

/** The checkout `directory` is in: the one whose path is its longest prefix. */
export function locationOf(
  directory: string,
  locations: ReadonlyArray<Location>
): Location | undefined {
  let found: Location | undefined
  for (const location of locations) {
    const inside = directory === location.path || directory.startsWith(`${location.path}/`)
    if (inside && (found === undefined || location.path.length > found.path.length))
      found = location
  }
  return found
}

/**
 * How a session's folder is named in a row: a checkout's own folder by the checkout's name
 * ("main checkout", a worktree's folder), any other by its last part. Whole on hover.
 */
export function folderLabel(directory: string, locations: ReadonlyArray<Location>): string {
  if (directory === "") return t("sessions.folder.none")
  const location = locationOf(directory, locations)
  return location !== undefined && location.path === directory
    ? locationLabel(location)
    : lastPart(directory)
}

/** The sessions' flags, as the words a row shows (none for an ordinary session). */
export function sessionFlags(
  info: SessionInfo
): Array<{ flag: string; label: string; why: string }> {
  const flags: Array<{ flag: string; label: string; why: string }> = []
  if (info.binding !== null)
    flags.push({
      flag: "moved",
      label: t("sessions.flag.moved"),
      why: t("sessions.flag.movedWhy", { branch: info.binding.branch }),
    })
  if (info.deletedInApp)
    flags.push({
      flag: "deleted",
      label: t("sessions.flag.deleted"),
      why: t("sessions.flag.deletedWhy"),
    })
  if (info.archived)
    flags.push({
      flag: "archived",
      label: t("sessions.flag.archived"),
      why:
        info.source === "codex"
          ? t("sessions.flag.archivedInCodex")
          : t("sessions.flag.archivedInDesktop"),
    })
  if (info.recordMissing)
    flags.push({
      flag: "record-gone",
      label: t("sessions.flag.recordGone"),
      why: t("sessions.flag.recordGoneWhy"),
    })
  return flags
}

/**
 * A short text that changes when the branches or checkouts of a repository do: what sessions
 * are matched against. Session queries are keyed by it, so a refreshed overview whose
 * branches or worktrees moved has them asked again, and one where only files changed does not.
 */
export function shapeKey(overview: RepositoryOverview): string {
  const parts = [
    ...overview.branches.map((branch) => `b:${branch.name}`),
    ...overview.locations.map(
      (entry) => `l:${entry.location.path}\u0000${entry.location.branch ?? ""}`
    ),
  ].toSorted()
  // A short hash (cyrb53) rather than the whole list: a repository has hundreds of branches.
  let h1 = 0xde_ad_be_ef
  let h2 = 0x41_c6_ce_57
  const text = parts.join("\n")
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2_654_435_761)
    h2 = Math.imul(h2 ^ code, 1_597_334_677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507) ^ Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507) ^ Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909)
  return `${parts.length}:${(4_294_967_296 * (2_097_151 & h2) + (h1 >>> 0)).toString(36)}`
}

/** The ways the repository's sessions page lists them. */
export type SessionView = "branches" | "none" | "gone" | "locations"
export const SESSION_VIEWS: ReadonlyArray<SessionView> = ["branches", "none", "gone", "locations"]

/** What a group of the list is. `elsewhere`: sessions in no checkout git lists now. */
export type GroupKind = "branch" | "none" | "gone" | "location" | "elsewhere"

export type GroupItem = {
  kind: "group"
  key: string
  group: GroupKind
  /** The branch name or the checkout's path; empty for `none` and `elsewhere`. */
  groupKey: string
  count: number
  lastActiveAt: number | null
}

export type SessionItem = {
  kind: "session"
  key: string
  group: GroupKind
  groupKey: string
  info: SessionInfo
  entry: SessionEntry
  /** The session's index in `RepositorySessions.sessions`. */
  index: number
}

export type ListItem = GroupItem | SessionItem

/** The sessions of a group, most recently active there first, as the backend ordered them. */
function members(
  list: RepositorySessions,
  group: SessionGroup,
  kind: GroupKind,
  view: SessionView
): Array<ListItem> {
  const header: GroupItem = {
    kind: "group",
    key: `group:${view}:${kind}:${group.key}`,
    group: kind,
    groupKey: group.key,
    count: group.count,
    lastActiveAt: group.lastActiveAt,
  }
  const rows: Array<ListItem> = [header]
  for (const entry of group.entries) {
    const info = list.sessions[entry.session]
    if (info === undefined) continue
    rows.push({
      kind: "session",
      key: `session:${view}:${kind}:${group.key}:${info.key}`,
      group: kind,
      groupKey: group.key,
      info,
      entry,
      index: entry.session,
    })
  }
  return rows
}

/**
 * Sessions in no checkout's group: their folders lie in a worktree since removed, or a folder
 * since deleted (they still belong to the repository), or they were bound here from elsewhere.
 */
export function elsewhereGroup(list: RepositorySessions): SessionGroup {
  const placed = new Set(list.locations.flatMap((group) => group.entries.map((e) => e.session)))
  const entries: Array<SessionEntry> = []
  for (const [index, info] of list.sessions.entries())
    if (!placed.has(index))
      entries.push({ session: index, firstAt: info.startedAt, lastAt: info.lastActiveAt })
  return {
    key: "",
    count: entries.length,
    lastActiveAt: entries.reduce<number | null>(
      (latest, entry) =>
        entry.lastAt === null ? latest : Math.max(latest ?? entry.lastAt, entry.lastAt),
      null
    ),
    entries,
  }
}

/**
 * The rows of the sessions page for one view, a group's head before its sessions: branches that
 * exist; sessions with no usable branch; branches that are gone; or checkouts, then sessions
 * that are in none of them now. A session on two branches is under both.
 */
export function listItems(list: RepositorySessions, view: SessionView): Array<ListItem> {
  if (view === "branches")
    return list.branches.flatMap((group) => members(list, group, "branch", view))
  if (view === "none")
    return list.withoutBranch.count === 0 ? [] : members(list, list.withoutBranch, "none", view)
  if (view === "gone")
    return list.goneBranches.flatMap((group) => members(list, group, "gone", view))
  const elsewhere = elsewhereGroup(list)
  return [
    ...list.locations.flatMap((group) => members(list, group, "location", view)),
    ...(elsewhere.count === 0 ? [] : members(list, elsewhere, "elsewhere", view)),
  ]
}

/** The branches each session worked on here (index into `sessions` to names), gone ones too. */
export function branchesBySession(list: RepositorySessions): Map<number, Array<string>> {
  const found = new Map<number, Array<string>>()
  for (const group of [...list.branches, ...list.goneBranches])
    for (const entry of group.entries) {
      const names = found.get(entry.session) ?? []
      names.push(group.key)
      found.set(entry.session, names)
    }
  return found
}

/** The group of one branch or one checkout, from a counts or a full answer. */
export function groupFor(
  sessions: RepositorySessions | undefined,
  target: SessionTarget
): SessionGroup | undefined {
  if (sessions === undefined) return undefined
  if (target.kind === "location") return sessions.locations.find((g) => g.key === target.path)
  return (
    sessions.branches.find((group) => group.key === target.branch) ??
    sessions.goneBranches.find((group) => group.key === target.branch)
  )
}

/** Whose sessions a drawer lists: a branch's, or a checkout's (one on no branch). */
export type SessionTarget = { kind: "branch"; branch: string } | { kind: "location"; path: string }

/** "3 sessions", "1 session". */
export const sessionCount = (count: number) => t("sessions.count.total", { count })
