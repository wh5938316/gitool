import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { Textarea } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { messageOf } from "@/features/diff/load"
import { useSetTaskNote } from "@/features/repos/queries"
import { TASK_STATUSES, statusLabel } from "@/features/tasks/model"
import { StatusMark } from "@/features/tasks/StatusMark"
import type { TaskNote } from "@/lib/bindings/TaskNote"
import type { TaskStatus } from "@/lib/bindings/TaskStatus"
import { cn } from "@/lib/utils"

const NO_STATUS = "none"
/** Each label in the interface's language when it is read. */
const STATUS_ITEMS: ReadonlyArray<{ value: TaskStatus | typeof NO_STATUS; label: string }> = [
  {
    value: NO_STATUS,
    get label() {
      return statusLabel(null)
    },
  },
  ...TASK_STATUSES,
]

const statusOf = (value: string): TaskStatus | null =>
  TASK_STATUSES.find((entry) => entry.value === value)?.value ?? null

type EditorProps = {
  repositoryId: number
  branch: string
  note: TaskNote | undefined
  className?: string
}

/** A task's status, saved as soon as it is picked; each status with its mark. */
export function TaskStatusSelect({ repositoryId, branch, note, className }: EditorProps) {
  const { t } = useTranslation()
  const save = useSetTaskNote(repositoryId, branch)
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <Select
        items={STATUS_ITEMS}
        value={note?.status ?? NO_STATUS}
        onValueChange={(value) => {
          save.mutate({ status: statusOf(String(value)) })
        }}
      >
        <SelectTrigger
          aria-label={t("tasks.note.statusOf", { branch })}
          data-note-status={branch}
          aria-invalid={save.isError || undefined}
          className="w-44"
        >
          <SelectValue>
            {(value: string) => (
              <>
                <StatusMark status={statusOf(value)} />
                {STATUS_ITEMS.find((item) => item.value === value)?.label ?? statusLabel(null)}
              </>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {STATUS_ITEMS.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <StatusMark status={statusOf(item.value)} />
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {save.isError && (
        <span role="alert" className="text-cap text-err">
          {t("tasks.note.notSaved", { reason: messageOf(save.error) })}
        </span>
      )}
    </div>
  )
}

/**
 * A task's note, edited in place: saved when the field loses focus or on Enter, put back
 * on Escape. One line of text, but wrapped, so a long note is read whole.
 */
export function TaskDescriptionInput({ repositoryId, branch, note, className }: EditorProps) {
  const { t } = useTranslation()
  const save = useSetTaskNote(repositoryId, branch)
  const stored = note?.description ?? ""
  // Undefined while not editing, so a refetched note shows as soon as it arrives.
  const [draft, setDraft] = useState<string>()
  const discard = useRef(false)

  const commit = () => {
    if (discard.current || draft === undefined || draft === stored) {
      discard.current = false
      setDraft(undefined)
      return
    }
    save.mutate(
      { description: draft },
      // Kept on screen until the stored text replaces it, so it never flickers back;
      // kept after a failure, so nothing typed is lost and leaving the field retries.
      { onSuccess: () => setDraft(undefined) }
    )
  }

  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <Textarea
        rows={1}
        value={draft ?? stored}
        placeholder={t("tasks.note.placeholder")}
        aria-label={t("tasks.note.noteOn", { branch })}
        data-note-description={branch}
        aria-invalid={save.isError || undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        className="min-h-7"
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // A note is one line: Enter saves instead of starting another.
            event.preventDefault()
            event.currentTarget.blur()
          }
          if (event.key === "Escape") {
            discard.current = true
            event.currentTarget.blur()
          }
        }}
      />
      {save.isError && (
        <span role="alert" className="text-cap text-err">
          {t("tasks.note.notSaved", { reason: messageOf(save.error) })}
        </span>
      )}
    </div>
  )
}
