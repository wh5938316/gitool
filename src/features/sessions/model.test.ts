import { describe, expect, it } from "vitest"

import {
  branchesBySession,
  elsewhereGroup,
  folderLabel,
  groupFor,
  listItems,
  sessionFlags,
  sessionName,
  shapeKey,
  shortAgo,
  shortDateTime,
} from "@/features/sessions/model"
import type { Location } from "@/lib/bindings/Location"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function info(key: number, extra: Partial<SessionInfo> = {}): SessionInfo {
  return {
    key,
    source: "claudeCode",
    sessionId: `id-${key}`,
    title: null,
    startedAt: NOW - DAY,
    lastActiveAt: NOW - HOUR,
    directory: "/w/app",
    directoryExists: true,
    resumeCommand: `cd /w/app && claude --resume id-${key}`,
    // The ids here are not UUIDs: the backend would not offer Desktop for them.
    opensInDesktop: false,
    recordMissing: false,
    deletedInApp: false,
    archived: false,
    binding: null,
    ...extra,
  }
}

function location(path: string, isMain = false, branch: string | null = "main"): Location {
  return {
    path,
    isMain,
    head: "0".repeat(40),
    branch,
    detached: false,
    bare: false,
    locked: null,
    prunable: null,
  }
}

const group = (key: string, sessions: Array<number>) => ({
  key,
  count: sessions.length,
  lastActiveAt: NOW - HOUR,
  entries: sessions.map((session) => ({ session, firstAt: null, lastAt: NOW - HOUR })),
})

function sample(): RepositorySessions {
  return {
    repositoryId: 1,
    sessions: [info(10), info(11), info(12), info(13)],
    tasks: [group("feat/a", [0, 1]), group("main", [1])],
    goneBranches: [group("feat/old", [2])],
    locations: [group("/w/app", [0, 1, 2])],
    withoutTask: group("", [3]),
    total: 4,
    gitMs: 1,
    queryMs: 1,
  }
}

/** An overview with only what `shapeKey` reads. */
const overview = (branches: Array<string>, worktrees: Array<[string, string]>) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields shapeKey reads
  ({
    branches: branches.map((name) => ({ name })),
    locations: worktrees.map(([path, branch]) => ({ location: location(path, false, branch) })),
  }) as unknown as RepositoryOverview

/** A list's rows as `[group]` heads and session ids. */
const keys = (items: ReturnType<typeof listItems>) =>
  items.map((item) => (item.kind === "group" ? `[${item.groupKey}]` : item.info.sessionId))

describe("shortAgo", () => {
  it("says how long ago, short, from the largest unit that fits", () => {
    expect(shortAgo(NOW - 20_000, NOW)).toBe("just now")
    expect(shortAgo(NOW - 5 * MINUTE, NOW)).toBe("5 min ago")
    expect(shortAgo(NOW - 3 * HOUR - 59 * MINUTE, NOW)).toBe("3 h ago")
    expect(shortAgo(NOW - 2 * DAY, NOW)).toBe("2 d ago")
    expect(shortAgo(NOW - 15 * DAY, NOW)).toBe("2 wk ago")
    expect(shortAgo(NOW - 70 * DAY, NOW)).toBe("2 mo ago")
    expect(shortAgo(NOW - 800 * DAY, NOW)).toBe("2 yr ago")
    // A clock a little ahead of this one is not "in the future" on screen.
    expect(shortAgo(NOW + 5000, NOW)).toBe("just now")
  })
})

describe("sessionName", () => {
  it("is the title when there is one", () => {
    expect(sessionName(info(1, { title: "Login work" }), NOW)).toBe("Login work")
  })

  it("is made of the source, the folder and the start when there is none", () => {
    const name = sessionName(info(1, { source: "codex", directory: "/w/app wt/sub" }), NOW)
    expect(name).toMatch(/^Codex in sub, Dec \d+, \d\d:\d\d$/)
    const blank = sessionName(info(1, { title: "  ", startedAt: null, lastActiveAt: null }), NOW)
    expect(blank).toBe("Claude Code in app")
    expect(sessionName(info(1, { directory: "", startedAt: null, lastActiveAt: null }), NOW)).toBe(
      "Claude Code in an unknown folder"
    )
  })

  it("says the year only when it is not this one", () => {
    expect(shortDateTime(Date.UTC(2024, 5, 15, 12), NOW)).toMatch(/2024/)
    expect(shortDateTime(Date.UTC(2026, 5, 15, 12), NOW)).not.toMatch(/2026/)
  })
})

