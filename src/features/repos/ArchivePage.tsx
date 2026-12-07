import { useNavigate } from "@tanstack/react-router"
import { useState } from "react"

import { ErrorNotice } from "@/components/error-notice"
import {
  ArchiveExportIcon,
  ArchiveIcon,
  BookBookmarkIcon,
  CloneIcon,
  TrashIcon,
} from "@/components/icons"
import { InfoTip } from "@/components/info-tip"
import {
  EmptyState,
  ListCard,
  PageTitle,
  PageView,
  ROW,
  RowSub,
  SectionHead,
  TopBar,
} from "@/components/page"
import { MenuRow } from "@/components/row-menu"
import { copyAndAnnounce } from "@/components/status-pill"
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
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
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
 * notes) or deleted for good (with its notes; never anything on disk), from its menu.
 */
export function ArchivePage() {
  const archived = useArchivedRepositories()
  const restore = useRestoreRepository()
  const navigate = useNavigate()
  const now = useNow()
  const [deleting, setDeleting] = useState<Repository>()

  const restoreRepository = (repository: Repository) => {
    restore.mutate(repository.id, {
      onSuccess: () => {
        void navigate({ to: "/repos/$repoId", params: { repoId: String(repository.id) } })
      },
    })
  }

  return (
    <>
      <TopBar>
        <PageTitle>Archive</PageTitle>
      </TopBar>
      <PageView>
        {restore.isError && (
          <ErrorNotice
            title="Could not restore"
            message={messageOf(restore.error)}
            paths={archived.data?.map((repository) => repository.path) ?? []}
            className="mb-2"
          />
        )}
        {archived.isPending ? (
          <ListCard data-state="loading">
            {[0, 1].map((row) => (
              <div key={row} className={ROW}>
                <Skeleton className="h-3.5 w-48" />
              </div>
            ))}
          </ListCard>
        ) : archived.isError ? (
          <ErrorNotice
            data-state="error"
            title="Could not read the archive"
            message={messageOf(archived.error)}
          />
        ) : archived.data.length === 0 ? (
          <EmptyState
            data-state="empty"
            icon={<ArchiveIcon />}
            title="Nothing is archived"
            className="mt-2"
          >
            Archiving a repository (from its menu in the sidebar) takes it out of the list and stops
            reading it from git. Its notes are kept, and restoring it brings them back.
          </EmptyState>
        ) : (
          <>
            <SectionHead label="Archived" count={archived.data.length}>
              <InfoTip>
                Archived repositories are not read from git. Restoring one brings back its notes;
                deleting one forgets its notes. Nothing on disk is touched either way.
              </InfoTip>
            </SectionHead>
            <ListCard>
              <ul>
                {archived.data.map((repository) => (
                  <ArchivedRow
                    key={repository.id}
                    repository={repository}
                    now={now}
                    restoring={restore.isPending}
                    onRestore={() => restoreRepository(repository)}
                    onDelete={() => setDeleting(repository)}
                  />
                ))}
              </ul>
            </ListCard>
          </>
        )}
      </PageView>
      <DeleteDialog repository={deleting} onClose={() => setDeleting(undefined)} />
    </>
  )
}

function ArchivedRow({
  repository,
  now,
  restoring,
  onRestore,
  onDelete,
}: {
  repository: Repository
  now: number
  restoring: boolean
  onRestore: () => void
  onDelete: () => void
}) {
  const items = (
    <>
      <DropdownMenuItem data-action="restore-repository" disabled={restoring} onClick={onRestore}>
        <ArchiveExportIcon />
        Restore
      </DropdownMenuItem>
      <DropdownMenuItem
        data-action="copy-repository-path"
        onClick={() => {
          void copyAndAnnounce(repository.path, `the path of ${repository.name}`)
        }}
      >
        <CloneIcon />
        Copy path
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" data-action="delete-repository" onClick={onDelete}>
        <TrashIcon />
        Delete permanently…
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={`Actions for ${repository.name}`}
      items={items}
      render={
        <li
          className={ROW}
          data-archived-row={repository.path}
          data-scroll-key={`archived:${repository.path}`}
        />
      }
    >
      <BookBookmarkIcon className="size-[18px] shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {/* Its name is its last folder: hover shows the whole path, a click copies it. */}
          <PathLabel
            path={repository.path}
            label={repository.name}
            className="font-medium text-fg"
          />
          {repository.missing && (
            <Badge variant="warn" data-badge="missing">
              missing
            </Badge>
          )}
        </div>
        <RowSub>
          {repository.archivedAt === null
            ? ""
            : `Archived ${relativeTime(repository.archivedAt / 1000, now)}`}
        </RowSub>
      </div>
    </MenuRow>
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
  // The last repository asked about stays while the dialog closes.
  const [shown, setShown] = useState(repository)
  if (repository !== undefined && repository !== shown) setShown(repository)
  const name = (repository ?? shown)?.name
  return (
    <AlertDialog
      open={repository !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent data-dialog="delete-repository">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name} permanently?</AlertDialogTitle>
          <AlertDialogDescription>
            gitool forgets {name}, and the notes and statuses written on its tasks are deleted with
            it. The repository folder on disk is not affected.
          </AlertDialogDescription>
          {remove.isError && (
            <ErrorNotice
              title="Could not delete"
              message={messageOf(remove.error)}
              className="mt-1"
            />
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant="danger"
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
