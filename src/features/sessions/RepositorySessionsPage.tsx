import { Link } from "@tanstack/react-router"
import type * as React from "react"
import { useMemo, useState } from "react"

import { ErrorNotice } from "@/components/error-notice"
import { ArrowLeftIcon, ChatBotIcon, CodeBranchIcon, FolderIcon } from "@/components/icons"
import { InfoTip } from "@/components/info-tip"
import { EmptyState, ListCard, PageView, ROW, TopBar } from "@/components/page"
import { announce } from "@/components/status-pill"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Segmented } from "@/components/ui/segmented"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { messageOf } from "@/features/diff/load"
import { PathLabel } from "@/features/paths/PathLabel"
import { useOverview } from "@/features/repos/queries"
import {
  type GroupItem,
  type ListItem,
  type SessionView,
  branchesBySession,
  listItems,
  sessionCount,
  shapeKey,
} from "@/features/sessions/model"
import { MoveSessionDialog } from "@/features/sessions/MoveSessionDialog"
import { useBindSession, useSessionList } from "@/features/sessions/queries"
import {
  GROUP_ROW_HEIGHT,
  SESSION_ROW_HEIGHT,
  SessionFolder,
  SessionRow,
  TimeAgo,
} from "@/features/sessions/SessionBits"
import { VirtualList } from "@/features/sessions/VirtualList"
import { locationLabel } from "@/features/tasks/model"
import { ArchivedRepository, MissingRepository, RepositoryError } from "@/features/tasks/TaskList"
import { useNow } from "@/features/tasks/use-now"
import type { Location } from "@/lib/bindings/Location"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"
import { cn } from "@/lib/utils"

const WHY: Partial<Record<GroupItem["group"], string>> = {
  none: "Sessions that recorded no branch to go by: none at all, a detached checkout, or GitButler's workspace branch. Move one to a task from its menu.",
  elsewhere:
    "Sessions whose folder is in no checkout git lists now: a worktree since removed, a folder since deleted, or a session moved here by hand from elsewhere.",
}

