import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"

import { checkoutOf, localRepo } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"

let reads = 0
vi.mock("@/lib/backend", () => ({
  backend: {
    stagingUncommitted: vi.fn<() => Promise<{ read: number }>>(async () => {
      reads += 1
      const read = reads
      await new Promise((resolve) => {
        setTimeout(resolve, 30)
      })
      return { read }
    }),
  },
}))

const { readUncommitted } = await import("@/features/staging/queries")
const R = checkoutOf(localRepo(1), "/r")
const { backend } = await import("@/lib/backend")

describe("readUncommitted", () => {
  it("never answers with a read that was already running when it was asked", async () => {
    const client = new QueryClient()
    // The list on screen, its first read under way (the watcher's, say, from before a tick).
    const observer = new QueryObserver(client, {
      queryKey: queryKeys.uncommitted(R),
      queryFn: () => backend.stagingUncommitted("/r"),
    })
    const unsubscribe = observer.subscribe(() => {})
    expect(client.getQueryState(queryKeys.uncommitted(R))?.fetchStatus).toBe("fetching")
    const fresh = await readUncommitted(client, R)
    // A second read, started after the first ended.
    expect(fresh).toEqual({ read: 2 })
    expect(client.getQueryData(queryKeys.uncommitted(R))).toEqual({ read: 2 })
    unsubscribe()
  })

  it("reads at once when nothing is running", async () => {
    const client = new QueryClient()
    const before = reads
    expect(await readUncommitted(client, checkoutOf(localRepo(1), "/s"))).toEqual({
      read: before + 1,
    })
  })
})
