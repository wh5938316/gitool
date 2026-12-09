import { useTranslation } from "react-i18next"

import { type TypeTone, parseSubject, typeTone } from "@/features/commits/conventional"
import { cn } from "@/lib/utils"

/** A type's tag in its tone (`typeTone`): the palette's soft grounds, or an outline. */
const TAG_TONES: Record<TypeTone, string> = {
  ok: "bg-ok-soft text-ok",
  err: "bg-err-soft text-err",
  warn: "bg-warn-soft text-warn",
  tint: "bg-tint-soft text-tint",
  neutral: "bg-pill text-fg-2",
  plain: "border border-line text-muted-foreground",
}

/**
 * A Conventional Commit's type as a small tag, its `!` in red when the commit breaks
 * something. An inline box on the subject's own line, never wrapped or squeezed: the subject's
 * words after it are what an ellipsis cuts.
 */
function TypeTag({ type, breaking }: { type: string; breaking: boolean }) {
  const { t } = useTranslation()
  const tone = typeTone(type)
  return (
    <span
      className={cn(
        "mr-1.5 inline-flex h-4 items-center rounded-xs px-[5px] text-tiny leading-none font-semibold tracking-[0.01em] whitespace-nowrap",
        TAG_TONES[tone]
      )}
      data-subject-type={type}
      data-subject-tone={tone}
      data-subject-breaking={breaking ? "" : undefined}
    >
      {type}
      {breaking && (
        <>
          <span aria-hidden className="text-err">
            !
          </span>
          <span className="sr-only">{t("commits.subject.breaking")}</span>
        </>
      )}
    </span>
  )
}

/**
 * A commit's subject as it is drawn (a row's link, the title at the top of a commit): a
 * Conventional Commit's type as a tag, its scope in quieter type, then what it says; any
 * other subject as written. Inline throughout, so the element around it stays the one box that
 * cuts it with an ellipsis.
 */
export function SubjectText({ subject }: { subject: string }) {
  const parsed = parseSubject(subject)
  if (parsed === null) return subject
  return (
    <>
      <TypeTag type={parsed.type} breaking={parsed.breaking} />
      {parsed.scope !== null && (
        <span className="mr-1.5 font-normal text-muted-foreground" data-subject-scope>
          {parsed.scope}
        </span>
      )}
      <span data-subject-description>{parsed.description}</span>
    </>
  )
}
