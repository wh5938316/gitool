import { describe, expect, it } from "vitest"

import type { BranchRow } from "@/features/branches/model"
import {
  PAGE,
  commitsOf,
  firstPageCount,
  firstRange,
  isCommitId,
  mergeWords,
  nextPage,
  planCommits,
  previewMessage,
  sharedRange,
  unpushedWords,
} from "@/features/commits/model"
import type { CommitPage } from "@/lib/bindings/CommitPage"
import type { CommitSummary } from "@/lib/bindings/CommitSummary"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"

const commit = (id: string, over: Partial<CommitSummary> = {}): CommitSummary => ({
  id: id.repeat(40).slice(0, 40),
  parents: [],
  merge: false,
  author: { name: "A", email: "a@example.invalid", avatarUrl: null },
  coAuthors: [],
  coAuthorsLeftOut: 0,
  authorTime: 1,
  commitTime: 1,
  subject: `subject ${id}`,
  subjectCut: false,
  bodyPreview: "",
  bodyCut: false,
  unpushed: false,
  ...over,
})

const page = (ids: Array<string>, skip: number, hasMore: boolean): CommitPage => ({
  commits: ids.map((id) => commit(id)),
  skip,
  hasMore,
  pushedTo: null,
})

const overview = (base: RepositoryOverview["base"]): RepositoryOverview => ({
  repository: {
    id: 1,
    path: "/r/app",
    name: "app",
    addedAt: 0,
    position: 0,
    archivedAt: null,
    missing: false,
  },
  base,
  locations: [],
  branches: [],
  gitMs: 0,
})

const row = (name: string, isBase: boolean, ahead: number | null): BranchRow => ({
  branch: {
    name,
    tip: "2".repeat(40),
    tipTime: 0,
    tipSubject: "",
    upstream: null,
    againstBase: ahead === null ? null : { ahead, behind: 0, merged: false, mergedBy: null },
    location: null,
    pullRequest: null,
  },
  isBase,
  location: undefined,
  note: undefined,
})

const base = {
  refName: "refs/remotes/origin/main",
  name: "origin/main",
  branchName: "main",
  source: "remoteGuess",
} as const

describe("planCommits", () => {
  it("lists a branch's own commits against the base, with the shared history on demand", () => {
    const plan = planCommits(overview(base), row("feat/x", false, 3))
    expect(plan).toEqual({
      repo: "/r/app",
      branch: "feat/x",
      base: "refs/remotes/origin/main",
      baseName: "origin/main",
      ownCount: 3,
    })
    expect(firstRange(plan)).toEqual({
      kind: "own",
      branch: "feat/x",
      base: "refs/remotes/origin/main",
    })
    expect(sharedRange(plan)).toEqual({
      kind: "shared",
      branch: "feat/x",
      base: "refs/remotes/origin/main",
    })
  })

  it("lists the base's own copy, and any branch of a repository without a base, whole", () => {
    for (const plan of [
      planCommits(overview(base), row("main", true, null)),
      planCommits(overview(null), row("feat/x", false, null)),
    ]) {
      expect(plan.base).toBeNull()
      expect(firstRange(plan)).toEqual({ kind: "all", branch: plan.branch })
      expect(sharedRange(plan)).toBeNull()
    }
  })
})

describe("pages", () => {
  it("asks for the next page after the last one, and for none at the end", () => {
    expect(nextPage(page(["a", "b"], 50, true))).toEqual({ skip: 52, count: PAGE })
    expect(nextPage(page(["a"], 0, false))).toBeUndefined()
  })

  it("reads a list again as deep as it was shown, in whole pages, within the most", () => {
    expect(firstPageCount(0)).toBe(PAGE)
    expect(firstPageCount(51)).toBe(2 * PAGE)
    expect(firstPageCount(100)).toBe(2 * PAGE)
    expect(firstPageCount(10_000)).toBe(500)
  })

  it("keeps each commit once, in order", () => {
    expect(
      commitsOf([page(["a", "b"], 0, true), page(["b", "c"], 2, false)]).map((c) => c.subject)
    ).toEqual(["subject a", "subject b", "subject c"])
    expect(commitsOf(undefined)).toEqual([])
  })
})

describe("words", () => {
  it("says what not pushed is measured against", () => {
    expect(unpushedWords({ kind: "upstream", name: "origin/feat/x" })).toBe(
      "Not on origin/feat/x yet"
    )
    expect(unpushedWords({ kind: "remote", name: "origin" })).toBe("On no branch of origin yet")
    expect(unpushedWords({ kind: "anyRemote", name: "any remote" })).toBe(
      "On no remote's branch yet"
    )
    expect(unpushedWords(null)).toContain("no remote")
  })

  it("names a merge's first parent and shows a cut message as cut", () => {
    const merge = commit("m", { parents: ["1".repeat(40), "2".repeat(40)], merge: true })
    expect(mergeWords(merge)).toBe(
      "A merge of 2 parents; its changes are shown against the first, 1111111"
    )
    expect(previewMessage(commit("a", { subject: "Fix", bodyPreview: "Why", bodyCut: true }))).toBe(
      "Fix\n\nWhy\n…"
    )
    expect(previewMessage(commit("a", { subject: "Fix", subjectCut: true }))).toBe("Fix…")
  })

  it("takes only commit ids from the URL", () => {
    expect(isCommitId("0123abc")).toBe(true)
    expect(isCommitId("a".repeat(64))).toBe(true)
    expect(isCommitId("012")).toBe(false)
    expect(isCommitId("--output=x")).toBe(false)
    expect(isCommitId("HEAD")).toBe(false)
    expect(isCommitId(undefined)).toBe(false)
  })
})
