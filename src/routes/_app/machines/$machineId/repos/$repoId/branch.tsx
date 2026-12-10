import { createFileRoute } from "@tanstack/react-router"

import { BranchDetail } from "@/features/branches/BranchDetail"
import { validateBranchSearch } from "@/features/branches/search"
import { MachinePage } from "@/features/machines/MachinePage"
import { machineRepo } from "@/features/machines/where"

/** `/machines/<id>/repos/<id>/branch?…`: one branch's changes, on another machine. */
export const Route = createFileRoute("/_app/machines/$machineId/repos/$repoId/branch")({
  validateSearch: validateBranchSearch,
  component: MachineBranchDetailPage,
})

function MachineBranchDetailPage() {
  const { machineId, repoId } = Route.useParams()
  const { branch, location, tab, commit } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <MachinePage
      key={`${machineId}|${repoId}|${branch ?? ""}|${location ?? ""}`}
      machineId={machineId}
      repoId={Number(repoId)}
    >
      {(there) => (
        <BranchDetail
          repo={machineRepo(there, Number(repoId))}
          branch={branch}
          location={location}
          tab={tab}
          onTab={(next) => {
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
      )}
    </MachinePage>
  )
}
