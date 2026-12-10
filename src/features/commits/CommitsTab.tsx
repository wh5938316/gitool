import { useState } from "react"
import { useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { ChevronDownIcon } from "@/components/icons"
import { ListCard, PageView, ROW, SectionHead } from "@/components/page"
import { CommitRow, CommitRowPlaceholder, MoreRow } from "@/features/commits/CommitBits"
import { CommitView } from "@/features/commits/CommitView"
import { type CommitsPlan, PAGE, firstRange, sharedRange } from "@/features/commits/model"
import {
  AvatarScope,
  placeholderRows,
  useCommitListKey,
  useCommitPages,
} from "@/features/commits/queries"
import { messageOf } from "@/features/diff/load"
import type { DiffViewHandle } from "@/features/diff/session"
import { type RepoRef, repoKey } from "@/features/machines/where"
import { cn } from "@/lib/utils"

type Props = {
  repo: RepoRef
  plan: CommitsPlan
  /** When the repository's overview was last read: the list's key is asked again then. */
  stamp: number
  /** The commit shown over the list, from the URL; undefined shows the list. */
  commit: string | undefined
  onCommit: (id: string | undefined) => void
  onView: (handle: DiffViewHandle | null) => (() => void) | undefined
  colorScheme: "light" | "dark"
  now: number
}

/** The branches whose earlier history was asked for, so it is there again on coming back. */
const sharedShown = new Set<string>()

/** The row a commit id (perhaps a short one, from the URL) names in a part, with its mark's target. */
function find(pages: Pages, id: string) {
  const summary = pages.commits.find((candidate) => candidate.id.startsWith(id))
  return summary === undefined ? undefined : { summary, pushedTo: pages.pushedTo }
}

/**
 * One part of the list (the branch's own commits, the history it shares with the base, or a
 * branch's whole history), a card of rows a page at a time. While its first page is read it
 * shows rows of the same shape; while a next page is read, the row that asked for it gives
 * way to rows of the same shape, so the row above it (where a click on it was held) stays.
 */
type Pages = ReturnType<typeof useCommitPages>

function CommitPart({
  repo,
  part,
  label,
  count,
  pages,
  plan,
  expected,
  empty,
  moreLabel,
  now,
  onOpen,
}: {
  repo: RepoRef
  part: "own" | "shared" | "all"
  label: React.ReactNode
  count?: number
  pages: Pages
  plan: CommitsPlan
  /** How many commits are expected, when known: so many rows of placeholder (at most 8). */
  expected: number | null
  empty: string
  moreLabel: string
  now: number
  onOpen: (id: string) => void
}) {
  const { t } = useTranslation()
  const { query, commits, pushedTo } = pages
  const reading = query.data === undefined && !query.isError
  return (
    <section className="flex flex-col" data-commit-part={part} data-reading={reading}>
      <SectionHead label={label} count={count} />
      <ListCard data-commit-card-list={part}>
        {query.isError && query.data === undefined ? (
          <div className="p-3">
            <ErrorNotice title={t("commits.list.unreadable")} message={messageOf(query.error)} />
          </div>
        ) : reading ? (
          expected === 0 ? (
            <p className={cn(ROW, "text-xs text-muted-foreground")} data-commit-empty>
              {empty}
            </p>
          ) : (
            <>
              {Array.from({ length: placeholderRows(expected) }, (_, index) => (
                <CommitRowPlaceholder key={`first-${index}`} />
              ))}
              {expected !== null && expected > PAGE && <MoreRow label={moreLabel} disabled />}
            </>
          )
        ) : commits.length === 0 ? (
          <p className={cn(ROW, "text-xs text-muted-foreground")} data-commit-empty>
            {empty}
          </p>
        ) : (
          commits.map((commit) => (
            <CommitRow
              key={commit.id}
              repo={repo}
              folder={plan.repo}
              commit={commit}
              pushedTo={pushedTo}
              now={now}
              onOpen={onOpen}
            />
          ))
        )}
        {query.isFetchingNextPage
          ? Array.from({ length: 3 }, (_, index) => <CommitRowPlaceholder key={`next-${index}`} />)
          : query.hasNextPage && (
              <MoreRow
                key="more"
                action={`commits-more-${part}`}
                label={moreLabel}
                // Read again (its branch moved): the old pages stay until the new answer.
                disabled={query.isPlaceholderData}
                onMore={() => {
                  void query.fetchNextPage()
                }}
              />
            )}
      </ListCard>
    </section>
  )
}

/**
 * A branch's Commits tab: what its branch has that the base does not, newest first, with the
 * history it shares with the base a click away; the base's own branch (or any branch of a
 * repository without a base) lists its history. A click on a commit shows it over the list,
 * which stays as it was underneath, so going back finds the same rows where they were.
 */
export function CommitsTab({
  repo,
  plan,
  stamp,
  commit,
  onCommit,
  onView,
  colorScheme,
  now,
}: Props) {
  const { t } = useTranslation()
  const listKey = useCommitListKey(repo, plan, stamp)
  const key = listKey.data
  const shared = sharedRange(plan)
  const sharedName = `${repoKey(repo)}\u0000${plan.branch}`
  const [showShared, setShowShared] = useState(() => sharedShown.has(sharedName))
  const own = useCommitPages(repo, plan, firstRange(plan), key)
  const earlier = useCommitPages(repo, plan, shared, key, showShared)
  const open = (id: string) => {
    onCommit(id)
  }
  const ownLabel =
    plan.base === null
      ? t("commits.list.history", { branch: plan.branch })
      : t("commits.list.own", { branch: plan.branch })
  const base = plan.baseName ?? t("commits.list.theBase")
  // A commit opened from the list is shown at once from its row, marks and all.
  const opened = commit === undefined ? undefined : (find(own, commit) ?? find(earlier, commit))

  return (
    // min-w-0: in the tab's panel (a row) a long subject would otherwise widen the whole tab
    // past the window instead of being cut. The faces inside ask for pictures in this repository.
    <AvatarScope value={repo}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-commits={plan.branch}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" inert={commit !== undefined}>
          <PageView
            memoryKey={`commits\u0000${repoKey(repo)}\u0000${plan.branch}`}
            // 12px in, not a page's 16: the cards start where the branch page's tabs above do (its
            // rows keep the changed-file lists' line). The widest stays 1200px, as on a page.
            className="max-w-[1224px] gap-2.5 px-3 pt-2.5"
            data-commit-list={plan.branch}
            data-list-key={key ?? ""}
          >
            {listKey.isError && key === undefined ? (
              <ErrorNotice
                title={t("commits.list.branchUnreadable")}
                message={messageOf(listKey.error)}
              />
            ) : (
              <>
                <CommitPart
                  repo={repo}
                  part={plan.base === null ? "all" : "own"}
                  label={ownLabel}
                  count={plan.ownCount ?? undefined}
                  pages={own}
                  plan={plan}
                  expected={plan.ownCount}
                  empty={
                    plan.base === null
                      ? t("commits.list.noCommits", { branch: plan.branch })
                      : t("commits.list.nothingOwn", { branch: plan.branch, base })
                  }
                  moreLabel={t("commits.list.more", { n: PAGE })}
                  now={now}
                  onOpen={open}
                />
                {shared !== null &&
                  (showShared ? (
                    <CommitPart
                      key="shared"
                      repo={repo}
                      part="shared"
                      label={t("commits.list.shared", { base })}
                      pages={earlier}
                      plan={plan}
                      expected={null}
                      empty={t("commits.list.noShared", { branch: plan.branch, base })}
                      moreLabel={t("commits.list.older")}
                      now={now}
                      onOpen={open}
                    />
                  ) : (
                    <div key="earlier" className="flex">
                      <button
                        type="button"
                        data-action="commits-earlier"
                        onClick={() => {
                          sharedShown.add(sharedName)
                          setShowShared(true)
                        }}
                        className="mp-press flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-ctl hover:bg-pill hover:text-fg"
                      >
                        <ChevronDownIcon className="size-3" />
                        {t("commits.list.earlier", { base })}
                      </button>
                    </div>
                  ))}
              </>
            )}
          </PageView>
        </div>
        {commit !== undefined && (
          <div
            className="absolute inset-0 z-20 flex min-h-0 flex-col bg-card"
            data-commit-view={commit}
          >
            <CommitView
              repo={repo}
              plan={plan}
              id={commit}
              known={opened?.summary}
              pushedTo={opened?.pushedTo ?? null}
              listKey={key}
              onBack={() => {
                onCommit(undefined)
              }}
              onView={onView}
              colorScheme={colorScheme}
              now={now}
            />
          </div>
        )}
      </div>
    </AvatarScope>
  )
}
