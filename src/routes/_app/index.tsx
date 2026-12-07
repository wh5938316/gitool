import { createFileRoute } from "@tanstack/react-router"
import { FolderGit2Icon, MousePointerClickIcon } from "lucide-react"

import { EmptyState } from "@/components/page"
import { useRepositories } from "@/features/repos/queries"
import { AddRepositoryButton } from "@/features/repos/Sidebar"

export const Route = createFileRoute("/_app/")({
  component: Home,
})

function Home() {
  const repositories = useRepositories()
  const empty = repositories.data?.length === 0
  return (
    <div className="mp-view flex flex-1 flex-col items-center justify-center p-8" data-state="home">
      {empty ? (
        <EmptyState
          icon={<FolderGit2Icon />}
          title="No repositories yet"
          className="w-full max-w-md border-solid bg-card"
        >
          <p>Add one to see its tasks: every branch, where it is checked out and what changed.</p>
          <AddRepositoryButton className="mt-3" />
        </EmptyState>
      ) : (
        <EmptyState
          icon={<MousePointerClickIcon />}
          title="Choose a repository on the left"
          className="w-full max-w-md border-none"
        />
      )}
    </div>
  )
}
