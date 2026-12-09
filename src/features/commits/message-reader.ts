import type { Root } from "mdast"

/**
 * Reads a commit message's Markdown off the page's thread, within a time limit. The reader
 * (micromark) takes time that grows with the square of some texts' length: 64 KiB of unmatched
 * `*a_` takes 13 s. So each message is read in a worker of its own, which is stopped when it
 * answers, when the limit passes or when nobody wants the answer any more; past the limit the
 * message is shown as plain text. An ordinary long message (64 KiB of lists, code and links)
 * reads in about 100 ms.
 */

/** How long a message may take to read before it is shown as plain text instead. */
export const READ_LIMIT_MS = 3000

/** A worker as the reader uses it (`message-tree.ts` wraps a real one; tests, a stand-in). */
export type MessageWorker = {
  /** Calls `reply` with what the worker posts back, `fail` when it cannot run or answer. */
  listen(handlers: { reply: (data: unknown) => void; fail: () => void }): void
  send(text: string): void
  stop(): void
}

/** The timers the limit is kept with (a test's own, to pass time at will). */
export type Timers = {
  set(run: () => void, ms: number): unknown
  clear(timer: unknown): void
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => {
    if (typeof timer === "number") clearTimeout(timer)
  },
}

/** What a worker posted is a tree's root. */
function isRoot(data: unknown): data is Root {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    data.type === "root" &&
    "children" in data &&
    Array.isArray(data.children)
  )
}

/**
 * `text` read as Markdown in a worker `start` gives: its tree, or null (shown as plain text)
 * when the worker fails, answers with anything else, takes longer than `limit` or `signal`
 * aborts first. The worker is stopped in every case; never rejects.
 */
export function readInWorker(
  text: string,
  {
    start,
    signal,
    limit = READ_LIMIT_MS,
    timers = realTimers,
  }: { start: () => MessageWorker; signal?: AbortSignal; limit?: number; timers?: Timers }
): Promise<Root | null> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve(null)
      return
    }
    let worker: MessageWorker
    try {
      worker = start()
    } catch {
      resolve(null)
      return
    }
    let settled = false
    const finish = (tree: Root | null) => {
      if (settled) return
      settled = true
      timers.clear(timer)
      signal?.removeEventListener("abort", abort)
      worker.stop()
      resolve(tree)
    }
    const abort = () => {
      finish(null)
    }
    const timer = timers.set(() => {
      finish(null)
    }, limit)
    signal?.addEventListener("abort", abort)
    worker.listen({
      reply: (data) => {
        finish(isRoot(data) ? data : null)
      },
      fail: () => {
        finish(null)
      },
    })
    try {
      worker.send(text)
    } catch {
      finish(null)
    }
  })
}
