import type { QueryClient } from "@tanstack/react-query"

import { liveDiffs } from "@/features/diff/live"
import { SingleFlight } from "@/features/live/single-flight"
import * as dispatch from "@/features/machines/dispatch"
import {
  type CheckoutRef,
  HERE,
  type Where,
  checkoutOf,
  repoAt,
  repoKey,
  whereKey,
} from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { ChangeBatch } from "@/lib/bindings/ChangeBatch"
import type { LocationStatus } from "@/lib/bindings/LocationStatus"
import type { RepositoryChange } from "@/lib/bindings/RepositoryChange"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"

/**
 * What the live refresh has done since the page loaded, for the self-test: every refetch it
 * started counts, per kind and per repository. This Mac's (`liveStats`, which the self-tests
 * read) and other machines' (`elsewhereStats`) are counted apart.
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
  /**
   * Lists on screen not read again: the change was the index alone, and the list already
   * showed that index (most often a tick's, read back by the staging controller).
   */
  stagingKept: number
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

const noStats = (): LiveStats => ({
  environments: 0,
  batches: 0,
  lists: 0,
  overviews: 0,
  statuses: 0,
  staging: 0,
  stagingKept: 0,
  offscreen: 0,
  byRepository: {},
  mostAtOnce: 0,
})

export const liveStats: LiveStats = noStats()
/** The same, for every other machine together. */
export const elsewhereStats: LiveStats = noStats()

const statsOf = (where: Where) => (where.kind === "here" ? liveStats : elsewhereStats)

/** Refreshes running now, per repository (of a machine, `repoKey`). */
const running = new Map<string, number>()

/**
 * What is waiting to be refreshed for one repository: whether refs moved, the checkouts that
 * changed, and of those the ones where nothing but the index did, with the stamp of what it
 * held then (`RepositoryChange.indexOnly`).
 */
export type Pending = {
  refs: boolean
  locations: ReadonlySet<string>
  indexOnly: ReadonlyMap<string, string>
  change: RepositoryChange
}

export function pendingOf(change: RepositoryChange): Pending {
  return {
    refs: change.refs,
    locations: new Set(change.locations),
    indexOnly: new Map(change.indexOnly.map(({ location, stamp }) => [location, stamp])),
    change,
  }
}

/**
 * Two reports for one repository waiting together. A checkout is a change of its index alone
 * only if it is in each report that names it (with the later report's stamp, the index as it
 * is now); files changed in either make it a change of its files.
 */
export function mergePending(queued: Pending, incoming: Pending): Pending {
  const indexOnly = new Map<string, string>()
  for (const [path, stamp] of queued.indexOnly)
    if (!incoming.locations.has(path)) indexOnly.set(path, stamp)
  for (const [path, stamp] of incoming.indexOnly)
    if (!queued.locations.has(path) || queued.indexOnly.has(path)) indexOnly.set(path, stamp)
  return {
    refs: queued.refs || incoming.refs,
    locations: new Set([...queued.locations, ...incoming.locations]),
    indexOnly,
    change: incoming.change,
  }
}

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

