import { type QueryClient, useQuery } from "@tanstack/react-query"

import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"

/**
 * A checkout's uncommitted changes and what of them is staged. Read when the branch page opens
 * (its tab counts the files), on focus like every git read, after each tick (the staging
 * controller asks), and when the file watcher reports a change to the checkout or to the
 * repository's refs (features/live/refresh.ts). The answer on screen stays while it is read again.
 */
export function useUncommitted(folder: string | undefined) {
  return useQuery({
    queryKey: queryKeys.uncommitted(folder ?? ""),
    queryFn: () => backend.stagingUncommitted(folder ?? ""),
    enabled: folder !== undefined,
  })
}

/**
 * Reads a checkout's list again now and keeps the answer: a read that started after this was
 * asked, never one already running (the watcher's, for the tick before, say), which may have
 * started before the tick and would bring the fingerprints from before it. That one is waited
 * for, then a new one is made; `fetchQuery` alone would join it.
 */
export async function readUncommitted(client: QueryClient, folder: string) {
  const queryKey = queryKeys.uncommitted(folder)
  const query = client.getQueryCache().find({ queryKey, exact: true })
  if (query?.state.fetchStatus === "fetching")
    await client.refetchQueries({ queryKey, exact: true }, { cancelRefetch: false })
  return client.fetchQuery({
    queryKey,
    queryFn: () => backend.stagingUncommitted(folder),
    staleTime: 0,
  })
}
