import { useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { CodeBranchIcon, MagnifierIcon } from "@/components/icons"
import { announce } from "@/components/status-pill"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { messageOf } from "@/features/diff/load"
import type { RepoRef } from "@/features/machines/where"
import { sessionName } from "@/features/sessions/model"
import { useBindSession } from "@/features/sessions/queries"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"
import { cn } from "@/lib/utils"

/** Branches listed at once; typing narrows a longer list (a repository can have hundreds). */
const SHOWN = 80

/**
 * Moves a session to a branch by hand: the repository's branches, narrowed by typing. The
 * session then shows under that branch only, until "Put back" in its menu.
 */
export function MoveSessionDialog({
  session,
  repo,
  branches,
  now,
  onClose,
}: {
  /** The session to move; undefined closes the dialog. */
  session: SessionInfo | undefined
  repo: RepoRef
  /** The repository's branches, in the branch list's order. */
  branches: ReadonlyArray<string>
  now: number
  onClose: () => void
}) {
  const { t } = useTranslation()
  const bind = useBindSession(repo)
  const [typed, setTyped] = useState("")
  // The last session shown stays while the dialog fades out.
  const [shown, setShown] = useState(session)
  if (session !== undefined && session !== shown) setShown(session)
  const current = session ?? shown
  const wanted = typed.trim().toLowerCase()
  const matching = branches.filter((branch) => branch.toLowerCase().includes(wanted))
  const close = () => {
    setTyped("")
    bind.reset()
    onClose()
  }
  const choose = (branch: string) => {
    if (current === undefined) return
    bind.mutate(
      { session: current.key, branch },
      {
        onSuccess: () => {
          announce(t("sessions.move.done", { session: sessionName(current, now), branch }))
          close()
        },
      }
    )
  }
  return (
    <Dialog
      open={session !== undefined}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      {current !== undefined && (
        <DialogContent data-dialog="move-session" data-move-session={current.sessionId}>
          <DialogHeader className="flex-col items-start justify-center gap-0.5 pr-12">
            <DialogTitle>{t("sessions.move.title")}</DialogTitle>
            <DialogDescription className="w-full truncate text-cap text-muted-foreground">
              {sessionName(current, now)}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-2.5">
            <div className="relative flex items-center">
              <MagnifierIcon className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
              <Input
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value)
                }}
                onKeyDown={(event) => {
                  // Enter takes the only branch left.
                  const only = matching.length === 1 ? matching[0] : undefined
                  if (event.key === "Enter" && only !== undefined) choose(only)
                }}
                placeholder={t("sessions.move.find")}
                aria-label={t("sessions.move.find")}
                className="pl-7"
                data-move-filter
              />
            </div>
            <ul className="flex flex-col" aria-label={t("sessions.move.branches")}>
              {matching.slice(0, SHOWN).map((branch) => {
                const here = current.binding?.branch === branch
                return (
                  <li key={branch}>
                    <button
                      type="button"
                      data-move-to={branch}
                      disabled={bind.isPending || here}
                      onClick={() => {
                        choose(branch)
                      }}
                      className={cn(
                        "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-menu text-fg outline-none hover:bg-pill focus-visible:bg-pill disabled:text-faint",
                        here && "bg-sel"
                      )}
                    >
                      <CodeBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 truncate">{branch}</span>
                      {here && (
                        <span className="ml-auto text-cap text-muted-foreground">
                          {t("sessions.move.here")}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
            {matching.length === 0 && (
              <p className="px-2 text-xs text-muted-foreground">{t("sessions.move.noMatch")}</p>
            )}
            {matching.length > SHOWN && (
              <p className="px-2 text-cap text-muted-foreground">
                {t("sessions.move.more", { n: matching.length - SHOWN })}
              </p>
            )}
            {bind.isError && (
              <ErrorNotice
                title={t("sessions.move.failed")}
                message={messageOf(bind.error)}
                data-move-error=""
              />
            )}
            <p className="text-cap text-pretty text-faint">{t("sessions.move.help")}</p>
          </DialogBody>
        </DialogContent>
      )}
    </Dialog>
  )
}
