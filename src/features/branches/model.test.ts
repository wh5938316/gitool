import { describe, expect, it } from "vitest"

import {
  buildBranchList,
  countParts,
  describeAgainstBase,
  describeUpstream,
  findBranch,
  hasChanges,
  changeTotal,
  describeCounts,
  locationLabel,
  noteFirstLine,
  relativeTime,
} from "@/features/branches/model"
import type { Branch } from "@/lib/bindings/Branch"
import type { Location } from "@/lib/bindings/Location"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"

const location = (path: string, more: Partial<Location> = {}): Location => ({
  path,
  isMain: false,
  head: "1111111111111111111111111111111111111111",
  branch: null,
  detached: false,
  bare: false,
  locked: null,
  prunable: null,
  ...more,
})

const at = (loc: Location, staged = 0, unstaged = 0, untracked = 0): LocationOverview => ({
  location: loc,
  counts: { staged, unstaged, untracked, conflicted: 0 },
  statusError: null,
})

const branch = (name: string, path: string | null = null): Branch => ({
  name,
  tip: "2222222222222222222222222222222222222222",
  tipTime: 1_780_000_000,
  tipSubject: `work on ${name}`,
  upstream: null,
  againstBase: { ahead: 1, behind: 0, merged: false, mergedBy: null },
  location: path,
  pullRequest: null,
})

const overview: RepositoryOverview = {
  repository: {
    id: 1,
    path: "/r/main",
    name: "main",
    addedAt: 0,
    position: 0,
    archivedAt: null,
    missing: false,
  },
  base: {
    refName: "refs/remotes/origin/main",
    name: "origin/main",
    branchName: "main",
    source: "remoteDefault",
  },
  locations: [
    at(location("/r/main", { isMain: true, branch: "main" }), 1),
    at(location("/r/wt/login", { branch: "feat/login" }), 0, 2, 1),
    at(location("/r/wt/detached", { detached: true }), 0, 1),
    at(location("/r/main/.claude/worktrees/a", { branch: "agent/a" })),
  ],
  branches: [
    branch("feat/login", "/r/wt/login"),
    branch("main", "/r/main"),
    branch("idea"),
    branch("agent/a", "/r/main/.claude/worktrees/a"),
  ],
  gitMs: 3,
}

/** A comparison with the base; merged ones are merged by the base. */
const against = (ahead: number, behind: number, merged: boolean) => ({
  ahead,
  behind,
  merged,
  mergedBy: merged ? ("base" as const) : null,
})

describe("buildBranchList", () => {
  const notes = [
    {
      repositoryId: 1,
      branch: "feat/login",
      description: "the login form",
      updatedAt: 0,
    },
  ]
  const list = buildBranchList(overview, notes)

  it("puts the base's local copy first and keeps git's order for the rest", () => {
    expect(list.rows.map((row) => row.branch.name)).toEqual([
      "main",
      "feat/login",
      "idea",
      "agent/a",
    ])
    expect(list.rows[0]?.isBase).toBe(true)
    expect(list.rows.slice(1).some((row) => row.isBase)).toBe(false)
  })

  it("joins each branch with its location and its note", () => {
    const login = list.rows.find((row) => row.branch.name === "feat/login")
    expect(login?.location?.counts).toEqual({
      staged: 0,
      unstaged: 2,
      untracked: 1,
      conflicted: 0,
    })
    expect(login?.note?.description).toBe("the login form")
    expect(list.rows.find((row) => row.branch.name === "idea")?.location).toBeUndefined()
  })

  it("keeps locations that no branch row owns", () => {
    expect(list.otherLocations.map((entry) => entry.location.path)).toEqual(["/r/wt/detached"])
  })

  it("finds a branch by name or a location by path", () => {
    expect(findBranch(list, "feat/login", undefined).location?.location.path).toBe("/r/wt/login")
    expect(findBranch(list, undefined, "/r/wt/detached").row).toBeUndefined()
    expect(findBranch(list, undefined, "/r/wt/detached").location?.counts?.unstaged).toBe(1)
    expect(findBranch(list, undefined, "/r/wt/login").location?.location.branch).toBe("feat/login")
    expect(findBranch(list, "gone", undefined).row).toBeUndefined()
  })

  it("has no base row without a base", () => {
    const rows = buildBranchList({ ...overview, base: null }, []).rows
    expect(rows.every((row) => !row.isBase)).toBe(true)
  })
})

