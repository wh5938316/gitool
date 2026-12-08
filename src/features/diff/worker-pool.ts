import {
  type WorkerInitializationRenderOptions,
  type WorkerPoolOptions,
  useWorkerPool,
} from "@pierre/diffs/react"
import { useCallback, useSyncExternalStore } from "react"

import { DIFF_THEME } from "@/features/diff/options"
import { createStore } from "@/features/diff/store"
import { t } from "@/i18n"
import { workerFactory } from "@/lib/diff-worker"

/** Every distinct worker failure seen on this page, oldest first. */
const workerErrors = createStore<ReadonlyArray<string>>([])

function describeWorkerError(event: ErrorEvent | Event): string {
  if (event instanceof ErrorEvent) {
    const where = event.filename === "" ? "" : ` (${event.filename}:${event.lineno})`
    return `${event.message || String(event.error)}${where}`
  }
  // A worker whose script failed to load fires a plain Event with nothing in it.
  return t("diff.status.workerNotStarted", { type: event.type })
}

// The pool is a page-wide singleton created from the first provider's options, so
// these must be module-level: options passed by a later provider are never read.
export const POOL_OPTIONS: WorkerPoolOptions = {
  workerFactory,
  onWorkerError: (event) => {
    // Left to the pool, this goes to a console nobody reads while the view quietly
    // stays plain text or moves highlighting onto the main thread.
    event.preventDefault()
    const message = describeWorkerError(event)
    if (!workerErrors.get().includes(message)) workerErrors.set([...workerErrors.get(), message])
  },
}

export const HIGHLIGHTER_OPTIONS: WorkerInitializationRenderOptions = {
  theme: DIFF_THEME,
  preferredHighlighter: "highlights",
}

/** Calls `listener` with each worker failure, past and future. For self-tests and benchmarks. */
export function onWorkerError(listener: (message: string) => void): () => void {
  let reported = 0
  const report = () => {
    const errors = workerErrors.get()
    for (const message of errors.slice(reported)) listener(message)
    reported = errors.length
  }
  report()
  return workerErrors.subscribe(report)
}

export function workerErrorsSoFar(): ReadonlyArray<string> {
  return workerErrors.get()
}

const noSubscription = () => () => {}

/**
 * Worker failures, and whether every worker has failed, in which case the pool
 * highlights on the main thread (slowly, but it does).
 */
export function useHighlightHealth(): { errors: ReadonlyArray<string>; workersFailed: boolean } {
  const errors = useSyncExternalStore(workerErrors.subscribe, workerErrors.get)
  const pool = useWorkerPool()
  // The pool's stats change on every task; only watch them once something went wrong.
  const watched = errors.length > 0 ? pool : undefined
  const subscribe = useCallback(
    (listener: () => void) => watched?.subscribeToStatChanges(listener) ?? noSubscription(),
    [watched]
  )
  const workersFailed = useSyncExternalStore(
    subscribe,
    () => watched?.getStats().workersFailed ?? false
  )
  return { errors, workersFailed }
}
