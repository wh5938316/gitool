import { createFileRoute } from "@tanstack/react-router"

import { BranchDetail } from "@/features/branches/BranchDetail"
import { validateBranchSearch } from "@/features/branches/search"
import { localRepo } from "@/features/machines/where"

/**
 * `/repos/<id>/branch?branch=<name>` or `?location=<path>`: one branch's changes. Branch
 * names hold slashes, so they travel as a search parameter rather than in the path.
 */
export const Route = createFileRoute("/_app/repos/$repoId/branch")({
  validateSearch: validateBranchSearch,
  component: BranchDetailPage,
})

function BranchDetailPage() {
  const { repoId } = Route.useParams()
  const { branch, location, tab, commit } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <BranchDetail
      key={`${repoId}|${branch ?? ""}|${location ?? ""}`}
      repo={localRepo(Number(repoId))}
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
