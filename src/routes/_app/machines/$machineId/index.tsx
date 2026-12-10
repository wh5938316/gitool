import { createFileRoute } from "@tanstack/react-router"

import { MachineHome } from "@/features/machines/MachineHome"

/** `/machines/<id>`: another machine of the list, its connection and its repositories. */
export const Route = createFileRoute("/_app/machines/$machineId/")({
  component: MachineHomePage,
})

function MachineHomePage() {
  const { machineId } = Route.useParams()
  return <MachineHome key={machineId} machineId={machineId} />
}
