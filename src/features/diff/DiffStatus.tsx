import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { FileCheckIcon, LoaderIcon } from "@/components/icons"
import type { DiffSession } from "@/features/diff/session"
import { useStore } from "@/features/diff/store"
import { useHighlightHealth } from "@/features/diff/worker-pool"

function Centered({
  children,
  state,
  icon,
}: {
  children: React.ReactNode
  state: string
  icon: React.ReactNode
}) {
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
      <span className="text-faint [&_svg]:size-5">{icon}</span>
      <p data-diff-state={state}>{children}</p>
    </div>
  )
}

/**
 * What the diff area says when there is no diff to look at (loading, no changes, git
 * failed), and the problems worth interrupting for while there is one, each in one line
 * with its details on demand.
 */
export function DiffStatus({ session }: { session: DiffSession }) {
  const { t } = useTranslation()
  const state = useStore(session.state)
  const health = useHighlightHealth()

  const banners = (
    <div className="absolute inset-x-2 top-2 z-10 flex flex-col gap-1.5">
      {state.phase !== "failed" && state.error !== undefined && (
        <ErrorNotice
          data-diff-banner="reload"
          title={t("diff.status.couldNotRefresh")}
          message={state.error}
          className="shadow-pop"
        />
      )}
      {health.errors.length > 0 && (
        <ErrorNotice
          data-diff-banner="highlight"
          title={
            health.workersFailed
              ? t("diff.status.highlightFailedEverywhere")
              : t("diff.status.highlightFailed")
          }
          message={health.errors.join("\n")}
          className="shadow-pop"
        />
      )}
    </div>
  )

  if (state.phase === "failed")
    return (
      <>
        {banners}
        <div
          data-diff-state="failed"
          className="absolute inset-0 flex flex-col items-center justify-center p-8"
        >
          <ErrorNotice
            title={t("diff.status.couldNotLoad")}
            message={state.error}
            className="w-full max-w-3xl"
          />
        </div>
      </>
    )
  if (state.shownFiles > 0) return banners
  if (state.phase === "loading")
    return (
      <>
        {banners}
        <Centered state="loading" icon={<LoaderIcon className="animate-spin" />}>
          {t("diff.status.loading")}
        </Centered>
      </>
    )
  return (
    <>
      {banners}
      <Centered state="empty" icon={<FileCheckIcon />}>
        {state.files.length === 0 ? t("diff.status.noChanges") : t("diff.status.nothingLeft")}
      </Centered>
    </>
  )
}
