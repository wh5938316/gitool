import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { InfoTip } from "@/components/info-tip"
import { ListCard, PageTitle, PageView, ROW, SectionHead, TopBar } from "@/components/page"
import { Dot } from "@/components/status"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Segmented } from "@/components/ui/segmented"
import { Skeleton } from "@/components/ui/skeleton"
import {
  type ColorScheme,
  type LanguageChoice,
  type Motion,
  setPreference,
  usePreferences,
} from "@/features/appearance/preferences"
import { messageOf } from "@/features/diff/load"
import { HERE } from "@/features/machines/where"
import { PathLabel, TextWithPaths } from "@/features/paths/PathLabel"
import type { PathForm } from "@/features/paths/short-path"
import { SessionSettings } from "@/features/sessions/SessionSettings"
import { useSetToolPath, useTools, useWatchStatus } from "@/features/settings/queries"
import { Fold, SettingRow, toggleFoldOnClick } from "@/features/settings/rows"
import { AboutSection } from "@/features/update/AboutSection"
import type { PathKind } from "@/lib/bindings/PathKind"
import type { PathSource } from "@/lib/bindings/PathSource"
import type { Tool } from "@/lib/bindings/Tool"
import type { ToolStatus } from "@/lib/bindings/ToolStatus"
import { cn } from "@/lib/utils"

const TOOL_NAMES: Record<Tool, string> = { git: "git", gh: "GitHub CLI" }
const PLACEHOLDERS: Record<Tool, string> = {
  git: "/opt/homebrew/bin/git",
  gh: "/opt/homebrew/bin/gh",
}

const SOURCE_BADGES = {
  loginShell: "settings.path.badgeLoginShell",
  remembered: "settings.path.badgeRemembered",
  fallback: "settings.path.badgeFallback",
  inherited: "settings.path.badgeInherited",
} as const satisfies Record<PathSource["kind"], string>

/**
 * How each kind of path a watch problem names is shortened: a program by its folders too
 * (every git is called `git`), anything else by its last part.
 */
const FORMS: Record<PathKind, PathForm> = {
  repository: "name",
  checkout: "name",
  folder: "name",
  program: "tail",
}

/** Where PATH came from, in one line; the why and the folders in a fold. */
function PathRow({ source, entries }: { source: PathSource; entries: Array<string> }) {
  const { t } = useTranslation()
  const asking = source.kind === "remembered" && source.reason === null
  const reason = source.kind === "fallback" || source.kind === "remembered" ? source.reason : null
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut only: the fold's own toggle button is the keyboard's and screen readers' control (rule 13)
    <div
      className={cn(ROW, "flex-col items-stretch gap-1 py-3")}
      data-scroll-key="setting:path"
      onClick={toggleFoldOnClick}
      data-path-source={source.kind}
      data-path-asking={source.kind === "remembered" ? String(asking) : undefined}
    >
      <div className="flex min-w-0 items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg">PATH</div>
          <div className="mt-0.5 text-cap text-pretty text-muted-foreground">
            {asking
              ? t("settings.path.asking")
              : reason !== null
                ? t("settings.path.notAsked")
                : t("settings.path.folders", { count: entries.length })}
          </div>
        </div>
        <Badge variant={source.kind === "fallback" ? "warn" : "secondary"}>
          {t(SOURCE_BADGES[source.kind])}
        </Badge>
      </div>
      <Fold label={t("settings.path.details")} defaultOpen={false} data-path-details="">
        <div className="flex flex-col gap-1.5 text-cap text-fg-2">
          <p className="min-w-0 text-pretty">
            {source.kind === "inherited" ? (
              t("settings.path.inherited")
            ) : (
              <Trans
                i18nKey={
                  source.kind === "fallback"
                    ? "settings.path.fallback"
                    : source.kind === "remembered"
                      ? asking
                        ? "settings.path.rememberedAsking"
                        : "settings.path.rememberedNotAsked"
                      : "settings.path.loginShell"
                }
                components={{ shell: <PathLabel path={source.shell} form="tail" /> }}
              />
            )}
          </p>
          {reason !== null && (
            <ErrorNotice
              title={t("settings.path.shellSaid")}
              message={reason}
              data-path-reason=""
            />
          )}
          <ol className="flex flex-col gap-0.5 font-mono">
            {entries.map((entry, index) => (
              // Folders can repeat in a PATH.
              // oxlint-disable-next-line react/no-array-index-key -- the list never reorders
              <li key={`${index}:${entry}`} className="flex min-w-0 items-center gap-2">
                <span className="w-4 shrink-0 text-right text-faint tabular-nums">{index + 1}</span>
                <PathLabel path={entry} form="folder" />
              </li>
            ))}
          </ol>
        </div>
      </Fold>
    </div>
  )
}

