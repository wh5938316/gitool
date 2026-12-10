import { useQueryClient } from "@tanstack/react-query"
import type * as React from "react"
import { useTranslation } from "react-i18next"

import { LinkSlashIcon, ServerIcon } from "@/components/icons"
import { EmptyState, PageTitle, PageView, TopBar } from "@/components/page"
import { thereOf, useMachines } from "@/features/machines/list"
import { MachineDot, MachineProblem } from "@/features/machines/MachineBits"
import { type There, machineRepo } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"

/**
 * A page of another machine: `children` drawn with the machine as it is reached now, or, while
 * it is not connected, as it was last (faded, and asked nothing: `reachable`). A machine not in
 * the list, and one not reached in this run (or whose page was never read before it went
 * down), shows its state in place of the page.
 */
export function MachinePage({
  machineId,
  repoId,
  children,
}: {
  machineId: string
  /** The repository the page is of; none for the machine's own pages. */
  repoId?: number
  children: (there: There) => React.ReactNode
}) {
  const client = useQueryClient()
  const machines = useMachines()
  // A moment at start, before the list is read.
  if (!machines.read) return null
  const status = machines.machines.find((one) => one.entry.id === machineId)
  if (status === undefined) return <UnknownMachine />
  const there = thereOf(status)
  const connected = status.state.state === "connected"
  const read =
    there !== null &&
    client.getQueryData(
      repoId === undefined
        ? queryKeys.repositories(there)
        : queryKeys.overview(machineRepo(there, repoId))
    ) !== undefined
  if (there === null || (!connected && !read)) return <NotReached status={status} />
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-machine-page={status.entry.name}
      data-machine-down={connected ? undefined : ""}
    >
      {children(there)}
    </div>
  )
}

function UnknownMachine() {
  const { t } = useTranslation()
  return (
    <>
      <TopBar>
        <PageTitle>{t("machines.page.unknown")}</PageTitle>
      </TopBar>
      <PageView data-state="unknown-machine">
        <EmptyState
          icon={<ServerIcon />}
          title={t("machines.page.unknown")}
          className="mt-2 border-solid bg-card"
        >
          {t("machines.page.unknownHelp")}
        </EmptyState>
      </PageView>
    </>
  )
}

/** A machine's name and state in its pages' top bar, when there is no page to show. */
export function MachineTitle({ status }: { status: MachineStatus }) {
  return (
    <PageTitle className="flex min-w-0 items-center gap-1.5">
      <MachineDot status={status} />
      <span className="truncate">{status.entry.name}</span>
    </PageTitle>
  )
}

/** A machine not reached (or not read) in this run: why, and Retry. */
function NotReached({ status }: { status: MachineStatus }) {
  const { t } = useTranslation()
  return (
    <>
      <TopBar>
        <MachineTitle status={status} />
      </TopBar>
      <PageView data-state="machine-not-reached">
        <div className="mt-2 flex flex-col gap-3 rounded-2xl border border-line bg-card p-4">
          <p className="flex items-center gap-2 text-sm font-medium text-fg">
            {status.state.state === "down" && (
              <LinkSlashIcon className="size-4 shrink-0 text-muted-foreground" />
            )}
            {status.state.state === "down"
              ? t("machines.page.notConnected", { machine: status.entry.name })
              : t("machines.page.connecting", { machine: status.entry.name })}
          </p>
          {status.state.state === "down" && <MachineProblem status={status} />}
        </div>
      </PageView>
    </>
  )
}
