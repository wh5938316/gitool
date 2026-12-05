import { Link } from "@tanstack/react-router"
import { RefreshCwIcon } from "lucide-react"
import { useMemo } from "react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { messageOf } from "@/features/diff/load"
import { PathLabel } from "@/features/paths/PathLabel"
import { useOverview, useTaskNotes } from "@/features/repos/queries"
import {
  type TaskRow,
  buildTaskList,
  countParts,
  describeAgainstBase,
  describeUpstream,
  locationLabel,
  relativeTime,
  shortId,
} from "@/features/tasks/model"
import { TaskDescriptionInput, TaskStatusSelect } from "@/features/tasks/TaskNoteEditor"
import { useNow } from "@/features/tasks/use-now"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"
import type { Repository } from "@/lib/bindings/Repository"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"
import { cn } from "@/lib/utils"

const countsAttribute = (counts: StatusCounts | null | undefined) =>
  counts === null || counts === undefined
    ? ""
    : `${counts.staged},${counts.unstaged},${counts.untracked},${counts.conflicted}`

/** Uncommitted-change counts of a location, or why there are none. */
export function LocationCounts({ entry }: { entry: LocationOverview | undefined }) {
  if (entry === undefined) return null
  if (entry.statusError !== null)
    return (
      <span className="text-xs text-destructive" title={entry.statusError}>
        status failed
      </span>
    )
  if (entry.counts === null) return <span className="text-xs text-muted-foreground">—</span>
  const parts = countParts(entry.counts)
  if (parts.length === 0) return <span className="text-xs text-muted-foreground">clean</span>
  return (
    <span className="flex flex-wrap gap-1">
      {parts.map((part) => (
        <Badge
          key={part.kind}
          variant={part.kind === "conflicted" ? "destructive" : "secondary"}
          data-count={part.kind}
        >
          {part.label}
        </Badge>
      ))}
    </span>
  )
}

function Where({ entry, mainPath }: { entry: LocationOverview | undefined; mainPath: string }) {
  if (entry === undefined)
    return <span className="text-xs text-muted-foreground">not checked out</span>
  const { location } = entry
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs">
      <PathLabel
        path={location.path}
        label={locationLabel(location, mainPath)}
        className={cn(location.prunable !== null && "line-through")}
      />
      {location.prunable !== null && <Badge variant="outline">directory missing</Badge>}
      {location.locked !== null && <Badge variant="outline">locked</Badge>}
    </span>
  )
}

function TaskTableRow({
  row,
  repository,
  now,
}: {
  row: TaskRow
  repository: Repository
  now: number
}) {
  const { branch, location } = row
  const against = branch.againstBase
  return (
    <TableRow
      data-task-row={branch.name}
      data-location-path={location?.location.path ?? ""}
      data-ahead={against?.ahead ?? ""}
      data-behind={against?.behind ?? ""}
      data-merged={against?.merged ?? ""}
      data-upstream={
        branch.upstream === null ? "" : `${branch.upstream.ahead},${branch.upstream.behind}`
      }
      data-counts={countsAttribute(location?.counts)}
    >
      <TableCell className="max-w-72">
        <div className="flex items-center gap-1.5">
          <Link
            to="/repos/$repoId/task"
            params={{ repoId: String(repository.id) }}
            search={{ branch: branch.name }}
            className="truncate font-medium hover:underline"
            data-task-link={branch.name}
          >
            {branch.name}
          </Link>
          {row.isBase && <Badge variant="outline">base</Badge>}
        </div>
        <div className="truncate text-xs text-muted-foreground" title={branch.tipSubject}>
          {branch.tipSubject}
        </div>
      </TableCell>
      <TableCell className="max-w-48">
        <Where entry={location} mainPath={repository.path} />
      </TableCell>
      <TableCell>
        <LocationCounts entry={location} />
      </TableCell>
      <TableCell className="text-xs">
        <div data-against-base>{row.isBase ? "" : describeAgainstBase(against)}</div>
        <div className="text-muted-foreground" title={branch.upstream?.name}>
          {describeUpstream(branch.upstream)}
        </div>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground" title={shortId(branch.tip)}>
        {relativeTime(branch.tipTime, now)}
      </TableCell>
      <TableCell>
        <TaskStatusSelect repositoryId={repository.id} branch={branch.name} note={row.note} />
      </TableCell>
      <TableCell className="min-w-48">
        <TaskDescriptionInput repositoryId={repository.id} branch={branch.name} note={row.note} />
      </TableCell>
    </TableRow>
  )
}

