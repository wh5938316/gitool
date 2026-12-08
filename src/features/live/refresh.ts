import type { QueryClient } from "@tanstack/react-query"

import { liveDiffs } from "@/features/diff/live"
import { SingleFlight } from "@/features/live/single-flight"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { ChangeBatch } from "@/lib/bindings/ChangeBatch"
import type { LocationStatus } from "@/lib/bindings/LocationStatus"
import type { RepositoryChange } from "@/lib/bindings/RepositoryChange"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"

/**
 * What the live refresh has done since the page loaded, for the self-test: every refetch it
 * started counts, per kind and per repository.
 */
export type LiveStats = {
  batches: number
  /** Repository lists refetched because a folder went missing or came back. */
  lists: number
  /** Overviews refetched because refs moved (or a checkout's HEAD did). */
  overviews: number
  /** Single checkouts' statuses read because their files or index changed. */
  statuses: number
  /** Checkouts' uncommitted lists (what is ticked) read again on screen. */
  staging: number
  /** Changes that concerned nothing on screen and started nothing. */
  offscreen: number
  /** Refetches and status reads per repository id. */
  byRepository: Record<number, number>
  /** The most repository refreshes that ever ran at once for one repository: must stay 1. */
  mostAtOnce: number
  /**
   * Everything read again because the login shell's answer replaced the PATH remembered
   * from an earlier launch.
   */
  environments: number
}

export const liveStats: LiveStats = {
  environments: 0,
  batches: 0,
  lists: 0,
  overviews: 0,
  statuses: 0,
  staging: 0,
  offscreen: 0,
  byRepository: {},
  mostAtOnce: 0,
}

/** Refreshes running now, per repository id. */
const running = new Map<number, number>()

/** What is waiting to be refreshed for one repository. */
type Pending = { refs: boolean; locations: Set<string>; change: RepositoryChange }

export function countsOf(status: LocationStatus): StatusCounts {
  return {
    staged: status.staged.length,
    unstaged: status.unstaged.length,
    untracked: status.untracked.length,
    conflicted: status.conflicted.length,
  }
}

/**
 * The overview with one checkout's counts replaced by what its status says. `undefined`
 * when the status shows the checkout moved (another branch or commit): the overview as a
 * whole is then out of date.
 */
export function withLocationStatus(
  overview: RepositoryOverview,
  path: string,
  status: LocationStatus
): RepositoryOverview | undefined {
  const entry = overview.locations.find((candidate) => candidate.location.path === path)
  if (entry === undefined) return overview
  if (entry.location.head !== status.head || entry.location.branch !== status.branch)
    return undefined
  return {
    ...overview,
    locations: overview.locations.map((candidate) =>
      candidate === entry
        ? { ...candidate, counts: countsOf(status), statusError: null }
        : candidate
    ),
  }
}

function count(repositoryId: number) {
  liveStats.byRepository[repositoryId] = (liveStats.byRepository[repositoryId] ?? 0) + 1
}

function activeQuery(client: QueryClient, queryKey: ReadonlyArray<unknown>) {
  const query = client.getQueryCache().find({ queryKey, exact: true })
  return query !== undefined && query.isActive() ? query : undefined
}

/**
 * Refetches a query that is on screen, so that the answer reflects the disk as it is now: a
 * fetch already running may have started before the change, so it is waited for and one more
 * follows. Returns whether it refetched.
 */
async function refetchFresh(client: QueryClient, queryKey: ReadonlyArray<unknown>) {
  const query = activeQuery(client, queryKey)
  if (query === undefined) return false
  const filters = { queryKey, exact: true, type: "active" } as const
  if (query.state.fetchStatus === "fetching")
    await client.refetchQueries(filters, { cancelRefetch: false })
  await client.refetchQueries(filters, { cancelRefetch: false })
  return true
}

/** Waits for a fetch of `queryKey` that is running, without starting one. */
async function settled(client: QueryClient, queryKey: ReadonlyArray<unknown>) {
  const query = activeQuery(client, queryKey)
  if (query?.state.fetchStatus === "fetching")
    await client.refetchQueries({ queryKey, exact: true }, { cancelRefetch: false })
}

/** One repository's refresh: what the change says is out of date, and nothing else. */
async function refreshRepository(client: QueryClient, pending: Pending): Promise<void> {
  const id = pending.change.repositoryId
  const now = (running.get(id) ?? 0) + 1
  running.set(id, now)
  liveStats.mostAtOnce = Math.max(liveStats.mostAtOnce, now)
  try {
    await refreshOnce(client, pending)
  } finally {
    running.set(id, (running.get(id) ?? 1) - 1)
  }
}

