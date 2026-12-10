import { useTranslation } from "react-i18next"

import { Dot } from "@/components/status"
import type { Tool } from "@/lib/bindings/Tool"
import type { ToolStatus } from "@/lib/bindings/ToolStatus"
import { cn } from "@/lib/utils"

/** Whether a tool works, as a dot and a word (never the colour alone). */
export function ToolState({ tool, status }: { tool: Tool; status: ToolStatus }) {
  const { t } = useTranslation()
  if (status.problem === null)
    return (
      <span className="flex items-center gap-1.5 text-xs text-fg-2">
        <Dot tone="ok" label={t("settings.tool.worksLabel")} />
        {t("settings.tool.works")}
      </span>
    )
  if (status.path === null && status.problem === "not found" && status.manualPath === null)
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Dot tone="off" label={t("settings.tool.notFoundLabel")} />
        {t("settings.tool.notFoundState")}
      </span>
    )
  return (
    <span
      className={cn("flex items-center gap-1.5 text-xs", tool === "git" ? "text-err" : "text-fg-2")}
    >
      <Dot tone="err" label={t("settings.tool.cannotRunLabel")} />
      {t("settings.tool.cannotRunState")}
    </span>
  )
}
