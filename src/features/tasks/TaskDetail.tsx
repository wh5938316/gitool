import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import type { TFunction } from "i18next"
import { useCallback, useMemo, useRef, useState } from "react"
import { Trans, useTranslation } from "react-i18next"

import {
  ArrowLeftIcon,
  CloneIcon,
  MagnifierIcon,
  RefreshClockwiseIcon,
  SidebarRightIcon,
} from "@/components/icons"
import { EmptyState, PageView, TopBar } from "@/components/page"
import { RowMenuButton } from "@/components/row-menu"
import { Dot } from "@/components/status"
import { copyAndSay } from "@/components/status-pill"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CommitsTab } from "@/features/commits/CommitsTab"
import { type CommitsPlan, planCommits } from "@/features/commits/model"
import { useDocumentColorScheme } from "@/features/diff/color-scheme"
import { DiffView } from "@/features/diff/DiffView"
import { formatCount } from "@/features/diff/format"
import { messageOf } from "@/features/diff/load"
import type { DiffViewHandle } from "@/features/diff/session"
import type { DiffSource } from "@/features/diff/source"
import { OperationItems } from "@/features/operations/OperationItems"
import { PullRequestMark } from "@/features/operations/PullRequestMark"
import { refreshPullRequests, usePullRequests } from "@/features/operations/queries"
import { useLocationStatus, useOverview, useTaskNotes } from "@/features/repos/queries"
import { queryKeys } from "@/features/repos/query"
import { ScrollEnds } from "@/features/scroll/ScrollEnds"
import { type SessionTarget, groupFor, shapeKey } from "@/features/sessions/model"
import { useSessionCounts } from "@/features/sessions/queries"
import { SessionCount } from "@/features/sessions/SessionBits"
import { SessionsDrawer } from "@/features/sessions/SessionsDrawer"
import { useUncommitted } from "@/features/staging/queries"
import { UncommittedView } from "@/features/staging/UncommittedView"
import { detailDiffView } from "@/features/tasks/detail-probe"
import { buildTaskList, findTask, locationLabel, shortId } from "@/features/tasks/model"
import { ChangesSummary, Where } from "@/features/tasks/TaskBits"
import { TaskDrawer } from "@/features/tasks/TaskDrawer"
import { ArchivedRepository, MissingRepository, RepositoryError } from "@/features/tasks/TaskList"
import { TaskStatusSelect } from "@/features/tasks/TaskNoteEditor"
import { useNow } from "@/features/tasks/use-now"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"

export type DetailTab = "uncommitted" | "committed" | "commits"
export const DETAIL_TABS: ReadonlyArray<DetailTab> = ["uncommitted", "committed", "commits"]

type Props = {
  repositoryId: number
  /** The task, by branch name; or `location` for a checkout that is not on a branch. */
  branch: string | undefined
  location: string | undefined
  tab: DetailTab | undefined
  onTab: (tab: DetailTab) => void
  /** The commit shown in the Commits tab (its id, from the URL), over the list. */
  commit: string | undefined
  onCommit: (id: string | undefined) => void
}

type TabPlan =
  | {
      tab: "uncommitted"
      source: DiffSource
      /** The checkout whose index the ticks write. */
      folder: string
      /** Whether there is anything uncommitted, by the overview's counts (opens on it). */
      changes: number
    }
  | {
      tab: "committed"
      /** The base branch's name, for the tab's name. */
      base: string
      source: DiffSource
      changes: number
    }
  | { tab: "commits"; commits: CommitsPlan; changes: number | null }

/**
 * Which diffs a task has: the uncommitted changes of its location (HEAD against the files,
 * untracked ones included, each ticked as far as it is staged), when it is checked out
 * somewhere with a working tree, and what its branch committed since it left the base.
 */