describe("labels", () => {
  it("names locations", () => {
    expect(locationLabel(location("/r/main", { isMain: true }))).toBe("main checkout")
    expect(locationLabel(location("/r/x.git", { isMain: true, bare: true }))).toBe(
      "bare repository"
    )
    // Inside the main checkout too: the last folder only, the whole path on hover.
    expect(locationLabel(location("/r/main/.claude/worktrees/a"))).toBe("a")
    expect(locationLabel(location("/r/wt/login"))).toBe("login")
    expect(locationLabel(location("/r/main-other/"))).toBe("main-other")
  })

  it("describes counts in one line, and totals them", () => {
    expect(describeCounts({ staged: 2, unstaged: 1, untracked: 3, conflicted: 0 })).toBe(
      "2 staged · 1 unstaged · 3 untracked"
    )
    expect(describeCounts({ staged: 0, unstaged: 0, untracked: 0, conflicted: 0 })).toBe("clean")
    expect(changeTotal({ staged: 2, unstaged: 1, untracked: 3, conflicted: 1 })).toBe(7)
  })

  it("lists only the non-zero counts", () => {
    expect(countParts({ staged: 2, unstaged: 0, untracked: 1, conflicted: 1 })).toEqual([
      { kind: "conflicted", count: 1, label: "1 conflicted" },
      { kind: "staged", count: 2, label: "2 staged" },
      { kind: "untracked", count: 1, label: "1 untracked" },
    ])
    expect(hasChanges({ staged: 0, unstaged: 0, untracked: 0, conflicted: 0 })).toBe(false)
    expect(hasChanges(null)).toBe(false)
  })

  it("describes a branch against the base", () => {
    expect(describeAgainstBase(against(0, 0, true))).toBe("even with base")
    expect(describeAgainstBase(against(0, 2, true))).toBe("merged · 2 behind")
    // Created at an older commit of the base and never committed to: not merged.
    expect(describeAgainstBase(against(0, 2, false))).toBe("2 behind")
    expect(describeAgainstBase(against(2, 3, false))).toBe("2 ahead, 3 behind")
    expect(describeAgainstBase(against(1, 0, false))).toBe("1 ahead")
    expect(describeAgainstBase(null)).toBe("")
  })

  it("describes the upstream, and a branch not pushed yet", () => {
    const upstream = { name: "origin/x", ahead: 1, behind: 1, gone: false, ownName: true }
    const on = (value: typeof upstream | null) => ({ ...branch("x"), upstream: value })
    expect(describeUpstream(on(null))).toBe("not pushed yet")
    expect(describeUpstream(on(upstream))).toBe("1 to push, 1 to pull")
    expect(describeUpstream(on({ ...upstream, ahead: 0, behind: 0 }))).toBe("up to date")
    expect(describeUpstream(on({ ...upstream, gone: true }))).toBe(
      "origin/x is gone from the remote"
    )
    // Made with `git switch -c x origin/main`: its upstream is the base.
    expect(describeUpstream(on({ ...upstream, name: "origin/main", ownName: false }))).toBe(
      "not pushed yet; follows origin/main until its first push"
    )
  })

  it("says how long ago", () => {
    const now = 1_780_000_000_000
    expect(relativeTime(now / 1000 - 20, now)).toBe("just now")
    expect(relativeTime(now / 1000 - 300, now)).toBe("5 minutes ago")
    expect(relativeTime(now / 1000 - 3 * 86_400, now)).toBe("3 days ago")
    expect(relativeTime(now / 1000 - 86_400, now)).toBe("yesterday")
    expect(relativeTime(now / 1000 - 400 * 86_400, now)).toBe("last year")
  })
})

describe("noteFirstLine", () => {
  it("keeps a one-line note as it is, less the blanks at its ends", () => {
    expect(noteFirstLine("Login form, first pass")).toEqual({
      line: "Login form, first pass",
      more: false,
    })
    expect(noteFirstLine("  padded  \n")).toEqual({ line: "padded", more: false })
  })

  it("takes the first line with words of a note of several, and says more follow", () => {
    expect(noteFirstLine("Login form\nthe error states\r\nstill to do")).toEqual({
      line: "Login form",
      more: true,
    })
    // Empty and blank lines are not lines of the note: neither shown nor counted.
    expect(noteFirstLine("\n  \nLogin form\n\n")).toEqual({ line: "Login form", more: false })
    expect(noteFirstLine("\r\rfirst\r second")).toEqual({ line: "first", more: true })
  })

  it("leaves nothing of a blank note", () => {
    expect(noteFirstLine(" \n\t\n")).toEqual({ line: "", more: false })
  })
})
