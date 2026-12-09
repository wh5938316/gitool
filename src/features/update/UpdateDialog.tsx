import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { StateLine, useActionLabel } from "@/features/update/AboutSection"
import {
  actionOf,
  cannotReplaceSentence,
  formatDate,
  showsPill,
  type UpdateAction,
  versionOf,
} from "@/features/update/model"
import { press, setUpdateDialogOpen, useUpdate, useUpdateDialogOpen } from "@/features/update/store"
import type { UpdateRelease } from "@/lib/bindings/UpdateRelease"
import type { UpdateState } from "@/lib/bindings/UpdateState"

const releaseOf = (state: UpdateState): UpdateRelease | null =>
  "release" in state ? state.release : null

/**
 * The sidebar's pill for a newer version: at the end of the Settings row, over it (the row
 * moves nothing to make room), shown from the version being found until it is installed.
 * Opens the update dialog.
 */
export function UpdatePill() {
  const { t } = useTranslation()
  const info = useUpdate()
  if (info === null || !showsPill(info.state)) return null
  const version = versionOf(info.state) ?? ""
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-update-pill={info.state.state}
            aria-label={t("update.pill.tooltip", { version })}
            onClick={() => {
              setUpdateDialogOpen(true)
            }}
            className="mp-press absolute top-1.5 right-1.5 z-[2] flex h-[18px] items-center rounded-full bg-tint px-1.5 text-[11px] leading-none font-medium text-tint-fg hover:bg-tint/90"
          />
        }
      >
        {t("update.pill.label")}
      </TooltipTrigger>
      <TooltipContent>{t("update.pill.tooltip", { version })}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The update dialog, opened from the pill: the version, where updating stands, when it was
 * released, its notes as written (free text, plain text, never translated), and the same one
 * button as Settings (restart to update, once it is ready). Fixed at the top like every dialog;
 * the body scrolls when the notes are long.
 */
export function UpdateDialog() {
  const { t } = useTranslation()
  const open = useUpdateDialogOpen()
  const info = useUpdate()
  const label = useActionLabel()
  const popup = useRef<HTMLDivElement>(null)
  const state = info?.state
  const current = state === undefined ? null : releaseOf(state)
  // Kept while the dialog closes after the release went away (a later check started), so that
  // its content does not vanish mid-animation.
  const [last, setLast] = useState<UpdateRelease | null>(null)
  if (current !== null && current !== last) setLast(current)
  const release = current ?? last
  const action = state === undefined || current === null ? null : actionOf(state)
  const released = release?.date == null ? null : formatDate(release.date)
  return (
    <Dialog open={open && current !== null} onOpenChange={setUpdateDialogOpen}>
      {state !== undefined && release !== null && (
        <DialogContent
          ref={popup}
          // The dialog itself takes the focus: its first control may be the (i), whose tooltip
          // would come up as if the keyboard had put it there. Tab goes on from here.
          initialFocus={popup}
          data-dialog="update"
          data-update-dialog={state.state}
        >
          <DialogHeader>
            <DialogTitle>{t("update.dialog.title", { version: release.version })}</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3">
            <div className="flex flex-col gap-1 text-cap">
              <span className="text-fg-2">
                <StateLine state={state} reasonShown />
              </span>
              {state.state === "cannotReplace" && (
                <span className="text-fg-2" data-cannot-replace={state.reason}>
                  {cannotReplaceSentence(state.reason)}
                </span>
              )}
              {released !== null && (
                <span className="text-muted-foreground">
                  {t("update.dialog.released", { date: released })}
                </span>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-cap font-medium text-muted-foreground">
                {t("update.dialog.notes")}
              </span>
              {release.notes === null ? (
                <span className="text-cap text-muted-foreground">{t("update.dialog.noNotes")}</span>
              ) : (
                // Free text from whoever made the release: plain text, never markup.
                <div
                  data-release-notes=""
                  className="rounded-lg bg-card-2 px-3 py-2 font-mono text-cap [overflow-wrap:anywhere] whitespace-pre-wrap text-fg"
                >
                  {release.notes}
                </div>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              variant="ghost"
              data-update-later=""
              onClick={() => {
                setUpdateDialogOpen(false)
              }}
            >
              {t("update.dialog.later")}
            </Button>
            {action !== null && (
              <PrimaryAction
                label={label(action.action)}
                enabled={action.enabled}
                action={action.action}
              />
            )}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

function PrimaryAction({
  label,
  enabled,
  action,
}: {
  label: string
  enabled: boolean
  action: UpdateAction
}) {
  return (
    <Button
      className="min-w-[136px]"
      disabled={!enabled}
      data-update-action={action}
      onClick={() => {
        void press(action)
      }}
    >
      {label}
    </Button>
  )
}
