import { useNavigate } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { LaptopIcon } from "@/components/icons"
import { RowMenuButton } from "@/components/row-menu"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  MachineDot,
  MachineMenuItems,
  MachineProblem,
  MarkSlot,
} from "@/features/machines/MachineBits"
import { machineLink } from "@/features/machines/routes"
import { stateWords } from "@/features/machines/words"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"

/** This Mac's value in the switcher: never a machine's id (those start with `m-`). */
const THIS_MAC = "here"

/**
 * The top of the sidebar once other machines are in the list: which machine's repositories it
 * lists (This Mac, or one of them, each with its state's dot), and the chosen machine's "…"
 * menu (Retry, Details…, Copy SSH target). Under it, while the chosen machine is not
 * connected, its state, why on hover. Choosing goes to that machine's page.
 */
export function MachineSwitcher({
  machines,
  chosen,
  onDetails,
}: {
  machines: ReadonlyArray<MachineStatus>
  chosen: MachineStatus | undefined
  onDetails: (id: string) => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const items = [
    { value: THIS_MAC, label: t("machines.switcher.thisMac") },
    ...machines.map((one) => ({ value: one.entry.id, label: one.entry.name })),
  ]
  return (
    <div className="flex shrink-0 flex-col gap-1 px-2.5 pb-1.5" data-machine-switcher="">
      <div className="flex items-center gap-1">
        <Select
          items={items}
          value={chosen?.entry.id ?? THIS_MAC}
          onValueChange={(value) => {
            if (value === THIS_MAC) void navigate({ to: "/" })
            else if (typeof value === "string") void navigate(machineLink(value))
          }}
        >
          <SelectTrigger
            aria-label={t("machines.switcher.label")}
            className="min-w-0 flex-1"
            data-machine-select={chosen?.entry.name ?? THIS_MAC}
          >
            <SelectValue>
              {() =>
                chosen === undefined ? (
                  <span className="flex min-w-0 items-center gap-1.5">
                    <MarkSlot>
                      <LaptopIcon className="size-3.5 text-muted-foreground" />
                    </MarkSlot>
                    <span className="truncate">{t("machines.switcher.thisMac")}</span>
                  </span>
                ) : (
                  <span className="flex min-w-0 items-center gap-1.5">
                    <MarkSlot>
                      <MachineDot status={chosen} />
                    </MarkSlot>
                    <span className="truncate">{chosen.entry.name}</span>
                  </span>
                )
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={THIS_MAC} data-machine-option={THIS_MAC}>
              <MarkSlot>
                <LaptopIcon className="size-3.5 text-muted-foreground" />
              </MarkSlot>
              {t("machines.switcher.thisMac")}
            </SelectItem>
            {machines.map((one) => (
              <SelectItem
                key={one.entry.id}
                value={one.entry.id}
                data-machine-option={one.entry.name}
                data-machine-state={one.state.state}
              >
                <MarkSlot>
                  <MachineDot status={one} />
                </MarkSlot>
                <span className="truncate">{one.entry.name}</span>
                <span className="ml-auto pl-3 text-cap text-faint">{stateWords(one.state, t)}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {chosen !== undefined && (
          <RowMenuButton
            alwaysShown
            label={t("common.row.actions", { name: chosen.entry.name })}
            className="size-7"
            items={
              <MachineMenuItems
                status={chosen}
                onDetails={() => {
                  onDetails(chosen.entry.id)
                }}
              />
            }
          />
        )}
      </div>
      {chosen !== undefined && chosen.state.state !== "connected" && (
        <HoverCard>
          {/* Its dot and words under the select's own: the trigger's border and padding in
              (9px), the dot in the same slot. */}
          <HoverCardTrigger
            render={
              <span
                className="flex min-w-0 items-center gap-1.5 px-[9px] text-cap text-fg-2"
                data-machine-state-line=""
                data-machine-state={chosen.state.state}
              />
            }
          >
            <MarkSlot>
              <MachineDot status={chosen} />
            </MarkSlot>
            <span className="truncate">{stateWords(chosen.state, t)}</span>
          </HoverCardTrigger>
          <HoverCardContent data-machine-card="">
            <MachineProblem status={chosen} />
          </HoverCardContent>
        </HoverCard>
      )}
    </div>
  )
}
