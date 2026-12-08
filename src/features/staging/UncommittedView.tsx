import { useQueryClient } from "@tanstack/react-query"
import { type Ref, useEffect, useMemo, useState } from "react"

import { InfoTip } from "@/components/info-tip"
import { Dot } from "@/components/status"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { type DiffStaging, DiffView } from "@/features/diff/DiffView"
import { messageOf } from "@/features/diff/load"
import type { DiffViewHandle } from "@/features/diff/session"
import type { DiffSource } from "@/features/diff/source"
import { useStore } from "@/features/diff/store"
import { openOperation } from "@/features/operations/runner"
import { StagingController } from "@/features/staging/controller"
import { HeaderModeTick, HeaderTick } from "@/features/staging/HeaderTicks"
import { MARK_CSS, installLineMarks } from "@/features/staging/line-marks"
import { summarize } from "@/features/staging/model"
import { readUncommitted, useUncommitted } from "@/features/staging/queries"
import { StagingList } from "@/features/staging/StagingList"
import { words } from "@/features/staging/words"
import type { Uncommitted } from "@/lib/bindings/Uncommitted"

/** The staging controller of the view on screen, for the self-tests (one at a time). */
export const shownStaging: { current: StagingController | null } = { current: null }

/**
 * The bar over the Uncommitted diff: how much is ticked, what deserves a look before a commit
 * (staged changes the files no longer show, a tick that did not go through), what stands in the
 * way, and Commit…, which opens the commit's preview and message.
 */
function CommitBar({
  controller,
  query,
}: {
  controller: StagingController
  query: { data: Uncommitted | undefined; error: unknown; isError: boolean }
}) {
  const data = useStore(controller.data)
  const problem = useStore(controller.problem)
  const summary = data === undefined ? undefined : summarize(data.uncommitted)
  const blockers = data?.uncommitted.blockers ?? []
  const canCommit = summary !== undefined && summary.stagedFiles > 0 && blockers.length === 0
  const commit = (
    <Button
      size="sm"
      data-action="commit"
      disabled={!canCommit}
      onClick={() => {
        openOperation(controller.repositoryId, { kind: "commit", message: null }, controller.folder)
      }}
    >
      {words.commit}
    </Button>
  )
  return (
    <div className="flex shrink-0 flex-col" data-commit-bar>
      <div className="flex h-9 items-center gap-3 border-b border-line-2 bg-card px-3 text-xs">
        <span className="flex min-w-0 items-center gap-2" data-staged-summary>
          {summary === undefined ? (
            query.isError ? (
              <span className="truncate text-err" title={messageOf(query.error)}>
                {words.readFailed(messageOf(query.error))}
              </span>
            ) : (
              <>
                <Skeleton className="h-3 w-32" />
                <span className="sr-only">{words.reading}</span>
              </>
            )
          ) : summary.stagedFiles === 0 ? (
            <span className="text-muted-foreground">{words.nothingStaged}</span>
          ) : (
            // Files only: the lines staged of a file read whole, or of a staged change the files
            // no longer show, are not known here (the commit's preview counts them all).
            <span className="font-medium text-fg">
              {words.staged(summary.stagedFiles, summary.files)}
            </span>
          )}
        </span>
        {summary !== undefined && summary.hidden > 0 && (
          <span className="flex shrink-0 items-center gap-1 text-warn" data-hidden-count>
            <Dot tone="warn" label={words.hiddenCount(summary.hidden)} />
            {words.hiddenCount(summary.hidden)}
            <InfoTip>{words.hiddenTip}</InfoTip>
          </span>
        )}
        {problem !== undefined && (
          <Tooltip>
            <TooltipTrigger
              render={<span data-stage-problem className="min-w-0 truncate text-err" />}
            >
              {problem}
            </TooltipTrigger>
            <TooltipContent className="max-w-96 whitespace-normal">{problem}</TooltipContent>
          </Tooltip>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {controller.lineMarks ? (
            <InfoTip label={words.howTitle}>{words.how}</InfoTip>
          ) : (
            <span className="flex items-center gap-1 text-muted-foreground" data-no-line-marks>
              <InfoTip label={words.noLineMarks}>{words.noLineMarks}</InfoTip>
            </span>
          )}
          {canCommit ? (
            commit
          ) : (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>{commit}</TooltipTrigger>
              <TooltipContent>
                {blockers.length > 0 ? words.commitBlocked : words.commitNothing}
              </TooltipContent>
            </Tooltip>
          )}
        </span>
      </div>
      {blockers.length > 0 && (
        <div
          className="flex min-w-0 items-baseline gap-2 border-b border-line-2 bg-err-soft px-3 py-1.5 text-xs text-err"
          data-stage-blockers
        >
          <Dot tone="err" label={words.blocked} className="translate-y-[-1px]" />
          <span className="shrink-0 font-medium">{words.blocked}</span>
          {/* Each reason as the core wrote it, one to a line. */}
          <ul className="flex min-w-0 flex-col gap-0.5">
            {blockers.map((blocker) => (
              <li key={blocker} className="text-pretty" data-stage-blocker>
                {blocker}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * A checkout's uncommitted changes as one diff (HEAD against the files, untracked ones
 * included): every file ticked in the list, every changed line's number a switch, every run of
 * them with a strip that switches the whole run. Ticked is what the next commit takes. Ticking stages in the real index (and what is staged elsewhere shows ticked);
 * the diff itself never reloads for it.
 */
export function UncommittedView({
  repositoryId,
  folder,
  source,
  colorScheme,
  onView,
}: {
  repositoryId: number
  folder: string
  source: DiffSource
  colorScheme: "light" | "dark"
  onView: Ref<DiffViewHandle>
}) {
  const client = useQueryClient()
  const query = useUncommitted(folder)
  const [controller] = useState(
    () =>
      new StagingController(
        repositoryId,
        folder,
        () => readUncommitted(client, folder),
        installLineMarks()
      )
  )
  useEffect(() => {
    if (query.data !== undefined) controller.setData(query.data)
  }, [controller, query.data])
  useEffect(() => {
    shownStaging.current = controller
    return () => {
      if (shownStaging.current === controller) shownStaging.current = null
    }
  }, [controller])
  const staging = useMemo<DiffStaging>(
    () => ({
      renderFileList: (session) => <StagingList controller={controller} session={session} />,
      renderHeaderPrefix: (item) => <HeaderTick controller={controller} item={item} />,
      renderHeaderMetadata: (item) => <HeaderModeTick controller={controller} item={item} />,
      css: controller.lineMarks ? MARK_CSS : "",
      onLineNumberClick: controller.lineMarks ? controller.onLineNumberClick : undefined,
      attach: (session) => controller.attach(session),
    }),
    [controller]
  )
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-uncommitted={folder}
      // A press on a changed line's number may become a drag over lines (see the controller).
      onPointerDown={(event) => {
        controller.pointerDown(event.nativeEvent)
      }}
    >
      <CommitBar controller={controller} query={query} />
      <DiffView
        ref={onView}
        source={source}
        staging={staging}
        colorScheme={colorScheme}
        className="min-h-0 flex-1"
      />
    </div>
  )
}
