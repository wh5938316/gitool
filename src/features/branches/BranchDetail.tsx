import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import type { TFunction } from "i18next"
import { useCallback, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ArrowLeftIcon, CloneIcon, MagnifierIcon, RefreshClockwiseIcon } from "@/components/icons"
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
import { BranchInfo } from "@/features/branches/BranchInfo"
import {
  ArchivedRepository,
  MissingRepository,
  RepositoryError,
} from "@/features/branches/BranchList"
import { detailDiffView } from "@/features/branches/detail-probe"
import { buildBranchList, findBranch, locationLabel } from "@/features/branches/model"
import { useNow } from "@/features/branches/use-now"
import { CommitsTab } from "@/features/commits/CommitsTab"
import { type CommitsPlan, planCommits } from "@/features/commits/model"
import { useDocumentColorScheme } from "@/features/diff/color-scheme"
import { DiffView } from "@/features/diff/DiffView"
import { formatCount } from "@/features/diff/format"
import { messageOf } from "@/features/diff/load"
import type { DiffViewHandle } from "@/features/diff/session"
import { type DiffSource, branchSource, uncommittedSource } from "@/features/diff/source"
import { MachineCrumb } from "@/features/machines/MachineCrumb"
import { ReadOnlyLine } from "@/features/machines/ReadOnlyLine"
import { branchesLink } from "@/features/machines/routes"
import { type RepoRef, checkoutOf, isLocal, repoKey } from "@/features/machines/where"
import { OperationItems } from "@/features/operations/OperationItems"
import { PullRequestMark } from "@/features/operations/PullRequestMark"
import { refreshPullRequests, usePullRequests } from "@/features/operations/queries"
import { useLocationStatus, useOverview, useBranchNotes } from "@/features/repos/queries"
import { queryKeys } from "@/features/repos/query"
import { ScrollEnds } from "@/features/scroll/ScrollEnds"
import { type SessionTarget, groupFor, shapeKey } from "@/features/sessions/model"
import { useSessionCounts } from "@/features/sessions/queries"
import {
  AllSessionsLink,
  TargetSessionList,
  targetKey,
  useTargetSessions,
} from "@/features/sessions/TargetSessions"
import { useUncommitted } from "@/features/staging/queries"
import { UncommittedView } from "@/features/staging/UncommittedView"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"

export type DetailTab = "uncommitted" | "committed" | "commits" | "sessions" | "info"
export const DETAIL_TABS: ReadonlyArray<DetailTab> = [
  "uncommitted",
  "committed",
  "commits",
  "sessions",
  "info",
]

