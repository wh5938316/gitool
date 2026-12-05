import { Link } from "@tanstack/react-router"
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef } from "react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useDocumentColorScheme } from "@/features/diff/color-scheme"
import { DiffView } from "@/features/diff/DiffView"
import { messageOf } from "@/features/diff/load"
import type { DiffViewHandle } from "@/features/diff/session"
import { type DiffSource, sourceKey } from "@/features/diff/source"
import { useLocationStatus, useOverview, useTaskNotes } from "@/features/repos/queries"
import { detailDiffView } from "@/features/tasks/detail-probe"
import {
  buildTaskList,
  describeAgainstBase,
  describeUpstream,
  findTask,
  locationLabel,
  shortId,
} from "@/features/tasks/model"
import { ArchivedRepository, LocationCounts, MissingRepository } from "@/features/tasks/TaskList"
import { TaskDescriptionInput, TaskStatusSelect } from "@/features/tasks/TaskNoteEditor"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"

export type DetailTab = "unstaged" | "staged" | "committed"
export const DETAIL_TABS: ReadonlyArray<DetailTab> = ["unstaged", "staged", "committed"]

type Props = {
  repositoryId: number
  /** The task, by branch name; or `location` for a checkout that is not on a branch. */
  branch: string | undefined
  location: string | undefined
  tab: DetailTab | undefined
  onTab: (tab: DetailTab) => void
}

type TabPlan = { tab: DetailTab; label: string; source: DiffSource; changes: number }

/**
 * Which diffs a task has: the uncommitted changes of its location (unstaged with
 * untracked files, and staged), when it is checked out somewhere with a working tree,
 * and what its branch committed since it left the base.
 */
function planTabs(
  overview: RepositoryOverview,
  branch: string | undefined,
  location: string | undefined
) {
  const list = buildTaskList(overview, [])
  const found = findTask(list, branch, location)
  const tabs: Array<TabPlan> = []
  const entry = found.location
  if (entry !== undefined && entry.location.prunable === null && !entry.location.bare) {
    const counts = entry.counts
    const path = entry.location.path
    tabs.push(
      {
        tab: "unstaged",
        label: "Unstaged",
        source: { kind: "worktree", repo: path },
        changes: counts === null ? 0 : counts.unstaged + counts.untracked + counts.conflicted,
      },
      {
        tab: "staged",
        label: "Staged",
        source: { kind: "staged", repo: path },
        changes: counts?.staged ?? 0,
      }
    )
  }
  const row = found.row
  const base = overview.base
  if (row !== undefined && base !== null && !row.isBase && row.branch.againstBase !== null) {
    tabs.push({
      tab: "committed",
      label: `Committed vs ${base.name}`,
      source: {
        kind: "branch",
        repo: overview.repository.path,
        base: base.refName,
        branch: `refs/heads/${row.branch.name}`,
      },
      changes: row.branch.againstBase.ahead,
    })
  }
  return { found, tabs }
}

/**
 * One task: where it is checked out, its note, and its changes as diffs. Only one diff
 * view is mounted at a time (tabs), so there is one scroller and one set of items.
 */
