import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"

import { HERE, checkoutOf, localRepo, machineRepo, thereFrom } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import type { RepositoryChange } from "@/lib/bindings/RepositoryChange"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"

/** What each read of the list answers, in turn: its index stamp, and what it waits for. */
type Answer = { stamp: string | undefined; until?: Promise<void> }
const answers: Array<Answer> = []
const reads = { count: 0 }
const elsewhere = vi.hoisted(() => ({ count: 0 }))

vi.mock("@/lib/backend", () => ({
  backend: {
    stagingUncommitted: vi.fn<(folder: string) => Promise<Uncommitted>>(async (folder) => {
      reads.count += 1
      const answer = answers.shift() ?? { stamp: undefined }
      await answer.until
      return {
        folder,
        head: null,
        branch: "main",
        files: [],
        hidden: [],
        blockers: [],
        ...(answer.stamp === undefined ? {} : { indexStamp: answer.stamp }),
      }
    }),
    locationStatus: vi.fn<() => Promise<never>>(() => Promise.reject(new Error("not asked"))),
    // Another machine's reads: counted apart.
    machineAsk: vi.fn<() => Promise<unknown>>(async () => {
      elsewhere.count += 1
      return { folder: "/r/main", head: null, branch: "main", files: [], hidden: [], blockers: [] }
    }),
  },
}))

const { elsewhereStats, liveStats, mergePending, pendingOf, refreshOnce } =
  await import("@/features/live/refresh")
const { readUncommitted } = await import("@/features/staging/queries")
const dispatch = await import("@/features/machines/dispatch")
const { backend } = await import("@/lib/backend")

const FOLDER = "/r/main"
const CHECKOUT = checkoutOf(localRepo(1), FOLDER)
const KEY = queryKeys.uncommitted(CHECKOUT)

const change = (over: Partial<RepositoryChange> = {}): RepositoryChange => ({
  repositoryId: 1,
  repositoryPath: FOLDER,
  refs: false,
  locations: [FOLDER],
  indexOnly: [],
  ...over,
})

/** A report of the index alone, with its stamp. */
const indexAlone = (stamp: string) =>
  pendingOf(change({ indexOnly: [{ location: FOLDER, stamp }] }))

/** A read held back until what this returns is called. */
function heldBack(stamp: string): () => void {
  const gate: { open: () => void } = { open: () => {} }
  const until = new Promise<void>((resolve) => {
    gate.open = resolve
  })
  answers.push({ stamp, until })
  return () => {
    gate.open()
  }
}

const stops: Array<() => void> = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  answers.length = 0
  reads.count = 0
})

/** The checkout's list on screen, first read with `stamp`. */
async function listOnScreen(stamp: string | undefined) {
  answers.push({ stamp })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const observer = new QueryObserver(client, {
    queryKey: KEY,
    queryFn: () => backend.stagingUncommitted(FOLDER),
  })
  stops.push(observer.subscribe(() => {}))
  await vi.waitFor(() => {
    expect(client.getQueryData(KEY)).toBeDefined()
  })
  reads.count = 0
  return client
}

const stampShown = (client: QueryClient) => client.getQueryData<Uncommitted>(KEY)?.indexStamp

