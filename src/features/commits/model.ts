import type { BranchRow } from "@/features/branches/model"
import { t } from "@/i18n"
import type { CommitPage } from "@/lib/bindings/CommitPage"
import type { CommitRange } from "@/lib/bindings/CommitRange"
import type { CommitSummary } from "@/lib/bindings/CommitSummary"
import type { PushTarget } from "@/lib/bindings/PushTarget"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"

/** Commits a page asks for. */
export const PAGE = 50
/**
 * The most a first page asks for: a list read again (its branch moved) asks for as many as
 * were shown, so the reader's place is still there, but never more than one page may hold.
 */
export const MOST_AT_ONCE = 500

/** What a branch's Commits tab lists. */
export type CommitsPlan = {
  /** The repository's main checkout. */
  repo: string
  branch: string
  /**
   * The base as a full ref name when the branch is compared with it; null for the base's own
   * local copy and in a repository without a base (then the branch's whole history is listed).
   */
  base: string | null
  /** The base as shown ("origin/main"), with `base`. */
  baseName: string | null
  /** The commits of its own the overview counted (`againstBase.ahead`), with `base`. */
  ownCount: number | null
}

/** What `row`'s Commits tab lists. */
export function planCommits(overview: RepositoryOverview, row: BranchRow): CommitsPlan {
  const compared = overview.base !== null && !row.isBase && row.branch.againstBase !== null
  return {
    repo: overview.repository.path,
    branch: row.branch.name,
    base: compared ? (overview.base?.refName ?? null) : null,
    baseName: compared ? (overview.base?.name ?? null) : null,
    ownCount: compared ? (row.branch.againstBase?.ahead ?? null) : null,
  }
}

/** The first part of the tab: the branch's own commits, or (no base) the whole history. */
export function firstRange(plan: CommitsPlan): CommitRange {
  return plan.base === null
    ? { kind: "all", branch: plan.branch }
    : { kind: "own", branch: plan.branch, base: plan.base }
}

/** The history the branch shares with the base, asked for on demand; none without a base. */
export function sharedRange(plan: CommitsPlan): CommitRange | null {
  return plan.base === null ? null : { kind: "shared", branch: plan.branch, base: plan.base }
}

/** Where the next page starts, when there is one. */
export type PageParam = { skip: number; count: number }

export function nextPage(last: CommitPage): PageParam | undefined {
  return last.hasMore ? { skip: last.skip + last.commits.length, count: PAGE } : undefined
}

/** How many a first page asks for when `shown` were on screen: whole pages, up to the most. */
export function firstPageCount(shown: number): number {
  return Math.min(MOST_AT_ONCE, Math.max(PAGE, Math.ceil(shown / PAGE) * PAGE))
}

/** Every commit of the pages, in order, each once (pages read across a change may overlap). */
export function commitsOf(pages: ReadonlyArray<CommitPage> | undefined): Array<CommitSummary> {
  const seen = new Set<string>()
  const commits: Array<CommitSummary> = []
  for (const page of pages ?? [])
    for (const commit of page.commits)
      if (!seen.has(commit.id)) {
        seen.add(commit.id)
        commits.push(commit)
      }
  return commits
}

/** A commit's short id, as git shows it by default. */
export const shortHash = (id: string) => id.slice(0, 7)

/** A commit id as the URL may carry it: hexadecimal, from a short id to a SHA-256 one. */
export const isCommitId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{7,64}$/.test(value)

/** Says what "not pushed" means for a commit, from where it would be pushed. */
export function unpushedWords(target: PushTarget | null): string {
  if (target === null) return t("commits.unpushed.noRemote")
  if (target.kind === "upstream") return t("commits.unpushed.upstream", { target: target.name })
  if (target.kind === "remote") return t("commits.unpushed.remote", { target: target.name })
  return t("commits.unpushed.anyRemote")
}

/** How a merge is compared, in words: against its first parent. */
export function mergeWords(commit: CommitSummary): string {
  const first = commit.parents[0]
  const n = commit.parents.length
  return first === undefined
    ? t("commits.merge.words", { n })
    : t("commits.merge.wordsFirst", { n, first: shortHash(first) })
}

/** The message as a row knows it: the subject, then the start of the body. */
export function previewMessage(commit: CommitSummary): string {
  const subject = commit.subjectCut ? `${commit.subject}…` : commit.subject
  if (commit.bodyPreview === "") return subject
  return `${subject}\n\n${commit.bodyPreview}${commit.bodyCut ? "\n…" : ""}`
}
