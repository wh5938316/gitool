import { Link } from "@tanstack/react-router"
import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { BulletListIcon, ChatBotIcon } from "@/components/icons"
import { EmptyState, ListCard, ROW } from "@/components/page"
import { announce } from "@/components/status-pill"
import { buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { messageOf } from "@/features/diff/load"
import { sessionsLink } from "@/features/machines/routes"
import type { RepoRef } from "@/features/machines/where"
import { type SessionTarget, groupFor, shapeKey } from "@/features/sessions/model"
import { MoveSessionDialog } from "@/features/sessions/MoveSessionDialog"
import { useBindSession, useSessionList } from "@/features/sessions/queries"
import { SESSION_ROW_HEIGHT, SessionRow } from "@/features/sessions/SessionBits"
import { VirtualList } from "@/features/sessions/VirtualList"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"
import { cn } from "@/lib/utils"

/** A target as one string: the group a row is listed in (`data-in-group`), a memory's name. */
export const targetKey = (target: SessionTarget | undefined) =>
  target === undefined
    ? ""
    : target.kind === "branch"
      ? `branch:${target.branch}`
      : `at:${target.path}`

/**
 * The sessions of one branch (or of a checkout on no branch), read from the repository's whole
 * list: asked for only while `enabled` (the list is shown), not before.
 */
export function useTargetSessions(
  repo: RepoRef,
  overview: RepositoryOverview,
  target: SessionTarget | undefined,
  enabled: boolean
) {
  const list = useSessionList(repo, shapeKey(overview), enabled)
  const group = target === undefined ? undefined : groupFor(list.data, target)
  const rows = useMemo(
    () =>
      (group?.entries ?? []).flatMap((entry, index) => {
        const info = list.data?.sessions[entry.session]
        return info === undefined
          ? []
          : [{ key: String(info.key), info, entry, first: index === 0 }]
      }),
    [group, list.data]
  )
  return { list, group, rows }
}

export type TargetSessions = ReturnType<typeof useTargetSessions>

/**
 * The rows of one branch's (or checkout's) sessions, the newest first, only those in view in the
 * page, each with its menu (open the session, copy, move to another branch by hand, put back).
 * The same in the sessions drawer and on a branch page's Sessions tab: `place` only says how it
 * is framed (the drawer's body holds the rows as they are; a page puts them in a card) and
 * where the list scrolls with. Moving a session opens its dialog here, inside whatever holds
 * the list (so a drawer knows it as its own).
 */
export function TargetSessionList({
  repo,
  overview,
  target,
  sessions,
  now,
  place,
  memoryKey,
}: {
  repo: RepoRef
  overview: RepositoryOverview
  target: SessionTarget
  sessions: TargetSessions
  now: number
  place: "drawer" | "page"
  /** On a page: where the list was left is remembered under this name (its `PageView`'s). */
  memoryKey?: string
}) {
  const { t } = useTranslation()
  const repository = overview.repository
  const { list, rows } = sessions
  const bind = useBindSession(repo)
  const [moving, setMoving] = useState<SessionInfo>()
  const locations = useMemo(
    () => overview.locations.map((entry) => entry.location),
    [overview.locations]
  )
  const branches = useMemo(
    () => overview.branches.map((branch) => branch.name),
    [overview.branches]
  )
  const group = targetKey(target)
  const listed = target.kind === "branch" ? target.branch : target.path
  const onPage = place === "page"

  const body = list.isPending ? (
    onPage ? (
      <ListCard data-state="loading">
        {[0, 1, 2].map((row) => (
          <div key={row} className={ROW}>
            <Skeleton className="size-4" />
            <Skeleton className="h-3.5 w-64" />
            <Skeleton className="ml-auto h-3.5 w-16" />
          </div>
        ))}
      </ListCard>
    ) : (
      <div className="flex flex-col gap-3 p-2" data-state="loading">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-9" />
        ))}
      </div>
    )
  ) : list.isError ? (
    <ErrorNotice
      title={t("sessions.list.unreadable")}
      message={messageOf(list.error)}
      paths={[repository.path]}
      className={cn(!onPage && "m-1")}
    />
  ) : rows.length === 0 ? (
    <EmptyState
      data-state="empty"
      icon={<ChatBotIcon />}
      title={t("sessions.drawer.empty")}
      className={cn(onPage ? "border-solid bg-card" : "m-1")}
    >
      {t("sessions.list.emptyHelp")}
    </EmptyState>
  ) : (
    <VirtualList
      items={rows}
      size={() => SESSION_ROW_HEIGHT}
      remember={onPage}
      memoryKey={memoryKey}
      data-session-list={listed}
      data-session-total={rows.length}
      render={(row, style) => (
        <SessionRow
          key={row.key}
          where={repo.where}
          info={row.info}
          lastAt={row.entry.lastAt}
          startedAt={row.info.startedAt}
          now={now}
          locations={locations}
          style={style}
          first={row.first}
          scrollKey={`${place}:${row.key}`}
          group={group}
          onMove={() => setMoving(row.info)}
          onPutBack={() => {
            bind.mutate(
              { session: row.info.key, branch: null },
              { onSuccess: () => announce(t("sessions.menu.putBackDone")) }
            )
          }}
        />
      )}
    />
  )

  return (
    <>
      {onPage && !list.isPending && !list.isError && rows.length > 0 ? (
        <ListCard className="overflow-hidden" data-session-card={listed}>
          {body}
        </ListCard>
      ) : (
        body
      )}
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

/** To the repository's Sessions page, listed the way that finds this target: by branch or by checkout. */
export function AllSessionsLink({
  repo,
  overview,
  target,
  onClick,
}: {
  repo: RepoRef
  overview: RepositoryOverview
  target: SessionTarget
  onClick?: () => void
}) {
  const { t } = useTranslation()
  const repository = overview.repository
  return (
    <Link
      {...sessionsLink(repo, target.kind === "branch" ? "branches" : "locations")}
      className={buttonVariants({ variant: "outline" })}
      data-action="all-sessions"
      onClick={onClick}
    >
      <BulletListIcon />
      {t("sessions.drawer.all", { repository: repository.name })}
    </Link>
  )
}
