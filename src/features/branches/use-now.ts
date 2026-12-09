import { useSyncExternalStore } from "react"

/** How often "3 minutes ago" is brought up to date. */
const TICK_MS = 30_000

let now = Date.now()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    now = Date.now()
    timer = setInterval(() => {
      now = Date.now()
      for (const notify of listeners) notify()
    }, TICK_MS)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) clearInterval(timer)
  }
}

/**
 * The current time in milliseconds, for relative times: one clock for every component,
 * moving every 30 seconds, so rendering stays pure.
 */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now)
}
