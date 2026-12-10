import { useQuery } from "@tanstack/react-query"
import type { Root } from "mdast"

import { type MessageWorker, readInWorker } from "@/features/commits/message-reader"
// oxlint-disable-next-line import/default -- Vite turns a `?worker&url` import into a default-exported URL
import MessageWorkerUrl from "@/features/commits/message-worker.ts?worker&url"
import { startWorker } from "@/lib/workers"

/** A worker of its own for one message (see `message-reader.ts`). */
function startMessageWorker(): MessageWorker {
  const worker = startWorker(MessageWorkerUrl, "message")
  return {
    listen: ({ reply, fail }) => {
      worker.addEventListener("message", (event) => {
        reply(event.data)
      })
      worker.addEventListener("error", fail)
      worker.addEventListener("messageerror", fail)
    },
    send: (text) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage has no target origin
      worker.postMessage(text)
    },
    stop: () => {
      worker.terminate()
    },
  }
}

/**
 * The Markdown tree of a commit's body (`body`, from its details), read as soon as the details
 * come, before the message is unfolded: `undefined` while it is read (or when there is
 * nothing to read), `null` when it is to be shown as plain text. Kept by the commit's id: a
 * commit's message never changes.
 */
export function useMessageTree(
  commit: string | undefined,
  body: string | undefined
): Root | null | undefined {
  const query = useQuery({
    queryKey: ["commit-message-tree", commit ?? ""] as const,
    queryFn: ({ signal }) => readInWorker(body ?? "", { start: startMessageWorker, signal }),
    enabled: commit !== undefined && body !== undefined && body !== "",
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
    // A tree is never compared with an earlier one: there is none for the same commit.
    structuralSharing: false,
  })
  return query.data
}
