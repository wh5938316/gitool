import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"

import { type MenuKind, operationFor } from "@/features/operations/model"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { RefreshReason } from "@/lib/bindings/RefreshReason"
import type { RepositoryPullRequests } from "@/lib/bindings/RepositoryPullRequests"

/**
 * Has a repository's overview read again, after any read already running: that one may have
 * started before the pull requests were known. (An invalidation alone would not do: while a
 * query's first fetch runs, TanStack Query lets it finish instead of starting another.)
 */
async function readOverviewAgain(client: QueryClient, repositoryId: number) {
  const queryKey = queryKeys.overview(repositoryId)
  const query = client.getQueryCache().find({ queryKey, exact: true })
  if (query?.state.fetchStatus === "fetching")
    await client.refetchQueries({ queryKey, exact: true }, { cancelRefetch: false })
  await client.invalidateQueries({ queryKey, exact: true })
}

/** Reads under way, per repository: two asked at once (focus and a refresh) share one. */
const reading = new Map<number, Promise<RepositoryPullRequests>>()

/**
 * Asks the backend for a repository's pull requests (it decides whether gh runs, see
 * `RefreshReason`), keeps the answer, and has the branch list read again only when the pull
 * requests changed: a repository with no GitHub remote never refetches anything for it.
 */
export function refreshPullRequests(
  client: QueryClient,
  repositoryId: number,
  reason: RefreshReason
): Promise<RepositoryPullRequests> {
  const running = reading.get(repositoryId)
  if (running !== undefined && reason !== "afterOperation" && reason !== "manual") return running
  const read = backend.pullRequestsRefresh(repositoryId, reason).then((fresh) => {
    const key = queryKeys.pullRequests(repositoryId)
    const before = client.getQueryData<RepositoryPullRequests>(key)
    client.setQueryData(key, fresh)
    if (JSON.stringify(before?.pulls ?? []) !== JSON.stringify(fresh.pulls))
      void readOverviewAgain(client, repositoryId)
    return fresh
  })
  const settled = read.finally(() => {
    if (reading.get(repositoryId) === settled) reading.delete(repositoryId)
  })
  reading.set(repositoryId, settled)
  return settled
}

/**
 * What is known of a repository's pull requests. Read when its page opens (gh is asked only
 * when the last read is a few minutes old) and when the window regains focus after a few
 * minutes; after an operation and on Refresh, `refreshPullRequests` reads them again. Use
 * once per page: it listens for focus. Not `enabled` for an archived repository or one whose
 * folder is gone: nothing asks git (or gh) about those.
 */
export function usePullRequests(repositoryId: number, enabled: boolean) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return undefined
    const onFocus = () => {
      void refreshPullRequests(client, repositoryId, "focus")
    }
    window.addEventListener("focus", onFocus)
    return () => {
      window.removeEventListener("focus", onFocus)
    }
  }, [client, repositoryId, enabled])
  return useQuery({
    queryKey: queryKeys.pullRequests(repositoryId),
    queryFn: () => refreshPullRequests(client, repositoryId, "opened"),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  })
}

/** When the repository's remotes were last fetched; read again after an operation. */
export function useLastFetched(repositoryId: number) {
  return useQuery({
    queryKey: queryKeys.lastFetched(repositoryId),
    queryFn: () => backend.repoLastFetched(repositoryId),
    refetchOnWindowFocus: false,
  })
}

/** What each action of a branch's menu would do, asked while its menu is open. */
export function useMenuPreviews(
  repositoryId: number,
  branch: string,
  kinds: ReadonlyArray<MenuKind>
) {
  return useQuery({
    queryKey: [...queryKeys.menuPreviews(repositoryId, branch), kinds.join(",")],
    queryFn: () =>
      backend.operationPreviews(
        repositoryId,
        kinds.map((kind) => operationFor(kind, branch))
      ),
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
}

/** After an operation: what it may have changed is read again, pull requests included. */
export async function afterOperation(client: QueryClient, repositoryId: number) {
  await Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.overview(repositoryId) }),
    client.invalidateQueries({ queryKey: queryKeys.lastFetched(repositoryId) }),
    client.invalidateQueries({ queryKey: ["location"] }),
    refreshPullRequests(client, repositoryId, "afterOperation").catch(() => undefined),
  ])
}
