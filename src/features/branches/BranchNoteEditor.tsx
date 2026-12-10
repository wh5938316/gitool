import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { Textarea } from "@/components/ui/input"
import { messageOf } from "@/features/diff/load"
import type { RepoRef } from "@/features/machines/where"
import { useSetBranchNote } from "@/features/repos/queries"
import type { BranchNote } from "@/lib/bindings/BranchNote"
import { cn } from "@/lib/utils"

type EditorProps = {
  repo: RepoRef
  branch: string
  note: BranchNote | undefined
  /**
   * "box": the Info tab's, the box itself (no card around it), about six lines high when empty.
   * "line" (the drawer's): one line high when empty. Both grow with what is written.
   */
  shape?: "box" | "line"
  className?: string
}

/** The box's look beside the details card: the card's corners and padding, six lines at rest. */
const SHAPE = {
  box: "min-h-34 rounded-2xl p-3",
  line: "min-h-7",
} as const

/**
 * A branch's note, edited in place: saved when the field loses focus or on ⌘↩, put back on
 * Escape. As many lines as people write: Enter starts another.
 */
export function BranchDescriptionInput({
  repo,
  branch,
  note,
  shape = "line",
  className,
}: EditorProps) {
  const { t } = useTranslation()
  const save = useSetBranchNote(repo, branch)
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
        placeholder={t("branches.note.placeholder")}
        aria-label={t("branches.note.noteOn", { branch })}
        data-note-description={branch}
        aria-invalid={save.isError || undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        className={SHAPE[shape]}
        onKeyDown={(event) => {
          // Keys that end a word being composed (an input method) are its, not the note's.
          if (event.nativeEvent.isComposing) return
          if (event.key === "Enter" && event.metaKey && !event.repeat) {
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
          {t("branches.note.notSaved", { reason: messageOf(save.error) })}
        </span>
      )}
    </div>
  )
}
