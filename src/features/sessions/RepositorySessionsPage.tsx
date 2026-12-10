import { Link } from "@tanstack/react-router"
import type * as React from "react"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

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
import {
  ArchivedRepository,
  MissingRepository,
  RepositoryError,
} from "@/features/branches/BranchList"
import { locationLabel } from "@/features/branches/model"
import { useNow } from "@/features/branches/use-now"
import { messageOf } from "@/features/diff/load"
import { MachineCrumb } from "@/features/machines/MachineCrumb"
import { branchLink, branchesLink } from "@/features/machines/routes"
import type { RepoRef } from "@/features/machines/where"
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
import type { Location } from "@/lib/bindings/Location"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"
import { cn } from "@/lib/utils"

/** A group's head: the branch (to its page), the gone branch, or the checkout; count and time. */
function GroupHead({
  item,
  repo,
  locations,
  now,
  style,
  first,
}: {
  item: GroupItem
  repo: RepoRef
  locations: ReadonlyArray<Location>
  now: number
  style: React.CSSProperties
  first: boolean
}) {
  const { t } = useTranslation()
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
        {item.group === "branch" ? (
          <Link
            {...branchLink(repo, { branch: item.groupKey })}
            className="min-w-0 truncate rounded-xs decoration-faint underline-offset-[3px] hover:underline"
          >
            {item.groupKey}
          </Link>
        ) : item.group === "gone" ? (
          <>
            <span className="min-w-0 truncate text-fg-2">{item.groupKey}</span>
            <Tooltip>
              <TooltipTrigger render={<Badge variant="secondary" data-badge="branch-gone" />}>
                {t("sessions.group.branchGone")}
              </TooltipTrigger>
              <TooltipContent>{t("sessions.group.branchGoneWhy")}</TooltipContent>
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
                {t("sessions.group.onBranch", { branch: location.branch })}
              </span>
            )}
          </>
        ) : (
          <>
            <span>
              {item.group === "none" ? t("sessions.views.noBranch") : t("sessions.group.elsewhere")}
            </span>
            <InfoTip>
              {item.group === "none"
                ? t("sessions.group.noBranchWhy")
                : t("sessions.group.elsewhereWhy")}
            </InfoTip>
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
  const { t } = useTranslation()
  if (names === undefined || names.length === 0)
    return <span className="text-faint">{t("sessions.row.noBranch")}</span>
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
 * Every session of a repository, by branch (with the two kinds left over: sessions with no
 * usable branch, and branches that are gone) or by checkout, so that any session can be moved
 * to a branch from here. Only the rows in view are in the page.
 */
export function RepositorySessionsPage({
  repo,
  view,
  onView,
}: {
  repo: RepoRef
  view: SessionView
  onView: (view: SessionView) => void
}) {
  const { t } = useTranslation()
  const overview = useOverview(repo)
  const now = useNow()
  const shape = overview.data === undefined ? undefined : shapeKey(overview.data)
  const list = useSessionList(repo, shape)
  const bind = useBindSession(repo)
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
  if (overview.isError) return <RepositoryError repo={repo} error={overview.error} />
  const { repository } = overview.data
  if (repository.archivedAt !== null)
    return <ArchivedRepository repository={repository} where={repo.where} />
  if (repository.missing) return <MissingRepository repository={repository} where={repo.where} />

  const data = list.data
  const views = [
    { value: "branches", label: t("sessions.views.byBranch") },
    { value: "none", label: `${t("sessions.views.noBranch")} · ${data?.withoutBranch.count ?? 0}` },
    {
      value: "gone",
      label: `${t("sessions.views.goneBranches")} · ${data?.goneBranches.length ?? 0}`,
    },
    { value: "locations", label: t("sessions.views.byCheckout") },
  ] as const satisfies ReadonlyArray<{ value: SessionView; label: string }>

  const render = (item: ListItem, style: React.CSSProperties, index: number) =>
    item.kind === "group" ? (
      <GroupHead
        key={item.key}
        item={item}
        repo={repo}
        locations={locations}
        now={now}
        style={style}
        first={index === 0}
      />
    ) : (
      <SessionRow
        key={item.key}
        where={repo.where}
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
            { onSuccess: () => announce(t("sessions.menu.putBackDone")) }
          )
        }}
      />
    )

  return (
    <>
      <TopBar
        // 12px: the back button's box where a branch page's is (the way back looks the same on
        // both); the page's own content stays 16px in, as every page's.
        className="pl-3"
        actions={
          <>
            <InfoTip>{t("sessions.page.help")}</InfoTip>
            <Segmented
              label={t("sessions.page.listBy")}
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
                {...branchesLink(repo)}
                aria-label={t("sessions.page.backLabel")}
                data-action="back"
                data-back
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
            {repository.name}
          </Link>
          <span className="text-faint">/</span>
          <h1 className="shrink-0 font-semibold">{t("sessions.page.title")}</h1>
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
            title={t("sessions.list.unreadable")}
            message={messageOf(list.error)}
            paths={[repository.path]}
          />
        ) : items.length === 0 ? (
          <EmptyState data-state="empty" icon={<ChatBotIcon />} title={t(EMPTY[view])}>
            {view === "branches" || view === "locations" ? t("sessions.list.emptyHelp") : undefined}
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
        repo={repo}
        branches={branches}
        now={now}
        onClose={() => setMoving(undefined)}
      />
    </>
  )
}

const EMPTY = {
  branches: "sessions.empty.branches",
  none: "sessions.empty.none",
  gone: "sessions.empty.gone",
  locations: "sessions.empty.locations",
} as const satisfies Record<SessionView, string>
