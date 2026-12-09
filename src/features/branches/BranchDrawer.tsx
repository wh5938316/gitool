import { Link } from "@tanstack/react-router"
import { useState } from "react"
import { useTranslation } from "react-i18next"

import { CloneIcon, FileContentIcon } from "@/components/icons"
import { copyAndSay } from "@/components/status-pill"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { BranchFacts } from "@/features/branches/BranchBits"
import { BranchDescriptionInput } from "@/features/branches/BranchNoteEditor"
import type { BranchRow } from "@/features/branches/model"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"

type Props = {
  /** The branch to show; undefined closes the drawer. */
  row: BranchRow | undefined
  repositoryId: number
  repositoryName: string
  baseName: string | undefined
  now: number
  /** The agent sessions that worked on the branch (counts only). */
  sessions?: SessionGroup
  onClose: () => void
}

const sameRow = (a: BranchRow, b: BranchRow | undefined) =>
  b !== undefined && a.branch === b.branch && a.location === b.location && a.note === b.note

/**
 * A branch's details and its note, in a drawer at the window's right edge: what the row keeps
 * out of sight, all of it, and the field to change what people wrote.
 */
export function BranchDrawer({
  row,
  repositoryId,
  repositoryName,
  baseName,
  now,
  sessions,
  onClose,
}: Props) {
  const { t } = useTranslation()
  // The last branch shown stays while the drawer slides out. Compared by its parts, which
  // keep their identity between renders (a caller may build the row afresh each time).
  const [shown, setShown] = useState(row)
  if (row !== undefined && !sameRow(row, shown)) setShown(row)
  const current = row ?? shown
  return (
    <Sheet
      open={row !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {current !== undefined && (
        <SheetContent data-drawer="branch" data-drawer-branch={current.branch.name}>
          <SheetHeader>
            <SheetTitle>{current.branch.name}</SheetTitle>
            <SheetDescription>
              {t("branches.drawer.branchIn", { repository: repositoryName })}
            </SheetDescription>
          </SheetHeader>
          <SheetBody>
            <section className="flex flex-col gap-2.5">
              {/*
                The label beside the field's first line (8px down: the field's line and padding),
                where it stays as the note grows to more lines. No box around the field: the
                drawer's sections are divided by lines, not cards.
              */}
              <div className="grid grid-cols-[fit-content(96px)_minmax(0,1fr)] items-start gap-x-3 gap-y-2.5">
                <span className="pt-2 text-cap text-muted-foreground">
                  {t("branches.facts.note")}
                </span>
                <BranchDescriptionInput
                  repositoryId={repositoryId}
                  branch={current.branch.name}
                  note={current.note}
                />
              </div>
              <p className="text-cap text-pretty text-faint">{t("branches.drawer.keptHere")}</p>
            </section>
            <section className="flex flex-col gap-2 border-t border-line-2 pt-4">
              <BranchFacts
                row={current}
                baseName={baseName}
                now={now}
                sessions={sessions}
                showNote={false}
              />
            </section>
            <section className="flex flex-wrap gap-1.5 border-t border-line-2 pt-4">
              <Link
                to="/repos/$repoId/branch"
                params={{ repoId: String(repositoryId) }}
                search={{ branch: current.branch.name }}
                className={buttonVariants({ variant: "default" })}
                onClick={onClose}
              >
                <FileContentIcon />
                {t("branches.menu.openChanges")}
              </Link>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void copyAndSay(
                    current.branch.name,
                    t("branches.menu.branchCopied"),
                    t("branches.menu.branchNotCopied")
                  )
                }}
              >
                <CloneIcon />
                {t("branches.menu.copyBranch")}
              </Button>
              {current.location !== undefined && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    if (current.location !== undefined)
                      void copyAndSay(
                        current.location.location.path,
                        t("common.copy.pathCopied"),
                        t("common.copy.pathNotCopied")
                      )
                  }}
                >
                  <CloneIcon />
                  {t("common.menu.copyPath")}
                </Button>
              )}
            </section>
          </SheetBody>
        </SheetContent>
      )}
    </Sheet>
  )
}
