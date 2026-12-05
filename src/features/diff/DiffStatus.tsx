import type { DiffSession } from "@/features/diff/session"
import { useStore } from "@/features/diff/store"
import { useHighlightHealth } from "@/features/diff/worker-pool"

function Centered({ children, state }: { children: React.ReactNode; state: string }) {
  return (
    <div
      data-diff-state={state}
      className="pointer-events-none absolute inset-0 flex items-center justify-center p-8 text-sm text-muted-foreground"
    >
      {children}
    </div>
  )
}

function Banner({ children, kind }: { children: React.ReactNode; kind: string }) {
  return (
    <div
      role="alert"
      data-diff-banner={kind}
      className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
    >
      {children}
    </div>
  )
}

/**
 * What the diff area says when there is no diff to look at (loading, no changes, git
 * failed), and the problems worth interrupting for while there is one.
 */
export function DiffStatus({ session }: { session: DiffSession }) {
  const state = useStore(session.state)
  const health = useHighlightHealth()

  const banners = (
    <div className="absolute inset-x-0 top-0 z-10">
      {state.phase !== "failed" && state.error !== undefined && (
        <Banner kind="reload">Could not refresh the diff: {state.error}</Banner>
      )}
      {health.errors.length > 0 && (
        <Banner kind="highlight">
          Syntax highlighting failed
          {health.workersFailed ? " in every worker; highlighting on the main thread" : ""}:{" "}
          {health.errors.join("; ")}
        </Banner>
      )}
    </div>
  )

  if (state.phase === "failed")
    return (
      <>
        {banners}
        <div
          data-diff-state="failed"
          className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-8"
        >
          <p className="text-sm font-medium">Could not load the diff</p>
          <pre className="max-h-[60%] max-w-full overflow-auto rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap text-muted-foreground select-text">
            {state.error}
          </pre>
        </div>
      </>
    )
  if (state.shownFiles > 0) return banners
  if (state.phase === "loading")
    return (
      <>
        {banners}
        <Centered state="loading">Loading diff…</Centered>
      </>
    )
  return (
    <>
      {banners}
      <Centered state="empty">
        {state.files.length === 0 ? "No changes" : "No changes left to show"}
      </Centered>
    </>
  )
}