type Props = {
  repo: RepoRef
  /** The branch, by name; or `location` for a checkout that is not on a branch. */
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
  /** Its count is the session counts' (read beside the overview), not the plan's. */
  | { tab: "sessions"; changes: null }
  | { tab: "info"; changes: null }

type ChangeTab = Extract<TabPlan, { tab: "uncommitted" | "committed" | "commits" }>

/** The tabs that show what changed: the page opens on one of them when it can. */
const isChangeTab = (plan: TabPlan): plan is ChangeTab =>
  plan.tab === "uncommitted" || plan.tab === "committed" || plan.tab === "commits"

/**
 * Which tabs a branch has: the uncommitted changes of its location (HEAD against the files,
 * untracked ones included, each ticked as far as it is staged), when it is checked out
 * somewhere with a working tree; what its branch committed since it left the base; its
 * commits; then, for a branch and a checkout on no branch alike, its sessions and its info.
 */
function planTabs(
  repo: RepoRef,
  overview: RepositoryOverview,
  branch: string | undefined,
  location: string | undefined
) {
  // Without notes: a note saved here must not rebuild the diffs' sources.
  const list = buildBranchList(overview, [])
  const found = findBranch(list, branch, location)
  const tabs: Array<TabPlan> = []
  const entry = found.location
  if (entry !== undefined && entry.location.prunable === null && !entry.location.bare) {
    const counts = entry.counts
    const path = entry.location.path
    const repository = overview.repository.path
    tabs.push({
      tab: "uncommitted",
      source: uncommittedSource(checkoutOf(repo, path), repository),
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
      source: branchSource(
        repo,
        overview.repository.path,
        base.refName,
        `refs/heads/${row.branch.name}`
      ),
      changes: row.branch.againstBase.ahead,
    })
  }
  // Every branch has a history: a branch's own commits against the base, the base's own list.
  if (row !== undefined) {
    const commits = planCommits(overview, row)
    tabs.push({ tab: "commits", commits, changes: commits.ownCount })
  }
  tabs.push({ tab: "sessions", changes: null }, { tab: "info", changes: null })
  return { found, tabs }
}

/**
 * A tab's name, read when drawn so that it follows a switch of language (the plan is kept
 * while the overview stays the same).
 */
function tabLabel(plan: TabPlan, t: TFunction): string {
  if (plan.tab === "uncommitted") return t("staging.tab.uncommitted")
  if (plan.tab === "committed") return t("branches.detail.committed", { base: plan.base })
  if (plan.tab === "commits") return t("branches.detail.commits")
  if (plan.tab === "sessions") return t("branches.detail.sessions")
  return t("branches.detail.info")
}

/** The top bar of the branch's page: the way back, where it is, and what acts on it. */
function DetailTopBar({
  repo,
  repositoryName,
  title,
  isBase,
  actions,
  marks,
  backHere = true,
}: {
  repo: RepoRef
  repositoryName: string
  title: string
  isBase: boolean
  actions?: React.ReactNode
  /** Shown after the title: the branch's pull request. */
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
      // 12px: the back button's box on the line the boxes below start on (the tabs, the
      // changed-file lists' ticks, the cards of the other tabs), so its ground on hover neither
      // sticks out nor sits in. The arrow stays in the middle of its box, wherever that puts its
      // ink.
      className="pl-3"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              {...branchesLink(repo)}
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
        <MachineCrumb where={repo.where} />
        <Link
          {...branchesLink(repo)}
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
        {isBase && <Badge variant="secondary">{t("branches.row.base")}</Badge>}
        {marks}
      </nav>
    </TopBar>
  )
}

/**
 * A branch page's Sessions tab: the list its sessions drawer shows (`TargetSessionList`), then
 * the way to all of the repository's. The repository's whole list is read only once the tab is
 * shown (a tab's panel is in the page only while it is chosen).
 */
function SessionsTab({
  repo,
  overview,
  target,
  now,
}: {
  repo: RepoRef
  overview: RepositoryOverview
  target: SessionTarget
  now: number
}) {
  const sessions = useTargetSessions(repo, overview, target, true)
  const memoryKey = `sessions\u0000${repoKey(repo)}\u0000${targetKey(target)}`
  return (
    // min-w-0: see BranchInfo.
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageView
        memoryKey={memoryKey}
        // 12px in, as the Commits tab's cards are (see BranchInfo).
        className="max-w-[1224px] gap-2.5 px-3 pt-2.5"
        data-branch-sessions={target.kind === "branch" ? target.branch : target.path}
      >
        <TargetSessionList
          repo={repo}
          overview={overview}
          target={target}
          sessions={sessions}
          now={now}
          place="page"
          memoryKey={memoryKey}
        />
        <div className="flex" data-scroll-key="sessions:all">
          <AllSessionsLink repo={repo} overview={overview} target={target} />
        </div>
      </PageView>
    </div>
  )
}

/**
 * One branch: its changes as diffs, its commits, its sessions, and its note and facts, a tab
 * each. Only one diff view is mounted at a time (tabs), so there is one scroller and one set of
 * items.
 */
export function BranchDetail({ repo, branch, location, tab, onTab, commit, onCommit }: Props) {
  const { t } = useTranslation()
  const overview = useOverview(repo)
  // Only for a repository in the list whose folder is there (see `usePullRequests`).
  const pulls = usePullRequests(
    repo,
    overview.data !== undefined &&
      overview.data.repository.archivedAt === null &&
      !overview.data.repository.missing
  )
  const client = useQueryClient()
  const notes = useBranchNotes(repo)
  const colorScheme = useDocumentColorScheme()
  const now = useNow()
  const counts = useSessionCounts(
    repo,
    overview.data === undefined ? undefined : shapeKey(overview.data)
  )
  const plan = useMemo(
    () =>
      overview.data === undefined ? undefined : planTabs(repo, overview.data, branch, location),
    [repo, overview.data, branch, location]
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
  const status = useLocationStatus(repo, conflicted ? entry?.location.path : undefined)
  // Asked as the page opens, for the Uncommitted tab's count: the files, each once, however
  // much of it is staged (the overview's counts would take a partly staged file twice).
  const uncommittedTab = plan?.tabs.find((candidate) => candidate.tab === "uncommitted")
  const uncommitted = useUncommitted(
    repo,
    uncommittedTab?.tab === "uncommitted" ? uncommittedTab.folder : undefined
  )
  const uncommittedCount =
    uncommitted.data === undefined
      ? null
      : uncommitted.data.files.length + uncommitted.data.hidden.length

  // The tab asked for; else, as a branch always opened, on its changes (the first of its tabs of
  // changes that has some, else the first of them: the Commits tab only when asked for or when
  // nothing else changed); a checkout with none of those (no working tree) on its info.
  const changeTabs = plan?.tabs.filter(isChangeTab) ?? []
  const active =
    plan?.tabs.find((candidate) => candidate.tab === tab) ??
    changeTabs.find((candidate) => candidate.tab !== "commits" && candidate.changes > 0) ??
    changeTabs[0] ??
    plan?.tabs.find((candidate) => candidate.tab === "info")
  // The diff on screen follows the disk by itself: a change the file watcher reports for its
  // checkout (or a regained focus) has it compare fingerprints and reload in place only when
  // its content moved (see DiffSession.refreshIfChanged). Switching tabs is a new view.

  if (overview.isPending)
    return (
      // In 12px from the side, as the page it stands in for is (the tabs below).
      <div className="flex flex-col gap-3 px-3 pt-1 pb-4" data-state="loading">
        <Skeleton className="h-7 w-96" />
        <Skeleton className="h-64" />
      </div>
    )
  if (overview.isError || plan === undefined)
    return <RepositoryError repo={repo} error={overview.error} />
  const { repository } = overview.data
  if (repository.archivedAt !== null)
    return <ArchivedRepository repository={repository} where={repo.where} />
  if (repository.missing) return <MissingRepository repository={repository} where={repo.where} />
  const { row } = plan.found
  if ((branch !== undefined && row === undefined) || (branch === undefined && entry === undefined))
    return (
      <>
        <DetailTopBar
          repo={repo}
          repositoryName={repository.name}
          title={branch ?? t("branches.detail.checkout")}
          isBase={false}
        />
        {/* 12px in, not a page's 16: the card's edge on the line of the back button above, as
            the cards of a branch's tabs are. */}
        <PageView className="max-w-[1224px] px-3">
          <EmptyState
            data-state="not-found"
            icon={<MagnifierIcon />}
            title={t("branches.detail.notFound")}
            className="mt-2 border-solid bg-card"
          >
            {branch === undefined
              ? t("branches.detail.checkoutGone", { repository: repository.name })
              : t("branches.detail.branchGone", { repository: repository.name, branch })}
          </EmptyState>
        </PageView>
      </>
    )
  const title = row?.branch.name ?? (entry === undefined ? "" : locationLabel(entry.location))
  const note = notes.data?.find((candidate) => candidate.branch === branch)
  const sessionTarget: SessionTarget | undefined =
    row !== undefined
      ? { kind: "branch", branch: row.branch.name }
      : entry === undefined
        ? undefined
        : { kind: "location", path: entry.location.path }
  const sessions = sessionTarget === undefined ? undefined : groupFor(counts.data, sessionTarget)
  // No number until the counts are read (as the Uncommitted tab's); then none here is 0.
  const sessionsCount = counts.data === undefined ? null : (sessions?.count ?? 0)
  const pageKey = `${repoKey(repo)}\u0000${sessionTarget === undefined ? "" : targetKey(sessionTarget)}`

  const menuItems = (
    <>
      {row !== undefined && isLocal(repo) && (
        <>
          <OperationItems
            repo={repo}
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
              t("branches.menu.branchCopied"),
              t("branches.menu.branchNotCopied")
            )
          }}
        >
          <CloneIcon />
          {t("branches.menu.copyBranch")}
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
        repo={repo}
        repositoryName={repository.name}
        title={title}
        isBase={row?.isBase === true}
        backHere={!(active?.tab === "commits" && commit !== undefined)}
        marks={
          row?.branch.pullRequest !== null && row?.branch.pullRequest !== undefined ? (
            <PullRequestMark repo={repo} pull={row.branch.pullRequest} />
          ) : undefined
        }
        actions={
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("branches.detail.reload")}
                    data-action="reload"
                    onClick={() => {
                      void overview.refetch()
                      void view.current?.reload()
                      // The Commits tab reads its lists and commit again, moved or not.
                      void client.invalidateQueries({ queryKey: queryKeys.commits(repo) })
                      void refreshPullRequests(client, repo, "manual")
                    }}
                  />
                }
              >
                <RefreshClockwiseIcon
                  className={overview.isFetching ? "animate-spin" : undefined}
                />
              </TooltipTrigger>
              <TooltipContent side="bottom">{t("branches.detail.reload")}</TooltipContent>
            </Tooltip>
            <RowMenuButton
              label={t("common.row.actions", { name: title })}
              items={menuItems}
              alwaysShown
            />
          </>
        }
      />
      {conflicted && (
        <p
          // On the tabs' line, 12px in (see the tabs below).
          className="mx-3 mt-1 mb-2.5 flex min-w-0 items-center gap-2 rounded-lg bg-err-soft px-2.5 py-1.5 text-xs text-err"
          data-conflicts
        >
          <Dot tone="err" label={t("branches.changes.conflictsLabel")} />
          <span className="shrink-0 font-medium">{t("branches.detail.conflictsIn")}</span>
          <span className="min-w-0 truncate">
            {status.data?.conflicted.join(t("common.list.separator")) ??
              (status.isError ? messageOf(status.error) : "…")}
          </span>
        </p>
      )}
      {active !== undefined && (
        <Tabs
          value={active.tab}
          onValueChange={(value: DetailTab) => onTab(value)}
          className="min-h-0 flex-1"
        >
          {/* 12px in on both sides: the line the changed-file lists keep their boxes on
              (file-rows' ROW_LAYOUT), the commit bar under the tabs its ends on, and the other
              tabs' cards theirs, so the tabs stand over the ticks. Right under the top bar (or
              the line of conflicts), with a little room above as below. */}
          <div className={conflicted ? "px-3 pb-2.5" : "px-3 pt-1 pb-2.5"} data-branch-tabs>
            <TabsList>
              {plan.tabs.map((candidate) => {
                const count =
                  candidate.tab === "uncommitted"
                    ? uncommittedCount
                    : candidate.tab === "sessions"
                      ? sessionsCount
                      : candidate.changes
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
              {candidate.tab === "sessions" ? (
                sessionTarget !== undefined && (
                  <SessionsTab
                    repo={repo}
                    overview={overview.data}
                    target={sessionTarget}
                    now={now}
                  />
                )
              ) : candidate.tab === "info" ? (
                <BranchInfo
                  repo={repo}
                  row={row}
                  entry={entry}
                  note={note}
                  baseName={overview.data.base?.name}
                  now={now}
                  memoryKey={`info\u0000${pageKey}`}
                />
              ) : candidate.tab === "commits" ? (
                <CommitsTab
                  // A branch's own: nothing read for another (its pages kept on screen while
                  // the next are read, its earlier history shown) carries over.
                  key={`${repoKey(repo)}\u0000${candidate.commits.branch}`}
                  repo={repo}
                  plan={candidate.commits}
                  stamp={overview.dataUpdatedAt}
                  commit={commit}
                  onCommit={onCommit}
                  onView={onView}
                  colorScheme={colorScheme}
                  now={now}
                />
              ) : candidate.tab === "uncommitted" && isLocal(repo) ? (
                <>
                  <UncommittedView
                    // A checkout's own: the ticks and their queue belong to its index.
                    key={candidate.folder}
                    checkout={checkoutOf(repo, candidate.folder)}
                    source={candidate.source}
                    colorScheme={colorScheme}
                    onView={onView}
                  />
                  {candidate.tab === active.tab && <ScrollEnds scroller={diffScroller} />}
                </>
              ) : candidate.tab === "uncommitted" && !isLocal(repo) ? (
                // Another machine's: looked at only, as the committed changes are.
                <>
                  {/* The line over the changes, as this Mac's commit bar is over its own. */}
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <ReadOnlyLine where={repo.where} />
                    <DiffView
                      ref={onView}
                      source={candidate.source}
                      colorScheme={colorScheme}
                      className="flex-1"
                    />
                  </div>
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
    </div>
  )
}
