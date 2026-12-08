import { perLanguage, t } from "@/i18n"
import type { BaseComparison } from "@/lib/bindings/BaseComparison"
import type { Branch } from "@/lib/bindings/Branch"
import type { Location } from "@/lib/bindings/Location"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"
import type { TaskNote } from "@/lib/bindings/TaskNote"
import type { TaskStatus } from "@/lib/bindings/TaskStatus"

/** One row of the task list: a branch, where it is checked out, and its note. */
export type TaskRow = {
  branch: Branch
  /** The base branch's local copy (`main` when the base is `origin/main`). */
  isBase: boolean
  /** The location that has this branch checked out. */
  location: LocationOverview | undefined
  note: TaskNote | undefined
}

export type TaskList = {
  /** The base's local copy first, then the others most recently committed first. */
  rows: Array<TaskRow>
  /**
   * Locations no row owns: detached HEADs, a bare repository, a branch with no commits
   * yet. Shown on their own, so uncommitted changes there never disappear from view.
   */
  otherLocations: Array<LocationOverview>
}

export function buildTaskList(
  overview: RepositoryOverview,
  notes: ReadonlyArray<TaskNote>
): TaskList {
  const byPath = new Map(overview.locations.map((entry) => [entry.location.path, entry]))
  const noteByBranch = new Map(notes.map((note) => [note.branch, note]))
  const baseName = overview.base?.branchName
  const owned = new Set<string>()
  const rows = overview.branches.map((branch): TaskRow => {
    const location = branch.location === null ? undefined : byPath.get(branch.location)
    if (location !== undefined) owned.add(location.location.path)
    return {
      branch,
      isBase: branch.name === baseName,
      location,
      note: noteByBranch.get(branch.name),
    }
  })
  // Stable: the rest keep git's order (most recent tip first).
  rows.sort((a, b) => Number(b.isBase) - Number(a.isBase))
  const otherLocations = overview.locations.filter((entry) => !owned.has(entry.location.path))
  return { rows, otherLocations }
}

/** The row for `branch`, or the location at `path`, as the detail view needs them. */
export function findTask(
  list: TaskList,
  branch: string | undefined,
  path: string | undefined
): { row: TaskRow | undefined; location: LocationOverview | undefined } {
  if (branch !== undefined) {
    const row = list.rows.find((candidate) => candidate.branch.name === branch)
    return { row, location: row?.location }
  }
  const location =
    list.otherLocations.find((entry) => entry.location.path === path) ??
    list.rows.find((row) => row.location?.location.path === path)?.location
  return { row: undefined, location }
}

/**
 * How a location is named: the main checkout by what it is, any other by its last folder
 * (a worktree inside the main checkout too); the whole path is one hover away.
 */
export function locationLabel(location: Location): string {
  if (location.isMain) return location.bare ? t("tasks.location.bare") : t("tasks.location.main")
  const parts = location.path.split("/").filter((part) => part !== "")
  return parts.at(-1) ?? location.path
}

export type CountPart = { kind: keyof StatusCounts; count: number; label: string }

const COUNT_WORDS = {
  staged: "tasks.counts.staged",
  unstaged: "tasks.counts.unstaged",
  untracked: "tasks.counts.untracked",
  conflicted: "tasks.counts.conflicted",
} as const satisfies Record<keyof StatusCounts, string>

/** The non-zero parts of a location's counts, in a fixed order. */
export function countParts(counts: StatusCounts): Array<CountPart> {
  return (["conflicted", "staged", "unstaged", "untracked"] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => ({
      kind,
      count: counts[kind],
      label: t(COUNT_WORDS[kind], { n: counts[kind] }),
    }))
}

/** "2 staged · 1 unstaged · 3 untracked", or "clean". */
export function describeCounts(counts: StatusCounts): string {
  const parts = countParts(counts)
  return parts.length === 0 ? t("tasks.counts.clean") : parts.map((part) => part.label).join(" · ")
}

/** How many files have uncommitted changes of any kind. */
export function changeTotal(counts: StatusCounts): number {
  return counts.staged + counts.unstaged + counts.untracked + counts.conflicted
}

export function hasChanges(counts: StatusCounts | null): boolean {
  return (
    counts !== null && counts.staged + counts.unstaged + counts.untracked + counts.conflicted > 0
  )
}

/**
 * How a branch stands against the base. "merged" is the core's answer (`merged`, see
 * `MergedBy`): the branch's work is in the base. A branch the base has every commit of
 * but that never had one of its own (created at an older commit of the base) is only
 * behind.
 */
export function describeAgainstBase(comparison: BaseComparison | null): string {
  if (comparison === null) return ""
  const { ahead, behind } = comparison
  if (ahead === 0 && behind === 0) return t("tasks.base.even")
  if (comparison.merged) return t("tasks.base.mergedBehind", { behind })
  if (ahead === 0) return t("tasks.base.behind", { behind })
  return behind === 0
    ? t("tasks.base.ahead", { ahead })
    : t("tasks.base.aheadBehind", { ahead, behind })
}

/**
 * A branch's upstream in words: what is to push and pull. A branch that does not follow its
 * own name on a remote (none at all, or `origin/main` for one made from it) is not pushed yet.
 */
export function describeUpstream(branch: Branch): string {
  const { upstream } = branch
  if (upstream === null) return t("tasks.upstream.notPushed")
  if (!upstream.ownName) return t("tasks.upstream.followsOther", { upstream: upstream.name })
  if (upstream.gone) return t("tasks.upstream.gone", { upstream: upstream.name })
  const { ahead, behind } = upstream
  if (ahead > 0 && behind > 0) return t("tasks.upstream.pushAndPull", { ahead, behind })
  if (ahead > 0) return t("tasks.upstream.toPush", { ahead })
  if (behind > 0) return t("tasks.upstream.toPull", { behind })
  return t("tasks.upstream.upToDate")
}

const relative = perLanguage(
  "en",
  (locale) => new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
)
const UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
]

/** "3 days ago" for a time in seconds since 1970, measured from `nowMs`. */
export function relativeTime(seconds: number, nowMs: number): string {
  const elapsed = nowMs / 1000 - seconds
  for (const [unit, size] of UNITS) {
    if (Math.abs(elapsed) >= size) return relative().format(-Math.trunc(elapsed / size), unit)
  }
  return t("time.relative.justNow")
}

/** The statuses a task can have, each label in the interface's language when it is read. */
export const TASK_STATUSES: ReadonlyArray<{ value: TaskStatus; label: string }> = (
  [
    { value: "todo", key: "tasks.status.todo" },
    { value: "inProgress", key: "tasks.status.inProgress" },
    { value: "inReview", key: "tasks.status.inReview" },
    { value: "blocked", key: "tasks.status.blocked" },
    { value: "done", key: "tasks.status.done" },
  ] as const
).map(({ value, key }) => ({
  value,
  get label() {
    return t(key)
  },
}))

export function statusLabel(status: TaskStatus | null): string {
  return TASK_STATUSES.find((entry) => entry.value === status)?.label ?? t("tasks.status.none")
}

/** A short form of a commit id. */
export const shortId = (id: string | null) =>
  id === null ? t("tasks.commit.none") : id.slice(0, 7)
