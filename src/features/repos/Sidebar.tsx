import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { ArchiveIcon, FolderPlusIcon, SettingsIcon } from "lucide-react"
import { useState } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { messageOf } from "@/features/diff/load"
import { PathTooltip, TextWithPaths } from "@/features/paths/PathLabel"
import { pickRepositoryFolder } from "@/features/repos/folder-picker"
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

export function AddRepositoryButton({ className }: { className?: string }) {
  const flow = useAddFlow()
  return (
    <div className={cn("flex flex-col items-center gap-2", className)}>
      <Button
        type="button"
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

function NoticeLine({ notice }: { notice: Notice | undefined }) {
  if (notice === undefined) return null
  return (
    <p
      role={notice.kind === "error" ? "alert" : "status"}
      data-add-notice={notice.kind}
      className={cn(
        "text-xs",
        notice.kind === "error" ? "text-destructive" : "text-muted-foreground"
      )}
    >
      <TextWithPaths text={notice.text} paths={notice.paths ?? []} />
    </p>
  )
}

/** The repositories in the list, with adding and archiving, and the way to the archive. */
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

  return (
    <aside
      aria-label="Repositories"
      className="flex w-60 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-10 shrink-0 items-center justify-between border-b px-3">
        <span className="text-sm font-medium">Repositories</span>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Add repository"
          title="Add repository"
          data-action="add-repository"
          disabled={flow.pending}
          onClick={() => {
            void flow.start()
          }}
        >
          <FolderPlusIcon />
        </Button>
      </div>
      {flow.notice !== undefined && (
        <div className="border-b px-3 py-2">
          <NoticeLine notice={flow.notice} />
        </div>
      )}
      {archive.isError && (
        <p role="alert" className="border-b px-3 py-2 text-xs text-destructive">
          Could not archive: {messageOf(archive.error)}
        </p>
      )}
      <nav className="min-h-0 flex-1 overflow-auto p-2">
        {repositories.isPending ? (
          <div className="flex flex-col gap-2 p-1">
            <Skeleton className="h-6" />
            <Skeleton className="h-6" />
          </div>
        ) : repositories.isError ? (
          <p role="alert" className="p-1 text-xs text-destructive">
            Could not read the repository list: {messageOf(repositories.error)}
          </p>
        ) : repositories.data.length === 0 ? (
          <p className="p-1 text-xs text-muted-foreground">No repositories yet.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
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
      <div className="flex shrink-0 flex-col gap-0.5 border-t p-2">
        <Link
          to="/archive"
          data-archive-link
          data-count={archived.data?.length ?? ""}
          className="flex items-center gap-2 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-sidebar-accent data-[status=active]:font-medium data-[status=active]:text-foreground"
        >
          <ArchiveIcon className="size-4" />
          Archived
          <Badge variant="secondary" className="ml-auto">
            {archived.isError ? "!" : (archived.data?.length ?? "…")}
          </Badge>
        </Link>
        <Link
          to="/settings"
          data-settings-link
          className="flex items-center gap-2 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-sidebar-accent data-[status=active]:font-medium data-[status=active]:text-foreground"
        >
          <SettingsIcon className="size-4" />
          Settings
        </Link>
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
  return (
    <li
      className="group flex items-center gap-1 rounded-md hover:bg-sidebar-accent"
      data-repository-path={repository.path}
      data-missing={repository.missing}
    >
      {/* The link opens the repository, so its path is shown on hover but not copied. */}
      <PathTooltip
        path={repository.path}
        render={
          <Link
            to="/repos/$repoId"
            params={{ repoId: String(repository.id) }}
            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-sm data-[status=active]:font-medium"
            activeOptions={{ includeSearch: false }}
          />
        }
      >
        <span className={cn("truncate", repository.missing && "text-muted-foreground")}>
          {repository.name}
        </span>
        {repository.missing && (
          <Badge variant="outline" data-badge="missing">
            missing
          </Badge>
        )}
      </PathTooltip>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={`Archive ${repository.name}`}
        title="Archive (can be restored)"
        data-action="archive-repository"
        disabled={archiving}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        onClick={onArchive}
      >
        <ArchiveIcon />
      </Button>
    </li>
  )
}
