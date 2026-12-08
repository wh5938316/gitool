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
import type { TaskRow } from "@/features/tasks/model"
import { TaskFacts } from "@/features/tasks/TaskBits"
import { TaskDescriptionInput, TaskStatusSelect } from "@/features/tasks/TaskNoteEditor"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"

type Props = {
  /** The task to show; undefined closes the drawer. */
  row: TaskRow | undefined
  repositoryId: number
  repositoryName: string
  baseName: string | undefined
  now: number
  /** The agent sessions that worked on the task (counts only). */
  sessions?: SessionGroup
  onClose: () => void
  /** False on the task's own page, where its changes are already shown. */
  linkToChanges?: boolean
}

const sameRow = (a: TaskRow, b: TaskRow | undefined) =>
  b !== undefined && a.branch === b.branch && a.location === b.location && a.note === b.note

/**
 * A task's details and its note and status, in a drawer at the window's right edge: what
 * the row keeps out of sight, all of it, and the fields to change what people wrote.
 */
export function TaskDrawer({
  row,
  repositoryId,
  repositoryName,
  baseName,
  now,
  sessions,
  onClose,
  linkToChanges = true,
}: Props) {
  const { t } = useTranslation()
  // The last task shown stays while the drawer slides out. Compared by its parts, which
  // keep their identity between renders (a caller may build the row afresh each time).
  const [shown, setShown] = useState(row)
  if (row !== undefined && !sameRow(row, shown)) setShown(row)
  const task = row ?? shown
  return (
    <Sheet
      open={row !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {task !== undefined && (
        <SheetContent data-drawer="task" data-drawer-branch={task.branch.name}>
          <SheetHeader>
            <SheetTitle>{task.branch.name}</SheetTitle>
            <SheetDescription>
              {t("tasks.drawer.taskIn", { repository: repositoryName })}
            </SheetDescription>
          </SheetHeader>
          <SheetBody>
            <section className="flex flex-col gap-2.5">
              <div className="grid grid-cols-[fit-content(96px)_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5">
                <span className="text-cap text-muted-foreground">{t("tasks.status.title")}</span>
                <TaskStatusSelect
                  repositoryId={repositoryId}
                  branch={task.branch.name}
                  note={task.note}
                />
                <span className="text-cap text-muted-foreground">{t("tasks.facts.note")}</span>
                <TaskDescriptionInput
                  repositoryId={repositoryId}
                  branch={task.branch.name}
                  note={task.note}
                />
              </div>
              <p className="text-cap text-pretty text-faint">{t("tasks.drawer.keptHere")}</p>
            </section>
            <section className="flex flex-col gap-2 border-t border-line-2 pt-4">
              <TaskFacts
                row={task}
                baseName={baseName}
                now={now}
                sessions={sessions}
                showNote={false}
              />
            </section>
            <section className="flex flex-wrap gap-1.5 border-t border-line-2 pt-4">
              {linkToChanges && (
                <Link
                  to="/repos/$repoId/task"
                  params={{ repoId: String(repositoryId) }}
                  search={{ branch: task.branch.name }}
                  className={buttonVariants({ variant: "default" })}
                  onClick={onClose}
                >
                  <FileContentIcon />
                  {t("tasks.menu.openChanges")}
                </Link>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void copyAndSay(
                    task.branch.name,
                    t("tasks.menu.branchCopied"),
                    t("tasks.menu.branchNotCopied")
                  )
                }}
              >
                <CloneIcon />
                {t("tasks.menu.copyBranch")}
              </Button>
              {task.location !== undefined && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    if (task.location !== undefined)
                      void copyAndSay(
                        task.location.location.path,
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
