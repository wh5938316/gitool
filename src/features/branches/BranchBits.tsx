import { Link } from "@tanstack/react-router"
import type * as React from "react"
import { useTranslation } from "react-i18next"

import { FolderIcon, LockIcon } from "@/components/icons"
import { Dot } from "@/components/status"
import { Badge } from "@/components/ui/badge"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  type BranchRow,
  changeTotal,
  describeAgainstBase,
  describeCounts,
  describeUpstream,
  locationLabel,
  noteFirstLine,
  relativeTime,
  shortId,
} from "@/features/branches/model"
import { branchLink } from "@/features/machines/routes"
import type { RepoRef } from "@/features/machines/where"
import { pullRequestState } from "@/features/operations/model"
import { PathLabel } from "@/features/paths/PathLabel"
import { exactTime, sessionCount } from "@/features/sessions/model"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"
import type { StatusCounts } from "@/lib/bindings/StatusCounts"
import { cn } from "@/lib/utils"

/** The counts as the self-tests read them: staged,unstaged,untracked,conflicted. */
export const countsAttribute = (counts: StatusCounts | null | undefined) =>
  counts === null || counts === undefined
    ? ""
    : `${counts.staged},${counts.unstaged},${counts.untracked},${counts.conflicted}`

/**
 * Where a branch is checked out, short: the main checkout by name, any other by its last
 * folder; the whole path on hover, copied on click. A directory that is gone is struck
 * through; a locked worktree has a lock whose tooltip says why.
 */
export function Where({
  entry,
  className,
}: {
  entry: LocationOverview | undefined
  className?: string
}) {
  const { t } = useTranslation()
  if (entry === undefined)
    return (
      <span className={cn("truncate text-xs text-faint", className)}>
        {t("branches.where.notCheckedOut")}
      </span>
    )
  const { location } = entry
  const gone = location.prunable !== null
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5 text-xs text-fg-2", className)}>
      <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <PathLabel
        path={location.path}
        label={locationLabel(location)}
        className={cn(gone && "text-muted-foreground line-through")}
      />
      {gone && (
        <Badge variant="warn" data-badge="directory-missing">
          {t("branches.where.missing")}
        </Badge>
      )}
      {location.locked !== null && (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                aria-label={t("branches.where.locked")}
                className="inline-flex shrink-0 rounded-xs"
              />
            }
          >
            <LockIcon className="size-3 text-muted-foreground" />
          </TooltipTrigger>
          <TooltipContent>
            {location.locked === ""
              ? t("branches.where.locked")
              : t("branches.where.lockedWhy", { reason: location.locked })}
          </TooltipContent>
        </Tooltip>
      )}
    </span>
  )
}

/**
 * A location's uncommitted changes in one short word: how many files changed (the kinds
 * in its tooltip), conflicts first and drawn as a failure, "clean", or why there is no
 * count.
 */
export function ChangesSummary({ entry }: { entry: LocationOverview | undefined }) {
  const { t } = useTranslation()
  if (entry === undefined) return null
  if (entry.statusError !== null)
    return (
      <Tooltip>
        <TooltipTrigger render={<span className="flex items-center gap-1.5 text-xs text-err" />}>
          <Dot tone="err" label={t("common.notice.error")} />
          {t("branches.changes.statusFailed")}
        </TooltipTrigger>
        <TooltipContent className="max-w-96 whitespace-pre-wrap">
          {entry.statusError}
        </TooltipContent>
      </Tooltip>
    )
  if (entry.counts === null)
    return <span className="text-xs text-faint">{t("branches.changes.noWorkingTree")}</span>
  const total = changeTotal(entry.counts)
  if (total === 0) return <span className="text-xs text-faint">{t("branches.counts.clean")}</span>
  const { conflicted } = entry.counts
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-changes={total}
            className={cn(
              "flex items-center gap-1.5 rounded-xs text-xs tabular-nums",
              conflicted > 0 ? "font-medium text-err" : "text-fg-2"
            )}
          />
        }
      >
        {conflicted > 0 && <Dot tone="err" label={t("branches.changes.conflictsLabel")} />}
        {conflicted > 0
          ? t("branches.changes.conflicts", { count: conflicted })
          : t("branches.changes.files", { count: total })}
      </TooltipTrigger>
      <TooltipContent>{describeCounts(entry.counts)}</TooltipContent>
    </Tooltip>
  )
}

/**
 * A line of facts: a muted label and its value, which wraps. `top`: both at the top of the line
 * rather than on one baseline, for a value that starts with an icon (`Where`: a flex row's
 * baseline is its icon's foot, which would put the label lower than the words beside it); the
 * label then sits on the value's first line, within half a pixel of its baseline.
 */
export function Fact({
  label,
  top = false,
  children,
}: {
  label: string
  top?: boolean
  children: React.ReactNode
}) {
  return (
    <>
      <dt className={cn("pt-px text-cap text-muted-foreground", top && "self-start")}>{label}</dt>
      <dd className={cn("min-w-0 text-xs [overflow-wrap:anywhere] text-fg-2", top && "self-start")}>
        {children}
      </dd>
    </>
  )
}

/** The grid the facts are laid out in: labels in a column as wide as the widest (96px at most). */
export const FACTS_GRID =
  "grid grid-cols-[fit-content(96px)_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5"

/**
 * A checkout's uncommitted changes as a fact on a page: the counts by kind, or, when there are
 * none to give, why (`git status` failed, its words on hover; no working tree).
 */
