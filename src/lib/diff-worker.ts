// oxlint-disable-next-line import/default -- Vite turns a `?worker&url` import into a default-exported URL
import WorkerUrl from "@/lib/highlight-worker.ts?worker&url"
import { startWorker } from "@/lib/workers"

/** Starts one syntax-highlighting worker for @pierre/diffs' worker pool. */
export function workerFactory(): Worker {
  return startWorker(WorkerUrl, "highlight")
}
