import { useTranslation } from "react-i18next"

import { BookBookmarkIcon, CursorRaysIcon } from "@/components/icons"
import { EmptyState, TopBar } from "@/components/page"
import { useMachine } from "@/features/machines/list"
import { MachineProblem, MachineStateLine } from "@/features/machines/MachineBits"
import { MachinePage, MachineTitle } from "@/features/machines/MachinePage"
import type { There } from "@/features/machines/where"
import { useRepositories } from "@/features/repos/queries"

/** Another machine's own page: its state, and the way to its repositories (the sidebar). */
export function MachineHome({ machineId }: { machineId: string }) {
  return <MachinePage machineId={machineId}>{(there) => <Home there={there} />}</MachinePage>
}

function Home({ there }: { there: There }) {
  const { t } = useTranslation()
  const status = useMachine(there.machine)
  const repositories = useRepositories(there)
  if (status === undefined) return null
  const empty = repositories.data?.length === 0
  return (
    <>
      <TopBar actions={<MachineStateLine status={status} />}>
        <MachineTitle status={status} />
      </TopBar>
      {/* Outside the page's view: what was read is faded while the machine is down, its state
          and what to do are not. */}
      {status.state.state !== "connected" && (
        <div
          className="mx-4 mt-3 shrink-0 rounded-2xl border border-line bg-card p-4"
          data-machine-state-card=""
        >
          <MachineProblem status={status} />
        </div>
      )}
      {/* In the middle of what is left, as This Mac's home is in the middle of its own. */}
      <div
        className="mp-view flex min-h-0 flex-1 flex-col items-center justify-center p-8"
        data-state="machine-home"
      >
        {repositories.isError ? (
          <p className="text-cap text-muted-foreground">
            {t("machines.page.unreadable", { machine: status.entry.name })}
          </p>
        ) : empty ? (
          <EmptyState
            icon={<BookBookmarkIcon />}
            title={t("machines.home.noRepositories", { machine: status.entry.name })}
            className="w-full max-w-md border-solid bg-card"
          >
            {t("machines.home.noRepositoriesHelp")}
          </EmptyState>
        ) : (
          <EmptyState
            icon={<CursorRaysIcon />}
            title={t("app.home.chooseRepository")}
            className="w-full max-w-md border-none"
          />
        )}
      </div>
    </>
  )
}
