import { useRef, useState } from "react"

import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { messageOf } from "@/features/diff/load"
import { useSetTaskNote } from "@/features/repos/queries"
import { TASK_STATUSES } from "@/features/tasks/model"
import type { TaskNote } from "@/lib/bindings/TaskNote"
import { cn } from "@/lib/utils"

const NO_STATUS = "none"
const STATUS_ITEMS = [{ value: NO_STATUS, label: "No status" }, ...TASK_STATUSES]

type EditorProps = {
  repositoryId: number
  branch: string
  note: TaskNote | undefined
  className?: string
}

/** A task's status, saved as soon as it is picked. */
export function TaskStatusSelect({ repositoryId, branch, note, className }: EditorProps) {
  const save = useSetTaskNote(repositoryId, branch)
  return (
    <Select
      items={STATUS_ITEMS}
      value={note?.status ?? NO_STATUS}
      onValueChange={(value) => {
        const status = TASK_STATUSES.find((entry) => entry.value === value)?.value ?? null
        save.mutate({ status })
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={`Status of ${branch}`}
        data-note-status={branch}
        aria-invalid={save.isError || undefined}
        title={save.isError ? `Could not save: ${messageOf(save.error)}` : undefined}
        className={cn("w-32", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {STATUS_ITEMS.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * A task's description, edited in place: saved when the field loses focus or on Enter,
 * put back on Escape.
 */
export function TaskDescriptionInput({ repositoryId, branch, note, className }: EditorProps) {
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
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <Input
        value={draft ?? stored}
        placeholder="Add a note"
        aria-label={`Note on ${branch}`}
        data-note-description={branch}
        aria-invalid={save.isError || undefined}
        className="h-7 text-xs"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur()
          if (event.key === "Escape") {
            discard.current = true
            event.currentTarget.blur()
          }
        }}
      />
      {save.isError && (
        <span role="alert" className="text-[11px] text-destructive">
          Not saved: {messageOf(save.error)}
        </span>
      )}
    </div>
  )
}
