import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import * as dispatch from "@/features/machines/dispatch"
import { enabledWhen } from "@/features/machines/list"
import type { RepoRef, Where } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import { isSessionQuery, noteScanStatus } from "@/features/sessions/scan-status"
import { backend } from "@/lib/backend"
import type { SessionRoot } from "@/lib/bindings/SessionRoot"
import type { TerminalApp } from "@/lib/bindings/TerminalApp"

/**
 * The session queries. Keyed by the repository's shape (`shapeKey`: its branches and
 * checkouts), so a refreshed overview whose branches or worktrees moved has them asked again;
 * a finished scan marks them stale (scan-status.ts), and binding by hand does too. Not on
 * focus: the index changes only when a scan finishes, and focus starts one when it is due.
 */

/**
 * The last answer stands while the next is read, when it was this repository's: a key under
 * the same repository of the same machine.
 */
const keepPrevious =
  (repo: RepoRef) =>
  <T>(previous: T | undefined, query: { queryKey: ReadonlyArray<unknown> } | undefined) => {
    const prefix = queryKeys.sessions(repo)
    const same = query !== undefined && prefix.every((part, at) => query.queryKey[at] === part)
    return same ? previous : undefined
  }

/** How many sessions each branch and checkout has: cheap, for the branch list. */
export function useSessionCounts(repo: RepoRef, shape: string | undefined) {
  return useQuery({
    queryKey: queryKeys.sessionCounts(repo, shape ?? ""),
    queryFn: () => dispatch.sessionCounts(repo),
    enabled: enabledWhen(shape !== undefined),
    placeholderData: keepPrevious(repo),
    refetchOnWindowFocus: false,
  })
}

/** Every session of the repository with its title and resume command; asked only when shown. */
export function useSessionList(repo: RepoRef, shape: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.sessionList(repo, shape ?? ""),
    queryFn: () => dispatch.sessionList(repo),
    enabled: enabledWhen(enabled && shape !== undefined),
    placeholderData: keepPrevious(repo),
    refetchOnWindowFocus: false,
  })
}

/** Binds a session to a branch by hand, or (branch null) lets it be placed automatically again. */
export function useBindSession(repo: RepoRef) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ session, branch }: { session: number; branch: string | null }) =>
      branch === null
        ? dispatch.unbindSession(repo.where, session)
        : dispatch.bindSession(repo, session, branch),
    // Every repository's of the machine: a session bound here leaves wherever it was listed.
    onSuccess: () =>
      client.invalidateQueries({
        predicate: (query) => isSessionQuery(query.queryKey, repo.where),
      }),
  })
}

/** The folders scanned for session records, and whether each exists. */
export function useSessionRoots(where: Where) {
  return useQuery({
    queryKey: queryKeys.sessionRoots(where),
    queryFn: () => dispatch.sessionRoots(where),
    refetchOnWindowFocus: false,
  })
}

/** Chooses the folders (null: the defaults). Takes effect at the next scan; starts none. */
export function useSetSessionRoots(where: Where) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (roots: Array<SessionRoot> | null) => dispatch.setSessionRoots(where, roots),
    onSuccess: (roots) => {
      client.setQueryData(queryKeys.sessionRoots(where), roots)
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
export function useScanNow(where: Where) {
  return useMutation({
    mutationFn: () => dispatch.scanSessions(where),
    onSuccess: (status) => {
      noteScanStatus(status, where)
    },
  })
}
