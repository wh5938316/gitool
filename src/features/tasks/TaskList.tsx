import { Link } from "@tanstack/react-router"
import {
  ArchiveIcon,
  CopyIcon,
  FileDiffIcon,
  FolderIcon,
  FolderXIcon,
  GitBranchIcon,
  PanelRightIcon,
  RefreshCwIcon,
} from "lucide-react"
import { useMemo, useState } from "react"

import { ErrorNotice } from "@/components/error-notice"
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
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { messageOf } from "@/features/diff/load"
import { PathLabel, PathTooltip } from "@/features/paths/PathLabel"
import {
  useOverview,
  useRepositories,
  useSetTaskNote,
  useTaskNotes,
} from "@/features/repos/queries"
import {
  TASK_STATUSES,
  type TaskRow,
  buildTaskList,
  locationLabel,
  shortId,
  statusLabel,
} from "@/features/tasks/model"
import { StatusMark } from "@/features/tasks/StatusMark"
import { ChangesSummary, TaskLink, Where, countsAttribute } from "@/features/tasks/TaskBits"
import { TaskDrawer } from "@/features/tasks/TaskDrawer"
import { useNow } from "@/features/tasks/use-now"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"
import type { Repository } from "@/lib/bindings/Repository"
import type { TaskStatus } from "@/lib/bindings/TaskStatus"
import { cn } from "@/lib/utils"

const NO_STATUS = "none"