function planTabs(
  overview: RepositoryOverview,
  branch: string | undefined,
  location: string | undefined
) {
  // Without notes: a note saved here must not rebuild the diffs' sources.
  const list = buildTaskList(overview, [])
  const found = findTask(list, branch, location)
  const tabs: Array<TabPlan> = []
  const entry = found.location
  if (entry !== undefined && entry.location.prunable === null && !entry.location.bare) {
    const counts = entry.counts
    const path = entry.location.path
    const repository = overview.repository.path
    tabs.push({
      tab: "uncommitted",
      source: { kind: "uncommitted", repo: path, repository },
      folder: path,
      changes:
        counts === null
          ? 0
          : counts.staged + counts.unstaged + counts.untracked + counts.conflicted,
    })
  }
  const row = found.row
  const base = overview.base
  if (row !== undefined && base !== null && !row.isBase && row.branch.againstBase !== null) {
    tabs.push({
      tab: "committed",
      base: base.name,
      source: {
        kind: "branch",
        repo: overview.repository.path,
        base: base.refName,
        branch: `refs/heads/${row.branch.name}`,
      },
      changes: row.branch.againstBase.ahead,
    })
  }
  // Every branch has a history: a task's own commits against the base, the base's own list.
  if (row !== undefined) {
    const commits = planCommits(overview, row)
    tabs.push({ tab: "commits", commits, changes: commits.ownCount })
  }
  return { found, tabs }
}

/**
 * A tab's name, read when drawn so that it follows a switch of language (the plan is kept
 * while the overview stays the same).
 */
function tabLabel(plan: TabPlan, t: TFunction): string {
  if (plan.tab === "uncommitted") return t("staging.tab.uncommitted")
  if (plan.tab === "committed") return t("tasks.detail.committed", { base: plan.base })
  return t("tasks.detail.commits")
}

/** The top bar of the task's page: the way back, where it is, and what acts on it. */
function DetailTopBar({
  repositoryId,
  repositoryName,
  title,
  isBase,
  actions,
  marks,
  backHere = true,
}: {
  repositoryId: number
  repositoryName: string
  title: string
  isBase: boolean
  actions?: React.ReactNode
  /** Shown after the title: the task's pull request. */
  marks?: React.ReactNode
  /**
   * Whether the arrow is what Escape, ⌘[ and the mouse's back button press (`data-back`); not
   * while a commit is open, whose own way back (to the list) comes first.
   */
  backHere?: boolean
}) {
  const { t } = useTranslation()
  return (
    <TopBar
      actions={actions}
      // 12px: the back button's box on the line the boxes below start on (the status, the tabs,
      // the changed-file lists' ticks), so its ground on hover neither sticks out nor sits in. The
      // arrow stays in the middle of its box, wherever that puts its ink.
      className="pl-3"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              to="/repos/$repoId"
              params={{ repoId: String(repositoryId) }}
              aria-label={t("sessions.page.backLabel")}
              data-action="back"
              data-back={backHere ? "" : undefined}
              className={buttonVariants({ variant: "ghost", size: "icon" })}
            />
          }
        >
          <ArrowLeftIcon />
        </TooltipTrigger>
        <TooltipContent side="bottom">{t("sessions.page.back")}</TooltipContent>
      </Tooltip>
      <nav
        aria-label={t("sessions.page.breadcrumb")}
        className="flex min-w-0 items-center gap-1.5 text-sm"
      >
        <Link
          to="/repos/$repoId"
          params={{ repoId: String(repositoryId) }}
          className="max-w-48 shrink-0 truncate rounded-xs text-muted-foreground hover:text-fg"
        >
          {repositoryName}
        </Link>
        <span className="text-faint">/</span>
        <h1 className="min-w-0 truncate font-semibold">
          <Tooltip>
            <TooltipTrigger render={<span />}>{title}</TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-[min(36rem,calc(100vw-2rem))] break-all">
              {title}
            </TooltipContent>
          </Tooltip>
        </h1>
        {isBase && <Badge variant="secondary">{t("tasks.row.base")}</Badge>}
        {marks}
      </nav>
    </TopBar>
  )
}

/**
 * One task: where it is checked out, its status and note, and its changes as diffs. Only
 * one diff view is mounted at a time (tabs), so there is one scroller and one set of items.
 */
