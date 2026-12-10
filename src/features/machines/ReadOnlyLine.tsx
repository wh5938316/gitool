import { useTranslation } from "react-i18next"

import { LockIcon } from "@/components/icons"
import { InfoTip } from "@/components/info-tip"
import { useMachine } from "@/features/machines/list"
import type { There } from "@/features/machines/where"

/**
 * Over another machine's uncommitted changes, where this Mac's commit bar is: that they are
 * only looked at here. On the 12px line the branch page's boxes start on.
 */
export function ReadOnlyLine({ where }: { where: There }) {
  const { t } = useTranslation()
  const status = useMachine(where.machine)
  return (
    <p
      className="flex h-8 shrink-0 items-center gap-1.5 border-b-[0.5px] border-line pr-3 pl-3 text-cap text-muted-foreground"
      data-read-only=""
    >
      <LockIcon className="size-3 shrink-0" />
      <span className="truncate">
        {t("machines.readOnly.uncommitted", { machine: status?.entry.name ?? "" })}
      </span>
      <InfoTip>{t("machines.readOnly.help")}</InfoTip>
    </p>
  )
}
