import { describe, expect, it } from "vitest"

import {
  AUTO_RELOAD_MAX_GAP_MS,
  AUTO_RELOAD_MIN_GAP_MS,
  affectedBy,
  autoReloadGap,
} from "@/features/diff/auto-reload"
import { followsDisk, sourceKey, targetFor } from "@/features/diff/source"
import type { RepositoryChange } from "@/lib/bindings/RepositoryChange"

const change = (over: Partial<RepositoryChange>): RepositoryChange => ({
  repositoryId: 1,
  repositoryPath: "/r/main",
  refs: false,
  locations: [],
  indexOnly: [],
  ...over,
})

describe("autoReloadGap", () => {
  it("follows small diffs within a second and holds large ones back", () => {
    expect(autoReloadGap(40, 20_000)).toBe(AUTO_RELOAD_MIN_GAP_MS)
    expect(autoReloadGap(250, 8_000_000)).toBe(16_000)
    expect(autoReloadGap(3000, 1000)).toBe(30_000)
    expect(autoReloadGap(20_000, 100_000_000)).toBe(AUTO_RELOAD_MAX_GAP_MS)
  })
})

describe("affectedBy", () => {
  it("matches a checkout's diffs by its path, and by refs of its repository", () => {
    const worktree = { kind: "worktree", repo: "/r/wt", repository: "/r/main" } as const
    expect(affectedBy(worktree, change({ locations: ["/r/wt"] }))).toBe(true)
    expect(affectedBy(worktree, change({ locations: ["/r/other"] }))).toBe(false)
    expect(affectedBy(worktree, change({ refs: true }))).toBe(true)
    expect(affectedBy(worktree, change({ refs: true, repositoryPath: "/x" }))).toBe(false)
    // Without its repository (the /diff route) only its own path counts.
    expect(affectedBy({ kind: "staged", repo: "/r/wt" }, change({ refs: true }))).toBe(false)
  })

  it("matches a branch diff by refs of its repository only", () => {
    const branch = {
      kind: "branch",
      repo: "/r/main",
      base: "refs/heads/main",
      branch: "refs/heads/x",
    } as const
    expect(affectedBy(branch, change({ refs: true }))).toBe(true)
    expect(affectedBy(branch, change({ locations: ["/r/main"] }))).toBe(false)
    expect(affectedBy(branch, change({ refs: true, repositoryPath: "/r/else" }))).toBe(false)
  })

  it("never matches a commit's diff, which cannot change", () => {
    const commit = { kind: "commit", repo: "/r/main", id: "a".repeat(40) } as const
    expect(affectedBy(commit, change({ refs: true, locations: ["/r/main"] }))).toBe(false)
    expect(followsDisk(commit)).toBe(false)
    expect(followsDisk({ kind: "staged", repo: "/r/main" })).toBe(true)
  })
})

describe("the uncommitted source", () => {
  const uncommitted = { kind: "uncommitted", repo: "/r/wt", repository: "/r/main" } as const

  it("asks for the uncommitted target, not the unstaged one", () => {
    expect(targetFor(uncommitted)).toEqual({ kind: "uncommitted" })
    expect(targetFor({ kind: "worktree", repo: "/r/wt" })).toEqual({ kind: "unstaged" })
    expect(targetFor({ kind: "staged", repo: "/r/wt" })).toEqual({ kind: "staged" })
    expect(sourceKey(uncommitted)).not.toBe(sourceKey({ kind: "worktree", repo: "/r/wt" }))
  })

  it("follows its checkout's files and index and its repository's refs", () => {
    expect(affectedBy(uncommitted, change({ locations: ["/r/wt"] }))).toBe(true)
    expect(affectedBy(uncommitted, change({ locations: ["/r/main"] }))).toBe(false)
    expect(affectedBy(uncommitted, change({ refs: true }))).toBe(true)
    expect(followsDisk(uncommitted)).toBe(true)
  })
})

// A diff view of this machine is keyed as it was before sources could be on another machine.
describe("the keys of this machine's sources", () => {
  it("are as they were", () => {
    expect(sourceKey({ kind: "worktree", repo: "/r/wt" })).toBe("worktree:/r/wt")
    expect(sourceKey({ kind: "staged", repo: "/r/wt", repository: "/r/main" })).toBe("staged:/r/wt")
    expect(sourceKey({ kind: "uncommitted", repo: "/r/wt", repository: "/r/main" })).toBe(
      "uncommitted:/r/wt"
    )
    expect(
      sourceKey({
        kind: "branch",
        repo: "/r/main",
        base: "refs/heads/main",
        branch: "refs/heads/x",
      })
    ).toBe("branch:/r/main:refs/heads/main...refs/heads/x")
    expect(sourceKey({ kind: "commit", repo: "/r/main", id: "a".repeat(40) })).toBe(
      `commit:/r/main:${"a".repeat(40)}`
    )
  })
})
