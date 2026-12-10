import { createFileRoute } from "@tanstack/react-router"

import { MachinePage } from "@/features/machines/MachinePage"
import { ArchivePage } from "@/features/repos/ArchivePage"

/** `/machines/<id>/archive`: the repositories archived on another machine. */
export const Route = createFileRoute("/_app/machines/$machineId/archive")({
  component: MachineArchivePage,
})

function MachineArchivePage() {
  const { machineId } = Route.useParams()
  return (
    <MachinePage key={machineId} machineId={machineId}>
      {(there) => <ArchivePage where={there} />}
    </MachinePage>
  )
}
