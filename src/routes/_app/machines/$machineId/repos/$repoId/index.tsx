import { createFileRoute } from "@tanstack/react-router"

import { BranchList } from "@/features/branches/BranchList"
import { MachinePage } from "@/features/machines/MachinePage"
import { machineRepo } from "@/features/machines/where"

/** `/machines/<id>/repos/<id>`: the branches of a repository registered on another machine. */
export const Route = createFileRoute("/_app/machines/$machineId/repos/$repoId/")({
  component: MachineBranchListPage,
})

function MachineBranchListPage() {
  const { machineId, repoId } = Route.useParams()
  return (
    <MachinePage key={`${machineId}|${repoId}`} machineId={machineId} repoId={Number(repoId)}>
      {(there) => <BranchList repo={machineRepo(there, Number(repoId))} />}
    </MachinePage>
  )
}
