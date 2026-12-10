import type { QueryClient } from "@tanstack/react-query"

import { type Store, createStore, useStore } from "@/features/diff/store"
import * as dispatch from "@/features/machines/dispatch"
import { HERE, type Where, whereKey } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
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

/** Another machine's scans: where each stands, from its events (features/machines/events.ts). */
const elsewhere = new Map<string, { store: Store<ScanStatus | null>; completed?: number }>()
const elsewhereOf = (where: Where) => {
  const key = whereKey(where)
  let entry = elsewhere.get(key)
  if (entry === undefined) {
    entry = { store: createStore<ScanStatus | null>(null) }
    elsewhere.set(key, entry)
  }
  return entry
}

/**
 * Whether a query key is one of the session queries of the machine `where`
 * (`["repository", id, "sessions", …]`, behind the machine for another one).
 */
export function isSessionQuery(key: ReadonlyArray<unknown>, where: Where): boolean {
  const prefix = queryKeys.anyRepository(where)
  const at = prefix.length - 1
  return prefix.every((part, index) => key[index] === part) && key[at + 2] === "sessions"
}

/**
 * Takes a status from a subscription (this Mac's, or another machine's events), or the answer
 * to a command (Scan now).
 */
export function noteScanStatus(status: ScanStatus, where: Where): void {
  if (where.kind === "there") {
    const entry = elsewhereOf(where)
    if (entry.completed !== undefined && status.completed > entry.completed)
      void client?.invalidateQueries({
        predicate: (query) => isSessionQuery(query.queryKey, where),
      })
    if (entry.completed !== undefined && status.completed < entry.completed) return
    entry.completed = status.completed
    entry.store.set(status)
    return
  }
  if (completed !== undefined && status.completed > completed)
    void client?.invalidateQueries({ predicate: (query) => isSessionQuery(query.queryKey, HERE) })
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
      noteScanStatus(status, HERE)
    })
    // Where it stands now; a status the subscription brought meanwhile is newer.
    .then(() => dispatch.scanStatus(HERE))
    .then((status) => {
      if (!heard) noteScanStatus(status, HERE)
    })
    .catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- the page has no other log; the self-test forwards warnings to stderr
      console.warn(`the session scan status is not followed: ${String(error)}`)
    })
}

/** Calls `listener` with every status of this Mac's scans from now on; returns how to stop. */
export function onScanStatus(listener: (status: ScanStatus) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useScanStatus(where: Where): ScanStatus | null {
  return useStore(where.kind === "here" ? current : elsewhereOf(where).store)
}
