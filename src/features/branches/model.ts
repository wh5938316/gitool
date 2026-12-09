import { perLanguage, t } from "@/i18n"
import type { BaseComparison } from "@/lib/bindings/BaseComparison"
import type { Branch } from "@/lib/bindings/Branch"
import type { BranchNote } from "@/lib/bindings/BranchNote"
import type { Location } from "@/lib/bindings/Location"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"

/** One row of the branch list: a branch, where it is checked out, and its note. */
export type BranchRow = {
  branch: Branch
  /** The base branch's local copy (`main` when the base is `origin/main`). */
  isBase: boolean
  /** The location that has this branch checked out. */
  location: LocationOverview | undefined
  note: BranchNote | undefined
}

export type BranchList = {
  /** The base's local copy first, then the others most recently committed first. */
  rows: Array<BranchRow>
  /**
   * Locations no row owns: detached HEADs, a bare repository, a branch with no commits
   * yet. Shown on their own, so uncommitted changes there never disappear from view.
   */
  otherLocations: Array<LocationOverview>
}

export function buildBranchList(
  overview: RepositoryOverview,
  notes: ReadonlyArray<BranchNote>
): BranchList {
  const byPath = new Map(overview.locations.map((entry) => [entry.location.path, entry]))
  const noteByBranch = new Map(notes.map((note) => [note.branch, note]))
  const baseName = overview.base?.branchName
  const owned = new Set<string>()
  const rows = overview.branches.map((branch): BranchRow => {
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

/**
 * A note where there is room for one line (the branch's hover card): its first line with words
 * in it, and whether more lines follow. A note may have many lines (it is written in a text
 * box on the Info tab); shown whole there and in the drawer, it is never let make a row taller.
 */
export function noteFirstLine(description: string): { line: string; more: boolean } {
  const lines = description.split(/\r\n|\n|\r/).filter((line) => line.trim() !== "")
  return { line: (lines[0] ?? "").trim(), more: lines.length > 1 }
}

/** The row for `branch`, or the location at `path`, as the detail view needs them. */
export function findBranch(
  list: BranchList,
  branch: string | undefined,
  path: string | undefined
): { row: BranchRow | undefined; location: LocationOverview | undefined } {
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
  if (location.isMain)
    return location.bare ? t("branches.location.bare") : t("branches.location.main")
  const parts = location.path.split("/").filter((part) => part !== "")
  return parts.at(-1) ?? location.path
}

export type CountPart = { kind: keyof StatusCounts; count: number; label: string }

const COUNT_WORDS = {
  staged: "branches.counts.staged",
  unstaged: "branches.counts.unstaged",
  untracked: "branches.counts.untracked",
  conflicted: "branches.counts.conflicted",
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
  return parts.length === 0
    ? t("branches.counts.clean")
    : parts.map((part) => part.label).join(" · ")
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
  if (ahead === 0 && behind === 0) return t("branches.base.even")
  if (comparison.merged) return t("branches.base.mergedBehind", { behind })
  if (ahead === 0) return t("branches.base.behind", { behind })
  return behind === 0
    ? t("branches.base.ahead", { ahead })
    : t("branches.base.aheadBehind", { ahead, behind })
}

/**
 * A branch's upstream in words: what is to push and pull. A branch that does not follow its
 * own name on a remote (none at all, or `origin/main` for one made from it) is not pushed yet.
 */
export function describeUpstream(branch: Branch): string {
  const { upstream } = branch
  if (upstream === null) return t("branches.upstream.notPushed")
  if (!upstream.ownName) return t("branches.upstream.followsOther", { upstream: upstream.name })
  if (upstream.gone) return t("branches.upstream.gone", { upstream: upstream.name })
  const { ahead, behind } = upstream
  if (ahead > 0 && behind > 0) return t("branches.upstream.pushAndPull", { ahead, behind })
  if (ahead > 0) return t("branches.upstream.toPush", { ahead })
  if (behind > 0) return t("branches.upstream.toPull", { behind })
  return t("branches.upstream.upToDate")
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

/** A short form of a commit id. */
export const shortId = (id: string | null) =>
  id === null ? t("branches.commit.none") : id.slice(0, 7)
