import type * as React from "react"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import {
  CircleInfoIcon,
  CloneIcon,
  GearIcon,
  RefreshClockwiseIcon,
  TrashIcon,
} from "@/components/icons"
import { Dot } from "@/components/status"
import { copyAndSay } from "@/components/status-pill"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { retryMachine } from "@/features/machines/list"
import { problemWords, stateTone, stateWords } from "@/features/machines/words"
import { Fold } from "@/features/settings/rows"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"
import { cn } from "@/lib/utils"

/** A machine's state as a dot, its words for screen readers. */
export function MachineDot({ status, className }: { status: MachineStatus; className?: string }) {
  const { t } = useTranslation()
  return (
    <Dot tone={stateTone(status.state)} label={stateWords(status.state, t)} className={className} />
  )
}

/**
 * The mark before a machine's name (its state's dot, or This Mac's laptop) in a slot of one
 * width, so that the names start on one line whatever the mark (a cross is wider than a dot).
 */
export function MarkSlot({ children }: { children: React.ReactNode }) {
  return <span className="flex size-3.5 shrink-0 items-center justify-center">{children}</span>
}

/** A machine's state in a few words after its dot (a list's row, the switcher's items). */
export function MachineStateLine({
  status,
  className,
}: {
  status: MachineStatus
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <span
      className={cn("flex min-w-0 items-center gap-1.5 text-xs text-fg-2", className)}
      data-machine-state={status.state.state}
    >
      <MachineDot status={status} />
      <span className="truncate">{stateWords(status.state, t)}</span>
    </span>
  )
}

/**
 * Why a machine is not connected and what to do, with what ssh or the helper said under
 * Details (as text, never as anything else), and Retry. While it connects: that it does.
 */
export function MachineProblem({ status }: { status: MachineStatus }) {
  const { t } = useTranslation()
  const [asked, setAsked] = useState(false)
  const { state, entry } = status
  if (state.state === "connected") return null
  if (state.state !== "down")
    return (
      <p className="text-cap text-muted-foreground" data-machine-problem="connecting">
        {t("machines.page.connecting", { machine: entry.name })}
      </p>
    )
  const words = problemWords(state.problem, entry, state.retryAt !== null, t)
  return (
    <div className="flex flex-col gap-1.5" data-machine-problem={state.problem}>
      <p className="text-sm text-fg">{words.why}</p>
      {words.what !== null && <p className="text-cap text-muted-foreground">{words.what}</p>}
      {state.detail !== null && (
        <Fold label={t("machines.problem.details")} defaultOpen={false} data-machine-detail="">
          <p className="font-mono text-cap [overflow-wrap:anywhere] whitespace-pre-wrap text-fg-2">
            {state.detail}
          </p>
        </Fold>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-action="machine-retry"
          disabled={asked}
          onClick={() => {
            setAsked(true)
            void retryMachine(entry.id).finally(() => {
              setAsked(false)
            })
          }}
        >
          <RefreshClockwiseIcon />
          {t("machines.problem.retry")}
        </Button>
      </div>
    </div>
  )
}

/**
 * The items of a machine's "…" menu wherever it shows (the sidebar's switcher, Settings): Retry
 * while it is down, its details, and its target to copy. What is in it is fixed when it opens.
 */
export function MachineMenuItems({
  status,
  onDetails,
  onEdit,
  onRemove,
}: {
  status: MachineStatus
  onDetails: () => void
  /** Settings' rows only: the sidebar's menu does not change the list. */
  onEdit?: () => void
  onRemove?: () => void
}) {
  const { t } = useTranslation()
  const { entry } = status
  // What the menu holds is fixed when it opens (it mounts then): a state that changes while it
  // is open neither adds Retry nor takes it away.
  const [down] = useState(status.state.state === "down")
  return (
    <>
      {down && (
        <DropdownMenuItem
          data-action="machine-retry"
          onClick={() => {
            void retryMachine(entry.id)
          }}
        >
          <RefreshClockwiseIcon />
          {t("machines.menu.retry")}
        </DropdownMenuItem>
      )}
      {onEdit !== undefined && (
        <DropdownMenuItem data-action="machine-edit" onClick={onEdit}>
          <GearIcon />
          {t("machines.menu.edit")}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem data-action="machine-details" onClick={onDetails}>
        <CircleInfoIcon />
        {t("machines.menu.details")}
      </DropdownMenuItem>
      <DropdownMenuItem
        data-action="copy-machine-target"
        onClick={() => {
          void copyAndSay(
            entry.target,
            t("machines.announce.targetCopied", { machine: entry.name }),
            t("machines.announce.targetNotCopied", { machine: entry.name })
          )
        }}
      >
        <CloneIcon />
        {t("machines.menu.copyTarget")}
      </DropdownMenuItem>
      {onRemove !== undefined && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem data-action="machine-remove" variant="destructive" onClick={onRemove}>
            <TrashIcon />
            {t("machines.menu.remove")}
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}