async function refreshOnce(client: QueryClient, pending: Pending): Promise<void> {
  const id = pending.change.repositoryId
  const overviewKey = queryKeys.overview(id)
  let refetchOverview = pending.refs
  if (!refetchOverview) {
    for (const path of pending.locations) {
      const statusKey = queryKeys.locationStatus(path)
      const shown = activeQuery(client, overviewKey) !== undefined
      if (!shown && activeQuery(client, statusKey) === undefined) {
        liveStats.offscreen += 1
        continue
      }
      // An overview fetch already running could land after this and put back older counts.
      await settled(client, overviewKey)
      let status: LocationStatus
      try {
        status = await backend.locationStatus(path)
      } catch {
        refetchOverview = true
        break
      }
      liveStats.statuses += 1
      count(id)
      if (client.getQueryData(statusKey) !== undefined) client.setQueryData(statusKey, status)
      const overview = client.getQueryData<RepositoryOverview>(overviewKey)
      if (overview === undefined) continue
      const next = withLocationStatus(overview, path, status)
      if (next === undefined) {
        refetchOverview = true
        break
      }
      client.setQueryData(overviewKey, next)
    }
  }
  if (refetchOverview) {
    if (await refetchFresh(client, overviewKey)) {
      liveStats.overviews += 1
      count(id)
    } else liveStats.offscreen += 1
    // A checkout's full status on screen (the conflict list) is not part of the overview.
    const overview = client.getQueryData<RepositoryOverview>(overviewKey)
    for (const entry of overview?.locations ?? [])
      if (await refetchFresh(client, queryKeys.locationStatus(entry.location.path))) {
        liveStats.statuses += 1
        count(id)
      }
  }
  // What is ticked follows the index, the files and HEAD: a commit moves refs, an agent's
  // `git add` changes the index. Only a list on screen is read; the diff beside it compares
  // its own fingerprint, which staging does not move.
  const overview = client.getQueryData<RepositoryOverview>(overviewKey)
  const checkouts = pending.refs
    ? (overview?.locations.map((entry) => entry.location.path) ?? [])
    : [...pending.locations]
  for (const path of checkouts)
    if (await refetchFresh(client, queryKeys.uncommitted(path))) {
      liveStats.staging += 1
      count(id)
    }
}

let started = false

/**
 * Subscribes to the file watcher (once per page load) and keeps what is on screen in step
 * with the disk: a moved ref refetches its repository's overview, a changed checkout reads
 * that checkout's status and updates its counts in place, and every diff view the change
 * concerns compares its fingerprint and reloads only if it moved. Repositories refresh one at
 * a time each, so a burst of changes during a slow refresh costs one more refresh, not many.
 *
 * Regaining focus keeps refetching what is mounted (the query client does that) and also has
 * every diff view check its fingerprint.
 */
export function startLiveRefresh(client: QueryClient): void {
  if (started) return
  started = true
  const repositories = new SingleFlight<Pending>(
    (queued, incoming) => ({
      refs: queued.refs || incoming.refs,
      locations: new Set([...queued.locations, ...incoming.locations]),
      change: incoming.change,
    }),
    (_key, pending) => refreshRepository(client, pending)
  )
  const lists = new SingleFlight<true>(
    () => true,
    async () => {
      if (await refetchFresh(client, queryKeys.repositories)) liveStats.lists += 1
      await refetchFresh(client, queryKeys.archived)
      // A repository on screen whose folder went (or came back) shows that on its page.
      await client.refetchQueries({ queryKey: ["repository"], type: "active" })
    }
  )
  const environment = new SingleFlight<true>(
    () => true,
    async () => {
      liveStats.environments += 1
      // Another git, or the same one with other helpers on PATH, may read differently.
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.tools }),
        client.invalidateQueries({ queryKey: ["repository"] }),
        client.invalidateQueries({ queryKey: ["location"] }),
      ])
      for (const session of liveDiffs) session.refreshIfChanged()
    }
  )
  const onBatch = (batch: ChangeBatch) => {
    liveStats.batches += 1
    if (batch.environment) environment.request("environment", true)
    if (batch.list) lists.request("list", true)
    for (const change of batch.repositories) {
      repositories.request(String(change.repositoryId), {
        refs: change.refs,
        locations: new Set(change.locations),
        change,
      })
      for (const session of liveDiffs) if (session.concernedBy(change)) session.refreshIfChanged()
    }
  }
  void backend.watchSubscribe(onBatch).catch((error: unknown) => {
    // oxlint-disable-next-line no-console -- the page has no other log; the self-test forwards warnings to stderr
    console.warn(`watching for changes is off: ${String(error)}`)
  })
  window.addEventListener("focus", () => {
    for (const session of liveDiffs) session.refreshIfChanged()
  })
}