/** Whether a tool works, as a dot and a word (never the colour alone). */
function ToolState({ tool, status }: { tool: Tool; status: ToolStatus }) {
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

/** What went wrong, saying where unless git's (or the check's) own words already do. */
function problemText(path: string | null, problem: string) {
  return path === null || problem.includes(path) ? problem : `${path}: ${problem}`
}

function ToolRow({ tool, status }: { tool: Tool; status: ToolStatus }) {
  const { t } = useTranslation()
  const set = useSetToolPath()
  const [typed, setTyped] = useState("")
  const manual = status.manualPath !== null
  const notFound = status.path === null && status.problem === "not found" && !manual
  // The path last submitted, not the one being typed: a message must not change under
  // the person while they type the next one.
  const paths = [status.manualPath, status.path, set.variables?.path?.trim() ?? null].filter(
    (path): path is string => path !== null && path !== ""
  )
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut only: the fold's own toggle button is the keyboard's and screen readers' control (rule 13)
    <div
      className={cn(ROW, "flex-col items-stretch gap-1 py-3")}
      data-scroll-key={`tool:${tool}`}
      onClick={toggleFoldOnClick}
      data-tool={tool}
      data-tool-path={status.path ?? ""}
      data-tool-version={status.version ?? ""}
      data-tool-manual={status.manualPath ?? ""}
      data-tool-problem={status.problem ?? ""}
    >
      <div className="flex min-w-0 items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg">{TOOL_NAMES[tool]}</div>
          <div className="mt-0.5 text-cap text-pretty text-muted-foreground">
            {notFound ? (
              <span data-tool-state="not-found">
                {tool === "gh" ? t("settings.tool.notFoundGh") : t("settings.tool.notFound")}
              </span>
            ) : manual ? (
              t("settings.tool.chosen")
            ) : (
              t("settings.tool.found")
            )}
          </div>
        </div>
        {status.problem === null && status.path !== null && (
          <span className="flex min-w-0 items-center gap-2 text-xs" data-tool-state="ok">
            <PathLabel path={status.path} form="tail" className="font-mono text-cap text-fg-2" />
            <span className="shrink-0 text-muted-foreground tabular-nums">{status.version}</span>
          </span>
        )}
        <ToolState tool={tool} status={status} />
      </div>
      {!notFound && status.problem !== null && (
        <ErrorNotice
          data-tool-state="problem"
          title={
            manual
              ? t("settings.tool.chosenUnusable", { tool: TOOL_NAMES[tool] })
              : t("settings.tool.cannotRun", { tool: TOOL_NAMES[tool] })
          }
          message={problemText(manual ? status.manualPath : status.path, status.problem)}
          paths={paths}
          pathForm="tail"
          className="my-1"
        />
      )}
      <Fold
        label={t("settings.tool.chooseByHand")}
        // Open by itself when a path was chosen or the tool cannot run: that is what to fix.
        defaultOpen={manual || (status.problem !== null && tool === "git")}
        data-tool-choose={tool}
      >
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            set.mutate(
              { tool, path: typed },
              {
                onSuccess: () => {
                  setTyped("")
                },
              }
            )
          }}
        >
          <Input
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value)
            }}
            placeholder={PLACEHOLDERS[tool]}
            aria-label={t("settings.tool.pathOf", { tool: TOOL_NAMES[tool] })}
            className="max-w-md flex-1 basis-60 font-mono text-cap"
            data-tool-input={tool}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={set.isPending || typed.trim() === ""}
            data-action="tool-use-path"
          >
            {t("settings.tool.usePath")}
          </Button>
          {manual && (
            <Button
              type="button"
              variant="ghost"
              disabled={set.isPending}
              data-action="tool-use-automatic"
              onClick={() => {
                set.mutate({ tool, path: null })
              }}
            >
              {t("settings.tool.findOnPath")}
            </Button>
          )}
        </form>
        {set.isError && (
          <ErrorNotice
            title={t("settings.tool.notUsed")}
            message={messageOf(set.error)}
            paths={paths}
            pathForm="tail"
            className="mt-2"
            data-tool-error={tool}
          />
        )}
      </Fold>
    </div>
  )
}

