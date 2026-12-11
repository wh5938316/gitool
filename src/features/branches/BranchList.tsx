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
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ChangesSummary, BranchLink, Where, countsAttribute } from "@/features/branches/BranchBits"
import { BranchDrawer } from "@/features/branches/BranchDrawer"
import { type BranchRow, buildBranchList, locationLabel, shortId } from "@/features/branches/model"
import { useNow } from "@/features/branches/use-now"
import { messageOf } from "@/features/diff/load"
import { MachineCrumb } from "@/features/machines/MachineCrumb"
import { archiveLink, branchLink, sessionsLink } from "@/features/machines/routes"
import { type RepoRef, type Where as Machine, isLocal } from "@/features/machines/where"
import { pushPull } from "@/features/operations/model"
import { OperationItems } from "@/features/operations/OperationItems"
import { PullRequestMark } from "@/features/operations/PullRequestMark"
import { refreshPullRequests, usePullRequests } from "@/features/operations/queries"
import { FetchButton, PullRequestsNote } from "@/features/operations/RepositoryBits"
import { PathLabel, PathTooltip } from "@/features/paths/PathLabel"
import { useOverview, useRepositories, useBranchNotes } from "@/features/repos/queries"
import { type SessionTarget, groupFor, shapeKey } from "@/features/sessions/model"
import { useSessionCounts } from "@/features/sessions/queries"
import { SessionCount } from "@/features/sessions/SessionBits"
import { SessionsDrawer } from "@/features/sessions/SessionsDrawer"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"
import type { Repository } from "@/lib/bindings/Repository"
import type { RepositorySessions } from "@/lib/bindings/RepositorySessions"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"
import { cn } from "@/lib/utils"

/**
 * The column of session counts, when the repository has any sessions at all: a repository
 * without them keeps the list as it was.
 */
// Wide enough for "12 · 59 min ago": a count cut short says nothing.
const SESSIONS_COLUMN = "flex w-36 shrink-0 justify-end"

/**
 * One branch: its name (details on hover), its sessions, where it is, what changed; the rest in
 * its menu.
 */