export function TaskDetail({
  repositoryId,
  branch,
  location,
  tab,
  onTab,
  commit,
  onCommit,
}: Props) {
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
  const colorScheme = useDocumentColorScheme()
  const now = useNow()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [sessionsOpen, setSessionsOpen] = useState(false)
  const counts = useSessionCounts(
    repositoryId,
    overview.data === undefined ? undefined : shapeKey(overview.data)
  )
  const plan = useMemo(
    () => (overview.data === undefined ? undefined : planTabs(overview.data, branch, location)),
    [overview.data, branch, location]
  )
  const view = useRef<DiffViewHandle | null>(null)
  // The diff's own scroller, for the scroll capsule over it.
  const [diffScroller, setDiffScroller] = useState<HTMLElement | null>(null)
  const onView = useCallback((handle: DiffViewHandle | null) => {
    if (handle === null) return undefined
    view.current = handle
    detailDiffView.set(handle)
    setDiffScroller(handle.probe.scroller())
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
  // Asked as the page opens, for the Uncommitted tab's count: the files, each once, however
  // much of it is staged (the overview's counts would take a partly staged file twice).
  const uncommittedTab = plan?.tabs.find((candidate) => candidate.tab === "uncommitted")
  const uncommitted = useUncommitted(
    uncommittedTab?.tab === "uncommitted" ? uncommittedTab.folder : undefined
  )
  const uncommittedCount =
    uncommitted.data === undefined
      ? null
      : uncommitted.data.files.length + uncommitted.data.hidden.length

  // The Commits tab only when asked for (or when it is the only one): a task opens on its
  // changes as it always has.
  const active =
    plan?.tabs.find((candidate) => candidate.tab === tab) ??
    plan?.tabs.find((candidate) => candidate.tab !== "commits" && candidate.changes > 0) ??
    plan?.tabs[0]
  // The diff on screen follows the disk by itself: a change the file watcher reports for its
  // checkout (or a regained focus) has it compare fingerprints and reload in place only when
  // its content moved (see DiffSession.refreshIfChanged). Switching tabs is a new view.

  if (overview.isPending)
    return (
      // In 12px from the side, as the page it stands in for is (the facts and tabs below).
      <div className="flex flex-col gap-3 px-3 py-4" data-state="loading">
        <Skeleton className="h-5 w-80" />
        <Skeleton className="h-7 w-96" />
        <Skeleton className="h-64" />
      </div>
    )
  if (overview.isError || plan === undefined)
    return <RepositoryError repositoryId={repositoryId} error={overview.error} />
  const { repository } = overview.data
  if (repository.archivedAt !== null) return <ArchivedRepository repository={repository} />
  if (repository.missing) return <MissingRepository repository={repository} />
  const { row } = plan.found
  if ((branch !== undefined && row === undefined) || (branch === undefined && entry === undefined))
    return (
      <>
        <DetailTopBar
          repositoryId={repositoryId}
          repositoryName={repository.name}
          title={branch ?? t("tasks.detail.checkout")}
          isBase={false}
        />
        <PageView>
          <EmptyState
            data-state="not-found"
            icon={<MagnifierIcon />}
            title={t("tasks.detail.notFound")}
            className="mt-2 border-solid bg-card"
          >
            {branch === undefined
              ? t("tasks.detail.checkoutGone", { repository: repository.name })
              : t("tasks.detail.branchGone", { repository: repository.name, branch })}
          </EmptyState>
        </PageView>
      </>
    )
  const title = row?.branch.name ?? (entry === undefined ? "" : locationLabel(entry.location))
  const note = notes.data?.find((candidate) => candidate.branch === branch)
  const sessionTarget: SessionTarget | undefined =
    row !== undefined
      ? { kind: "task", branch: row.branch.name }
      : entry === undefined
        ? undefined
        : { kind: "location", path: entry.location.path }
  const sessions = sessionTarget === undefined ? undefined : groupFor(counts.data, sessionTarget)

  const menuItems = (
    <>
      {row !== undefined && (
        <>
          <OperationItems
            repositoryId={repositoryId}
            branch={row.branch.name}
            into={overview.data.base?.branchName}
            pullRequest={row.branch.pullRequest}
            onGitHub={pulls.data === undefined ? undefined : pulls.data.github !== null}
          />
          <DropdownMenuSeparator />
        </>
      )}
      {row !== undefined && (
        <DropdownMenuItem
          data-action="copy-branch"
          onClick={() => {
            void copyAndSay(
              row.branch.name,
              t("tasks.menu.branchCopied"),
              t("tasks.menu.branchNotCopied")
            )
          }}
        >
          <CloneIcon />
          {t("tasks.menu.copyBranch")}
        </DropdownMenuItem>
      )}
      {entry !== undefined && (
        <DropdownMenuItem
          data-action="copy-location-path"
          onClick={() => {
            void copyAndSay(
              entry.location.path,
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
    <div className="mp-view-fade flex min-h-0 flex-1 flex-col" data-state="ready">
      <DetailTopBar
        repositoryId={repositoryId}
        repositoryName={repository.name}
        title={title}
        isBase={row?.isBase === true}
        backHere={!(active?.tab === "commits" && commit !== undefined)}
        marks={
          row?.branch.pullRequest !== null && row?.branch.pullRequest !== undefined ? (
            <PullRequestMark repositoryId={repositoryId} pull={row.branch.pullRequest} />
          ) : undefined
        }
        actions={
          <>
            {row !== undefined && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t("tasks.detail.details")}
                      data-action="task-details"
                      onClick={() => setDetailsOpen(true)}
                    />
                  }
                >
                  <SidebarRightIcon />
                </TooltipTrigger>
                <TooltipContent side="bottom">{t("tasks.detail.details")}</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("tasks.detail.reload")}
                    data-action="reload"
                    onClick={() => {
                      void overview.refetch()
                      void view.current?.reload()
                      // The Commits tab reads its lists and commit again, moved or not.
                      void client.invalidateQueries({ queryKey: queryKeys.commits(repositoryId) })
                      void refreshPullRequests(client, repositoryId, "manual")
                    }}
                  />
                }
              >
                <RefreshClockwiseIcon
                  className={overview.isFetching ? "animate-spin" : undefined}
                />
              </TooltipTrigger>
              <TooltipContent side="bottom">{t("tasks.detail.reload")}</TooltipContent>
            </Tooltip>
            <RowMenuButton
              label={t("common.row.actions", { name: title })}
              items={menuItems}
              alwaysShown
            />
          </>
        }
      />
      <div
        // 12px in on both sides: the line the changed-file lists keep their boxes on (file-rows'
        // ROW_LAYOUT) and the commit bar under the tabs its ends on, so the status and the tabs
        // stand over the ticks.
        className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1.5 px-3 pb-2.5"
        data-task-facts
      >
        {row !== undefined && (
          <TaskStatusSelect repositoryId={repositoryId} branch={row.branch.name} note={note} />
        )}
        <Where entry={entry} className="max-w-60" />
        {entry?.location.detached === true && (
          <span className="text-xs text-muted-foreground">
            <Trans
              i18nKey="tasks.detail.detachedAt"
              components={{
                hash: <code className="text-cap">{shortId(entry.location.head)}</code>,
              }}
            />
          </span>
        )}
        <ChangesSummary entry={entry} />
        <SessionCount group={sessions} now={now} onOpen={() => setSessionsOpen(true)} />
        {row !== undefined && (
          <button
            type="button"
            data-note-text={row.branch.name}
            onClick={() => setDetailsOpen(true)}
            className="min-w-0 flex-1 basis-40 truncate rounded-xs text-left text-xs text-muted-foreground hover:text-fg"
          >
            {note !== undefined && note.description !== "" ? (
              note.description
            ) : (
              <span className="text-faint">{t("tasks.detail.addNote")}</span>
            )}
          </button>
        )}
      </div>
      {conflicted && (
        <p
          // On the facts' and the tabs' line, 12px in (see the facts above).
          className="mx-3 mb-2.5 flex min-w-0 items-center gap-2 rounded-lg bg-err-soft px-2.5 py-1.5 text-xs text-err"
          data-conflicts
        >
          <Dot tone="err" label={t("tasks.changes.conflictsLabel")} />
          <span className="shrink-0 font-medium">{t("tasks.detail.conflictsIn")}</span>
          <span className="min-w-0 truncate">
            {status.data?.conflicted.join(t("common.list.separator")) ??
              (status.isError ? messageOf(status.error) : "…")}
          </span>
        </p>
      )}
      {active === undefined ? (
        // On the facts' line, 12px in (see the facts above).
        <div className="border-t border-line px-3 py-6">
          <p className="text-sm text-muted-foreground" data-state="no-diffs">
            {entry === undefined ? t("tasks.detail.noDiffs") : t("tasks.detail.noWorkingTree")}
          </p>
        </div>
      ) : (
        <Tabs
          value={active.tab}
          onValueChange={(value: DetailTab) => onTab(value)}
          className="min-h-0 flex-1"
        >
          {/* On the facts' line, 12px in, over the list's boxes (see the facts above). */}
          <div className="px-3 pb-2.5" data-task-tabs>
            <TabsList>
              {plan.tabs.map((candidate) => {
                const count = candidate.tab === "uncommitted" ? uncommittedCount : candidate.changes
                return (
                  <TabsTrigger key={candidate.tab} value={candidate.tab} data-tab={candidate.tab}>
                    {tabLabel(candidate, t)}
                    {count !== null && (
                      <span className="text-cap font-normal text-muted-foreground tabular-nums">
                        {formatCount(count)}
                      </span>
                    )}
                  </TabsTrigger>
                )
              })}
            </TabsList>
          </div>
          {plan.tabs.map((candidate) => (
            <TabsContent
              key={candidate.tab}
              value={candidate.tab}
              className="relative flex min-h-0 flex-1 border-t border-line"
            >
              {candidate.tab === "commits" ? (
                <CommitsTab
                  // A task's own: nothing read for another (its pages kept on screen while
                  // the next are read, its earlier history shown) carries over.
                  key={`${repositoryId}\u0000${candidate.commits.branch}`}
                  repositoryId={repositoryId}
                  plan={candidate.commits}
                  stamp={overview.dataUpdatedAt}
                  commit={commit}
                  onCommit={onCommit}
                  onView={onView}
                  colorScheme={colorScheme}
                  now={now}
                />
              ) : candidate.tab === "uncommitted" ? (
                <>
                  <UncommittedView
                    // A checkout's own: the ticks and their queue belong to its index.
                    key={candidate.folder}
                    repositoryId={repositoryId}
                    folder={candidate.folder}
                    source={candidate.source}
                    colorScheme={colorScheme}
                    onView={onView}
                  />
                  {candidate.tab === active.tab && <ScrollEnds scroller={diffScroller} />}
                </>
              ) : (
                <>
                  <DiffView
                    ref={onView}
                    source={candidate.source}
                    colorScheme={colorScheme}
                    className="flex-1"
                  />
                  {candidate.tab === active.tab && <ScrollEnds scroller={diffScroller} />}
                </>
              )}
            </TabsContent>
          ))}
        </Tabs>
      )}
      {row !== undefined && (
        <TaskDrawer
          row={detailsOpen ? { ...row, note } : undefined}
          repositoryId={repositoryId}
          repositoryName={repository.name}
          baseName={overview.data.base?.name}
          now={now}
          sessions={groupFor(counts.data, { kind: "task", branch: row.branch.name })}
          onClose={() => setDetailsOpen(false)}
          linkToChanges={false}
        />
      )}
      <SessionsDrawer
        target={sessionsOpen ? sessionTarget : undefined}
        overview={overview.data}
        now={now}
        onClose={() => setSessionsOpen(false)}
      />
    </div>
  )
}
