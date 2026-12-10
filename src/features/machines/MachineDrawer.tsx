import { useState } from "react"
import { useTranslation } from "react-i18next"

import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { thereOf, useMachine } from "@/features/machines/list"
import { MachineProblem, MachineStateLine } from "@/features/machines/MachineBits"
import type { There } from "@/features/machines/where"
import { DEFAULT_HELPER_DIR } from "@/features/machines/words"
import { PathLabel } from "@/features/paths/PathLabel"
import { SessionRootRows } from "@/features/sessions/SessionSettings"
import { useTools, useWatchStatus } from "@/features/settings/queries"
import { ToolState } from "@/features/settings/ToolState"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"

/**
 * A machine's drawer: how it is reached and its state, the helper there, the git and gh it
 * runs, what its file watcher met, and its session folders with Scan now. The helper's
 * identity is not shown.
 */
export function MachineDrawer({
  machineId,
  onClose,
}: {
  machineId: string | null
  onClose: () => void
}) {
  const status = useMachine(machineId ?? "")
  // The last machine shown stays while the drawer slides out.
  const [shown, setShown] = useState(status)
  if (status !== undefined && status !== shown) setShown(status)
  const current = status ?? shown
  return (
    <Sheet
      open={machineId !== null && status !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {current !== undefined && (
        <SheetContent data-drawer="machine" data-drawer-machine={current.entry.name}>
          <SheetHeader>
            <SheetTitle>{current.entry.name}</SheetTitle>
            <SheetDescription>
              <MachineStateLine status={current} />
            </SheetDescription>
          </SheetHeader>
          <SheetBody>
            <Connection status={current} />
            <Reached status={current} />
          </SheetBody>
        </SheetContent>
      )}
    </Sheet>
  )
}

/** A label and its value, a line of the drawer's grid. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="text-cap text-muted-foreground">{label}</span>
      <span className="min-w-0 text-xs text-fg">{children}</span>
    </>
  )
}

function Connection({ status }: { status: MachineStatus }) {
  const { t } = useTranslation()
  const { entry, state } = status
  const helper = state.state === "connected" ? state.helper : status.lastHelper
  return (
    <section className="flex flex-col gap-2.5" data-machine-connection="">
      <h3 className="text-label font-semibold tracking-[0.05em] text-muted-foreground uppercase">
        {t("machines.drawer.connection")}
      </h3>
      <div className="grid grid-cols-[fit-content(112px)_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2">
        <Fact label={t("machines.drawer.target")}>
          <span className="font-mono">{entry.target}</span>
        </Fact>
        <Fact label={t("machines.drawer.folder")}>
          <span className="font-mono">{entry.helperDir ?? DEFAULT_HELPER_DIR}</span>
        </Fact>
        <Fact label={t("machines.drawer.helper")}>
          {helper === null
            ? t("machines.drawer.helperUnknown")
            : t("machines.drawer.helperFacts", {
                version: helper.version,
                platform: helper.platform,
              })}
        </Fact>
      </div>
      {state.state !== "connected" && <MachineProblem status={status} />}
    </section>
  )
}

/** What only a machine reached in this run can say. */
function Reached({ status }: { status: MachineStatus }) {
  const there = thereOf(status)
  if (there === null) return null
  return (
    <>
      <Tools there={there} />
      <Watching there={there} />
      <Sessions there={there} />
    </>
  )
}

/**
 * The machine's sessions: the rows Settings has for this Mac's, set out by their own start
 * padding so that their words are on the drawer's line; at the end only as far as the body's
 * own padding, or the body scrolls sideways.
 */
function Sessions({ there }: { there: There }) {
  const { t } = useTranslation()
  return (
    <section className="flex flex-col gap-1" data-machine-sessions="">
      <h3 className="text-label font-semibold tracking-[0.05em] text-muted-foreground uppercase">
        {t("machines.drawer.sessions")}
      </h3>
      <div className="-mr-2.5 -ml-3.5 flex flex-col">
        <SessionRootRows where={there} />
      </div>
    </section>
  )
}

function Tools({ there }: { there: There }) {
  const { t } = useTranslation()
  const tools = useTools(there)
  return (
    <section className="flex flex-col gap-2.5" data-machine-tools="">
      <h3 className="text-label font-semibold tracking-[0.05em] text-muted-foreground uppercase">
        {t("machines.drawer.tools")}
      </h3>
      {tools.isError ? (
        <p className="text-cap text-muted-foreground">{t("machines.drawer.unreadable")}</p>
      ) : tools.data === undefined ? null : (
        <div className="grid grid-cols-[fit-content(112px)_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
          {(["git", "gh"] as const).map((tool) => {
            const report = tools.data[tool]
            return (
              <div key={tool} className="contents" data-machine-tool={tool}>
                <span className="text-xs font-medium text-fg">{tool}</span>
                <span className="min-w-0 truncate text-cap text-muted-foreground">
                  {report.path === null ? "" : <PathLabel path={report.path} />}
                  {report.version === null ? "" : ` · ${report.version}`}
                </span>
                <ToolState tool={tool} status={report} />
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function Watching({ there }: { there: There }) {
  const { t } = useTranslation()
  const watch = useWatchStatus(there)
  return (
    <section className="flex flex-col gap-2" data-machine-watching="">
      <h3 className="text-label font-semibold tracking-[0.05em] text-muted-foreground uppercase">
        {t("machines.drawer.watching")}
      </h3>
      {watch.isError ? (
        <p className="text-cap text-muted-foreground">{t("machines.drawer.unreadable")}</p>
      ) : watch.data === undefined ? null : (
        <>
          <p className="text-xs text-fg">
            {t("machines.drawer.watched", { count: watch.data.repositories })}
          </p>
          {watch.data.errors.length === 0 ? (
            <p className="text-cap text-muted-foreground">{t("machines.drawer.noProblems")}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {watch.data.errors.map((problem) => (
                <li
                  key={problem.message}
                  className="font-mono text-cap [overflow-wrap:anywhere] text-fg-2"
                >
                  {problem.message}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