export function TaskDetail({ repositoryId, branch, location, tab, onTab }: Props) {
  const overview = useOverview(repositoryId)
  const notes = useTaskNotes(repositoryId)
  const colorScheme = useDocumentColorScheme()
  const plan = useMemo(
    () => (overview.data === undefined ? undefined : planTabs(overview.data, branch, location)),
    [overview.data, branch, location]
  )
  const view = useRef<DiffViewHandle | null>(null)
  const onView = useCallback((handle: DiffViewHandle | null) => {
    if (handle === null) return undefined
    view.current = handle
    detailDiffView.set(handle)
    // On a tab switch the closing panel stays mounted for a frame (its exit animation),
    // so its view goes away after the new one arrived: forget only what is still it.
    return () => {
      if (view.current === handle) view.current = null
      if (detailDiffView.get() === handle) detailDiffView.set(null)
    }
  }, [])

  const entry = plan?.found.location
  const conflicted = (entry?.counts?.conflicted ?? 0) > 0
  const status = useLocationStatus(conflicted ? entry?.location.path : undefined)

  const active =
    plan?.tabs.find((candidate) => candidate.tab === tab) ??
    plan?.tabs.find((candidate) => candidate.changes > 0) ??
    plan?.tabs[0]
  // When a refetch (the window regained focus) shows the shown changes moved, the diff
  // reloads in place; switching tabs is a new view and needs no reload.
  const signature = `${JSON.stringify(entry?.counts ?? null)}|${plan?.found.row?.branch.tip ?? ""}|${overview.data?.base?.refName ?? ""}`
  const shown = useRef<{ key: string; signature: string } | undefined>(undefined)
  useEffect(() => {
    if (active === undefined) return
    const key = sourceKey(active.source)
    const previous = shown.current
    shown.current = { key, signature }
    if (previous?.key === key && previous.signature !== signature) void view.current?.reload()
  }, [active, signature])

  if (overview.isPending)
    return (
      <div className="flex flex-col gap-2 p-4" data-state="loading">
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-64" />
      </div>
    )
  if (overview.isError || plan === undefined)
    return (
      <div className="p-4" data-state="error">
        <Alert variant="destructive">
          <AlertTitle>Could not read this repository</AlertTitle>
          <AlertDescription>{messageOf(overview.error)}</AlertDescription>
        </Alert>
      </div>
    )
  const { repository } = overview.data
  if (repository.archivedAt !== null) return <ArchivedRepository repository={repository} />
  if (repository.missing) return <MissingRepository repository={repository} />
  const { row } = plan.found
  if ((branch !== undefined && row === undefined) || (branch === undefined && entry === undefined))
    return (
      <div className="p-4" data-state="not-found">
        <Alert>
          <AlertTitle>Not found</AlertTitle>
          <AlertDescription>
            {branch === undefined
              ? `No checkout of ${repository.name} is at ${location ?? "?"}.`
              : `${repository.name} has no branch called ${branch} any more.`}
          </AlertDescription>
        </Alert>
      </div>
    )
  const note = notes.data?.find((candidate) => candidate.branch === branch)

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-state="ready">
      <header className="flex flex-col gap-2 border-b px-4 py-2">
        <div className="flex items-center gap-2">
          <Link
            to="/repos/$repoId"
            params={{ repoId: String(repositoryId) }}
            aria-label="Back to the task list"
            className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
          >
            <ArrowLeftIcon />
          </Link>
          <h1 className="truncate text-sm font-medium">
            {row?.branch.name ??
              (entry === undefined ? "" : locationLabel(entry.location, repository.path))}
          </h1>
          {row?.isBase === true && <Badge variant="outline">base</Badge>}
          <span className="truncate text-xs text-muted-foreground">
            {entry === undefined
              ? "not checked out"
              : `${locationLabel(entry.location, repository.path)} · ${entry.location.path}`}
            {entry?.location.detached === true && ` · detached at ${shortId(entry.location.head)}`}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => {
              void overview.refetch()
              void view.current?.reload()
            }}
          >
            <RefreshCwIcon />
            Reload
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <LocationCounts entry={entry} />
          {row !== undefined && !row.isBase && (
            <span>{describeAgainstBase(row.branch.againstBase)}</span>
          )}
          {row !== undefined && (
            <span className="text-muted-foreground">{describeUpstream(row.branch.upstream)}</span>
          )}
          {row !== undefined && (
            <span className="flex min-w-80 flex-1 items-center gap-2">
              <TaskStatusSelect repositoryId={repositoryId} branch={row.branch.name} note={note} />
              <TaskDescriptionInput
                repositoryId={repositoryId}
                branch={row.branch.name}
                note={note}
                className="flex-1"
              />
            </span>
          )}
        </div>
        {conflicted && (
          <p className="text-xs text-destructive" data-conflicts>
            Merge conflicts in:{" "}
            {status.data?.conflicted.join(", ") ?? (status.isError ? messageOf(status.error) : "…")}
          </p>
        )}
      </header>
      {active === undefined ? (
        <p className="p-4 text-sm text-muted-foreground" data-state="no-diffs">
          {entry === undefined
            ? "Not checked out anywhere, and nothing committed apart from the base."
            : "This checkout has no working tree."}
        </p>
      ) : (
        <Tabs
          value={active.tab}
          onValueChange={(value: DetailTab) => onTab(value)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <TabsList className="mx-4 my-2">
            {plan.tabs.map((candidate) => (
              <TabsTrigger key={candidate.tab} value={candidate.tab} data-tab={candidate.tab}>
                {candidate.label}
                <Badge variant="secondary">{candidate.changes}</Badge>
              </TabsTrigger>
            ))}
          </TabsList>
          {plan.tabs.map((candidate) => (
            <TabsContent
              key={candidate.tab}
              value={candidate.tab}
              className="flex min-h-0 flex-1 border-t"
            >
              <DiffView
                ref={onView}
                source={candidate.source}
                colorScheme={colorScheme}
                className="flex-1"
              />
            </TabsContent>
          ))}
        </Tabs>
      )}
    </div>
  )
}
