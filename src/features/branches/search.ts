import { DETAIL_TABS, type DetailTab } from "@/features/branches/BranchDetail"
import { isCommitId } from "@/features/commits/model"

/** A branch page's search parameters, on this Mac and on another machine alike. */
export type BranchSearch = {
  /** The branch, by name. */
  branch?: string
  /** A checkout that is not on a branch (detached, for one), by path. */
  location?: string
  tab?: DetailTab
  /** A commit shown in the Commits tab, by id. */
  commit?: string
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined)

/** Reads a branch page's search parameters, dropping what is not one. */
export const validateBranchSearch = (search: Record<string, unknown>): BranchSearch => ({
  branch: text(search["branch"]),
  location: text(search["location"]),
  tab: DETAIL_TABS.find((tab) => tab === search["tab"]),
  commit: isCommitId(search["commit"]) ? search["commit"] : undefined,
})
