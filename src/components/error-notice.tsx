import { useTranslation } from "react-i18next"

import { Dot } from "@/components/status"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible"
import { TextWithPaths } from "@/features/paths/PathLabel"
import type { PathForm } from "@/features/paths/short-path"
import { cn } from "@/lib/utils"

/** The first line of a message: what is shown on the surface. */
export const firstLine = (message: string) => message.trim().split("\n")[0] ?? ""

/**
 * An error, one line on the surface: what failed and the first line of why. The whole
 * message (git's own words, say) opens below on "Details", selectable. Paths in it that
 * the caller knows are shown short, as everywhere.
 */
export function ErrorNotice({
  title,
  message,
  paths = [],
  pathForm = "name",
  className,
  ...props
}: {
  title: string
  message?: string
  paths?: ReadonlyArray<string>
  /** How those paths are shortened: a program keeps its folder ("tail"). */
  pathForm?: PathForm
  className?: string
} & Omit<React.ComponentProps<"div">, "title">) {
  const { t } = useTranslation()
  const text = message?.trim() ?? ""
  const summary = firstLine(text)
  return (
    <Collapsible
      render={
        <div
          role="alert"
          data-error-notice
          className={cn("flex min-w-0 flex-col rounded-xl border border-line bg-card", className)}
          {...props}
        />
      }
    >
      <div className="flex min-h-9 min-w-0 items-center gap-2 py-1.5 pr-1.5 pl-3">
        <Dot tone="err" label={t("common.notice.error")} />
        <p className="flex min-w-0 flex-1 items-baseline gap-1.5 text-xs">
          <span className="shrink-0 font-medium text-fg">{title}</span>
          {summary !== "" && (
            <span className="min-w-0 truncate text-muted-foreground" data-error-summary>
              <TextWithPaths text={summary} paths={paths} form={pathForm} />
            </span>
          )}
        </p>
        {text !== "" && (
          <CollapsibleTrigger
            data-error-details-toggle
            placement="end"
            label={t("common.notice.details")}
          />
        )}
      </div>
      {text !== "" && (
        <CollapsiblePanel>
          <pre
            data-error-detail
            className="mx-3 mb-2.5 max-h-60 overflow-auto rounded-lg bg-pill px-2.5 py-2 leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-fg-2"
          >
            <TextWithPaths text={text} paths={paths} form={pathForm} />
          </pre>
        </CollapsiblePanel>
      )}
    </Collapsible>
  )
}
