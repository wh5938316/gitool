import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import * as dispatch from "@/features/machines/dispatch"
import { enabledWhen } from "@/features/machines/list"
import { type RepoRef, type Where, checkoutOf, repoKey } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import type { BranchNote } from "@/lib/bindings/BranchNote"

export function useRepositories(where: Where) {
  return useQuery({
    queryKey: queryKeys.repositories(where),
    queryFn: () => dispatch.repositories(where),
  })
}

export function useArchivedRepositories(where: Where) {
  return useQuery({
    queryKey: queryKeys.archived(where),
    queryFn: () => dispatch.archivedRepositories(where),
  })
}

/** Git state of one repository; refetched on mount and whenever the window regains focus. */
export function useOverview(repo: RepoRef) {
  return useQuery({
    queryKey: queryKeys.overview(repo),
    queryFn: () => dispatch.overview(repo),
    // Between two refetches the old overview stays on screen; a branch list that blanks
    // out on every focus would be worse than one that is a second old.
    placeholderData: (previous) => previous,
  })
}

export function useBranchNotes(repo: RepoRef) {
  return useQuery({ queryKey: queryKeys.notes(repo), queryFn: () => dispatch.branchNotes(repo) })
}

/** The status of the checkout `path` of `repo` (none asked for while it is undefined). */
export function useLocationStatus(repo: RepoRef, path: string | undefined) {
  const checkout = checkoutOf(repo, path ?? "")
  return useQuery({
    queryKey: queryKeys.locationStatus(checkout),
    queryFn: () => dispatch.locationStatus(checkout),
    enabled: enabledWhen(path !== undefined),
  })
}

export function useAddRepository(where: Where) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (path: string) => dispatch.addRepository(where, path),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.repositories(where) }),
  })
}

/**
 * Archives a repository. Its queries are dropped, so nothing asks git about it again
 * (not even when the window regains focus) until it is restored.
 */
export function useArchiveRepository() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: dispatch.archiveRepository,
    onSuccess: (_archived, repo) => {
      client.removeQueries({ queryKey: queryKeys.repository(repo) })
      return client.invalidateQueries({ queryKey: queryKeys.repositories(repo.where) })
    },
  })
}

export function useRestoreRepository() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: dispatch.restoreRepository,
    onSuccess: (_restored, repo) =>
      client.invalidateQueries({ queryKey: queryKeys.repositories(repo.where) }),
  })
}

/** Deletes an archived repository and its notes for good. */
export function useDeleteRepository() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: dispatch.deleteRepository,
    onSuccess: (_deleted, repo) => {
      client.removeQueries({ queryKey: queryKeys.repository(repo) })
      return client.invalidateQueries({ queryKey: queryKeys.repositories(repo.where) })
    },
  })
}

/**
 * Saves a branch's note and puts the stored result in the cache at once. Saves of one branch run
 * one after another (a shared mutation scope), so the last one asked for is the one kept.
 */
export function useSetBranchNote(repo: RepoRef, branch: string) {
  const client = useQueryClient()
  const key = queryKeys.notes(repo)
  return useMutation({
    scope: { id: `note:${repoKey(repo)}:${branch}` },
    mutationFn: ({ description }: { description: string }) =>
      dispatch.setBranchNote(repo, branch, description),
    onSuccess: (saved) => {
      client.setQueryData<Array<BranchNote>>(key, (notes = []) => {
        const others = notes.filter((note) => note.branch !== branch)
        return saved === null ? others : [...others, saved]
      })
      return client.invalidateQueries({ queryKey: key })
    },
  })
}
