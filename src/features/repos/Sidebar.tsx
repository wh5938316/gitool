import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { useState } from "react"

import { ErrorNotice } from "@/components/error-notice"
import {
  ArchiveIcon,
  BookBookmarkIcon,
  CloneIcon,
  CodeBranchIcon,
  FolderPlusIcon,
  GearIcon,
  XmarkIcon,
} from "@/components/icons"
import { useModalOpen } from "@/components/modal-state"
import { MenuRow } from "@/components/row-menu"
import { Dot } from "@/components/status"
import { copyAndAnnounce } from "@/components/status-pill"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { messageOf } from "@/features/diff/load"
import { PathTooltip, TextWithPaths } from "@/features/paths/PathLabel"
import { pickRepositoryFolder } from "@/features/repos/folder-picker"
import { NAV_HIGHLIGHT, useNavHighlight } from "@/features/repos/nav-highlight"
import {
  useAddRepository,
  useArchiveRepository,
  useArchivedRepositories,
  useRepositories,
} from "@/features/repos/queries"
import type { Repository } from "@/lib/bindings/Repository"
import { cn } from "@/lib/utils"

/** `paths`: paths that may appear in `text`, shown short like every path. */
type Notice = { kind: "error" | "info"; text: string; paths?: ReadonlyArray<string> }

/** Adds a repository through the folder picker and says how it went. */
function useAddFlow() {
  const add = useAddRepository()
  const navigate = useNavigate()
  const [notice, setNotice] = useState<Notice>()
  const start = async () => {
    const path = await pickRepositoryFolder()
    if (path === null) return
    setNotice(undefined)
    add.mutate(path, {
      onSuccess: ({ repository, outcome }) => {
        if (outcome === "alreadyRegistered")
          setNotice({ kind: "info", text: `${repository.name} is already in the list.` })
        if (outcome === "restored")
          setNotice({
            kind: "info",
            text: `${repository.name} was archived; it is restored, with its notes.`,
          })
        void navigate({ to: "/repos/$repoId", params: { repoId: String(repository.id) } })
      },
      onError: (error) => {
        setNotice({ kind: "error", text: messageOf(error), paths: [path] })
      },
    })
  }
  return { start, pending: add.isPending, notice, dismiss: () => setNotice(undefined) }
}

/** The big "Add repository" button of the empty home page. */
export function AddRepositoryButton({ className }: { className?: string }) {
  const flow = useAddFlow()
  return (
    <div className={cn("flex flex-col items-center gap-2", className)}>
      <Button
        type="button"
        size="lg"
        data-action="add-repository"
        disabled={flow.pending}
        onClick={() => {
          void flow.start()
        }}
      >
        <FolderPlusIcon />
        Add repository
      </Button>
      <NoticeLine notice={flow.notice} />
    </div>
  )
}

function NoticeLine({ notice, onDismiss }: { notice: Notice | undefined; onDismiss?: () => void }) {
  if (notice === undefined) return null
  return (
    <div
      role={notice.kind === "error" ? "alert" : "status"}
      data-add-notice={notice.kind}
      className="flex items-start gap-2 rounded-lg border border-line bg-card py-1.5 pr-1 pl-2 text-cap text-pretty text-fg-2"
    >
      {notice.kind === "error" && <Dot tone="err" label="Error" className="mt-[3px]" />}
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <TextWithPaths text={notice.text} paths={notice.paths ?? []} />
      </p>
      {onDismiss !== undefined && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <XmarkIcon />
        </Button>
      )}
    </div>
  )
}

/**
 * One line of the sidebar: icon, name, and what is at its end. Shared by its lists. The
 * chosen one is raised by the list's highlight beneath it (`useNavHighlight`), which springs
 * from row to row; a row only darkens its words, and greys on hover when it is not chosen.
 */
const SIDE_ROW =
  "group/row relative z-[1] flex h-[30px] w-full items-center rounded-lg text-sm text-fg-2 transition-colors duration-200 ease-mp hover:text-fg not-has-data-[status=active]:hover:bg-pill has-data-[status=active]:font-medium has-data-[status=active]:text-fg"
const SIDE_LINK =
  "flex h-full min-w-0 flex-1 items-center gap-[9px] rounded-lg px-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-tint [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground data-[status=active]:[&>svg]:text-fg"

