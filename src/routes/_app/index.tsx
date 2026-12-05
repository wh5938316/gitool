import { createFileRoute } from "@tanstack/react-router"

import { useRepositories } from "@/features/repos/queries"
import { AddRepositoryButton } from "@/features/repos/Sidebar"

export const Route = createFileRoute("/_app/")({
  component: Home,
})

function Home() {
  const repositories = useRepositories()
  const empty = repositories.data?.length === 0
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-sm text-muted-foreground">
        {empty
          ? "Add a repository to see its tasks: every branch, where it is checked out and what changed."
          : "Choose a repository on the left."}
      </p>
      {empty && <AddRepositoryButton />}
    </div>
  )
}
