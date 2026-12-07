import { useQueryClient } from "@tanstack/react-query"
import { Outlet, createRootRoute, useRouter } from "@tanstack/react-router"
import { useEffect } from "react"

import { StatusPill } from "@/components/status-pill"
import { TooltipProvider } from "@/components/ui/tooltip"
import { startLiveRefresh } from "@/features/live/refresh"
import { watchBackForward } from "@/features/scroll/back-forward"
import { watchInnerScrollers } from "@/features/scroll/holds"
import { watchTheReader } from "@/features/scroll/reader"
import { startScanStatus } from "@/features/sessions/scan-status"

/** Hover this long before a tooltip opens; once one is open, the next opens at once. */
const TOOLTIP_DELAY_MS = 300

export const Route = createRootRoute({
  component: RootLayout,
})

function RootLayout() {
  const queryClient = useQueryClient()
  const router = useRouter()
  // Subscribes to the file watcher and to the session scans once per page load (both ignore
  // later calls, so React running effects twice in development does not subscribe twice).
  useEffect(() => {
    startLiveRefresh(queryClient)
    startScanStatus(queryClient)
    // The reader's own scrolls and inner scrollers, for every page's scroll keeping.
    watchTheReader()
    watchInnerScrollers()
    watchBackForward(router.history, (href) => {
      void router.navigate({ href })
    })
  }, [queryClient, router])
  return (
    <TooltipProvider delay={TOOLTIP_DELAY_MS}>
      <div className="flex h-svh flex-col">
        <Outlet />
      </div>
      <StatusPill />
    </TooltipProvider>
  )
}
