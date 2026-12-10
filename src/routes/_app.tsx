import { Outlet, createFileRoute, useRouterState } from "@tanstack/react-router"

import { HERE } from "@/features/machines/where"
import { OperationDialog } from "@/features/operations/OperationDialog"
import { Sidebar } from "@/features/repos/Sidebar"
import { GitMissing } from "@/features/settings/GitMissing"
import { usable, useTools } from "@/features/settings/queries"

/**
 * Pages that work without git: they read only the database, or are where it is fixed, or are
 * another machine's (whose helper runs that machine's git).
 */
const WITHOUT_GIT = new Set(["/", "/archive", "/settings"])
const needsGit = (pathname: string) =>
  !WITHOUT_GIT.has(pathname) && !pathname.startsWith("/machines/")

/**
 * The app's shell: the sidebar beside one page at a time. A pathless layout, so the diff
 * routes used by the benchmark (`/diff`, `/bench/diff`) keep the whole window.
 */
export const Route = createFileRoute("/_app")({
  component: AppShell,
})

function AppShell() {
  const tools = useTools(HERE)
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  // While the environment is still being resolved, pages load as usual: their git calls
  // wait for it in the backend.
  const missing = tools.data !== undefined && !usable(tools.data.git) && needsGit(pathname)
  return (
    <div className="flex min-h-0 flex-1">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        {missing ? <GitMissing tools={tools.data} /> : <Outlet />}
      </main>
      <OperationDialog />
    </div>
  )
}
