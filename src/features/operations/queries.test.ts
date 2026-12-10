import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"

import { localRepo } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"

const answers: Array<unknown> = []
vi.mock("@/lib/backend", () => ({
  backend: {
    pullRequestsRefresh: vi.fn<() => Promise<unknown>>(() => Promise.resolve(answers.shift())),
  },
}))

const { refreshPullRequests } = await import("@/features/operations/queries")

const read = (pulls: Array<unknown>) => ({ github: "acme/hub", pulls, problem: null, readAt: 1 })

/** An overview on screen whose reads take `ms` each; counts them. */
function shownOverview(client: QueryClient, id: number, ms: number) {
  const reads = { started: 0 }
  const observer = new QueryObserver(client, {
    queryKey: queryKeys.overview(localRepo(id)),
    queryFn: async () => {
      reads.started += 1
      await new Promise((resolve) => {
        setTimeout(resolve, ms)
      })
      return { read: reads.started }
    },
  })
  const unsubscribe = observer.subscribe(() => {})
  return { reads, unsubscribe }
}

describe("refreshPullRequests", () => {
  it("reads the overview again after a first read that started before the pull requests came", async () => {
    const client = new QueryClient()
    const overview = shownOverview(client, 7, 30)
    expect(overview.reads.started).toBe(1)
    answers.push(read([{ number: 1 }]))
    await refreshPullRequests(client, localRepo(7), "opened")
    await vi.waitFor(() => {
      expect(overview.reads.started).toBe(2)
    })
    overview.unsubscribe()
  })

  it("leaves the overview alone when the pull requests did not change", async () => {
    const client = new QueryClient()
    const overview = shownOverview(client, 8, 1)
    answers.push(read([]))
    await refreshPullRequests(client, localRepo(8), "opened")
    await new Promise((resolve) => {
      setTimeout(resolve, 50)
    })
    expect(overview.reads.started).toBe(1)
    overview.unsubscribe()
  })
})