describe("a report of a change to the index alone", () => {
  it("reads nothing when the list on screen shows that index", async () => {
    const client = await listOnScreen("s1")
    const kept = liveStats.stagingKept
    await refreshOnce(client, indexAlone("s1"), HERE)
    expect(reads.count).toBe(0)
    expect(liveStats.stagingKept).toBe(kept + 1)
  })

  it("reads the list when it shows another index, or none that is known", async () => {
    const client = await listOnScreen("s1")
    answers.push({ stamp: "s2" })
    await refreshOnce(client, indexAlone("s2"), HERE)
    expect(reads.count).toBe(1)
    expect(stampShown(client)).toBe("s2")

    const unknown = await listOnScreen(undefined)
    answers.push({ stamp: "s3" })
    await refreshOnce(unknown, indexAlone("s3"), HERE)
    expect(reads.count).toBe(1)
  })

  it("reads the list when files changed too, or refs moved", async () => {
    const client = await listOnScreen("s1")
    answers.push({ stamp: "s1" })
    await refreshOnce(client, pendingOf(change()), HERE)
    expect(reads.count).toBe(1)
    // Refs: every checkout the overview has, the index's stamp or not.
    client.setQueryData(queryKeys.overview(localRepo(1)), {
      locations: [{ location: { path: FOLDER } }],
    })
    answers.push({ stamp: "s1" })
    await refreshOnce(
      client,
      pendingOf(change({ refs: true, indexOnly: [{ location: FOLDER, stamp: "s1" }] })),
      HERE
    )
    expect(reads.count).toBe(2)
  })

  it("reads the list when a merge or the like started or ended, whatever the index holds", async () => {
    // The watcher reports a marker (`MERGE_HEAD`…) as a change of the checkout, never of its
    // index alone: what can be ticked changed, and the list says so.
    const client = await listOnScreen("s1")
    answers.push({ stamp: "s1" })
    await refreshOnce(client, pendingOf(change({ locations: [FOLDER], indexOnly: [] })), HERE)
    expect(reads.count).toBe(1)
    // Waiting behind a report of the index alone with the stamp on screen: still read.
    answers.push({ stamp: "s1" })
    await refreshOnce(
      client,
      mergePending(indexAlone("s1"), pendingOf(change({ locations: [FOLDER], indexOnly: [] }))),
      HERE
    )
    expect(reads.count).toBe(2)
  })

  it("waits for a read under way (the controller's, after its tick) and keeps what it shows", async () => {
    const client = await listOnScreen("s0")
    const release = heldBack("s1")
    const controller = readUncommitted(client, CHECKOUT)
    const watcher = refreshOnce(client, indexAlone("s1"), HERE)
    release()
    await Promise.all([controller, watcher])
    expect(reads.count).toBe(1)
    expect(stampShown(client)).toBe("s1")
  })

  it("reads again when the read under way started before the change", async () => {
    const client = await listOnScreen("s0")
    const release = heldBack("s0")
    const earlier = readUncommitted(client, CHECKOUT)
    answers.push({ stamp: "s1" })
    const watcher = refreshOnce(client, indexAlone("s1"), HERE)
    release()
    await Promise.all([earlier, watcher])
    expect(reads.count).toBe(2)
    expect(stampShown(client)).toBe("s1")
  })

  it("costs one read more, as before, when it comes before the controller's read", async () => {
    const client = await listOnScreen("s0")
    answers.push({ stamp: "s1" }, { stamp: "s1" })
    await refreshOnce(client, indexAlone("s1"), HERE)
    await readUncommitted(client, CHECKOUT)
    expect(reads.count).toBe(2)
  })

  it("reads once per tick for ticks one right after the other", async () => {
    const client = await listOnScreen("s0")
    // The first tick: read back, then reported.
    answers.push({ stamp: "s1" })
    await readUncommitted(client, CHECKOUT)
    await refreshOnce(client, indexAlone("s1"), HERE)
    // The second: reported while its read back is under way.
    const release = heldBack("s2")
    const controller = readUncommitted(client, CHECKOUT)
    const watcher = refreshOnce(client, indexAlone("s2"), HERE)
    release()
    await Promise.all([controller, watcher])
    expect(reads.count).toBe(2)
    expect(stampShown(client)).toBe("s2")
  })

  it("reads again when someone else staged right after the tick", async () => {
    const client = await listOnScreen("s0")
    // The controller read the tick's index; the report comes once the other's add is done.
    answers.push({ stamp: "ours" }, { stamp: "both" })
    await readUncommitted(client, CHECKOUT)
    await refreshOnce(client, indexAlone("both"), HERE)
    expect(reads.count).toBe(2)
    expect(stampShown(client)).toBe("both")
  })
})

describe("a report from another machine", () => {
  it("reads that machine's list and leaves this Mac's alone, paths and ids the same", async () => {
    const client = await listOnScreen("s1")
    const there = thereFrom("m1", "h1")
    const theirs = checkoutOf(machineRepo(there, 1), FOLDER)
    const observer = new QueryObserver(client, {
      queryKey: queryKeys.uncommitted(theirs),
      queryFn: () => dispatch.uncommitted(theirs),
    })
    stops.push(observer.subscribe(() => {}))
    await vi.waitFor(() => {
      expect(elsewhere.count).toBe(1)
    })
    const before = { ...liveStats }
    const theirsBefore = elsewhereStats.staging
    await refreshOnce(client, pendingOf(change({ refs: true })), there)
    // Refs moved over there: with no overview of it on screen no checkout is known, so nothing
    // is read. Its files changed: its list on screen is read again.
    expect(elsewhere.count).toBe(1)
    await refreshOnce(client, pendingOf(change()), there)
    expect(elsewhere.count).toBe(2)
    expect(elsewhereStats.staging).toBe(theirsBefore + 1)
    // Nothing of this Mac was read, nor counted.
    expect(reads.count).toBe(0)
    expect(liveStats).toEqual(before)
  })
})

/** A report of files changed in `path`, or of its index alone. */
const files = (path: string) => pendingOf(change({ locations: [path] }))
const alone = (path: string, stamp: string) =>
  pendingOf(change({ locations: [path], indexOnly: [{ location: path, stamp }] }))

describe("reports waiting together", () => {
  it("are the index alone only while each that names a checkout says so, with the later stamp", () => {
    expect([...mergePending(alone("/a", "s1"), alone("/a", "s2")).indexOnly]).toEqual([
      ["/a", "s2"],
    ])
    expect(mergePending(alone("/a", "s1"), files("/a")).indexOnly.size).toBe(0)
    expect(mergePending(files("/a"), alone("/a", "s2")).indexOnly.size).toBe(0)
    const apart = mergePending(alone("/a", "s1"), alone("/b", "s2"))
    expect(Object.fromEntries(apart.indexOnly)).toEqual({ "/a": "s1", "/b": "s2" })
    expect([...apart.locations].toSorted()).toEqual(["/a", "/b"])
    expect(mergePending(files("/b"), alone("/a", "s1")).indexOnly.get("/a")).toBe("s1")
  })
})
