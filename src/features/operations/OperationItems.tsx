import type { TFunction } from "i18next"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import {
  ArrowDownToLineIcon,
  ArrowUpFromLineIcon,
  CodeMergeIcon,
  CodePullRequestIcon,
  ExternalLinkIcon,
  type IconComponent,
  LinkIcon,
} from "@/components/icons"
import { copyAndSay } from "@/components/status-pill"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import type { LocalRepo } from "@/features/machines/where"
import {
  type MenuKind,
  isOpen,
  keepOffered,
  menuKinds,
  menuLabel,
  operationFor,
} from "@/features/operations/model"
import { useMenuPreviews } from "@/features/operations/queries"
import { openOperation, openPullRequest } from "@/features/operations/runner"
import type { PreviewAnswer } from "@/lib/bindings/PreviewAnswer"
import type { PullRequest } from "@/lib/bindings/PullRequest"
import { cn } from "@/lib/utils"

const ICONS: Record<MenuKind, IconComponent> = {
  pull: ArrowDownToLineIcon,
  push: ArrowUpFromLineIcon,
  merge: CodeMergeIcon,
  openPullRequest: CodePullRequestIcon,
}

/** The second line of an action: why it cannot run, or what it would do; "…" while asked. */
function detailOf(answer: PreviewAnswer | undefined, pending: boolean, t: TFunction) {
  if (pending) return { available: undefined, text: t("operations.menu.checking") }
  if (answer === undefined) return { available: false, text: "" }
  if (answer.error !== null) return { available: false, text: answer.error }
  const preview = answer.preview
  if (preview === null) return { available: false, text: "" }
  // Uncommitted changes in a pull's way, which it can keep: its dialog offers that.
  if (keepOffered(preview)) return { available: true, text: t("operations.menu.keepChanges") }
  const blocker = preview.blockers[0]
  if (blocker !== undefined) return { available: false, text: blocker }
  return { available: true, text: preview.summary[0] ?? "" }
}

/**
 * Pull, Push, Merge into <branch>… and Open pull request… for a branch's menu (or, when its
 * pull request is open, Open on GitHub and Copy link). What each would do is asked when the
 * menu opens, in one call. Nothing in the menu moves when the answers come: each item has two
 * lines from the start, and the second is as wide from the start ("Checking…" or the answer,
 * cut short), so the menu keeps its width and its edges. One that cannot run is drawn faint
 * with the reason on its second line, and still opens its dialog, where the whole reason is.
 */
export function OperationItems(props: {
  repo: LocalRepo
  branch: string
  /** The local branch a merge goes into (the base branch without its remote). */
  into: string | undefined
  pullRequest: PullRequest | null
  /** Whether the repository is on GitHub; unknown (undefined) until its pull requests were asked. */
  onGitHub: boolean | undefined
}) {
  const { t } = useTranslation()
  const { repo, branch } = props
  // Settled when the menu opens (it is mounted only while open): pull requests read while it
  // is open, or the repository turning out not to be on GitHub, neither add nor take away an
  // item under the pointer, nor ask the actions again. The next opening shows them.
  const [{ into, open, kinds }] = useState(() => {
    const pull = isOpen(props.pullRequest) ? props.pullRequest : null
    return { into: props.into, open: pull, kinds: menuKinds(props.onGitHub, pull !== null) }
  })
  const previews = useMenuPreviews(repo, branch, kinds)
  return (
    <>
      {kinds.map((kind, index) => {
        const Icon = ICONS[kind]
        const detail = detailOf(previews.data?.[index], previews.isPending, t)
        return (
          <DropdownMenuItem
            key={kind}
            data-action={`operation-${kind}`}
            data-available={detail.available === undefined ? "" : String(detail.available)}
            className="h-auto min-h-10 items-start py-1.5"
            onClick={() => {
              openOperation(repo, operationFor(kind, branch))
            }}
          >
            <Icon className={cn("mt-0.5", detail.available === false && "text-faint!")} />
            <span className="flex min-w-0 flex-col">
              <span className={cn(detail.available === false && "text-faint")}>
                {menuLabel(kind, into)}
              </span>
              {/* As wide and as high whatever it says: the menu's width and edges never follow
                  the answer. */}
              <span
                data-action-detail
                className="h-lh w-64 truncate text-cap text-muted-foreground"
              >
                {detail.text}
              </span>
            </span>
          </DropdownMenuItem>
        )
      })}
      {open !== null && (
        <>
          <DropdownMenuItem
            data-action="pull-request-open"
            onClick={() => {
              void openPullRequest(repo, open)
            }}
          >
            <ExternalLinkIcon />
            {t("operations.menu.openOnGitHub", { number: open.number })}
          </DropdownMenuItem>
          <DropdownMenuItem
            data-action="pull-request-copy-link"
            onClick={() => {
              void copyAndSay(
                open.url,
                t("operations.menu.linkCopied"),
                t("operations.menu.linkNotCopied")
              )
            }}
          >
            <LinkIcon />
            {t("operations.menu.copyLink")}
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}
