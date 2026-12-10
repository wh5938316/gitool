import { useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"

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
import { copyAndSay } from "@/components/status-pill"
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
import { relativeTime } from "@/features/branches/model"
import { useNow } from "@/features/branches/use-now"
import { messageOf } from "@/features/diff/load"
import { MachineCrumb } from "@/features/machines/MachineCrumb"
import { branchesLink } from "@/features/machines/routes"
import { HERE, type Where, repoAt } from "@/features/machines/where"
import { PathLabel } from "@/features/paths/PathLabel"
import {
  useArchivedRepositories,
  useDeleteRepository,
  useRestoreRepository,
} from "@/features/repos/queries"
import type { Repository } from "@/lib/bindings/Repository"

/**
 * Archived repositories, most recently archived first: each can be restored (with its
 * notes) or deleted for good (with its notes; never anything on disk), from its menu.
 */
export function ArchivePage({ where = HERE }: { where?: Where }) {
  const { t } = useTranslation()
  const archived = useArchivedRepositories(where)
  const restore = useRestoreRepository()
  const navigate = useNavigate()
  const now = useNow()
  const [deleting, setDeleting] = useState<Repository>()

  const restoreRepository = (repository: Repository) => {
    const repo = repoAt(where, repository.id)
    restore.mutate(repo, {
      onSuccess: () => {
        void navigate(branchesLink(repo))
      },
    })
  }

  return (
    <>
      <TopBar>
        <PageTitle className={where.kind === "here" ? undefined : "flex min-w-0 items-center"}>
          <MachineCrumb where={where} className="mr-1.5" />
          {t("repos.archive.title")}
        </PageTitle>
      </TopBar>
      <PageView>
        {restore.isError && (
          <ErrorNotice
            title={t("repos.archive.couldNotRestore")}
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
            title={t("repos.archive.unreadable")}
            message={messageOf(archived.error)}
          />
        ) : archived.data.length === 0 ? (
          <EmptyState
            data-state="empty"
            icon={<ArchiveIcon />}
            title={t("repos.archive.empty")}
            className="mt-2"
          >
            {t("repos.archive.emptyHelp")}
          </EmptyState>
        ) : (
          <>
            <SectionHead label={t("repos.archive.archived")} count={archived.data.length}>
              <InfoTip>{t("repos.archive.help")}</InfoTip>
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
      <DeleteDialog where={where} repository={deleting} onClose={() => setDeleting(undefined)} />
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
  const { t } = useTranslation()
  const items = (
    <>
      <DropdownMenuItem data-action="restore-repository" disabled={restoring} onClick={onRestore}>
        <ArchiveExportIcon />
        {t("repos.menu.restore")}
      </DropdownMenuItem>
      <DropdownMenuItem
        data-action="copy-repository-path"
        onClick={() => {
          void copyAndSay(
            repository.path,
            t("repos.menu.pathCopied", { name: repository.name }),
            t("repos.menu.pathNotCopied", { name: repository.name })
          )
        }}
      >
        <CloneIcon />
        {t("common.menu.copyPath")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" data-action="delete-repository" onClick={onDelete}>
        <TrashIcon />
        {t("repos.menu.deletePermanently")}
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={t("common.row.actions", { name: repository.name })}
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
              {t("repos.row.missing")}
            </Badge>
          )}
        </div>
        <RowSub>
          {repository.archivedAt === null
            ? ""
            : t("repos.archive.archivedAgo", {
                time: relativeTime(repository.archivedAt / 1000, now),
              })}
        </RowSub>
      </div>
    </MenuRow>
  )
}

function DeleteDialog({
  where,
  repository,
  onClose,
}: {
  where: Where
  repository: Repository | undefined
  onClose: () => void
}) {
  const { t } = useTranslation()
  const remove = useDeleteRepository()
  // The last repository asked about stays while the dialog closes.
  const [shown, setShown] = useState(repository)
  if (repository !== undefined && repository !== shown) setShown(repository)
  const name = (repository ?? shown)?.name ?? ""
  return (
    <AlertDialog
      open={repository !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent data-dialog="delete-repository">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("repos.delete.title", { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("repos.delete.body", { name })}</AlertDialogDescription>
          {remove.isError && (
            <ErrorNotice
              title={t("repos.delete.couldNotDelete")}
              message={messageOf(remove.error)}
              className="mt-1"
            />
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.dialog.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant="danger"
            data-action="confirm-delete"
            disabled={remove.isPending}
            onClick={() => {
              if (repository === undefined) return
              remove.mutate(repoAt(where, repository.id), { onSuccess: onClose })
            }}
          >
            {t("repos.delete.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
