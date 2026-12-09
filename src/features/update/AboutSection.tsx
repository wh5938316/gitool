import { useTranslation } from "react-i18next"

import { InfoTip } from "@/components/info-tip"
import { ListCard, ROW, SectionHead } from "@/components/page"
import { copyAndSay } from "@/components/status-pill"
import { Button } from "@/components/ui/button"
import { Segmented } from "@/components/ui/segmented"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { SettingRow } from "@/features/settings/rows"
import {
  actionOf,
  cannotReplaceSentence,
  formatDate,
  stateSentence,
  type UpdateAction,
} from "@/features/update/model"
import { press, setAutoCheck, useUpdate } from "@/features/update/store"
import type { UpdateInfo } from "@/lib/bindings/UpdateInfo"
import type { UpdateState } from "@/lib/bindings/UpdateState"

/** The button's width, the same for every label, so that nothing beside it moves. */
const ACTION_WIDTH = "w-[136px]"

const ACTION_LABELS = {
  check: "update.action.check",
  download: "update.action.download",
  restart: "update.action.restart",
  retry: "update.action.retry",
  releasePage: "update.action.releasePage",
} as const satisfies Record<UpdateAction, string>

/** The one button's label. */
export function useActionLabel(): (action: UpdateAction) => string {
  const { t } = useTranslation()
  return (action) => t(ACTION_LABELS[action])
}

/**
 * What the (i) beside the line explains: why this copy cannot replace itself (unless that is
 * written out elsewhere), or the error's own words. Nothing for the other states.
 */
function StateDetail({ state, reasonShown }: { state: UpdateState; reasonShown: boolean }) {
  const { t } = useTranslation()
  if (state.state === "cannotReplace" && !reasonShown)
    return <InfoTip>{cannotReplaceSentence(state.reason)}</InfoTip>
  if (state.state === "failed" && state.failure.detail !== "")
    return (
      <InfoTip>
        <span className="block font-medium">{t("update.failed.detail")}</span>
        <span className="block [overflow-wrap:anywhere]">{state.failure.detail}</span>
      </InfoTip>
    )
  return null
}

/**
 * Where updating stands, one line that shortens, with the (i) for details (its place kept).
 * `reasonShown`: why this copy cannot replace itself is written out beside it.
 */
export function StateLine({
  state,
  reasonShown = false,
}: {
  state: UpdateState
  reasonShown?: boolean
}) {
  useTranslation()
  return (
    <span className="flex h-4 min-w-0 items-center gap-1" data-update-line={state.state}>
      <span className="min-w-0 truncate tabular-nums">{stateSentence(state)}</span>
      <span className="flex size-4 shrink-0 items-center justify-center">
        <StateDetail state={state} reasonShown={reasonShown} />
      </span>
    </span>
  )
}

/** The version number: hover for the commit and date it was built from, click to copy. */
function VersionButton({ info }: { info: UpdateInfo }) {
  const { t } = useTranslation()
  const date = info.built === null ? null : formatDate(info.built)
  const copied = info.commit === null ? info.version : `${info.version} (${info.commit})`
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-app-version={info.version}
            aria-label={t("settings.about.copyVersion", { version: info.version })}
            onClick={() => {
              void copyAndSay(
                copied,
                t("settings.about.versionCopied"),
                t("settings.about.versionNotCopied")
              )
            }}
            className="mp-press h-6 shrink-0 rounded-md px-1.5 text-sm text-fg tabular-nums hover:bg-pill"
          />
        }
      >
        {info.version}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5" data-version-tooltip="">
        <span>
          {info.commit === null || date === null
            ? t("settings.about.builtHere")
            : t("settings.about.builtFrom", { commit: info.commit.slice(0, 7), date })}
        </span>
        <span className="opacity-70">{t("common.copy.clickToCopy")}</span>
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Settings › About: the version, where updating stands with its one button, and automatic
 * checks. Every row keeps its height and the button its width whatever the state; a build that
 * does not update itself has the line saying why and neither the button nor the setting.
 */
export function AboutSection() {
  const { t } = useTranslation()
  const info = useUpdate()
  const label = useActionLabel()
  if (info === null)
    return (
      <>
        <SectionHead label={t("settings.about.title")} className="mt-4" />
        <ListCard data-about="loading">
          <div className={ROW}>
            <Skeleton className="h-3.5 w-48" />
          </div>
        </ListCard>
      </>
    )
  const { state } = info
  const action = actionOf(state)
  return (
    <>
      <SectionHead label={t("settings.about.title")} className="mt-4" />
      <ListCard data-about={state.state}>
        <SettingRow
          name={t("settings.about.version")}
          className="items-center"
          data-scroll-key="setting:version"
        >
          <VersionButton info={info} />
        </SettingRow>
        <SettingRow
          name={t("settings.about.updates")}
          description={<StateLine state={state} />}
          className="items-center"
          data-scroll-key="setting:updates"
        >
          {action !== null && (
            <Button
              variant="outline"
              className={ACTION_WIDTH}
              disabled={!action.enabled}
              data-update-action={action.action}
              onClick={() => {
                void press(action.action)
              }}
            >
              <span className="min-w-0 truncate">{label(action.action)}</span>
            </Button>
          )}
        </SettingRow>
        {state.state !== "disabled" && (
          <SettingRow
            name={t("settings.about.autoCheck")}
            description={t("settings.about.autoCheckHelp")}
            className="items-center"
            data-scroll-key="setting:auto-check"
          >
            <Segmented
              label={t("settings.about.autoCheck")}
              value={info.autoCheck ? "on" : "off"}
              options={[
                { value: "on", label: t("settings.about.on") },
                { value: "off", label: t("settings.about.off") },
              ]}
              onChange={(value) => {
                void setAutoCheck(value === "on")
              }}
              data-preference="autoCheck"
            />
          </SettingRow>
        )}
      </ListCard>
    </>
  )
}
