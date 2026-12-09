import { createFileRoute } from "@tanstack/react-router"

import { DETAIL_TABS, type DetailTab, BranchDetail } from "@/features/branches/BranchDetail"
import { isCommitId } from "@/features/commits/model"

type BranchSearch = {
  /** The branch, by name. */
  branch?: string
  /** A checkout that is not on a branch (detached, for one), by path. */
  location?: string
  tab?: DetailTab
  /** A commit shown in the Commits tab, by id. */
  commit?: string
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined)

/**
 * `/repos/<id>/branch?branch=<name>` or `?location=<path>`: one branch's changes. Branch
 * names hold slashes, so they travel as a search parameter rather than in the path.
 */
export const Route = createFileRoute("/_app/repos/$repoId/branch")({
  validateSearch: (search: Record<string, unknown>): BranchSearch => ({
    branch: text(search["branch"]),
    location: text(search["location"]),
    tab: DETAIL_TABS.find((tab) => tab === search["tab"]),
    commit: isCommitId(search["commit"]) ? search["commit"] : undefined,
  }),
  component: BranchDetailPage,
})

function BranchDetailPage() {
  const { repoId } = Route.useParams()
  const { branch, location, tab, commit } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <BranchDetail
      key={`${repoId}|${branch ?? ""}|${location ?? ""}`}
      repositoryId={Number(repoId)}
      branch={branch}
      location={location}
      tab={tab}
      onTab={(next) => {
        // A commit open in the Commits tab stays open there, and only there.
        void navigate({
          search: (previous) => ({
            ...previous,
            tab: next,
            commit: next === "commits" ? previous.commit : undefined,
          }),
          replace: true,
        })
      }}
      commit={commit}
      onCommit={(id) => {
        void navigate({
          search: (previous) => ({ ...previous, tab: "commits", commit: id }),
          replace: true,
        })
      }}
    />
  )
}
