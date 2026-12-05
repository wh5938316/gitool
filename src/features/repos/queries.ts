import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { TaskNote } from "@/lib/bindings/TaskNote"
import type { TaskStatus } from "@/lib/bindings/TaskStatus"

export function useRepositories() {
  return useQuery({ queryKey: queryKeys.repositories, queryFn: backend.repoList })
}

export function useArchivedRepositories() {
  return useQuery({ queryKey: queryKeys.archived, queryFn: backend.repoArchivedList })
}

/** Git state of one repository; refetched on mount and whenever the window regains focus. */
export function useOverview(id: number) {
  return useQuery({
    queryKey: queryKeys.overview(id),
    queryFn: () => backend.repoOverview(id),
    // Between two refetches the old overview stays on screen; a task list that blanks
    // out on every focus would be worse than one that is a second old.
    placeholderData: (previous) => previous,
  })
}

export function useTaskNotes(id: number) {
  return useQuery({ queryKey: queryKeys.notes(id), queryFn: () => backend.taskNotes(id) })
}

export function useLocationStatus(path: string | undefined) {
  return useQuery({
    queryKey: queryKeys.locationStatus(path ?? ""),
    queryFn: () => backend.locationStatus(path ?? ""),
    enabled: path !== undefined,
  })
}

export function useAddRepository() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: backend.repoAdd,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.repositories }),
  })
}

/**
 * Archives a repository. Its queries are dropped, so nothing asks git about it again
 * (not even when the window regains focus) until it is restored.
 */
export function useArchiveRepository() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: backend.repoArchive,
    onSuccess: (_archived, id) => {
      client.removeQueries({ queryKey: queryKeys.repository(id) })
      return client.invalidateQueries({ queryKey: queryKeys.repositories })
    },
  })
}

export function useRestoreRepository() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: backend.repoRestore,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.repositories }),
  })
}

/** Deletes an archived repository and its notes for good. */
export function useDeleteRepository() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: backend.repoDelete,
    onSuccess: (_deleted, id) => {
      client.removeQueries({ queryKey: queryKeys.repository(id) })
      return client.invalidateQueries({ queryKey: queryKeys.repositories })
    },
  })
}

/** One field of a task's note; the other keeps what is stored. */
export type NoteChange = { description: string } | { status: TaskStatus | null }

/**
 * Saves one field of a task's note and puts the stored result in the cache at once.
 *
 * Saves of one task run one after another (a shared mutation scope), and each reads the
 * note from the cache when it runs rather than when it was asked for: a status picked
 * while a description is still saving then keeps that description, and the other way
 * round.
 */
export function useSetTaskNote(repositoryId: number, branch: string) {
  const client = useQueryClient()
  const key = queryKeys.notes(repositoryId)
  return useMutation({
    scope: { id: `note:${repositoryId}:${branch}` },
    mutationFn: (change: NoteChange) => {
      const stored = client
        .getQueryData<Array<TaskNote>>(key)
        ?.find((note) => note.branch === branch)
      const description = "description" in change ? change.description : (stored?.description ?? "")
      const status = "status" in change ? change.status : (stored?.status ?? null)
      return backend.taskNoteSet(repositoryId, branch, description, status)
    },
    onSuccess: (saved) => {
      client.setQueryData<Array<TaskNote>>(key, (notes = []) => {
        const others = notes.filter((note) => note.branch !== branch)
        return saved === null ? others : [...others, saved]
      })
      return client.invalidateQueries({ queryKey: key })
    },
  })
}
