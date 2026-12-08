import { useTranslation } from "react-i18next"

import {
  CodeActionIcon,
  CodeMergeIcon,
  CodePullRequestClosedIcon,
  CodePullRequestIcon,
} from "@/components/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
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
 * A task's pull request as a small mark after its name: its number, its state as an icon
 * and in words on hover with its title; a click opens it on GitHub.
 */
export function PullRequestMark({
  repositoryId,
  pull,
}: {
  repositoryId: number
  pull: PullRequest
}) {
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
              void openPullRequest(repositoryId, pull)
            }}
            className={cn(
              "mp-press flex h-5 shrink-0 items-center gap-1 rounded-md px-1 text-cap tabular-nums outline-none hover:bg-pill focus-visible:outline-2 focus-visible:outline-tint",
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
