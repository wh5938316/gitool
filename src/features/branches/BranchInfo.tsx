import { Trans, useTranslation } from "react-i18next"

import { ListCard, PageView, SectionHead } from "@/components/page"
import { ChangesFact, FACTS_GRID, Fact, BranchFacts, Where } from "@/features/branches/BranchBits"
import { BranchDescriptionInput } from "@/features/branches/BranchNoteEditor"
import { type BranchRow, shortId } from "@/features/branches/model"
import type { RepoRef } from "@/features/machines/where"
import type { BranchNote } from "@/lib/bindings/BranchNote"
import type { LocationOverview } from "@/lib/bindings/LocationOverview"

/**
 * A branch page's Info tab, in two columns: the branch's note, a text box to read and change in
 * place, and beside it where the branch is checked out and the rest of what its row keeps out of
 * sight. Where the two do not fit side by side, the note comes first and the details under it.
 * A checkout on no branch has no note: only its details (where it is, the commit its HEAD is
 * detached at, its changes). Its sessions are not among them: the tab beside this one counts
 * them.
 *
 * Nothing is read for it: all of it is in the overview and the notes the page already has.
 */
export function BranchInfo({
  repo,
  row,
  entry,
  note,
  baseName,
  now,
  memoryKey,
}: {
  repo: RepoRef
  /** The branch; undefined for a checkout on no branch. */
  row: BranchRow | undefined
  /** The checkout the page is about (the branch's, when it is checked out). */
  entry: LocationOverview | undefined
  note: BranchNote | undefined
  baseName: string | undefined
  now: number
  memoryKey: string
}) {
  const { t } = useTranslation()
  const noFiles =
    row === undefined &&
    entry !== undefined &&
    (entry.location.bare || entry.location.prunable !== null)
  return (
    // min-w-0: in the tab's panel (a row) a long value would otherwise widen the whole tab.
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageView
        memoryKey={memoryKey}
        // 12px in, not a page's 16: the cards start where the tabs above do (the Commits tab's
        // cards do the same). The widest stays 1200px, as on a page.
        className="max-w-[1224px] px-3 pt-2.5"
        data-branch-info={row?.branch.name ?? entry?.location.path ?? ""}
      >
        {/*
          Side by side while both fit, wrapped into one column when not: the row wraps on its
          own (no width is measured). The note takes the room left; the details a set width.
        */}
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2.5" data-info-columns>
          {row !== undefined && (
            <section
              className="flex min-w-0 flex-[1_1_22rem] flex-col"
              data-info-part="note"
              data-scroll-key="info:note"
            >
              <SectionHead label={t("branches.facts.note")} />
              {/* The text box is the box: no card around it. */}
              <BranchDescriptionInput
                repo={repo}
                branch={row.branch.name}
                note={note}
                shape="box"
              />
              <p className="mt-1.5 px-0.5 text-cap text-pretty text-faint">
                {t("branches.drawer.keptHere")}
              </p>
            </section>
          )}
          <section className="flex w-90 max-w-full flex-none flex-col" data-info-part="facts">
            <SectionHead label={t("branches.detail.facts")} />
            <ListCard className="gap-3 p-3" data-scroll-key="info:facts">
              {row !== undefined ? (
                <BranchFacts
                  row={{ ...row, note }}
                  baseName={baseName}
                  now={now}
                  showNote={false}
                  onPage
                />
              ) : (
                <dl className={FACTS_GRID}>
                  <Fact label={t("branches.facts.checkedOut")} top>
                    <Where entry={entry} />
                    {entry?.location.detached === true && (
                      <span className="mt-0.5 block text-muted-foreground" data-detached-at>
                        <Trans
                          i18nKey="branches.detail.detachedAt"
                          components={{
                            hash: <code className="text-cap">{shortId(entry.location.head)}</code>,
                          }}
                        />
                      </span>
                    )}
                  </Fact>
                  {entry !== undefined && <ChangesFact entry={entry} />}
                </dl>
              )}
              {noFiles && (
                <p className="text-xs text-muted-foreground" data-state="no-diffs">
                  {t("branches.detail.noWorkingTree")}
                </p>
              )}
            </ListCard>
          </section>
        </div>
      </PageView>
    </div>
  )
}
