import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { useMemo, useState } from "react"
import { Trans, useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import {
  ArchiveIcon,
  ChatBotIcon,
  CloneIcon,
  CodeBranchIcon,
  FileContentIcon,
  FolderIcon,
  FolderXmarkIcon,
  RefreshClockwiseIcon,
  SidebarRightIcon,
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
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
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
import { pushPull } from "@/features/operations/model"
import { OperationItems } from "@/features/operations/OperationItems"
import { PullRequestMark } from "@/features/operations/PullRequestMark"
import { refreshPullRequests, usePullRequests } from "@/features/operations/queries"
import { FetchButton, PullRequestsNote } from "@/features/operations/RepositoryBits"
import { PathLabel, PathTooltip } from "@/features/paths/PathLabel"
import {
  useOverview,
  useRepositories,
  useSetTaskNote,
  useTaskNotes,
} from "@/features/repos/queries"
import { type SessionTarget, groupFor, shapeKey } from "@/features/sessions/model"
import { useSessionCounts } from "@/features/sessions/queries"
import { SessionCount } from "@/features/sessions/SessionBits"
import { SessionsDrawer } from "@/features/sessions/SessionsDrawer"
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
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"
import type { TaskStatus } from "@/lib/bindings/TaskStatus"
import { cn } from "@/lib/utils"

const NO_STATUS = "none"

/** The status submenu of a task's menu: the statuses as radio items, saved on pick. */
function StatusSubmenu({ row, repositoryId }: { row: TaskRow; repositoryId: number }) {
  const { t } = useTranslation()
  const save = useSetTaskNote(repositoryId, row.branch.name)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-action="task-status">
        <StatusMark status={row.note?.status ?? null} />
        {t("tasks.status.title")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={row.note?.status ?? NO_STATUS}
          onValueChange={(value: TaskStatus | typeof NO_STATUS) => {
            save.mutate({ status: value === NO_STATUS ? null : value })
          }}
        >
          {[{ value: NO_STATUS, label: statusLabel(null) } as const, ...TASK_STATUSES].map(
            (item) => (
              <DropdownMenuRadioItem key={item.value} value={item.value} closeOnClick>
                <StatusMark status={item.value === NO_STATUS ? null : item.value} />
                {item.label}
              </DropdownMenuRadioItem>
            )
          )}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/**
 * The column of session counts, when the repository has any sessions at all: a repository
 * without them keeps the list as it was.
 */
// Wide enough for "12 · 59 min ago": a count cut short says nothing.
const SESSIONS_COLUMN = "flex w-36 shrink-0 justify-end"

/**
 * One task: its status, its name (details on hover), its sessions, where it is, what changed;
 * the rest in its menu.
 */
function TaskListRow({
  row,
  repository,
  baseName,
  into,
  onGitHub,
  now,
  sessions,
  showSessions,
  onDetails,
  onSessions,
}: {
  row: TaskRow
  repository: Repository
  baseName: string | undefined
  /** The local branch a merge goes into. */
  into: string | undefined
  /** Whether the repository is on GitHub, once known. */
  onGitHub: boolean | undefined
  now: number
  /** The sessions that worked on it (counts only). */
  sessions: SessionGroup | undefined
  /** Whether the list has a column for sessions. */
  showSessions: boolean
  onDetails: () => void
  onSessions: () => void
}) {
  const { t } = useTranslation()
  const { branch, location } = row
  const against = branch.againstBase
  const status = row.note?.status ?? null
  const apart = pushPull(branch.upstream)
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
        <FileContentIcon />
        {t("tasks.menu.openChanges")}
      </DropdownMenuItem>
      <DropdownMenuItem data-action="task-details" onClick={onDetails}>
        <SidebarRightIcon />
        {t("tasks.menu.details")}
      </DropdownMenuItem>
      {sessions !== undefined && sessions.count > 0 && (
        <DropdownMenuItem data-action="task-sessions" onClick={onSessions}>
          <ChatBotIcon />
          {t("tasks.menu.sessions")}
        </DropdownMenuItem>
      )}
      <StatusSubmenu row={row} repositoryId={repository.id} />
      <DropdownMenuSeparator />
      <OperationItems
        repositoryId={repository.id}
        branch={branch.name}
        into={into}
        pullRequest={branch.pullRequest}
        onGitHub={onGitHub}
      />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-action="copy-branch"
        onClick={() => {
          void copyAndSay(
            branch.name,
            t("tasks.menu.branchCopied"),
            t("tasks.menu.branchNotCopied")
          )
        }}
      >
        <CloneIcon />
        {t("tasks.menu.copyBranch")}
      </DropdownMenuItem>
      {location !== undefined && (
        <DropdownMenuItem
          data-action="copy-location-path"
          onClick={() => {
            void copyAndSay(
              location.location.path,
              t("common.copy.pathCopied"),
              t("common.copy.pathNotCopied")
            )
          }}
        >
          <CloneIcon />
          {t("common.menu.copyPath")}
        </DropdownMenuItem>
      )}
    </>
  )
  return (
    <MenuRow
      label={t("common.row.actions", { name: branch.name })}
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
          data-merged-by={against?.mergedBy ?? ""}
          data-push-pull={apart === null ? "" : `${apart.ahead},${apart.behind}`}
          data-own-upstream={branch.upstream?.ownName ?? ""}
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
        <TaskLink
          row={row}
          repositoryId={repository.id}
          baseName={baseName}
          now={now}
          sessions={sessions}
        />
        {row.isBase && <Badge variant="secondary">{t("tasks.row.base")}</Badge>}
        {!row.isBase && against?.merged === true && (
          <Badge variant="ok" data-against-base>
            {t("tasks.row.merged")}
          </Badge>
        )}
        {branch.pullRequest !== null && (
          <PullRequestMark repositoryId={repository.id} pull={branch.pullRequest} />
        )}
        {apart !== null && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  data-push-pull-mark
                  className="flex shrink-0 items-center gap-1 text-cap text-muted-foreground tabular-nums"
                />
              }
            >
              {apart.ahead > 0 && <span>↑{apart.ahead}</span>}
              {apart.behind > 0 && <span>↓{apart.behind}</span>}
            </TooltipTrigger>
            <TooltipContent>
              {apart.ahead > 0 && apart.behind > 0
                ? t("tasks.upstream.pushAndPull", apart)
                : apart.ahead > 0
                  ? t("tasks.upstream.toPush", apart)
                  : apart.behind > 0
                    ? t("tasks.upstream.toPull", apart)
                    : ""}{" "}
              · {branch.upstream?.name}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {showSessions && (
        <div className={SESSIONS_COLUMN}>
          <SessionCount group={sessions} now={now} onOpen={onSessions} />
        </div>
      )}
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
  now,
  sessions,
  showSessions,
  onSessions,
}: {
  entry: LocationOverview
  repository: Repository
  now: number
  /** The sessions that ran in it (counts only). */
  sessions: SessionGroup | undefined
  showSessions: boolean
  onSessions: () => void
}) {
  const { t } = useTranslation()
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
        <FileContentIcon />
        {t("tasks.menu.openChanges")}
      </DropdownMenuItem>
      <DropdownMenuItem
        data-action="copy-location-path"
        onClick={() => {
          void copyAndSay(
            location.path,
            t("common.copy.pathCopied"),
            t("common.copy.pathNotCopied")
          )
        }}
      >
        <CloneIcon />
        {t("common.menu.copyPath")}
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={t("common.row.actions", { name: locationLabel(location) })}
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
            ? t("tasks.other.detached", { commit: shortId(location.head) })
            : location.bare
              ? t("tasks.other.bare")
              : t("tasks.other.unborn", { branch: location.branch ?? "?" })}
        </RowSub>
      </div>
      {showSessions && (
        <div className={SESSIONS_COLUMN}>
          <SessionCount group={sessions} now={now} onOpen={onSessions} />
        </div>
      )}
      <div className="flex w-28 shrink-0 justify-end">
        <ChangesSummary entry={entry} />
      </div>
    </MenuRow>
  )
}

function LoadingList() {
  const { t } = useTranslation()
  return (
    <PageView data-state="loading">
      <SectionHead label={t("tasks.list.title")} />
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
  const { t } = useTranslation()
  return (
    <>
      <TopBar>
        <RepositoryTitle repository={repository} />
      </TopBar>
      <PageView>
        <EmptyState
          data-state="missing"
          icon={<FolderXmarkIcon />}
          title={t("tasks.repository.missing", { name: repository.name })}
          className="mt-2 border-solid bg-card"
        >
          <p>
            <Trans
              i18nKey="tasks.repository.missingHelp"
              components={{ path: <PathLabel path={repository.path} /> }}
            />
          </p>
        </EmptyState>
      </PageView>
    </>
  )
}

/** An archived repository is not read from git; its page only points to the archive. */
export function ArchivedRepository({ repository }: { repository: Repository }) {
  const { t } = useTranslation()
  return (
    <>
      <TopBar>
        <RepositoryTitle repository={repository} />
      </TopBar>
      <PageView>
        <EmptyState
          data-state="archived"
          icon={<ArchiveIcon />}
          title={t("tasks.repository.archived", { name: repository.name })}
          className="mt-2 border-solid bg-card"
        >
          <p>
            <Trans
              i18nKey="tasks.repository.archivedHelp"
              components={{
                archive: (
                  <Link to="/archive" className="text-tint underline-offset-2 hover:underline" />
                ),
              }}
            />
          </p>
        </EmptyState>
      </PageView>
    </>
  )
}

/** A repository page that could not be read: the top bar, and the error in one line. */
export function RepositoryError({ repositoryId, error }: { repositoryId: number; error: unknown }) {
  const { t } = useTranslation()
  // The overview failed, so the name comes from the list.
  const repository = useRepositories().data?.find((candidate) => candidate.id === repositoryId)
  return (
    <>
      <TopBar>
        {repository === undefined ? (
          <PageTitle>{t("tasks.repository.title")}</PageTitle>
        ) : (
          <RepositoryTitle repository={repository} />
        )}
      </TopBar>
      <PageView data-state="error">
        <ErrorNotice
          title={t("tasks.repository.unreadable")}
          message={messageOf(error)}
          paths={repository === undefined ? [] : [repository.path]}
          className="mt-2"
        />
      </PageView>
    </>
  )
}

/**
 * Sessions that are on no task of the list, one line under it: those with no usable branch,
 * and those on branches that are gone. Each opens the repository's sessions there.
 */
function SessionLeftovers({
  repositoryId,
  counts,
}: {
  repositoryId: number
  counts: RepositorySessions
}) {
  const { t } = useTranslation()
  const none = counts.withoutTask.count
  const gone = counts.goneBranches.length
  if (none === 0 && gone === 0) return null
  const link =
    "rounded-xs text-fg-2 underline decoration-faint underline-offset-[3px] outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-tint"
  return (
    <p
      className="mt-2 flex flex-wrap items-center gap-x-1.5 px-0.5 text-cap text-muted-foreground"
      data-session-leftovers={`${none},${gone}`}
    >
      <ChatBotIcon className="size-3 shrink-0" />
      <span>{t("tasks.leftovers.also")}</span>
      {none > 0 && (
        <Link
          to="/repos/$repoId/sessions"
          params={{ repoId: String(repositoryId) }}
          search={{ view: "none" }}
          className={link}
          data-action="sessions-no-task"
        >
          {t("tasks.leftovers.noTask", { count: none })}
        </Link>
      )}
      {none > 0 && gone > 0 && <span>·</span>}
      {gone > 0 && (
        <Link
          to="/repos/$repoId/sessions"
          params={{ repoId: String(repositoryId) }}
          search={{ view: "gone" }}
          className={link}
          data-action="sessions-gone"
        >
          {t("tasks.leftovers.gone", { count: gone })}
        </Link>
      )}
    </p>
  )
}

/** The tasks of one repository: one row per branch, and the checkouts no row owns. */
export function TaskList({ repositoryId }: { repositoryId: number }) {
  const { t } = useTranslation()
  const overview = useOverview(repositoryId)
  // Only for a repository in the list whose folder is there (see `usePullRequests`).
  const pulls = usePullRequests(
    repositoryId,
    overview.data !== undefined &&
      overview.data.repository.archivedAt === null &&
      !overview.data.repository.missing
  )
  const client = useQueryClient()
  const notes = useTaskNotes(repositoryId)
  const now = useNow()
  const [details, setDetails] = useState<string>()
  const [sessionsOf, setSessionsOf] = useState<SessionTarget>()
  const list = useMemo(
    () =>
      overview.data === undefined ? undefined : buildTaskList(overview.data, notes.data ?? []),
    [overview.data, notes.data]
  )
  const counts = useSessionCounts(
    repositoryId,
    overview.data === undefined ? undefined : shapeKey(overview.data)
  )
  const showSessions = (counts.data?.total ?? 0) > 0
  // By branch, once per answer: a list can have hundreds of rows and of groups.
  const taskSessions = useMemo(
    () => new Map(counts.data?.tasks.map((group) => [group.key, group] as const)),
    [counts.data]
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
          <>
            <FetchButton repositoryId={repository.id} />
            {counts.data !== undefined && counts.data.total > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Link
                      to="/repos/$repoId/sessions"
                      params={{ repoId: String(repository.id) }}
                      search={{ view: "tasks" }}
                      className={buttonVariants({ variant: "ghost", size: "sm" })}
                      data-action="open-sessions"
                      data-session-total={counts.data.total}
                    />
                  }
                >
                  <ChatBotIcon />
                  {t("sessions.page.title")}
                  <span className="text-muted-foreground tabular-nums">{counts.data.total}</span>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {t("tasks.list.allSessions", { repository: repository.name })}
                </TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("tasks.list.refresh")}
                    data-action="refresh"
                    disabled={overview.isFetching}
                    onClick={() => {
                      void overview.refetch()
                      void refreshPullRequests(client, repository.id, "manual")
                    }}
                  />
                }
              >
                <RefreshClockwiseIcon className={cn(overview.isFetching && "animate-spin")} />
              </TooltipTrigger>
              <TooltipContent side="bottom">{t("tasks.list.refresh")}</TooltipContent>
            </Tooltip>
          </>
        }
      >
        <RepositoryTitle repository={repository} />
        <span className="flex min-w-0 shrink items-center gap-1 truncate text-xs text-muted-foreground">
          <CodeBranchIcon className="size-3 shrink-0" />
          <span className="truncate">
            {base === null
              ? t("tasks.list.noBase")
              : t("tasks.list.comparedWith", { base: base.name })}
          </span>
        </span>
        <PullRequestsNote read={pulls.data} />
      </TopBar>
      <PageView data-state="ready">
        {notes.isError && (
          <ErrorNotice
            title={t("tasks.list.notesUnreadable")}
            message={messageOf(notes.error)}
            paths={knownPaths}
            className="mb-2"
          />
        )}
        <SectionHead label={t("tasks.list.title")} count={list.rows.length} />
        {list.rows.length === 0 ? (
          <EmptyState data-state="empty" icon={<CodeBranchIcon />} title={t("tasks.list.empty")}>
            {t("tasks.list.emptyHelp")}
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
                  into={base?.branchName}
                  onGitHub={pulls.data === undefined ? undefined : pulls.data.github !== null}
                  now={now}
                  sessions={taskSessions.get(row.branch.name)}
                  showSessions={showSessions}
                  onDetails={() => setDetails(row.branch.name)}
                  onSessions={() => setSessionsOf({ kind: "task", branch: row.branch.name })}
                />
              ))}
            </ul>
          </ListCard>
        )}
        {counts.data !== undefined && (
          <SessionLeftovers repositoryId={repository.id} counts={counts.data} />
        )}
        {list.otherLocations.length > 0 && (
          <>
            <SectionHead
              label={t("tasks.other.title")}
              count={list.otherLocations.length}
              className="mt-4"
            >
              <InfoTip>{t("tasks.other.help")}</InfoTip>
            </SectionHead>
            <ListCard>
              <ul>
                {list.otherLocations.map((entry) => (
                  <OtherLocationRow
                    key={entry.location.path}
                    entry={entry}
                    repository={repository}
                    now={now}
                    sessions={groupFor(counts.data, {
                      kind: "location",
                      path: entry.location.path,
                    })}
                    showSessions={showSessions}
                    onSessions={() =>
                      setSessionsOf({ kind: "location", path: entry.location.path })
                    }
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
        sessions={details === undefined ? undefined : taskSessions.get(details)}
        onClose={() => setDetails(undefined)}
      />
      <SessionsDrawer
        target={sessionsOf}
        overview={overview.data}
        now={now}
        onClose={() => setSessionsOf(undefined)}
      />
    </>
  )
}
