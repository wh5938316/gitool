// oxlint-disable-next-line import/no-unassigned-import -- run for its listener, first, before the reader's modules (see the module)
import "@/lib/worker-policy-watch"
import { parseMessage } from "@/features/commits/message-parse"

/**
 * The worker that reads commit messages (`message-reader.ts` starts one per message and stops
 * it when it answers or runs out of time): a message's text in, its tree out, or null when it
 * could not be read or copied out. (`globalThis` is typed as a window here: a worker's
 * `postMessage` takes no target origin.)
 */
globalThis.addEventListener("message", (event: MessageEvent<unknown>) => {
  const tree = typeof event.data === "string" ? parseMessage(event.data) : null
  try {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
    globalThis.postMessage(tree)
  } catch {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
    globalThis.postMessage(null)
  }
})
