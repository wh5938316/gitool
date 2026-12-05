import { createFileRoute } from "@tanstack/react-router"

import { TaskList } from "@/features/tasks/TaskList"

/** `/repos/<id>`: the tasks of one registered repository. */
export const Route = createFileRoute("/_app/repos/$repoId/")({
  component: TaskListPage,
})

function TaskListPage() {
  const { repoId } = Route.useParams()
  // Keyed: another repository is another list, with nothing carried over.
  return <TaskList key={repoId} repositoryId={Number(repoId)} />
}
