import { Link } from "@tanstack/react-router"
import { useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { BulletListIcon, ChatBotIcon } from "@/components/icons"
import { EmptyState } from "@/components/page"
import { announce } from "@/components/status-pill"
import { buttonVariants } from "@/components/ui/button"
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { messageOf } from "@/features/diff/load"
import { lastPart } from "@/features/paths/short-path"
import { type SessionTarget, groupFor, sessionCount, shapeKey } from "@/features/sessions/model"
import { MoveSessionDialog } from "@/features/sessions/MoveSessionDialog"
import { useBindSession, useSessionList } from "@/features/sessions/queries"
import { SESSION_ROW_HEIGHT, SessionRow } from "@/features/sessions/SessionBits"
import { VirtualList } from "@/features/sessions/VirtualList"
import { locationLabel } from "@/features/tasks/model"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"

const targetKey = (target: SessionTarget | undefined) =>
  target === undefined ? "" : target.kind === "task" ? `task:${target.branch}` : `at:${target.path}`

/**
 * The sessions of one task (or of a checkout on no branch), in a drawer at the window's
 * right edge: one row per session, the newest first, only the rows in view in the page. The
 * repository's list is asked for when the drawer opens, not before.
 */
export function SessionsDrawer({
  target,
  overview,
  now,
  onClose,
}: {
  /** Whose sessions; undefined closes the drawer. */
  target: SessionTarget | undefined
  overview: RepositoryOverview
  now: number
  onClose: () => void
}) {
  const { t } = useTranslation()
  const repository = overview.repository
  // The last target shown stays while the drawer slides out.
  const [shown, setShown] = useState(target)
  if (target !== undefined && targetKey(target) !== targetKey(shown)) setShown(target)
  const current = target ?? shown
  const shape = shapeKey(overview)
  const list = useSessionList(repository.id, shape, target !== undefined)
  const bind = useBindSession(repository.id)
  const [moving, setMoving] = useState<SessionInfo>()
  const popup = useRef<HTMLDivElement>(null)
  const locations = useMemo(
    () => overview.locations.map((entry) => entry.location),
    [overview.locations]
  )
  const branches = useMemo(
    () => overview.branches.map((branch) => branch.name),
    [overview.branches]
  )
  const group = current === undefined ? undefined : groupFor(list.data, current)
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

  const title =
    current === undefined
      ? ""
      : current.kind === "task"
        ? current.branch
        : (() => {
            const location = locations.find((candidate) => candidate.path === current.path)
            return location === undefined ? lastPart(current.path) : locationLabel(location)
          })()

  return (
    <Sheet
      open={target !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {current !== undefined && (
        <SheetContent
          ref={popup}
          // The drawer itself takes the focus, not its first row: that row's name would hold a
          // focus nobody asked for (Enter or Space would then act on that session), and its
          // tooltip came up as if the keyboard had put it there. Base UI cannot tell a mouse
          // from a key here (it learns that from a Dialog.Trigger, and this drawer is opened by
          // the page), so it is the drawer either way; Tab goes on to the first row.
          initialFocus={popup}
          data-drawer="sessions"
          data-drawer-target={current.kind === "task" ? current.branch : current.path}
        >
          <SheetHeader>
            <SheetTitle>{t("sessions.page.title")}</SheetTitle>
            <SheetDescription className="truncate">
              {current.kind === "task"
                ? t("sessions.drawer.ofTask", { name: title, repository: repository.name })
                : t("sessions.drawer.ofCheckout", { name: title, repository: repository.name })}
              {group !== undefined && ` · ${sessionCount(group.count)}`}
            </SheetDescription>
          </SheetHeader>
          <SheetBody className="relative gap-0 py-2 pr-1 pl-3" data-list-scroller="">
            {list.isPending ? (
              <div className="flex flex-col gap-3 p-2" data-state="loading">
                {[0, 1, 2].map((row) => (
                  <Skeleton key={row} className="h-9" />
                ))}
              </div>
            ) : list.isError ? (
              <ErrorNotice
                title={t("sessions.list.unreadable")}
                message={messageOf(list.error)}
                paths={[repository.path]}
                className="m-1"
              />
            ) : rows.length === 0 ? (
              <EmptyState
                data-state="empty"
                icon={<ChatBotIcon />}
                title={t("sessions.drawer.empty")}
                className="m-1"
              >
                {t("sessions.list.emptyHelp")}
              </EmptyState>
            ) : (
              <VirtualList
                items={rows}
                size={() => SESSION_ROW_HEIGHT}
                data-session-list={current.kind === "task" ? current.branch : current.path}
                data-session-total={rows.length}
                render={(row, style) => (
                  <SessionRow
                    key={row.key}
                    info={row.info}
                    lastAt={row.entry.lastAt}
                    startedAt={row.info.startedAt}
                    now={now}
                    locations={locations}
                    style={style}
                    first={row.first}
                    scrollKey={`drawer:${row.key}`}
                    group={targetKey(current)}
                    onMove={() => setMoving(row.info)}
                    onPutBack={() => {
                      bind.mutate(
                        { session: row.info.key, branch: null },
                        {
                          onSuccess: () => announce(t("sessions.menu.putBackDone")),
                        }
                      )
                    }}
                  />
                )}
              />
            )}
          </SheetBody>
          <div className="flex min-h-12 shrink-0 items-center gap-2 border-t border-line-2 px-[18px]">
            <Link
              to="/repos/$repoId/sessions"
              params={{ repoId: String(repository.id) }}
              search={{ view: current.kind === "task" ? "tasks" : "locations" }}
              className={buttonVariants({ variant: "outline" })}
              data-action="all-sessions"
              onClick={onClose}
            >
              <BulletListIcon />
              {t("sessions.drawer.all", { repository: repository.name })}
            </Link>
          </div>
          {/* Inside the drawer, so that the drawer knows the dialog as its own (nested). */}
          <MoveSessionDialog
            session={moving}
            repositoryId={repository.id}
            branches={branches}
            now={now}
            onClose={() => setMoving(undefined)}
          />
        </SheetContent>
      )}
    </Sheet>
  )
}
