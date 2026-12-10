import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"

import { CloudDownloadIcon, CodePullRequestIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { relativeTime } from "@/features/branches/model"
import { useNow } from "@/features/branches/use-now"
import { useStoreSelector } from "@/features/diff/store"
import type { LocalRepo } from "@/features/machines/where"
import { runningLabel, verb } from "@/features/operations/model"
import { useLastFetched } from "@/features/operations/queries"
import { cancelFetch, fetchNow, fetching } from "@/features/operations/runner"
import { exactTime } from "@/features/sessions/model"
import type { Operation } from "@/lib/bindings/Operation"
import type { RepositoryPullRequests } from "@/lib/bindings/RepositoryPullRequests"

const FETCH: Operation = { kind: "fetch" }

/**
 * Fetch, in a repository's top bar: runs at once (no confirmation), says when the remotes
 * were last fetched on hover, and stops the fetch when clicked while it runs.
 */
export function FetchButton({ repo }: { repo: LocalRepo }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const running = useStoreSelector(fetching, (map) => map.has(repo.id))
  const last = useLastFetched(repo)
  const now = useNow()
  const lastFetched = last.data ?? null
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-action="fetch"
            data-fetching={running}
            data-last-fetched={lastFetched ?? ""}
            onClick={() => {
              if (running) cancelFetch(repo)
              else void fetchNow(client, repo)
            }}
          />
        }
      >
        <CloudDownloadIcon className={running ? "animate-pulse" : undefined} />
        {running ? runningLabel(FETCH) : verb(FETCH)}
      </TooltipTrigger>
      <TooltipContent side="bottom" data-fetch-tooltip>
        {running ? (
          t("operations.fetch.runningHelp")
        ) : lastFetched === null ? (
          t("operations.fetch.never")
        ) : (
          <span className="flex flex-col">
            <span>
              {t("operations.fetch.last", { time: relativeTime(lastFetched / 1000, now) })}
            </span>
            <span className="text-muted-foreground">{exactTime(lastFetched)}</span>
          </span>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Why a repository on GitHub shows no pull requests (no gh, not logged in, no network), as a
 * faint mark in its top bar with the reason on hover. Nothing for a repository that is not on
 * GitHub, or whose pull requests were read.
 */
export function PullRequestsNote({ read }: { read: RepositoryPullRequests | undefined }) {
  const { t } = useTranslation()
  if (read === undefined || read.github === null || read.problem === null) return null
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-pull-requests-problem={read.problem}
            aria-label={t("operations.pullRequests.unreadableLabel")}
            className="flex shrink-0 items-center gap-1 rounded-xs text-cap text-faint"
          />
        }
      >
        <CodePullRequestIcon className="size-3" />
        <span className="line-through decoration-faint">{t("operations.pullRequests.mark")}</span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-96">
        <span className="flex flex-col">
          <span>{t("operations.pullRequests.unreadable", { repository: read.github })}</span>
          <span className="text-muted-foreground">{read.problem}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
