import type * as React from "react"
import { useTranslation } from "react-i18next"

import { ArrowUpFromLineIcon, CloneIcon, CodeMergeIcon, FileContentIcon } from "@/components/icons"
import { ROW } from "@/components/page"
import { MenuRow } from "@/components/row-menu"
import { announce, copyAndSay } from "@/components/status-pill"
import { Badge } from "@/components/ui/badge"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { mergeWords, previewMessage, shortHash, unpushedWords } from "@/features/commits/model"
import { RowPeople } from "@/features/commits/People"
import { SubjectText } from "@/features/commits/Subject"
import * as dispatch from "@/features/machines/dispatch"
import type { RepoRef } from "@/features/machines/where"
import { exactTime } from "@/features/sessions/model"
import { TimeAgo } from "@/features/sessions/SessionBits"
import type { CommitSummary } from "@/lib/bindings/CommitSummary"
import type { PushTarget } from "@/lib/bindings/PushTarget"
import { cn } from "@/lib/utils"

/**
 * The parts of a commit as the Commits tab shows it: a row says the little that is enough
 * (subject, author, when, short id, two marks); the hover card on the subject has the rest of
 * what the row knows (the start of the message, the address, exact times, parents), and the
 * commit's own view has the whole message and its changes.
 */

/** The short id; a click copies the whole one and says so at the foot of the window. */
export function HashButton({ id, className }: { id: string; className?: string }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-commit-hash={id}
            aria-label={t("commits.hash.copyLabel", { id })}
            onClick={() => {
              void copyAndSay(id, t("commits.menu.hashCopied"), t("commits.menu.hashNotCopied"))
            }}
            className={cn(
              "mp-press h-6 shrink-0 rounded-md px-1.5 font-mono text-cap text-fg-2 tabular-nums hover:bg-pill hover:text-fg",
              className
            )}
          />
        }
      >
        {shortHash(id)}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5">
        <span className="font-mono">{id}</span>
        <span className="opacity-70">{t("common.copy.clickToCopy")}</span>
      </TooltipContent>
    </Tooltip>
  )
}

/** "Not pushed": where it is not, on hover. */
export function UnpushedMark({ target }: { target: PushTarget | null }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="warn" data-commit-mark="unpushed" />}>
        <ArrowUpFromLineIcon />
        {t("commits.mark.unpushed")}
      </TooltipTrigger>
      <TooltipContent>{unpushedWords(target)}</TooltipContent>
    </Tooltip>
  )
}

/** "Merge": how its changes are shown, on hover. */
export function MergeMark({ commit }: { commit: CommitSummary }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="secondary" data-commit-mark="merge" />}>
        <CodeMergeIcon />
        {t("commits.mark.merge")}
      </TooltipTrigger>
      <TooltipContent className="max-w-80 whitespace-normal">{mergeWords(commit)}</TooltipContent>
    </Tooltip>
  )
}