function count(stats: LiveStats, repositoryId: number) {
  stats.byRepository[repositoryId] = (stats.byRepository[repositoryId] ?? 0) + 1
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

/**
 * Whether the list of `path` on screen already shows the index the watcher reported (`stamp`:
 * nothing but the index changed). A read running now is waited for first: it is most often
 * the staging controller's own, after the tick the report is of. Anything else (not on screen,
 * another stamp, none) is no.
 */
async function showsIndex(
  client: QueryClient,
  checkout: CheckoutRef,
  stamp: string
): Promise<boolean> {
  const queryKey = queryKeys.uncommitted(checkout)
  if (activeQuery(client, queryKey) === undefined) return false
  await settled(client, queryKey)
  return client.getQueryData<Uncommitted>(queryKey)?.indexStamp === stamp
}

/** One repository's refresh: what the change says is out of date, and nothing else. */
async function refreshRepository(
  client: QueryClient,
  pending: Pending,
  where: Where
): Promise<void> {
  const name = repoKey(repoAt(where, pending.change.repositoryId))
  const stats = statsOf(where)
  const now = (running.get(name) ?? 0) + 1
  running.set(name, now)
  stats.mostAtOnce = Math.max(stats.mostAtOnce, now)
  try {
    await refreshOnce(client, pending, where)
  } finally {
    running.set(name, (running.get(name) ?? 1) - 1)
  }
}

/** Refreshes what `pending` says is out of date in a repository of the machine `where`. */
export async function refreshOnce(
  client: QueryClient,
  pending: Pending,
  where: Where
): Promise<void> {
  const id = pending.change.repositoryId
  const repo = repoAt(where, id)
  const stats = statsOf(where)
  const overviewKey = queryKeys.overview(repo)
  let refetchOverview = pending.refs
  if (!refetchOverview) {
    for (const path of pending.locations) {
      const checkout = checkoutOf(repo, path)
      const statusKey = queryKeys.locationStatus(checkout)
      const shown = activeQuery(client, overviewKey) !== undefined
      if (!shown && activeQuery(client, statusKey) === undefined) {
        stats.offscreen += 1
        continue
      }
      // An overview fetch already running could land after this and put back older counts.
      await settled(client, overviewKey)
      let status: LocationStatus
      try {
        status = await dispatch.locationStatus(checkout)
      } catch {
        refetchOverview = true
        break
      }
      stats.statuses += 1
      count(stats, id)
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
      stats.overviews += 1
      count(stats, id)
    } else stats.offscreen += 1
    // A checkout's full status on screen (the conflict list) is not part of the overview.
    const overview = client.getQueryData<RepositoryOverview>(overviewKey)
    for (const entry of overview?.locations ?? [])
      if (
        await refetchFresh(client, queryKeys.locationStatus(checkoutOf(repo, entry.location.path)))
      ) {
        stats.statuses += 1
        count(stats, id)
      }
  }
  // What is ticked follows the index, the files and HEAD: a commit moves refs, an agent's
  // `git add` changes the index. Only a list on screen is read; the diff beside it compares
  // its own fingerprint, which staging does not move. A change of the index alone that the
  // list on screen already shows (a tick, read back by the staging controller) is not read
  // again; when in doubt, it is.
  const overview = client.getQueryData<RepositoryOverview>(overviewKey)
  const checkouts = pending.refs
    ? (overview?.locations.map((entry) => entry.location.path) ?? [])
    : [...pending.locations]
  for (const path of checkouts) {
    const checkout = checkoutOf(repo, path)
    const stamp = pending.refs ? undefined : pending.indexOnly.get(path)
    if (stamp !== undefined && (await showsIndex(client, checkout, stamp))) {
      stats.stagingKept += 1
      continue
    }
    if (await refetchFresh(client, queryKeys.uncommitted(checkout))) {
      stats.staging += 1
      count(stats, id)
    }
  }
}

/** What follows the changes: set up once per page load by `startLiveRefresh`. */
let follow: ((batch: ChangeBatch, where: Where) => void) | undefined

/**
 * Takes a batch of changes reported by the file watcher of the machine `where`: this Mac's
 * subscription, or another machine's events (features/machines/events.ts). What is on screen
 * of that machine, and only of it, follows.
 */
export function noteChanges(batch: ChangeBatch, where: Where): void {
  follow?.(batch, where)
}

/**
 * Subscribes to the file watcher (once per page load) and keeps what is on screen in step
 * with the disk: a moved ref refetches its repository's overview, a changed checkout reads
 * that checkout's status and updates its counts in place, and every diff view the change
 * concerns compares its fingerprint and reloads only if it moved. Repositories refresh one at
 * a time each, so a burst of changes during a slow refresh costs one more refresh, not many.
 * Other machines' changes (`noteChanges`) go the same way, each to its own machine's queries.
 *
 * Regaining focus keeps refetching what is mounted (the query client does that) and also has
 * every diff view check its fingerprint.
 */
export function startLiveRefresh(client: QueryClient): void {
  if (follow !== undefined) return
  const repositories = new SingleFlight<{ pending: Pending; where: Where }>(
    (queued, incoming) => ({
      pending: mergePending(queued.pending, incoming.pending),
      where: incoming.where,
    }),
    (_key, { pending, where }) => refreshRepository(client, pending, where)
  )
  const lists = new SingleFlight<Where>(
    (_queued, incoming) => incoming,
    async (_key, where) => {
      if (await refetchFresh(client, queryKeys.repositories(where))) statsOf(where).lists += 1
      await refetchFresh(client, queryKeys.archived(where))
      // A repository on screen whose folder went (or came back) shows that on its page.
      await client.refetchQueries({ queryKey: queryKeys.anyRepository(where), type: "active" })
    }
  )
  const environment = new SingleFlight<Where>(
    (_queued, incoming) => incoming,
    async (_key, where) => {
      statsOf(where).environments += 1
      // Another git, or the same one with other helpers on PATH, may read differently.
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.tools(where) }),
        client.invalidateQueries({ queryKey: queryKeys.anyRepository(where) }),
        client.invalidateQueries({ queryKey: queryKeys.anyLocation(where) }),
      ])
      for (const session of liveDiffs) if (session.isOn(where)) session.refreshIfChanged()
    }
  )
  follow = (batch, where) => {
    statsOf(where).batches += 1
    const machine = whereKey(where)
    if (batch.environment) environment.request(machine, where)
    if (batch.list) lists.request(machine, where)
    for (const change of batch.repositories) {
      repositories.request(repoKey(repoAt(where, change.repositoryId)), {
        pending: pendingOf(change),
        where,
      })
      for (const session of liveDiffs)
        if (session.concernedBy(change, where)) session.refreshIfChanged()
    }
  }
  void backend
    .watchSubscribe((batch) => {
      noteChanges(batch, HERE)
    })
    .catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- the page has no other log; the self-test forwards warnings to stderr
      console.warn(`watching for changes is off: ${String(error)}`)
    })
  window.addEventListener("focus", () => {
    for (const session of liveDiffs) session.refreshIfChanged()
  })
}
