import { createFileRoute } from "@tanstack/react-router"

import { BranchList } from "@/features/branches/BranchList"
import { localRepo } from "@/features/machines/where"

/** `/repos/<id>`: the branches of one registered repository. */
export const Route = createFileRoute("/_app/repos/$repoId/")({
  component: BranchListPage,
})

function BranchListPage() {
  const { repoId } = Route.useParams()
  // Keyed: another repository is another list, with nothing carried over.
  return <BranchList key={repoId} repo={localRepo(Number(repoId))} />
}