/** What the hover card on a commit's subject holds. */
function CommitCard({ commit }: { commit: CommitSummary }) {
  const { t } = useTranslation()
  const rewritten = commit.commitTime !== commit.authorTime
  return (
    <>
      <p
        className="max-h-56 overflow-y-auto text-xs [overflow-wrap:anywhere] whitespace-pre-wrap text-fg"
        data-commit-card-message
      >
        {previewMessage(commit)}
      </p>
      <dl className="mt-2.5 grid grid-cols-[fit-content(5.5rem)_1fr] gap-x-3 gap-y-1 border-t border-line-2 pt-2.5 text-cap">
        <dt className="text-muted-foreground">{t("commits.card.author")}</dt>
        <dd className="min-w-0 [overflow-wrap:anywhere] text-fg-2" data-commit-card-author>
          {commit.author.name} &lt;{commit.author.email}&gt;
        </dd>
        <dt className="text-muted-foreground">{t("commits.card.written")}</dt>
        <dd className="text-fg-2 tabular-nums">{exactTime(commit.authorTime * 1000)}</dd>
        {rewritten && (
          <>
            <dt className="text-muted-foreground">{t("commits.card.committed")}</dt>
            <dd className="text-fg-2 tabular-nums">{exactTime(commit.commitTime * 1000)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t("commits.card.commit")}</dt>
        <dd className="font-mono break-all text-fg-2">{commit.id}</dd>
        {commit.parents.length > 0 && (
          <>
            <dt className="text-muted-foreground">
              {commit.parents.length === 1 ? t("commits.card.parent") : t("commits.card.parents")}
            </dt>
            <dd className="font-mono text-fg-2">{commit.parents.map(shortHash).join(", ")}</dd>
          </>
        )}
      </dl>
    </>
  )
}

/**
 * Copies a commit's whole message (asked for: a row knows only its start), saying how it went
 * in the sentences given.
 */
function copyMessage(
  repo: RepoRef,
  folder: string,
  id: string,
  said: { copied: string; notCopied: string; unreadable: string }
) {
  dispatch.commitDetails(repo, folder, id, null).then(
    (details) => copyAndSay(details.message.trimEnd(), said.copied, said.notCopied),
    () => {
      announce(said.unreadable, true)
    }
  )
}

/**
 * The actions on a commit of `repo` (read in `folder`, one of its checkouts, on this Mac):
 * never anything that changes the repository.
 */
export function commitMenuItems(
  repo: RepoRef,
  folder: string,
  commit: CommitSummary,
  onOpen?: () => void
) {
  return <CommitMenuItems repo={repo} folder={folder} commit={commit} onOpen={onOpen} />
}

function CommitMenuItems({
  repo,
  folder,
  commit,
  onOpen,
}: {
  repo: RepoRef
  folder: string
  commit: CommitSummary
  onOpen: (() => void) | undefined
}) {
  const { t } = useTranslation()
  return (
    <>
      {onOpen !== undefined && (
        <>
          <DropdownMenuItem data-action="commit-open" onClick={onOpen}>
            <FileContentIcon />
            {t("commits.menu.showChanges")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem
        data-action="copy-commit-hash"
        onClick={() => {
          void copyAndSay(commit.id, t("commits.menu.hashCopied"), t("commits.menu.hashNotCopied"))
        }}
      >
        <CloneIcon />
        {t("commits.menu.copyHash")}
      </DropdownMenuItem>
      <DropdownMenuItem
        data-action="copy-commit-message"
        onClick={() => {
          copyMessage(repo, folder, commit.id, {
            copied: t("commits.menu.messageCopied"),
            notCopied: t("commits.menu.messageNotCopied"),
            unreadable: t("commits.menu.messageUnreadable"),
          })
        }}
      >
        <CloneIcon />
        {t("commits.menu.copyMessage")}
      </DropdownMenuItem>
    </>
  )
}

/** Who wrote it (their faces, the author's name) and when, under a row's subject. */
function Byline({ commit, now }: { commit: CommitSummary; now: number }) {
  const { t } = useTranslation()
  return (
    <div className="mt-px flex min-w-0 items-center gap-1.5 text-cap text-muted-foreground">
      <RowPeople commit={commit} />
      <span aria-hidden className="text-faint">
        ·
      </span>
      <TimeAgo ms={commit.authorTime * 1000} now={now} what={t("commits.card.written")} />
    </div>
  )
}

/**
 * One commit in a card of the Commits tab. Its subject opens it, and so does a press anywhere
 * on the row but its controls (row-press.ts).
 */
export function CommitRow({
  repo,
  folder,
  commit,
  pushedTo,
  now,
  onOpen,
}: {
  repo: RepoRef
  /** A checkout of the repository, where this Mac reads it. */
  folder: string
  commit: CommitSummary
  pushedTo: PushTarget | null
  now: number
  onOpen: (id: string) => void
}) {
  const { t } = useTranslation()
  const open = () => {
    onOpen(commit.id)
  }
  return (
    <MenuRow
      label={t("commits.row.actions", { hash: shortHash(commit.id) })}
      items={commitMenuItems(repo, folder, commit, open)}
      render={
        <div
          className={cn(ROW, ROW_HEIGHT)}
          data-commit-row={commit.id}
          data-scroll-key={`commit:${commit.id}`}
          data-unpushed={commit.unpushed}
          data-merge={commit.merge}
        />
      }
    >
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <div className="flex min-w-0 items-center gap-1.5">
          <HoverCard>
            <HoverCardTrigger
              delay={500}
              render={
                <button
                  type="button"
                  data-commit-link={commit.id}
                  data-row-primary
                  aria-label={t("commits.row.showLabel", {
                    hash: shortHash(commit.id),
                    subject: commit.subject,
                  })}
                  onClick={open}
                  className="min-w-0 truncate rounded-xs text-left font-medium tracking-[-0.005em] text-fg decoration-faint underline-offset-[3px] hover:underline"
                />
              }
            >
              {commit.subject === "" ? (
                <span className="text-faint">{t("commits.row.noMessage")}</span>
              ) : (
                <SubjectText subject={commit.subject} />
              )}
            </HoverCardTrigger>
            <HoverCardContent className="w-[26rem]" data-commit-card={commit.id}>
              <CommitCard commit={commit} />
            </HoverCardContent>
          </HoverCard>
          {commit.merge && <MergeMark commit={commit} />}
        </div>
        <Byline commit={commit} now={now} />
      </div>
      {commit.unpushed && <UnpushedMark target={pushedTo} />}
      <HashButton id={commit.id} />
    </MenuRow>
  )
}

/**
 * A commit row's height, fixed (a placeholder row has the same, so nothing below moves when
 * the commits come in), and the "more" row's.
 */
const ROW_HEIGHT = "h-12"
const MORE_HEIGHT = "h-10 min-h-10"

/** A row's shape while its commit is read: what comes in takes its place without moving. */
export function CommitRowPlaceholder() {
  return (
    <div className={cn(ROW, ROW_HEIGHT)} data-commit-placeholder aria-hidden>
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
        <Skeleton className="h-3.5 w-3/5 rounded-md" />
        <Skeleton className="h-2.5 w-40 rounded-md" />
      </div>
      <Skeleton className="h-4 w-14 rounded-md" />
      <span className="size-[26px] shrink-0" />
    </div>
  )
}

/** The last row of a card that has more: asks for the next page. */
export function MoreRow({
  label,
  action,
  onMore,
  disabled = false,
}: {
  label: React.ReactNode
  action?: string
  onMore?: () => void
  /** Kept in place, unpressable, while the list is read again (or as a placeholder). */
  disabled?: boolean
}) {
  return (
    <div className={cn(ROW, MORE_HEIGHT, "py-1")} data-more-row>
      <button
        type="button"
        data-action={action}
        onClick={onMore}
        disabled={disabled}
        className="mp-press flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-ctl hover:bg-pill hover:text-fg disabled:pointer-events-none disabled:opacity-50"
      >
        {label}
      </button>
    </div>
  )
}
