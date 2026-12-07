import type { QueryClient } from "@tanstack/react-query"

import { createStore, useStore } from "@/features/diff/store"
import { backend } from "@/lib/backend"
import type { ScanStatus } from "@/lib/bindings/ScanStatus"

/**
 * The session index's scan status, for the whole page: one subscription (the backend keeps
 * only one; a second would replace the first), fanned out to whoever listens here. When a
 * scan finishes, every session query is marked stale, so what is shown follows without a
 * reload: the lists on screen are asked again, the others when they are next shown.
 */

const current = createStore<ScanStatus | null>(null)
const listeners = new Set<(status: ScanStatus) => void>()
let client: QueryClient | undefined
/** Scans finished, as last heard (the backend counts from its start). */
let completed: number | undefined

/** Whether a query key is one of the session queries (`["repository", id, "sessions", …]`). */
export const isSessionQuery = (key: ReadonlyArray<unknown>) =>
  key[0] === "repository" && key[2] === "sessions"

/** Takes a status from the subscription, or the answer to a command (Scan now). */
export function noteScanStatus(status: ScanStatus): void {
  if (completed !== undefined && status.completed > completed)
    void client?.invalidateQueries({ predicate: (query) => isSessionQuery(query.queryKey) })
  // An answer that crossed a newer status on its way does not take it back.
  if (completed !== undefined && status.completed < completed) return
  completed = status.completed
  current.set(status)
  for (const listener of listeners) listener(status)
}

/** Subscribes once per page load (later calls do nothing). Takes no database lock. */
export function startScanStatus(queryClient: QueryClient): void {
  if (client !== undefined) return
  client = queryClient
  let heard = false
  void backend
    .sessionScanSubscribe((status) => {
      heard = true
      noteScanStatus(status)
    })
    // Where it stands now; a status the subscription brought meanwhile is newer.
    .then(() => backend.sessionScanStatus())
    .then((status) => {
      if (!heard) noteScanStatus(status)
    })
    .catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- the page has no other log; the self-test forwards warnings to stderr
      console.warn(`the session scan status is not followed: ${String(error)}`)
    })
}

/** Calls `listener` with every status from now on; returns how to stop. */
export function onScanStatus(listener: (status: ScanStatus) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useScanStatus(): ScanStatus | null {
  return useStore(current)
}