function Watching() {
  const { t } = useTranslation()
  const status = useWatchStatus(HERE)
  if (status.data === undefined) return null
  const { repositories, folders, unwatched, errors } = status.data
  return (
    <>
      <SectionHead label={t("settings.watch.title")} className="mt-4" />
      <ListCard data-watch-status>
        <SettingRow
          data-scroll-key="setting:watch"
          name={t("settings.watch.name")}
          description={
            unwatched > 0
              ? t("settings.watch.summaryUnwatched", {
                  repositories: t("settings.watch.repositories", { count: repositories }),
                  folders: t("settings.watch.folders", { count: folders }),
                  unwatched,
                })
              : t("settings.watch.summary", {
                  repositories: t("settings.watch.repositories", { count: repositories }),
                  folders: t("settings.watch.folders", { count: folders }),
                })
          }
        >
          {errors.length > 0 ? (
            <span className="flex items-center gap-1.5 text-xs text-fg-2">
              <Dot tone="warn" label={t("settings.watch.problemsLabel")} />
              {t("settings.watch.problems", { count: errors.length })}
            </span>
          ) : (
            <span className="flex items-center gap-1.5 text-xs text-fg-2">
              <Dot tone="ok" label={t("settings.watch.watchingLabel")} />
              {t("settings.watch.watching")}
            </span>
          )}
        </SettingRow>
        {errors.length > 0 && (
          // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut only: the fold's own toggle button is the keyboard's and screen readers' control (rule 13)
          <div
            className={cn(ROW, "min-h-0 py-2")}
            data-scroll-key="setting:watch-problems"
            onClick={toggleFoldOnClick}
          >
            <Fold
              label={t("settings.watch.latestProblems")}
              defaultOpen={false}
              data-watch-problems=""
            >
              <ul className="flex flex-col gap-1">
                {errors.map((error, index) => (
                  // The same message can come twice; the list is only ever replaced whole.
                  // oxlint-disable-next-line react/no-array-index-key -- see above
                  <li key={index} className="text-cap [overflow-wrap:anywhere] text-fg-2">
                    {/* Each path short, the way its kind is shortened everywhere. */}
                    <TextWithPaths
                      text={error.message}
                      paths={error.paths.map((named) => ({
                        path: named.path,
                        form: FORMS[named.kind],
                      }))}
                    />
                  </li>
                ))}
              </ul>
            </Fold>
          </div>
        )}
      </ListCard>
    </>
  )
}

/**
 * The colour scheme, motion and language, each following the system unless chosen here. The
 * two languages are named in their own language, whichever the interface is in.
 */
function Appearance() {
  const { t } = useTranslation()
  const chosen = usePreferences()
  const schemes: ReadonlyArray<{ value: ColorScheme; label: string }> = [
    { value: "system", label: t("settings.appearance.system") },
    { value: "light", label: t("settings.appearance.light") },
    { value: "dark", label: t("settings.appearance.dark") },
  ]
  const motions: ReadonlyArray<{ value: Motion; label: string }> = [
    { value: "system", label: t("settings.appearance.system") },
    { value: "reduce", label: t("settings.appearance.reduced") },
  ]
  const languages: ReadonlyArray<{ value: LanguageChoice; label: string; lang?: string }> = [
    { value: "system", label: t("settings.appearance.system") },
    { value: "en", label: "English", lang: "en" },
    { value: "zh-Hans", label: "简体中文", lang: "zh-Hans" },
  ]
  return (
    <>
      <SectionHead label={t("settings.appearance.title")} className="mt-4" />
      <ListCard data-appearance>
        <SettingRow
          name={t("settings.appearance.colorScheme")}
          className="items-center"
          data-scroll-key="setting:color-scheme"
        >
          <Segmented
            label={t("settings.appearance.colorScheme")}
            value={chosen.colorScheme}
            options={schemes}
            onChange={(value) => {
              setPreference("colorScheme", value)
            }}
            data-preference="colorScheme"
          />
        </SettingRow>
        <SettingRow
          data-scroll-key="setting:motion"
          name={t("settings.appearance.motion")}
          description={t("settings.appearance.motionHelp")}
          className="items-center"
        >
          <Segmented
            label={t("settings.appearance.motion")}
            value={chosen.motion}
            options={motions}
            onChange={(value) => {
              setPreference("motion", value)
            }}
            data-preference="motion"
          />
        </SettingRow>
        <SettingRow
          data-scroll-key="setting:language"
          name={t("settings.appearance.language")}
          className="items-center"
        >
          <Segmented
            label={t("settings.appearance.language")}
            value={chosen.language}
            options={languages}
            onChange={(value) => {
              setPreference("language", value)
            }}
            data-preference="language"
          />
        </SettingRow>
      </ListCard>
    </>
  )
}

/**
 * Which git and gh gitool runs, where their PATH came from, and choosing them by hand; what is
 * watched; where agent sessions are read from; the appearance; the version and its updates.
 */
export function SettingsPage() {
  const { t } = useTranslation()
  const tools = useTools(HERE)
  return (
    <>
      <TopBar>
        <PageTitle>{t("settings.page.title")}</PageTitle>
      </TopBar>
      <PageView data-page="settings">
        <SectionHead label={t("settings.tools.title")}>
          <InfoTip>{t("settings.tools.help")}</InfoTip>
        </SectionHead>
        {tools.isPending ? (
          <ListCard>
            <div className={ROW}>
              <Skeleton className="h-3.5 w-48" />
            </div>
          </ListCard>
        ) : tools.isError ? (
          <ErrorNotice title={t("settings.tools.unreadable")} message={messageOf(tools.error)} />
        ) : (
          <ListCard>
            <ToolRow tool="git" status={tools.data.git} />
            <ToolRow tool="gh" status={tools.data.gh} />
            <PathRow source={tools.data.pathSource} entries={tools.data.pathEntries} />
          </ListCard>
        )}
        <Watching />
        <SessionSettings />
        <Appearance />
        <AboutSection />
      </PageView>
    </>
  )
}
