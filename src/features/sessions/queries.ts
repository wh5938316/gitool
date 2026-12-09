import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { queryKeys } from "@/features/repos/query"
import { isSessionQuery, noteScanStatus } from "@/features/sessions/scan-status"
import { backend } from "@/lib/backend"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { SessionRoot } from "@/lib/bindings/SessionRoot"
import type { TerminalApp } from "@/lib/bindings/TerminalApp"

/**
 * The session queries. Keyed by the repository's shape (`shapeKey`: its branches and
 * checkouts), so a refreshed overview whose branches or worktrees moved has them asked again;
 * a finished scan marks them stale (scan-status.ts), and binding by hand does too. Not on
 * focus: the index changes only when a scan finishes, and focus starts one when it is due.
 */

const keepPrevious = (repositoryId: number) => (previous: RepositorySessions | undefined) =>
  previous?.repositoryId === repositoryId ? previous : undefined

/** How many sessions each branch and checkout has: cheap, for the branch list. */
export function useSessionCounts(repositoryId: number, shape: string | undefined) {
  return useQuery({
    queryKey: queryKeys.sessionCounts(repositoryId, shape ?? ""),
    queryFn: () => backend.sessionCounts(repositoryId),
    enabled: shape !== undefined,
    placeholderData: keepPrevious(repositoryId),
    refetchOnWindowFocus: false,
  })
}

/** Every session of the repository with its title and resume command; asked only when shown. */
export function useSessionList(repositoryId: number, shape: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.sessionList(repositoryId, shape ?? ""),
    queryFn: () => backend.sessionList(repositoryId),
    enabled: enabled && shape !== undefined,
    placeholderData: keepPrevious(repositoryId),
    refetchOnWindowFocus: false,
  })
}

/** Binds a session to a branch by hand, or (branch null) lets it be placed automatically again. */
export function useBindSession(repositoryId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ session, branch }: { session: number; branch: string | null }) =>
      branch === null
        ? backend.sessionUnbind(session)
        : backend.sessionBind(session, repositoryId, branch),
    // Every repository's: a session bound here leaves wherever it was listed before.
    onSuccess: () =>
      client.invalidateQueries({ predicate: (query) => isSessionQuery(query.queryKey) }),
  })
}

/** The folders scanned for session records, and whether each exists. */
export function useSessionRoots() {
  return useQuery({
    queryKey: queryKeys.sessionRoots,
    queryFn: backend.sessionRoots,
    refetchOnWindowFocus: false,
  })
}

/** Chooses the folders (null: the defaults). Takes effect at the next scan; starts none. */
export function useSetSessionRoots() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (roots: Array<SessionRoot> | null) => backend.sessionRootsSet(roots),
    onSuccess: (roots) => {
      client.setQueryData(queryKeys.sessionRoots, roots)
    },
  })
}

/**
 * The terminal sessions started in a terminal resume in, and which terminals are installed:
 * looked for each time Settings shows it (a terminal may have been installed or removed
 * meanwhile), not on focus.
 */
export function useTerminals() {
  return useQuery({
    queryKey: queryKeys.terminals,
    queryFn: backend.terminalInfo,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  })
}

/** Chooses that terminal. */
export function useSetTerminal() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (terminal: TerminalApp) => backend.terminalSet(terminal),
    onSuccess: (choice) => {
      client.setQueryData(queryKeys.terminals, choice)
    },
  })
}

/** Asks for a scan now (after the running one, if any). */
export function useScanNow() {
  return useMutation({
    mutationFn: backend.sessionScan,
    onSuccess: noteScanStatus,
  })
}
