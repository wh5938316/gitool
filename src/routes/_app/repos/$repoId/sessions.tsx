import { createFileRoute } from "@tanstack/react-router"

import { localRepo } from "@/features/machines/where"
import { SESSION_VIEWS, type SessionView } from "@/features/sessions/model"
import { RepositorySessionsPage } from "@/features/sessions/RepositorySessionsPage"

type SessionsSearch = { view?: SessionView }

/**
 * `/repos/<id>/sessions?view=branches|none|gone|locations`: every agent session of one
 * repository, by branch (and the ones left over) or by checkout.
 */
export const Route = createFileRoute("/_app/repos/$repoId/sessions")({
  validateSearch: (search: Record<string, unknown>): SessionsSearch => ({
    view: SESSION_VIEWS.find((view) => view === search["view"]),
  }),
  component: SessionsPage,
})

function SessionsPage() {
  const { repoId } = Route.useParams()
  const { view } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <RepositorySessionsPage
      key={repoId}
      repo={localRepo(Number(repoId))}
      view={view ?? "branches"}
      onView={(next) => {
        void navigate({ search: { view: next }, replace: true })
      }}
    />
  )
}
