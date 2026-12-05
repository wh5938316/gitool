import { Outlet, createFileRoute } from "@tanstack/react-router"

import { Sidebar } from "@/features/repos/Sidebar"

/**
 * The app's shell: the repository sidebar beside the page. A pathless layout, so the
 * diff routes used by the benchmark (`/diff`, `/bench/diff`) keep the whole window.
 */
export const Route = createFileRoute("/_app")({
  component: AppShell,
})

function AppShell() {
  return (
    <div className="flex min-h-0 flex-1">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <Outlet />
      </main>
    </div>
  )
}
