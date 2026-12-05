import { useNavigate } from "@tanstack/react-router"
import { ArchiveRestoreIcon, Trash2Icon } from "lucide-react"
import { useState } from "react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table"
import { messageOf } from "@/features/diff/load"
import { PathLabel } from "@/features/paths/PathLabel"
import {
  useArchivedRepositories,
  useDeleteRepository,
  useRestoreRepository,
} from "@/features/repos/queries"
import { relativeTime } from "@/features/tasks/model"
import { useNow } from "@/features/tasks/use-now"
import type { Repository } from "@/lib/bindings/Repository"

/**
 * Archived repositories, most recently archived first: each can be restored (with its
 * notes) or deleted for good (with its notes; never anything on disk).
 */
export function ArchivePage() {
  const archived = useArchivedRepositories()
  const restore = useRestoreRepository()
  const navigate = useNavigate()
  const now = useNow()
  const [deleting, setDeleting] = useState<Repository>()

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <header className="border-b px-4 py-2">
        <h1 className="text-sm font-medium">Archived repositories</h1>
        <p className="text-xs text-muted-foreground">
          Archived repositories are not read from git. Restoring one brings back its notes.
        </p>
      </header>
      <div className="flex flex-col gap-3 p-4">
        {restore.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not restore</AlertTitle>
            <AlertDescription>{messageOf(restore.error)}</AlertDescription>
          </Alert>
        )}
        {archived.isPending ? (
          <div className="flex flex-col gap-2" data-state="loading">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
        ) : archived.isError ? (
          <Alert variant="destructive" data-state="error">
            <AlertTitle>Could not read the archive</AlertTitle>
            <AlertDescription>{messageOf(archived.error)}</AlertDescription>
          </Alert>
        ) : archived.data.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-state="empty">
            Nothing is archived.
          </p>
        ) : (
          <Table>
            <TableBody>
              {archived.data.map((repository) => (
                <TableRow key={repository.id} data-archived-row={repository.path}>
                  <TableCell className="max-w-96">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{repository.name}</span>
                      {repository.missing && <Badge variant="outline">missing</Badge>}
                    </div>
                    <div className="flex min-w-0 text-xs text-muted-foreground">
                      <PathLabel path={repository.path} form="tail" />
                    </div>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {repository.archivedAt === null
                      ? ""
                      : `archived ${relativeTime(repository.archivedAt / 1000, now)}`}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-action="restore-repository"
                        disabled={restore.isPending}
                        onClick={() => {
                          restore.mutate(repository.id, {
                            onSuccess: () => {
                              void navigate({
                                to: "/repos/$repoId",
                                params: { repoId: String(repository.id) },
                              })
                            },
                          })
                        }}
                      >
                        <ArchiveRestoreIcon />
                        Restore
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        data-action="delete-repository"
                        onClick={() => setDeleting(repository)}
                      >
                        <Trash2Icon />
                        Delete permanently
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <DeleteDialog repository={deleting} onClose={() => setDeleting(undefined)} />
    </div>
  )
}

function DeleteDialog({
  repository,
  onClose,
}: {
  repository: Repository | undefined
  onClose: () => void
}) {
  const remove = useDeleteRepository()
  return (
    <AlertDialog
      open={repository !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent data-dialog="delete-repository">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {repository?.name} permanently?</AlertDialogTitle>
          <AlertDialogDescription>
            gitool forgets {repository?.name}, and the notes and statuses written on its tasks are
            deleted with it. The repository folder on disk is not affected.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && (
          <p role="alert" className="text-xs text-destructive">
            {messageOf(remove.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant="destructive"
            data-action="confirm-delete"
            disabled={remove.isPending}
            onClick={() => {
              if (repository === undefined) return
              remove.mutate(repository.id, { onSuccess: onClose })
            }}
          >
            Delete permanently
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