export function ChangesFact({ entry }: { entry: LocationOverview }) {
  const { t } = useTranslation()
  return (
    <Fact label={t("branches.facts.changes")}>
      {entry.counts !== null && entry.statusError === null ? (
        <span data-changes-fact>{describeCounts(entry.counts)}</span>
      ) : (
        <ChangesSummary entry={entry} />
      )}
    </Fact>
  )
}

/**
 * What a branch row keeps out of sight: how it stands against the base and its upstream,
 * its last commit, where it is checked out, the agent sessions that worked on it and the
 * first line of its note. Shown in the row's hover card and in the details drawer, where the checkout's whole
 * path is written out; and on the branch page's Info tab (`onPage`), where the checkout is shown
 * short like every path on a page (whole on hover, copied on click) and a `git status` that
 * failed says so.
 */
export function BranchFacts({
  row,
  baseName,
  now,
  sessions,
  showNote = true,
  onPage = false,
}: {
  row: BranchRow
  baseName: string | undefined
  now: number
  sessions?: SessionGroup
  showNote?: boolean
  onPage?: boolean
}) {
  const { t } = useTranslation()
  const { branch, location, note } = row
  // Its first line only (with "…" when more follow): the whole note is on the Info tab.
  const noteLine = showNote && note !== undefined ? noteFirstLine(note.description) : undefined
  return (
    <dl className={FACTS_GRID}>
      {onPage && (
        <Fact label={t("branches.facts.checkedOut")} top>
          <Where entry={location} />
        </Fact>
      )}
      {onPage && location !== undefined ? (
        <ChangesFact entry={location} />
      ) : (
        location !== undefined &&
        location.counts !== null && (
          <Fact label={t("branches.facts.changes")}>{describeCounts(location.counts)}</Fact>
        )
      )}
      {!row.isBase && branch.againstBase !== null && (
        <Fact label={t("branches.facts.againstBase")}>
          <span data-against-base-full>
            {describeAgainstBase(branch.againstBase)}
            {baseName !== undefined && <span className="text-muted-foreground"> · {baseName}</span>}
          </span>
        </Fact>
      )}
      <Fact label={t("branches.facts.upstream")}>
        <span data-upstream-fact>
          {describeUpstream(branch)}
          {branch.upstream?.ownName === true && (
            <span className="text-muted-foreground"> · {branch.upstream.name}</span>
          )}
        </span>
      </Fact>
      {branch.pullRequest !== null && (
        <Fact label={t("branches.facts.pullRequest")}>
          <span data-pull-request-fact={branch.pullRequest.number}>
            #{branch.pullRequest.number} · {pullRequestState(branch.pullRequest)}
            <span className="block text-fg">{branch.pullRequest.title}</span>
          </span>
        </Fact>
      )}
      <Fact label={t("branches.facts.lastCommit")}>
        <span className="block text-fg">{branch.tipSubject}</span>
        <span className="text-muted-foreground">
          <code className="text-cap">{shortId(branch.tip)}</code> ·{" "}
          {relativeTime(branch.tipTime, now)}
        </span>
      </Fact>
      {!onPage && (
        <Fact label={t("branches.facts.checkedOut")}>
          {location === undefined ? (
            t("branches.facts.nowhere")
          ) : (
            <>
              <span className="block">{locationLabel(location.location)}</span>
              <code className="text-cap text-muted-foreground" data-full-path>
                {location.location.path}
              </code>
            </>
          )}
        </Fact>
      )}
      {sessions !== undefined && sessions.count > 0 && (
        <Fact label={t("sessions.page.title")}>
          <span data-sessions-fact={sessions.count}>
            {sessionCount(sessions.count)}
            {sessions.lastActiveAt !== null && (
              <span className="text-muted-foreground">
                {" "}
                ·{" "}
                {t("branches.facts.lastActive", {
                  time: relativeTime(sessions.lastActiveAt / 1000, now),
                })}
                <span className="block">{exactTime(sessions.lastActiveAt)}</span>
              </span>
            )}
          </span>
        </Fact>
      )}
      {noteLine !== undefined && noteLine.line !== "" && (
        <Fact label={t("branches.facts.note")}>
          <span className="text-fg" data-note-line={noteLine.more ? "more" : "all"}>
            {noteLine.more ? `${noteLine.line}…` : noteLine.line}
          </span>
        </Fact>
      )}
    </dl>
  )
}

/**
 * The branch's name, opening its changes on click, with everything the row does not show in
 * a card on hover or keyboard focus. Its row's primary: a press elsewhere on the row is a press
 * on it (row-press.ts).
 */
export function BranchLink({
  row,
  repo,
  baseName,
  now,
  sessions,
  className,
}: {
  row: BranchRow
  repo: RepoRef
  baseName: string | undefined
  now: number
  sessions?: SessionGroup
  className?: string
}) {
  useTranslation()
  const { branch } = row
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={500}
        render={
          <Link
            {...branchLink(repo, { branch: branch.name })}
            data-branch-link={branch.name}
            data-row-primary
            className={cn(
              "min-w-0 truncate rounded-xs font-medium tracking-[-0.005em] text-fg decoration-faint underline-offset-[3px] hover:underline",
              className
            )}
          />
        }
      >
        {branch.name}
      </HoverCardTrigger>
      <HoverCardContent className="w-96" data-branch-card={branch.name}>
        <p className="mb-2.5 border-b border-line-2 pb-2.5 text-sm font-semibold break-all text-fg">
          {branch.name}
        </p>
        <BranchFacts row={row} baseName={baseName} now={now} sessions={sessions} />
      </HoverCardContent>
    </HoverCard>
  )
}