function BranchListRow({
  row,
  repo,
  baseName,
  into,
  onGitHub,
  now,
  sessions,
  showSessions,
  onDetails,
  onSessions,
}: {
  row: BranchRow
  repo: RepoRef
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
  const apart = pushPull(branch.upstream)
  const items = (
    <>
      <DropdownMenuItem
        data-action="open-branch"
        render={<Link {...branchLink(repo, { branch: branch.name })} />}
      >
        <FileContentIcon />
        {t("branches.menu.openChanges")}
      </DropdownMenuItem>
      <DropdownMenuItem data-action="branch-details" onClick={onDetails}>
        <SidebarRightIcon />
        {t("branches.menu.details")}
      </DropdownMenuItem>
      {sessions !== undefined && sessions.count > 0 && (
        <DropdownMenuItem data-action="branch-sessions" onClick={onSessions}>
          <ChatBotIcon />
          {t("branches.menu.sessions")}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {/* What changes a repository is this Mac's only. */}
      {isLocal(repo) && (
        <>
          <OperationItems
            repo={repo}
            branch={branch.name}
            into={into}
            pullRequest={branch.pullRequest}
            onGitHub={onGitHub}
          />
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem
        data-action="copy-branch"
        onClick={() => {
          void copyAndSay(
            branch.name,
            t("branches.menu.branchCopied"),
            t("branches.menu.branchNotCopied")
          )
        }}
      >
        <CloneIcon />
        {t("branches.menu.copyBranch")}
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
          data-branch-row={branch.name}
          data-scroll-key={`branch:${branch.name}`}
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
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <BranchLink row={row} repo={repo} baseName={baseName} now={now} sessions={sessions} />
        {row.isBase && <Badge variant="secondary">{t("branches.row.base")}</Badge>}
        {!row.isBase && against?.merged === true && (
          <Badge variant="ok" data-against-base>
            {t("branches.row.merged")}
          </Badge>
        )}
        {branch.pullRequest !== null && <PullRequestMark repo={repo} pull={branch.pullRequest} />}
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
                ? t("branches.upstream.pushAndPull", apart)
                : apart.ahead > 0
                  ? t("branches.upstream.toPush", apart)
                  : apart.behind > 0
                    ? t("branches.upstream.toPull", apart)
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

/** A checkout no branch row owns: a detached HEAD, a bare repository, a branch with no commits. */
function OtherLocationRow({
  entry,
  repo,
  now,
  sessions,
  showSessions,
  onSessions,
}: {
  entry: LocationOverview
  repo: RepoRef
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
        render={<Link {...branchLink(repo, { location: location.path })} />}
      >
        <FileContentIcon />
        {t("branches.menu.openChanges")}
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
      {/* No leading icon, as a branch row has none: the names of both lists start on one line. */}
      <div className="min-w-0 flex-1">
        {/* The link opens the checkout's changes (a press elsewhere on the row too); its whole
            path shows on hover, and "Copy path" is in the row's menu. */}
        <PathTooltip
          path={location.path}
          render={
            <Link
              {...branchLink(repo, { location: location.path })}
              data-row-primary
              className="block max-w-full truncate rounded-xs font-medium text-fg decoration-faint underline-offset-[3px] hover:underline"
            />
          }
        >
          {locationLabel(location)}
        </PathTooltip>
        <RowSub>
          {location.detached
            ? t("branches.other.detached", { commit: shortId(location.head) })
            : location.bare
              ? t("branches.other.bare")
              : t("branches.other.unborn", { branch: location.branch ?? "?" })}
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
      <SectionHead label={t("branches.list.title")} />
      <ListCard>
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className={ROW}>
            <Skeleton className="h-3.5 w-48" />
            <Skeleton className="ml-auto h-3.5 w-24" />
          </div>
        ))}
      </ListCard>
    </PageView>
  )
}

/** The top bar of a repository's pages: its name, the whole path on hover, copied on click. */
export function RepositoryTitle({ repository, where }: { repository: Repository; where: Machine }) {
  return (
    <PageTitle className="flex min-w-0 items-center">
      <MachineCrumb where={where} className="mr-1.5" />
      <PathLabel path={repository.path} label={repository.name} />
    </PageTitle>
  )
}

export function MissingRepository({
  repository,
  where,
}: {
  repository: Repository
  where: Machine
}) {
  const { t } = useTranslation()
  return (
    <>
      <TopBar>
        <RepositoryTitle repository={repository} where={where} />
      </TopBar>
      <PageView>
        <EmptyState
          data-state="missing"
          icon={<FolderXmarkIcon />}
          title={t("branches.repository.missing", { name: repository.name })}
          className="mt-2 border-solid bg-card"
        >
          <p>
            <Trans
              i18nKey="branches.repository.missingHelp"
              components={{ path: <PathLabel path={repository.path} /> }}
            />
          </p>
        </EmptyState>
      </PageView>
    </>
  )
}

/** An archived repository is not read from git; its page only points to the archive. */
export function ArchivedRepository({
  repository,
  where,
}: {
  repository: Repository
  where: Machine
}) {
  const { t } = useTranslation()
  return (
    <>
      <TopBar>
        <RepositoryTitle repository={repository} where={where} />
      </TopBar>
      <PageView>
        <EmptyState
          data-state="archived"
          icon={<ArchiveIcon />}
          title={t("branches.repository.archived", { name: repository.name })}
          className="mt-2 border-solid bg-card"
        >
          <p>
            <Trans
              i18nKey="branches.repository.archivedHelp"
              components={{
                archive: (
                  <Link
                    {...archiveLink(where.kind === "here" ? null : where.machine)}
                    className="text-tint underline-offset-2 hover:underline"
                  />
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
export function RepositoryError({ repo, error }: { repo: RepoRef; error: unknown }) {
  const { t } = useTranslation()
  // The overview failed, so the name comes from the list.
  const repository = useRepositories(repo.where).data?.find((candidate) => candidate.id === repo.id)
  return (
    <>
      <TopBar>
        {repository === undefined ? (
          <PageTitle className={isLocal(repo) ? undefined : "flex min-w-0 items-center"}>
            <MachineCrumb where={repo.where} className="mr-1.5" />
            {t("branches.repository.title")}
          </PageTitle>
        ) : (
          <RepositoryTitle repository={repository} where={repo.where} />
        )}
      </TopBar>
      <PageView data-state="error">
        <ErrorNotice
          title={t("branches.repository.unreadable")}
          message={messageOf(error)}
          paths={repository === undefined ? [] : [repository.path]}
          className="mt-2"
        />
      </PageView>
    </>
  )
}

/**
 * Sessions that are on no branch of the list, one line under it: those with no usable branch,
 * and those on branches that are gone. Each opens the repository's sessions there.
 */
function SessionLeftovers({ repo, counts }: { repo: RepoRef; counts: RepositorySessions }) {
  const { t } = useTranslation()
  const none = counts.withoutBranch.count
  const gone = counts.goneBranches.length
  if (none === 0 && gone === 0) return null
  const link =
    "rounded-xs text-fg-2 underline decoration-faint underline-offset-[3px] hover:text-fg"
  return (
    <p
      className="mt-2 flex flex-wrap items-center gap-x-1.5 px-0.5 text-cap text-muted-foreground"
      data-session-leftovers={`${none},${gone}`}
    >
      <ChatBotIcon className="size-3 shrink-0" />
      <span>{t("branches.leftovers.also")}</span>
      {none > 0 && (
        <Link {...sessionsLink(repo, "none")} className={link} data-action="sessions-no-branch">
          {t("branches.leftovers.noBranch", { count: none })}
        </Link>
      )}
      {none > 0 && gone > 0 && <span>·</span>}
      {gone > 0 && (
        <Link {...sessionsLink(repo, "gone")} className={link} data-action="sessions-gone">
          {t("branches.leftovers.gone", { count: gone })}
        </Link>
      )}
    </p>
  )
}

/** The branches of one repository: one row per branch, and the checkouts no row owns. */
export function BranchList({ repo }: { repo: RepoRef }) {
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
  const now = useNow()
  const [details, setDetails] = useState<string>()
  const [sessionsOf, setSessionsOf] = useState<SessionTarget>()
  const list = useMemo(
    () =>
      overview.data === undefined ? undefined : buildBranchList(overview.data, notes.data ?? []),
    [overview.data, notes.data]
  )
  const counts = useSessionCounts(
    repo,
    overview.data === undefined ? undefined : shapeKey(overview.data)
  )
  const showSessions = (counts.data?.total ?? 0) > 0
  // By branch, once per answer: a list can have hundreds of rows and of groups.
  const branchSessions = useMemo(
    () => new Map(counts.data?.branches.map((group) => [group.key, group] as const)),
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
    return <RepositoryError repo={repo} error={overview.error} />
  const { repository, base } = overview.data
  if (repository.archivedAt !== null)
    return <ArchivedRepository repository={repository} where={repo.where} />
  if (repository.missing) return <MissingRepository repository={repository} where={repo.where} />
  const knownPaths = [
    repository.path,
    ...overview.data.locations.map((entry) => entry.location.path),
  ]

  return (
    <>
      <TopBar
        actions={
          <>
            {/* Another machine's repositories are only looked at: nothing there is fetched. */}
            {isLocal(repo) && <FetchButton repo={repo} />}
            {counts.data !== undefined && counts.data.total > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Link
                      {...sessionsLink(repo, "branches")}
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
                  {t("branches.list.allSessions", { repository: repository.name })}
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
                    aria-label={t("branches.list.refresh")}
                    data-action="refresh"
                    disabled={overview.isFetching}
                    onClick={() => {
                      void overview.refetch()
                      void refreshPullRequests(client, repo, "manual")
                    }}
                  />
                }
              >
                <RefreshClockwiseIcon className={cn(overview.isFetching && "animate-spin")} />
              </TooltipTrigger>
              <TooltipContent side="bottom">{t("branches.list.refresh")}</TooltipContent>
            </Tooltip>
          </>
        }
      >
        <RepositoryTitle repository={repository} where={repo.where} />
        <span className="flex min-w-0 shrink items-center gap-1 truncate text-xs text-muted-foreground">
          <CodeBranchIcon className="size-3 shrink-0" />
          <span className="truncate">
            {base === null
              ? t("branches.list.noBase")
              : t("branches.list.comparedWith", { base: base.name })}
          </span>
        </span>
        <PullRequestsNote read={pulls.data} />
      </TopBar>
      <PageView data-state="ready">
        {notes.isError && (
          <ErrorNotice
            title={t("branches.list.notesUnreadable")}
            message={messageOf(notes.error)}
            paths={knownPaths}
            className="mb-2"
          />
        )}
        <SectionHead label={t("branches.list.title")} count={list.rows.length} />
        {list.rows.length === 0 ? (
          <EmptyState data-state="empty" icon={<CodeBranchIcon />} title={t("branches.list.empty")}>
            {t("branches.list.emptyHelp")}
          </EmptyState>
        ) : (
          <ListCard>
            <ul>
              {list.rows.map((row) => (
                <BranchListRow
                  key={row.branch.name}
                  row={row}
                  repo={repo}
                  baseName={base?.name}
                  into={base?.branchName}
                  onGitHub={pulls.data === undefined ? undefined : pulls.data.github !== null}
                  now={now}
                  sessions={branchSessions.get(row.branch.name)}
                  showSessions={showSessions}
                  onDetails={() => setDetails(row.branch.name)}
                  onSessions={() => setSessionsOf({ kind: "branch", branch: row.branch.name })}
                />
              ))}
            </ul>
          </ListCard>
        )}
        {counts.data !== undefined && <SessionLeftovers repo={repo} counts={counts.data} />}
        {list.otherLocations.length > 0 && (
          <>
            <SectionHead
              label={t("branches.other.title")}
              count={list.otherLocations.length}
              className="mt-4"
            >
              <InfoTip>{t("branches.other.help")}</InfoTip>
            </SectionHead>
            <ListCard>
              <ul>
                {list.otherLocations.map((entry) => (
                  <OtherLocationRow
                    key={entry.location.path}
                    entry={entry}
                    repo={repo}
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
      <BranchDrawer
        row={list.rows.find((row) => row.branch.name === details)}
        repo={repo}
        repositoryName={repository.name}
        baseName={base?.name}
        now={now}
        sessions={details === undefined ? undefined : branchSessions.get(details)}
        onClose={() => setDetails(undefined)}
      />
      <SessionsDrawer
        repo={repo}
        target={sessionsOf}
        overview={overview.data}
        now={now}
        onClose={() => setSessionsOf(undefined)}
      />
    </>
  )
}