/** The repositories in the list, adding them, and the ways to the archive and Settings. */
export function Sidebar() {
  const repositories = useRepositories()
  const archived = useArchivedRepositories()
  const flow = useAddFlow()
  const archive = useArchiveRepository()
  const navigate = useNavigate()
  const params = useParams({ strict: false })
  // Archiving can be undone from the archive, so it needs no confirmation.
  const archiveRepository = (repository: Repository) => {
    archive.mutate(repository.id, {
      onSuccess: () => {
        if (params.repoId === String(repository.id)) void navigate({ to: "/" })
      },
    })
  }
  const archivedCount = archived.data?.length
  // Inert while a dialog or the drawer is open (Magpie's rule 11).
  const covered = useModalOpen()
  // The list is drawn once the repositories are read; the foot at once.
  const list = useNavHighlight()
  const foot = useNavHighlight()

  return (
    <aside
      aria-label="Repositories"
      inert={covered}
      className="flex w-[212px] shrink-0 flex-col border-r-[0.5px] border-line bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-[46px] shrink-0 items-center justify-between pr-2.5 pl-3.5">
        <span className="flex items-center gap-1.5 text-[13.5px] font-semibold tracking-[0.01em] text-fg">
          <CodeBranchIcon className="size-4" />
          gitool
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Add repository"
                data-action="add-repository"
                disabled={flow.pending}
                onClick={() => {
                  void flow.start()
                }}
              />
            }
          >
            <FolderPlusIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom">Add repository</TooltipContent>
        </Tooltip>
      </div>
      {flow.notice !== undefined && (
        <div className="px-2.5 pb-1.5">
          <NoticeLine notice={flow.notice} onDismiss={flow.dismiss} />
        </div>
      )}
      {archive.isError && (
        <div className="px-2.5 pb-1.5">
          <ErrorNotice title="Could not archive" message={messageOf(archive.error)} />
        </div>
      )}
      <nav aria-label="Repository list" className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2.5">
        <h2 className="flex h-6 items-center px-2 text-label font-semibold tracking-[0.05em] text-muted-foreground uppercase">
          Repositories
        </h2>
        {repositories.isPending ? (
          <div className="flex flex-col gap-1.5 px-1 pt-1">
            <Skeleton className="h-5" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : repositories.isError ? (
          <ErrorNotice
            title="Could not read the list"
            message={messageOf(repositories.error)}
            className="mt-1"
          />
        ) : repositories.data.length === 0 ? (
          <p className="px-2 py-1 text-cap text-muted-foreground">No repositories yet.</p>
        ) : (
          <ul ref={list} className="relative flex flex-col gap-px">
            <li aria-hidden data-nav-hl hidden className={NAV_HIGHLIGHT} />
            {repositories.data.map((repository) => (
              <RepositoryItem
                key={repository.id}
                repository={repository}
                archiving={archive.isPending && archive.variables === repository.id}
                onArchive={() => archiveRepository(repository)}
              />
            ))}
          </ul>
        )}
      </nav>
      <div className="shrink-0 border-t-[0.5px] border-line-2 px-2.5 pt-2 pb-2.5">
        <div ref={foot} className="relative flex flex-col gap-px">
          <div aria-hidden data-nav-hl hidden className={NAV_HIGHLIGHT} />
          <div className={SIDE_ROW}>
            <Link
              to="/archive"
              data-archive-link
              data-count={archivedCount ?? ""}
              className={SIDE_LINK}
            >
              <ArchiveIcon />
              <span className="min-w-0 flex-1 truncate">Archive</span>
              {archived.isError ? (
                <Dot tone="err" label="Could not read the archive" />
              ) : (
                archivedCount !== undefined &&
                archivedCount > 0 && (
                  <span className="text-cap text-muted-foreground tabular-nums">
                    {archivedCount}
                  </span>
                )
              )}
            </Link>
          </div>
          <div className={SIDE_ROW}>
            <Link to="/settings" data-settings-link className={SIDE_LINK}>
              <GearIcon />
              <span className="min-w-0 flex-1 truncate">Settings</span>
            </Link>
          </div>
        </div>
      </div>
    </aside>
  )
}

function RepositoryItem({
  repository,
  archiving,
  onArchive,
}: {
  repository: Repository
  archiving: boolean
  onArchive: () => void
}) {
  const items = (
    <>
      <DropdownMenuItem
        data-action="copy-repository-path"
        onClick={() => {
          void copyAndAnnounce(repository.path, `the path of ${repository.name}`)
        }}
      >
        <CloneIcon />
        Copy path
      </DropdownMenuItem>
      <DropdownMenuItem data-action="archive-repository" disabled={archiving} onClick={onArchive}>
        <ArchiveIcon />
        Archive
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={`Actions for ${repository.name}`}
      items={items}
      menuClassName="mr-0.5 size-6"
      render={
        <li
          className={cn(SIDE_ROW, "pr-0")}
          data-repository-path={repository.path}
          data-missing={repository.missing}
        />
      }
    >
      {/* The link opens the repository, so its path is shown on hover but not copied:
          "Copy path" is in the row's menu. */}
      <PathTooltip
        path={repository.path}
        render={
          <Link
            to="/repos/$repoId"
            params={{ repoId: String(repository.id) }}
            className={SIDE_LINK}
            activeOptions={{ includeSearch: false }}
          />
        }
      >
        <BookBookmarkIcon />
        <span className={cn("min-w-0 truncate", repository.missing && "text-muted-foreground")}>
          {repository.name}
        </span>
        {repository.missing && (
          <Badge variant="warn" data-badge="missing" className="ml-auto">
            missing
          </Badge>
        )}
      </PathTooltip>
    </MenuRow>
  )
}