function OtherLocations({
  locations,
  repository,
}: {
  locations: ReadonlyArray<LocationOverview>
  repository: Repository
}) {
  if (locations.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">Other checkouts</h2>
      <p className="text-xs text-muted-foreground">
        Checkouts that are not on a branch of the list: a detached HEAD, a bare repository, or a
        branch with no commits yet.
      </p>
      <Table>
        <TableBody>
          {locations.map((entry) => (
            <TableRow
              key={entry.location.path}
              data-location-row={entry.location.path}
              data-counts={countsAttribute(entry.counts)}
              data-detached={entry.location.detached}
            >
              <TableCell className="max-w-72">
                <Link
                  to="/repos/$repoId/task"
                  params={{ repoId: String(repository.id) }}
                  search={{ location: entry.location.path }}
                  className="font-medium hover:underline"
                >
                  {locationLabel(entry.location, repository.path)}
                </Link>
                <div className="flex min-w-0 text-xs text-muted-foreground">
                  <PathLabel path={entry.location.path} form="tail" />
                </div>
              </TableCell>
              <TableCell className="text-xs">
                {entry.location.detached
                  ? `detached at ${shortId(entry.location.head)}`
                  : entry.location.bare
                    ? "bare"
                    : `on ${entry.location.branch ?? "?"} (no commits yet)`}
              </TableCell>
              <TableCell>
                <LocationCounts entry={entry} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  )
}

function LoadingTable() {
  return (
    <div className="flex flex-col gap-2 p-4" data-state="loading">
      {[0, 1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-9" />
      ))}
    </div>
  )
}

export function MissingRepository({ repository }: { repository: Repository }) {
  return (
    <div className="p-4" data-state="missing">
      <Alert>
        <AlertTitle>{repository.name} is missing</AlertTitle>
        <AlertDescription>
          <span>
            There is no folder at <PathLabel path={repository.path} /> any more. Put it back, or
            archive the repository from the sidebar.
          </span>
        </AlertDescription>
      </Alert>
    </div>
  )
}

/** An archived repository is not read from git; its page only points to the archive. */
export function ArchivedRepository({ repository }: { repository: Repository }) {
  return (
    <div className="p-4" data-state="archived">
      <Alert>
        <AlertTitle>{repository.name} is archived</AlertTitle>
        <AlertDescription>
          <span>
            Restore it from the{" "}
            <Link to="/archive" className="underline">
              archive
            </Link>{" "}
            to see its tasks again.
          </span>
        </AlertDescription>
      </Alert>
    </div>
  )
}

/** The tasks of one repository: one row per branch, and the checkouts no row owns. */
export function TaskList({ repositoryId }: { repositoryId: number }) {
  const overview = useOverview(repositoryId)
  const notes = useTaskNotes(repositoryId)
  const now = useNow()
  const list = useMemo(
    () =>
      overview.data === undefined ? undefined : buildTaskList(overview.data, notes.data ?? []),
    [overview.data, notes.data]
  )

  if (overview.isPending) return <LoadingTable />
  if (overview.isError || list === undefined)
    return (
      <div className="p-4" data-state="error">
        <Alert variant="destructive">
          <AlertTitle>Could not read this repository</AlertTitle>
          <AlertDescription>{messageOf(overview.error)}</AlertDescription>
        </Alert>
      </div>
    )
  const { repository, base } = overview.data
  if (repository.archivedAt !== null) return <ArchivedRepository repository={repository} />
  if (repository.missing) return <MissingRepository repository={repository} />

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto" data-state="ready">
      <header className="flex items-center gap-3 border-b px-4 py-2">
        <div className="min-w-0">
          <h1 className="truncate text-sm font-medium">{repository.name}</h1>
          <p className="flex min-w-0 text-xs whitespace-pre text-muted-foreground">
            <PathLabel path={repository.path} form="tail" />
            {base === null ? " · no base branch" : ` · compared with ${base.name}`}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto"
          disabled={overview.isFetching}
          onClick={() => {
            void overview.refetch()
          }}
        >
          <RefreshCwIcon className={cn(overview.isFetching && "animate-spin")} />
          Refresh
        </Button>
      </header>
      <div className="flex flex-col gap-6 p-4">
        {notes.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not read the notes on these tasks</AlertTitle>
            <AlertDescription>{messageOf(notes.error)}</AlertDescription>
          </Alert>
        )}
        {list.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-state="empty">
            This repository has no branches with commits yet.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Task</TableHead>
                <TableHead>Checked out</TableHead>
                <TableHead>Uncommitted</TableHead>
                <TableHead>Commits</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Note</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((row) => (
                <TaskTableRow key={row.branch.name} row={row} repository={repository} now={now} />
              ))}
            </TableBody>
          </Table>
        )}
        <OtherLocations locations={list.otherLocations} repository={repository} />
      </div>
    </div>
  )
}
