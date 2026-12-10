import { useTranslation } from "react-i18next"

import {
  CodeActionIcon,
  CodeMergeIcon,
  CodePullRequestClosedIcon,
  CodePullRequestIcon,
} from "@/components/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { type LocalRepo, type RepoRef, isLocal } from "@/features/machines/where"
import { pullRequestState } from "@/features/operations/model"
import { openPullRequest } from "@/features/operations/runner"
import type { PullRequest } from "@/lib/bindings/PullRequest"
import { cn } from "@/lib/utils"

const ICONS = {
  open: CodePullRequestIcon,
  draft: CodeActionIcon,
  merged: CodeMergeIcon,
  closed: CodePullRequestClosedIcon,
} as const

/**
 * A branch's pull request as a small mark after its name: its number, its state as an icon
 * and in words on hover with its title; a click opens it on GitHub. On another machine only
 * its number and state: nothing there is opened or copied from here.
 */
export function PullRequestMark({ repo, pull }: { repo: RepoRef; pull: PullRequest }) {
  if (!isLocal(repo)) return <PullRequestSeen pull={pull} />
  return <LocalPullRequestMark repo={repo} pull={pull} />
}

const TONE = (pull: PullRequest) =>
  cn(
    pull.state === "open" && "text-ok",
    pull.state === "merged" && "text-tint",
    (pull.state === "draft" || pull.state === "closed") && "text-muted-foreground"
  )

/** Another machine's pull request: its number, and its state in words on hover. */
function PullRequestSeen({ pull }: { pull: PullRequest }) {
  const Icon = ICONS[pull.state]
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-pull-request={pull.number}
            data-pull-request-state={pull.state}
            className={cn(
              "flex h-5 shrink-0 items-center gap-1 rounded-md px-1 text-cap tabular-nums",
              TONE(pull)
            )}
          />
        }
      >
        <Icon className="size-3" />#{pull.number}
      </TooltipTrigger>
      <TooltipContent>
        #{pull.number} · {pullRequestState(pull)}
      </TooltipContent>
    </Tooltip>
  )
}

function LocalPullRequestMark({ repo, pull }: { repo: LocalRepo; pull: PullRequest }) {
  const { t } = useTranslation()
  const Icon = ICONS[pull.state]
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-pull-request={pull.number}
            data-pull-request-state={pull.state}
            aria-label={t("operations.pullRequest.markLabel", {
              number: pull.number,
              state: pullRequestState(pull),
            })}
            onClick={() => {
              void openPullRequest(repo, pull)
            }}
            className={cn(
              "mp-press flex h-5 shrink-0 items-center gap-1 rounded-md px-1 text-cap tabular-nums hover:bg-pill",
              pull.state === "open" && "text-ok",
              pull.state === "merged" && "text-tint",
              (pull.state === "draft" || pull.state === "closed") && "text-muted-foreground"
            )}
          />
        }
      >
        <Icon className="size-3" />#{pull.number}
      </TooltipTrigger>
      <TooltipContent className="max-w-96">
        <span className="flex flex-col">
          <span>
            #{pull.number} · {pullRequestState(pull)}
          </span>
          <span className="font-normal">{pull.title}</span>
          <span className="font-normal text-muted-foreground">
            {t("operations.pullRequest.clickToOpen")}
          </span>
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
