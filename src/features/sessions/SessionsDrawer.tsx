import { useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { locationLabel } from "@/features/branches/model"
import type { RepoRef } from "@/features/machines/where"
import { lastPart } from "@/features/paths/short-path"
import { type SessionTarget, sessionCount } from "@/features/sessions/model"
import {
  AllSessionsLink,
  TargetSessionList,
  targetKey,
  useTargetSessions,
} from "@/features/sessions/TargetSessions"
import type { RepositoryOverview } from "@/lib/bindings/RepositoryOverview"

/**
 * The sessions of one branch (or of a checkout on no branch), in a drawer at the window's
 * right edge: one row per session, the newest first, only the rows in view in the page (the
 * list a branch page's Sessions tab shows, `TargetSessionList`). The repository's list is asked
 * for when the drawer opens, not before.
 */
export function SessionsDrawer({
  repo,
  target,
  overview,
  now,
  onClose,
}: {
  repo: RepoRef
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
  const sessions = useTargetSessions(repo, overview, current, target !== undefined)
  const { group } = sessions
  const popup = useRef<HTMLDivElement>(null)
  const locations = useMemo(
    () => overview.locations.map((entry) => entry.location),
    [overview.locations]
  )

  const title =
    current === undefined
      ? ""
      : current.kind === "branch"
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
          data-drawer-target={current.kind === "branch" ? current.branch : current.path}
        >
          <SheetHeader>
            <SheetTitle>{t("sessions.page.title")}</SheetTitle>
            <SheetDescription className="truncate">
              {current.kind === "branch"
                ? t("sessions.drawer.ofBranch", { name: title, repository: repository.name })
                : t("sessions.drawer.ofCheckout", { name: title, repository: repository.name })}
              {group !== undefined && ` · ${sessionCount(group.count)}`}
            </SheetDescription>
          </SheetHeader>
          <SheetBody className="relative gap-0 py-2 pr-1 pl-3" data-list-scroller="">
            {/* Its dialog for moving a session is inside the drawer, so that the drawer knows
                it as its own (nested). */}
            <TargetSessionList
              repo={repo}
              overview={overview}
              target={current}
              sessions={sessions}
              now={now}
              place="drawer"
            />
          </SheetBody>
          <div className="flex min-h-12 shrink-0 items-center gap-2 border-t border-line-2 px-[18px]">
            <AllSessionsLink repo={repo} overview={overview} target={current} onClick={onClose} />
          </div>
        </SheetContent>
      )}
    </Sheet>
  )
}
