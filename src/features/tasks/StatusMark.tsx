import { cn } from "cn"
import { useTranslation } from "react-i18next"

import { statusLabel } from "@/features/tasks/model"
import type { TaskStatus } from "@/lib/bindings/TaskStatus"

/**
 * A task's status as a small round mark that differs in shape, not only in colour: a dotted
 * ring (none), a ring (to do), a ring half filled (in progress) or three quarters (in
 * review), an × (blocked) and a tick (done). Its name is its accessible label (not an SVG
 * title, whose text would become part of the text of whatever holds the mark).
 */
export function StatusMark({
  status,
  className,
}: {
  status: TaskStatus | null
  className?: string
}) {
  useTranslation()
  const label = statusLabel(status)
  return (
    <svg
      viewBox="0 0 14 14"
      role="img"
      aria-label={label}
      data-task-status={status ?? "none"}
      className={cn("size-3.5 shrink-0", COLOURS[status ?? "none"], className)}
    >
      {status === null && (
        <circle
          cx="7"
          cy="7"
          r="5.75"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray="1.6 2.2"
        />
      )}
      {(status === "todo" || status === "inProgress" || status === "inReview") && (
        <circle cx="7" cy="7" r="5.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      )}
      {status === "inProgress" && <path d="M7 3.5 A3.5 3.5 0 0 1 7 10.5 Z" fill="currentColor" />}
      {status === "inReview" && <path d="M7 3.5 A3.5 3.5 0 1 1 3.5 7 L7 7 Z" fill="currentColor" />}
      {(status === "blocked" || status === "done") && (
        <circle cx="7" cy="7" r="6.5" fill="currentColor" />
      )}
      {status === "blocked" && (
        <path
          d="M4.9 4.9 L9.1 9.1 M9.1 4.9 L4.9 9.1"
          stroke="var(--mp-card)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      )}
      {status === "done" && (
        <path
          d="M4.3 7.2 L6.2 9 L9.8 5.3"
          fill="none"
          stroke="var(--mp-card)"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  )
}

const COLOURS: Record<TaskStatus | "none", string> = {
  none: "text-faint",
  todo: "text-muted-foreground",
  inProgress: "text-warn",
  inReview: "text-tint",
  blocked: "text-err",
  done: "text-ok",
}
