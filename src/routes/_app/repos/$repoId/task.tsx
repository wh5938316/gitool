import { createFileRoute } from "@tanstack/react-router"

import { DETAIL_TABS, type DetailTab, TaskDetail } from "@/features/tasks/TaskDetail"

type TaskSearch = {
  /** The task's branch. */
  branch?: string
  /** A checkout that is not on a branch (detached, for one), by path. */
  location?: string
  tab?: DetailTab
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined)

/**
 * `/repos/<id>/task?branch=<name>` or `?location=<path>`: one task's changes. Branch
 * names hold slashes, so they travel as a search parameter rather than in the path.
 */
export const Route = createFileRoute("/_app/repos/$repoId/task")({
  validateSearch: (search: Record<string, unknown>): TaskSearch => ({
    branch: text(search["branch"]),
    location: text(search["location"]),
    tab: DETAIL_TABS.find((tab) => tab === search["tab"]),
  }),
  component: TaskDetailPage,
})

function TaskDetailPage() {
  const { repoId } = Route.useParams()
  const { branch, location, tab } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <TaskDetail
      key={`${repoId}|${branch ?? ""}|${location ?? ""}`}
      repositoryId={Number(repoId)}
      branch={branch}
      location={location}
      tab={tab}
      onTab={(next) => {
        void navigate({ search: (previous) => ({ ...previous, tab: next }), replace: true })
      }}
    />
  )
}