describe("folderLabel", () => {
  const locations = [
    location("/w/app", true),
    location("/w/app/.claude/worktrees/wt", false, "feat/wt"),
  ]
  it("names a checkout's own folder like the checkout, any other by its last part", () => {
    expect(folderLabel("/w/app", locations)).toBe("main checkout")
    expect(folderLabel("/w/app/.claude/worktrees/wt", locations)).toBe("wt")
    expect(folderLabel("/w/app/src", locations)).toBe("src")
    expect(folderLabel("/elsewhere/tool", locations)).toBe("tool")
    expect(folderLabel("", locations)).toBe("no folder")
  })
})

describe("sessionFlags", () => {
  it("lists what is unusual about a session, nothing for an ordinary one", () => {
    expect(sessionFlags(info(1))).toEqual([])
    const flags = sessionFlags(
      info(1, {
        binding: { repositoryId: 1, branch: "feat/b" },
        deletedInApp: true,
        archived: true,
        recordMissing: true,
      })
    ).map((flag) => flag.flag)
    expect(flags).toEqual(["moved", "deleted", "archived", "record-gone"])
  })
})

describe("shapeKey", () => {
  it("changes with the branches and checkouts, not with their order", () => {
    const base = shapeKey(overview(["main", "feat/a"], [["/w/app", "main"]]))
    expect(shapeKey(overview(["feat/a", "main"], [["/w/app", "main"]]))).toBe(base)
    expect(shapeKey(overview(["main", "feat/b"], [["/w/app", "main"]]))).not.toBe(base)
    expect(shapeKey(overview(["main", "feat/a"], [["/w/app", "feat/a"]]))).not.toBe(base)
    expect(
      shapeKey(
        overview(
          ["main", "feat/a"],
          [
            ["/w/app", "main"],
            ["/w/wt", "feat/a"],
          ]
        )
      )
    ).not.toBe(base)
  })
})

describe("listItems", () => {
  it("puts each group's head before its sessions, a session under each of its tasks", () => {
    const list = sample()
    expect(keys(listItems(list, "tasks"))).toEqual([
      "[feat/a]",
      "id-10",
      "id-11",
      "[main]",
      "id-11",
    ])
    expect(keys(listItems(list, "none"))).toEqual(["[]", "id-13"])
    expect(keys(listItems(list, "gone"))).toEqual(["[feat/old]", "id-12"])
    // The session in no checkout now comes last, in a group of its own.
    expect(keys(listItems(list, "locations"))).toEqual([
      "[/w/app]",
      "id-10",
      "id-11",
      "id-12",
      "[]",
      "id-13",
    ])
    const all = listItems(list, "tasks").map((item) => item.key)
    expect(new Set(all).size).toBe(all.length)
  })

  it("leaves out an empty group of sessions with no task", () => {
    const list = { ...sample(), withoutTask: group("", []) }
    expect(listItems(list, "none")).toEqual([])
    expect(elsewhereGroup({ ...list, locations: [group("/w/app", [0, 1, 2, 3])] }).count).toBe(0)
  })

  it("knows every branch a session worked on, and finds a task's or a checkout's group", () => {
    const list = sample()
    expect(branchesBySession(list).get(1)).toEqual(["feat/a", "main"])
    expect(branchesBySession(list).get(2)).toEqual(["feat/old"])
    expect(groupFor(list, { kind: "task", branch: "feat/old" })?.count).toBe(1)
    expect(groupFor(list, { kind: "location", path: "/w/app" })?.count).toBe(3)
    expect(groupFor(list, { kind: "task", branch: "nope" })).toBeUndefined()
  })
})
