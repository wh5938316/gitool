import { Fragment, useCallback, useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { ArrowLeftIcon } from "@/components/icons"
import { RowMenuButton } from "@/components/row-menu"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { HashButton, MergeMark, UnpushedMark, commitMenuItems } from "@/features/commits/CommitBits"
import { useMessageTree } from "@/features/commits/message-tree"
import { MessageMarkdown } from "@/features/commits/MessageMarkdown"
import type { CommitsPlan } from "@/features/commits/model"
import { TopPeople } from "@/features/commits/People"
import { useCommitDetails } from "@/features/commits/queries"
import { SubjectText } from "@/features/commits/Subject"
import { DiffView } from "@/features/diff/DiffView"
import { messageOf } from "@/features/diff/load"
import type { DiffViewHandle } from "@/features/diff/session"
import { commitSource } from "@/features/diff/source"
import type { RepoRef } from "@/features/machines/where"
import { ScrollEnds } from "@/features/scroll/ScrollEnds"
import { exactTime } from "@/features/sessions/model"
import { TimeAgo } from "@/features/sessions/SessionBits"
import type { CommitDetails } from "@/lib/bindings/CommitDetails"
import type { CommitSummary } from "@/lib/bindings/CommitSummary"
import type { CommitTrailer } from "@/lib/bindings/CommitTrailer"
import type { PushTarget } from "@/lib/bindings/PushTarget"

type Props = {
  repo: RepoRef
  plan: CommitsPlan
  id: string
  /** The commit as its list row has it, when it is in the list: shown at once. */
  known: CommitSummary | undefined
  /** What the list measured "not pushed" against. */
  pushedTo: PushTarget | null
  listKey: string | undefined
  onBack: () => void
  /** The branch page's handle on the diff on screen (its Reload button, the self-tests). */
  onView: (handle: DiffViewHandle | null) => (() => void) | undefined
  colorScheme: "light" | "dark"
  now: number
}

/**
 * The trailers under the message other than co-authors (those are with the author at the
 * top): their keys as written, never translated.
 */
function TrailerList({ trailers }: { trailers: ReadonlyArray<CommitTrailer> }) {
  const { t } = useTranslation()
  return (
    <dl
      aria-label={t("commits.view.trailers")}
      className="mt-2 grid grid-cols-[fit-content(12rem)_1fr] gap-x-3 gap-y-0.5 border-t border-line-2 pt-2 text-cap"
      data-commit-trailers
    >
      {trailers.map((trailer, at) => (
        // oxlint-disable-next-line react/no-array-index-key -- a commit's trailers never move
        <Fragment key={at}>
          <dt className="truncate text-muted-foreground" data-trailer-key>
            {trailer.key}
          </dt>
          <dd className="min-w-0 [overflow-wrap:anywhere] text-fg-2">{trailer.value}</dd>
        </Fragment>
      ))}
    </dl>
  )
}

/**
 * The whole message, folded away under the title until asked for: the subject in full, the
 * body drawn from its Markdown, then the trailers. The Markdown is read (in a worker) as soon
 * as the details come and drawn once the fold is first opened. "Copy message" still copies the
 * message as written.
 */
function MessageFold({
  details,
  subject,
  reading,
}: {
  details: CommitDetails | undefined
  /** The subject as the list has it, shown in full here; the header cuts it to one line. */
  subject: string | undefined
  reading: boolean
}) {
  const { t } = useTranslation()
  const [opened, setOpened] = useState(false)
  const tree = useMessageTree(details?.summary.id, details?.body)
  return (
    <Collapsible
      onOpenChange={(open) => {
        if (open) setOpened(true)
      }}
      render={<div className="flex min-w-0 flex-col" data-commit-message-fold />}
    >
      <CollapsibleTrigger data-fold-toggle="commit-message" label={t("commits.view.message")} />
      <CollapsiblePanel>
        {details === undefined ? (
          <div className="flex flex-col gap-1.5 pt-1.5 pb-0.5" data-reading={reading}>
            <Skeleton className="h-3 w-4/5 rounded-md" />
            <Skeleton className="h-3 w-3/5 rounded-md" />
            <Skeleton className="h-3 w-2/3 rounded-md" />
          </div>
        ) : (
          <div
            className="max-h-64 overflow-y-auto pt-1.5 pb-0.5 text-xs text-fg-2 select-text"
            data-commit-message
          >
            <p className="font-medium [overflow-wrap:anywhere] text-fg" data-commit-message-subject>
              {subject ?? details.summary.subject}
              {details.summary.subjectCut && "…"}
            </p>
            {opened && details.body !== "" && (
              <MessageMarkdown text={details.body} tree={tree} className="mt-1.5" />
            )}
            {details.messageCut && (
              <p className="mt-1.5 text-cap text-muted-foreground">
                {t("commits.view.messageCut")}
              </p>
            )}
            {details.trailers.length > 0 && <TrailerList trailers={details.trailers} />}
          </div>
        )}
      </CollapsiblePanel>
    </Collapsible>
  )
}

/** Who wrote it (side by side with whoever wrote it with them) and when. */
function Byline({ commit, now }: { commit: CommitSummary; now: number }) {
  const { t } = useTranslation()
  return (
    <div
      className="flex h-5 min-w-0 items-center gap-1.5 text-cap text-muted-foreground"
      data-commit-byline
    >
      <TopPeople commit={commit} />
      <span aria-hidden className="text-faint">
        ·
      </span>
      <TimeAgo
        ms={commit.authorTime * 1000}
        now={now}
        what={t("commits.card.written")}
        extra={
          commit.commitTime === commit.authorTime ? undefined : (
            <span className="opacity-70">
              {t("commits.view.committedAt", { time: exactTime(commit.commitTime * 1000) })}
            </span>
          )
        }
      />
      {commit.parents.length === 0 && (
        <>
          <span aria-hidden className="text-faint">
            ·
          </span>
          <span>{t("commits.view.firstCommit")}</span>
        </>
      )}
    </div>
  )
}

/**
 * One commit: its subject, short id, author and time on top, its whole message folded under
 * them, and what it changed below (the diff view, against its first parent). Drawn at once
 * from the list's row when there is one; otherwise the top keeps the shape of what comes
 * while the commit is read, so nothing moves when it does.
 */
export function CommitView({
  repo,
  plan,
  id,
  known,
  pushedTo,
  listKey,
  onBack,
  onView,
  colorScheme,
  now,
}: Props) {
  const { t } = useTranslation()
  const details = useCommitDetails(repo, plan, id, listKey)
  const summary = known ?? details.data?.summary
  const target = known === undefined ? (details.data?.pushedTo ?? null) : pushedTo
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const viewRef = useCallback(
    (handle: DiffViewHandle | null) => {
      setScroller(handle?.probe.scroller() ?? null)
      return onView(handle)
    },
    [onView]
  )
  const reading = summary === undefined
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header
        // 12px in: on the branch page's line (its tabs just above) and its diff's file list's.
        className="flex shrink-0 flex-col gap-1 border-b border-line px-3 pt-1.5 pb-2"
        data-commit-header={id}
        data-reading={reading}
      >
        <div className="flex min-h-[30px] min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-back
            data-action="commit-back"
            onClick={onBack}
            // Its box on the line (the byline's below, the tabs' above), its ground on hover
            // neither sticking out nor sitting in; the arrow keeps its place in the box.
            className="shrink-0"
          >
            <ArrowLeftIcon />
            {t("commits.view.back")}
          </Button>
          {summary === undefined ? (
            <>
              <Skeleton className="h-4 w-2/5 rounded-md" />
              <span className="flex-1" />
              <Skeleton className="h-4 w-14 rounded-md" />
              <span className="size-[26px] shrink-0" />
            </>
          ) : (
            <>
              <h2
                className="min-w-0 truncate text-sm font-semibold"
                data-commit-subject={summary.id}
              >
                <Tooltip>
                  <TooltipTrigger render={<span />}>
                    {summary.subject === "" ? (
                      t("commits.row.noMessage")
                    ) : (
                      <SubjectText subject={summary.subject} />
                    )}
                  </TooltipTrigger>
                  <TooltipContent className="max-w-[min(36rem,calc(100vw-2rem))] break-words whitespace-normal">
                    {summary.subject}
                  </TooltipContent>
                </Tooltip>
              </h2>
              {summary.merge && <MergeMark commit={summary} />}
              {summary.unpushed && <UnpushedMark target={target} />}
              <span className="flex-1" />
              <HashButton id={summary.id} />
              <RowMenuButton
                label={t("commits.row.actions", { hash: summary.id.slice(0, 7) })}
                items={commitMenuItems(repo, plan.repo, summary)}
                alwaysShown
              />
            </>
          )}
        </div>
        {summary === undefined ? (
          <div className="flex min-h-5 items-center">
            <Skeleton className="h-2.5 w-48 rounded-md" />
          </div>
        ) : (
          <Byline commit={summary} now={now} />
        )}
        {details.isError && summary === undefined && (
          <ErrorNotice title={t("commits.view.unreadable")} message={messageOf(details.error)} />
        )}
        {/* Always there, so the top keeps its height whether or not the message has a body. */}
        <MessageFold
          details={details.data}
          subject={summary?.subject}
          reading={details.isPending}
        />
      </header>
      <div className="relative flex min-h-0 flex-1">
        <DiffView
          ref={viewRef}
          // The id as asked for, never the one read back: the view would start over.
          source={commitSource(repo, plan.repo, id)}
          colorScheme={colorScheme}
          className="flex-1"
        />
        <ScrollEnds scroller={scroller} />
      </div>
    </div>
  )
}