/** The status submenu of a task's menu: the statuses as radio items, saved on pick. */
function StatusSubmenu({ row, repositoryId }: { row: TaskRow; repositoryId: number }) {
  const save = useSetTaskNote(repositoryId, row.branch.name)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-action="task-status">
        <StatusMark status={row.note?.status ?? null} />
        Status
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={row.note?.status ?? NO_STATUS}
          onValueChange={(value: TaskStatus | typeof NO_STATUS) => {
            save.mutate({ status: value === NO_STATUS ? null : value })
          }}
        >
          {[{ value: NO_STATUS, label: "No status" } as const, ...TASK_STATUSES].map((item) => (
            <DropdownMenuRadioItem key={item.value} value={item.value} closeOnClick>
              <StatusMark status={item.value === NO_STATUS ? null : item.value} />
              {item.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** One task: its status, its name (details on hover), where it is, what changed; the rest in its menu. */
function TaskListRow({
  row,
  repository,
  baseName,
  now,
  onDetails,
}: {
  row: TaskRow
  repository: Repository
  baseName: string | undefined
  now: number
  onDetails: () => void
}) {
  const { branch, location } = row
  const against = branch.againstBase
  const status = row.note?.status ?? null
  const items = (
    <>
      <DropdownMenuItem
        data-action="open-task"
        render={
          <Link
            to="/repos/$repoId/task"
            params={{ repoId: String(repository.id) }}
            search={{ branch: branch.name }}
          />
        }
      >
        <FileDiffIcon />
        Open changes
      </DropdownMenuItem>
      <DropdownMenuItem data-action="task-details" onClick={onDetails}>
        <PanelRightIcon />
        Details and note…
      </DropdownMenuItem>
      <StatusSubmenu row={row} repositoryId={repository.id} />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-action="copy-branch"
        onClick={() => {
          void copyAndAnnounce(branch.name, "the branch name")
        }}
      >
        <CopyIcon />
        Copy branch name
      </DropdownMenuItem>
      {location !== undefined && (
        <DropdownMenuItem
          data-action="copy-location-path"
          onClick={() => {
            void copyAndAnnounce(location.location.path, "the path")
          }}
        >
          <CopyIcon />
          Copy path
        </DropdownMenuItem>
      )}
    </>
  )
  return (
    <MenuRow
      label={`Actions for ${branch.name}`}
      items={items}
      render={
        <li
          className={ROW}
          data-task-row={branch.name}
          data-scroll-key={`task:${branch.name}`}
          data-location-path={location?.location.path ?? ""}
          data-ahead={against?.ahead ?? ""}
          data-behind={against?.behind ?? ""}
          data-merged={against?.merged ?? ""}
          data-upstream={
            branch.upstream === null ? "" : `${branch.upstream.ahead},${branch.upstream.behind}`
          }
          data-counts={countsAttribute(location?.counts)}
        />
      }
    >
      <Tooltip>
        <TooltipTrigger render={<span className="flex shrink-0" />}>
          <StatusMark status={status} />
        </TooltipTrigger>
        <TooltipContent>{statusLabel(status)}</TooltipContent>
      </Tooltip>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <TaskLink row={row} repositoryId={repository.id} baseName={baseName} now={now} />
        {row.isBase && <Badge variant="secondary">base</Badge>}
        {!row.isBase && against?.merged === true && (
          <Badge variant="ok" data-against-base>
            merged
          </Badge>
        )}
      </div>
      <Where entry={location} className="w-44 shrink-0" />
      <div className="flex w-28 shrink-0 justify-end">
        <ChangesSummary entry={location} />
      </div>
    </MenuRow>
  )
}

/** A checkout no task row owns: a detached HEAD, a bare repository, a branch with no commits. */
function OtherLocationRow({
  entry,
  repository,
}: {
  entry: LocationOverview
  repository: Repository
}) {
  const { location } = entry
  const items = (
    <>
      <DropdownMenuItem
        data-action="open-location"
        render={
          <Link
            to="/repos/$repoId/task"
            params={{ repoId: String(repository.id) }}
            search={{ location: location.path }}
          />
        }
      >
        <FileDiffIcon />
        Open changes
      </DropdownMenuItem>
      <DropdownMenuItem
        data-action="copy-location-path"
        onClick={() => {
          void copyAndAnnounce(location.path, "the path")
        }}
      >
        <CopyIcon />
        Copy path
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={`Actions for ${locationLabel(location)}`}
      items={items}
      render={
        <li
          className={ROW}
          data-location-row={location.path}
          data-scroll-key={`location:${location.path}`}
          data-counts={countsAttribute(entry.counts)}
          data-detached={location.detached}
        />
      }
    >
      <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        {/* The link opens the checkout's changes; its whole path shows on hover, and
            "Copy path" is in the row's menu. */}
        <PathTooltip
          path={location.path}
          render={
            <Link
              to="/repos/$repoId/task"
              params={{ repoId: String(repository.id) }}
              search={{ location: location.path }}
              className="block max-w-full truncate rounded-xs font-medium text-fg decoration-faint underline-offset-[3px] outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-tint"
            />
          }
        >
          {locationLabel(location)}
        </PathTooltip>
        <RowSub>
          {location.detached
            ? `detached at ${shortId(location.head)}`
            : location.bare
              ? "bare"
              : `on ${location.branch ?? "?"}, no commits yet`}
        </RowSub>
      </div>
      <div className="flex w-28 shrink-0 justify-end">
        <ChangesSummary entry={entry} />
      </div>
    </MenuRow>
  )
}

function LoadingList() {
  return (
    <PageView data-state="loading">
      <SectionHead label="Tasks" />
      <ListCard>
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className={ROW}>
            <Skeleton className="size-3.5 rounded-full" />
            <Skeleton className="h-3.5 w-48" />
            <Skeleton className="ml-auto h-3.5 w-24" />
          </div>
        ))}
      </ListCard>
    </PageView>
  )
}

/** The top bar of a repository's pages: its name, the whole path on hover, copied on click. */
export function RepositoryTitle({ repository }: { repository: Repository }) {
  return (
    <PageTitle className="flex min-w-0 items-center">
      <PathLabel path={repository.path} label={repository.name} />
    </PageTitle>
  )
}

export function MissingRepository({ repository }: { repository: Repository }) {
  return (
    <>
      <TopBar>
        <RepositoryTitle repository={repository} />
      </TopBar>
      <PageView>
        <EmptyState
          data-state="missing"
          icon={<FolderXIcon />}
          title={`${repository.name} is missing`}
          className="mt-2 border-solid bg-card"
        >
          <p>
            There is no folder at <PathLabel path={repository.path} /> any more. Put it back, or
            archive the repository from its menu in the sidebar.
          </p>
        </EmptyState>
      </PageView>
    </>
  )
}

/** An archived repository is not read from git; its page only points to the archive. */
export function ArchivedRepository({ repository }: { repository: Repository }) {
  return (
    <>
      <TopBar>
        <RepositoryTitle repository={repository} />
      </TopBar>
      <PageView>
        <EmptyState
          data-state="archived"
          icon={<ArchiveIcon />}
          title={`${repository.name} is archived`}
          className="mt-2 border-solid bg-card"
        >
          <p>
            Restore it from the{" "}
            <Link to="/archive" className="text-tint underline-offset-2 hover:underline">
              archive
            </Link>{" "}
            to see its tasks again.
          </p>
        </EmptyState>
      </PageView>
    </>
  )
}

/** A repository page that could not be read: the top bar, and the error in one line. */
export function RepositoryError({ repositoryId, error }: { repositoryId: number; error: unknown }) {
  // The overview failed, so the name comes from the list.
  const repository = useRepositories().data?.find((candidate) => candidate.id === repositoryId)
  return (
    <>
      <TopBar>
        {repository === undefined ? (
          <PageTitle>Repository</PageTitle>
        ) : (
          <RepositoryTitle repository={repository} />
        )}
      </TopBar>
      <PageView data-state="error">
        <ErrorNotice
          title="Could not read this repository"
          message={messageOf(error)}
          paths={repository === undefined ? [] : [repository.path]}
          className="mt-2"
        />
      </PageView>
    </>
  )
}

/** The tasks of one repository: one row per branch, and the checkouts no row owns. */
export function TaskList({ repositoryId }: { repositoryId: number }) {
  const overview = useOverview(repositoryId)
  const notes = useTaskNotes(repositoryId)
  const now = useNow()
  const [details, setDetails] = useState<string>()
  const list = useMemo(
    () =>
      overview.data === undefined ? undefined : buildTaskList(overview.data, notes.data ?? []),
    [overview.data, notes.data]
  )

  if (overview.isPending)
    return (
      <>
        <TopBar>
          <Skeleton className="h-4 w-40" />
        </TopBar>
        <LoadingList />
      </>
    )
  if (overview.isError || list === undefined)
    return <RepositoryError repositoryId={repositoryId} error={overview.error} />
  const { repository, base } = overview.data
  if (repository.archivedAt !== null) return <ArchivedRepository repository={repository} />
  if (repository.missing) return <MissingRepository repository={repository} />
  const knownPaths = [
    repository.path,
    ...overview.data.locations.map((entry) => entry.location.path),
  ]

  return (
    <>
      <TopBar
        actions={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Refresh"
                  data-action="refresh"
                  disabled={overview.isFetching}
                  onClick={() => {
                    void overview.refetch()
                  }}
                />
              }
            >
              <RefreshCwIcon className={cn(overview.isFetching && "animate-spin")} />
            </TooltipTrigger>
            <TooltipContent side="bottom">Refresh</TooltipContent>
          </Tooltip>
        }
      >
        <RepositoryTitle repository={repository} />
        <span className="flex min-w-0 shrink items-center gap-1 truncate text-xs text-muted-foreground">
          <GitBranchIcon className="size-3 shrink-0" />
          <span className="truncate">
            {base === null ? "no base branch" : `compared with ${base.name}`}
          </span>
        </span>
      </TopBar>
      <PageView data-state="ready">
        {notes.isError && (
          <ErrorNotice
            title="Could not read the notes on these tasks"
            message={messageOf(notes.error)}
            paths={knownPaths}
            className="mb-2"
          />
        )}
        <SectionHead label="Tasks" count={list.rows.length} />
        {list.rows.length === 0 ? (
          <EmptyState
            data-state="empty"
            icon={<GitBranchIcon />}
            title="No branches with commits yet"
          >
            Tasks are branches: they show here once a branch has its first commit.
          </EmptyState>
        ) : (
          <ListCard>
            <ul>
              {list.rows.map((row) => (
                <TaskListRow
                  key={row.branch.name}
                  row={row}
                  repository={repository}
                  baseName={base?.name}
                  now={now}
                  onDetails={() => setDetails(row.branch.name)}
                />
              ))}
            </ul>
          </ListCard>
        )}
        {list.otherLocations.length > 0 && (
          <>
            <SectionHead
              label="Other checkouts"
              count={list.otherLocations.length}
              className="mt-4"
            >
              <InfoTip>
                Checkouts that are not on a branch of the list: a detached HEAD, a bare repository,
                or a branch with no commits yet.
              </InfoTip>
            </SectionHead>
            <ListCard>
              <ul>
                {list.otherLocations.map((entry) => (
                  <OtherLocationRow
                    key={entry.location.path}
                    entry={entry}
                    repository={repository}
                  />
                ))}
              </ul>
            </ListCard>
          </>
        )}
      </PageView>
      <TaskDrawer
        row={list.rows.find((row) => row.branch.name === details)}
        repositoryId={repository.id}
        repositoryName={repository.name}
        baseName={base?.name}
        now={now}
        onClose={() => setDetails(undefined)}
      />
    </>
  )
}