/** A group's head: the task (to its page), the gone branch, or the checkout; count and time. */
function GroupHead({
  item,
  repositoryId,
  locations,
  now,
  style,
  first,
}: {
  item: GroupItem
  repositoryId: number
  locations: ReadonlyArray<Location>
  now: number
  style: React.CSSProperties
  first: boolean
}) {
  const location =
    item.group === "location"
      ? locations.find((candidate) => candidate.path === item.groupKey)
      : undefined
  return (
    <div
      style={{ ...style, height: GROUP_ROW_HEIGHT }}
      className={cn(
        "flex items-center gap-2 border-line-2 bg-card-2 pr-3 pl-3.5 text-xs",
        !first && "border-t"
      )}
      data-session-group={item.groupKey}
      data-group-kind={item.group}
      data-group-count={item.count}
      data-scroll-key={item.key}
    >
      {item.group === "location" || item.group === "elsewhere" ? (
        <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <CodeBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold text-fg">
        {item.group === "task" ? (
          <Link
            to="/repos/$repoId/task"
            params={{ repoId: String(repositoryId) }}
            search={{ branch: item.groupKey }}
            className="min-w-0 truncate rounded-xs decoration-faint underline-offset-[3px] outline-none hover:underline focus-visible:outline-2 focus-visible:outline-tint"
          >
            {item.groupKey}
          </Link>
        ) : item.group === "gone" ? (
          <>
            <span className="min-w-0 truncate text-fg-2">{item.groupKey}</span>
            <Tooltip>
              <TooltipTrigger render={<Badge variant="secondary" data-badge="branch-gone" />}>
                gone
              </TooltipTrigger>
              <TooltipContent>No branch is called that any more.</TooltipContent>
            </Tooltip>
          </>
        ) : item.group === "location" ? (
          <>
            <PathLabel
              path={item.groupKey}
              label={location === undefined ? undefined : locationLabel(location)}
            />
            {location?.branch !== null && location?.branch !== undefined && (
              <span className="min-w-0 truncate font-normal text-muted-foreground">
                on {location.branch}
              </span>
            )}
          </>
        ) : (
          <>
            <span>{item.group === "none" ? "No task" : "In no checkout now"}</span>
            <InfoTip>{WHY[item.group]}</InfoTip>
          </>
        )}
      </span>
      <span className="shrink-0 text-cap text-muted-foreground tabular-nums">
        {sessionCount(item.count)}
      </span>
      <TimeAgo
        ms={item.lastActiveAt}
        now={now}
        className="w-16 text-right text-cap text-muted-foreground"
      />
    </div>
  )
}

/** The branches a session worked on, for a row listed by checkout. */
function Branches({ names }: { names: ReadonlyArray<string> | undefined }) {
  if (names === undefined || names.length === 0) return <span className="text-faint">no task</span>
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="min-w-0 truncate" data-session-branches />}>
        {names.join(", ")}
      </TooltipTrigger>
      <TooltipContent className="max-w-96 break-all whitespace-normal">
        {names.join(", ")}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Every session of a repository, by task (with the two kinds left over: sessions with no
 * usable branch, and branches that are gone) or by checkout, so that any session can be moved
 * to a task from here. Only the rows in view are in the page.
 */
export function RepositorySessionsPage({
  repositoryId,
  view,
  onView,
}: {
  repositoryId: number
  view: SessionView
  onView: (view: SessionView) => void
}) {
  const overview = useOverview(repositoryId)
  const now = useNow()
  const shape = overview.data === undefined ? undefined : shapeKey(overview.data)
  const list = useSessionList(repositoryId, shape)
  const bind = useBindSession(repositoryId)
  const [moving, setMoving] = useState<SessionInfo>()
  const items = useMemo(
    () => (list.data === undefined ? [] : listItems(list.data, view)),
    [list.data, view]
  )
  const branchesOf = useMemo(
    () =>
      list.data === undefined ? new Map<number, Array<string>>() : branchesBySession(list.data),
    [list.data]
  )
  const locations = useMemo(
    () => overview.data?.locations.map((entry) => entry.location) ?? [],
    [overview.data]
  )
  const branches = useMemo(
    () => overview.data?.branches.map((branch) => branch.name) ?? [],
    [overview.data]
  )

  if (overview.isPending)
    return (
      <div className="flex flex-col gap-3 p-4" data-state="loading">
        <Skeleton className="h-5 w-80" />
        <Skeleton className="h-64" />
      </div>
    )
  if (overview.isError)
    return <RepositoryError repositoryId={repositoryId} error={overview.error} />
  const { repository } = overview.data
  if (repository.archivedAt !== null) return <ArchivedRepository repository={repository} />
  if (repository.missing) return <MissingRepository repository={repository} />

  const data = list.data
  const views = [
    { value: "tasks", label: "By task" },
    { value: "none", label: `No task · ${data?.withoutTask.count ?? 0}` },
    { value: "gone", label: `Gone branches · ${data?.goneBranches.length ?? 0}` },
    { value: "locations", label: "By checkout" },
  ] as const satisfies ReadonlyArray<{ value: SessionView; label: string }>

  const render = (item: ListItem, style: React.CSSProperties, index: number) =>
    item.kind === "group" ? (
      <GroupHead
        key={item.key}
        item={item}
        repositoryId={repository.id}
        locations={locations}
        now={now}
        style={style}
        first={index === 0}
      />
    ) : (
      <SessionRow
        key={item.key}
        info={item.info}
        lastAt={item.entry.lastAt}
        startedAt={item.info.startedAt}
        now={now}
        locations={locations}
        style={style}
        first={false}
        scrollKey={item.key}
        group={`${item.group}:${item.groupKey}`}
        aside={
          item.group === "location" || item.group === "elsewhere" ? (
            <Branches names={branchesOf.get(item.index)} />
          ) : (
            <SessionFolder info={item.info} locations={locations} className="text-xs" />
          )
        }
        onMove={() => setMoving(item.info)}
        onPutBack={() => {
          bind.mutate(
            { session: item.info.key, branch: null },
            { onSuccess: () => announce("Put back: placed by its folders and branches again") }
          )
        }}
      />
    )

  return (
    <>
      <TopBar
        className="pl-2.5"
        actions={
          <>
            <InfoTip>
              Sessions are matched to tasks by the folder they ran in and the branch they recorded,
              each time this is shown; a session moved by hand stays where it was put. What a
              session said is never read.
            </InfoTip>
            <Segmented
              label="List the sessions"
              value={view}
              options={views}
              onChange={onView}
              className="ml-1.5"
              data-session-view=""
            />
          </>
        }
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                to="/repos/$repoId"
                params={{ repoId: String(repository.id) }}
                aria-label="Back to the task list"
                data-action="back"
                data-back
                className={buttonVariants({ variant: "ghost", size: "icon" })}
              />
            }
          >
            <ArrowLeftIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom">Back to tasks</TooltipContent>
        </Tooltip>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
          <Link
            to="/repos/$repoId"
            params={{ repoId: String(repository.id) }}
            className="max-w-48 shrink-0 truncate rounded-xs text-muted-foreground outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-tint"
          >
            {repository.name}
          </Link>
          <span className="text-faint">/</span>
          <h1 className="shrink-0 font-semibold">Sessions</h1>
          {data !== undefined && (
            <span className="text-xs text-muted-foreground tabular-nums" data-session-total>
              {data.total}
            </span>
          )}
        </nav>
      </TopBar>
      {/* A view of its own per way of listing: each is left and come back to on its own. */}
      <PageView
        key={view}
        data-page="sessions"
        data-state={
          list.isPending
            ? "loading"
            : list.isError
              ? "error"
              : items.length === 0
                ? "empty"
                : "ready"
        }
        data-view={view}
      >
        {list.isPending ? (
          <ListCard>
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className={ROW}>
                <Skeleton className="h-4 w-6" />
                <Skeleton className="h-3.5 w-64" />
                <Skeleton className="ml-auto h-3.5 w-16" />
              </div>
            ))}
          </ListCard>
        ) : list.isError ? (
          <ErrorNotice
            title="Could not read the sessions"
            message={messageOf(list.error)}
            paths={[repository.path]}
          />
        ) : items.length === 0 ? (
          <EmptyState data-state="empty" icon={<ChatBotIcon />} title={EMPTY[view]}>
            {view === "tasks" || view === "locations"
              ? "Sessions of Claude Code, Claude Code Desktop and Codex show here once a scan has found them (Settings has Scan now)."
              : undefined}
          </EmptyState>
        ) : (
          <ListCard className="overflow-hidden">
            <VirtualList
              remember
              items={items}
              size={(item) => (item.kind === "group" ? GROUP_ROW_HEIGHT : SESSION_ROW_HEIGHT)}
              render={render}
              data-session-list={view}
              data-session-total={items.length}
            />
          </ListCard>
        )}
      </PageView>
      <MoveSessionDialog
        session={moving}
        repositoryId={repository.id}
        branches={branches}
        now={now}
        onClose={() => setMoving(undefined)}
      />
    </>
  )
}

const EMPTY: Record<SessionView, string> = {
  tasks: "No sessions on a task of this repository yet",
  none: "Every session here has a task",
  gone: "No sessions on branches that are gone",
  locations: "No sessions in a checkout of this repository yet",
}
