// oxlint-disable-next-line import/default -- Vite turns a `?worker&url` import into a default-exported URL
import WorkerUrl from "@pierre/diffs/worker/worker.js?worker&url"

/** Starts one syntax-highlighting worker for @pierre/diffs' worker pool. */
export function workerFactory(): Worker {
  return new Worker(WorkerUrl, { type: "module" })
}
