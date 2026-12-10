import { createFileRoute } from "@tanstack/react-router"

import { MachinePage } from "@/features/machines/MachinePage"
import { machineRepo } from "@/features/machines/where"
import { SESSION_VIEWS, type SessionView } from "@/features/sessions/model"
import { RepositorySessionsPage } from "@/features/sessions/RepositorySessionsPage"

type SessionsSearch = { view?: SessionView }

/** `/machines/<id>/repos/<id>/sessions?view=…`: every agent session of a repository there. */
export const Route = createFileRoute("/_app/machines/$machineId/repos/$repoId/sessions")({
  validateSearch: (search: Record<string, unknown>): SessionsSearch => ({
    view: SESSION_VIEWS.find((view) => view === search["view"]),
  }),
  component: MachineSessionsPage,
})

function MachineSessionsPage() {
  const { machineId, repoId } = Route.useParams()
  const { view } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <MachinePage key={`${machineId}|${repoId}`} machineId={machineId} repoId={Number(repoId)}>
      {(there) => (
        <RepositorySessionsPage
          repo={machineRepo(there, Number(repoId))}
          view={view ?? "branches"}
          onView={(next) => {
            void navigate({ search: { view: next }, replace: true })
          }}
        />
      )}
    </MachinePage>
  )
}
