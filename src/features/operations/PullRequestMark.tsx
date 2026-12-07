import {
  GitMergeIcon,
  GitPullRequestArrowIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
} from "lucide-react"

import { announce } from "@/components/status-pill"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { messageOf } from "@/features/diff/load"
import { pullRequestState } from "@/features/operations/model"
import { backend } from "@/lib/backend"
import type { PullRequest } from "@/lib/bindings/PullRequest"
import { cn } from "@/lib/utils"

/** Opens a pull request in the browser (the backend finds its address) and says so. */
export async function openPullRequest(repositoryId: number, pull: PullRequest) {
  try {
    await backend.pullRequestOpen(repositoryId, pull.number)
    announce(`Opened #${pull.number} on GitHub`)
  } catch (error) {
    announce(`Could not open #${pull.number}: ${messageOf(error)}`, true)
  }
}

const ICONS = {
  open: GitPullRequestArrowIcon,
  draft: GitPullRequestDraftIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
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
  const Icon = ICONS[pull.state]
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-pull-request={pull.number}
            data-pull-request-state={pull.state}
            aria-label={`Pull request #${pull.number}, ${pullRequestState(pull)}: open on GitHub`}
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
          <span className="font-normal text-muted-foreground">Click to open it on GitHub</span>
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
