import { Link } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useMachine } from "@/features/machines/list"
import { MachineDot } from "@/features/machines/MachineBits"
import { machineLink } from "@/features/machines/routes"
import type { There, Where } from "@/features/machines/where"
import { stateWords } from "@/features/machines/words"
import { cn } from "@/lib/utils"

/**
 * The first step of a page's breadcrumb on another machine: its state's dot and its name, to
 * its own page, then "/". Nothing on this Mac, so this Mac's pages are as they were. It adds
 * no line: it sits in the top bar's one line.
 */
export function MachineCrumb({ where, className }: { where: Where; className?: string }) {
  if (where.kind === "here") return null
  return <ThereCrumb there={where} className={className} />
}

function ThereCrumb({ there, className }: { there: There; className?: string }) {
  const { t } = useTranslation()
  const status = useMachine(there.machine)
  if (status === undefined) return null
  const connected = status.state.state === "connected"
  return (
    <span className={cn("flex shrink-0 items-center gap-1.5", className)}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              {...machineLink(status.entry.id)}
              className="flex max-w-40 min-w-0 items-center gap-1.5 rounded-xs text-sm font-normal text-muted-foreground hover:text-fg"
              data-machine-crumb={status.entry.name}
              data-machine-state={status.state.state}
            />
          }
        >
          <MachineDot status={status} />
          <span className="truncate">{status.entry.name}</span>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {connected ? stateWords(status.state, t) : t("machines.crumb.stale")}
        </TooltipContent>
      </Tooltip>
      <span className="text-faint">/</span>
    </span>
  )
}
