import { Link } from "@tanstack/react-router"
import { useTranslation } from "react-i18next"

import { GearIcon, TerminalIcon } from "@/components/icons"
import { PageTitle, PageView, TopBar } from "@/components/page"
import { Dot } from "@/components/status"
import { buttonVariants } from "@/components/ui/button"
import { TextWithPaths } from "@/features/paths/PathLabel"
import { noGitOnPath } from "@/features/settings/queries"
import type { ToolsReport } from "@/lib/bindings/ToolsReport"

/**
 * Shown in place of any page that reads git when there is no git to run, so that the reason
 * is said once, with the way to fix it, rather than by every request failing on its own.
 */
export function GitMissing({ tools }: { tools: ToolsReport }) {
  const { t } = useTranslation()
  const { git, pathSource } = tools
  const shell = pathSource.kind === "inherited" ? [] : [pathSource.shell]
  const paths = [git.path, git.manualPath, ...shell].filter((path): path is string => path !== null)
  const problem = git.problem ?? ""
  // The path once: the problem often names it already ("there is no file at …"). The
  // problem is git's or the check's own words, in English.
  const reason =
    git.manualPath === null
      ? git.path === null
        ? noGitOnPath(pathSource)
        : problem.includes(git.path)
          ? t("settings.gitMissing.foundBroken", { problem })
          : t("settings.gitMissing.pathBroken", { path: git.path, problem })
      : problem.includes(git.manualPath)
        ? t("settings.gitMissing.chosenBroken", { problem })
        : t("settings.gitMissing.chosenPathBroken", { path: git.manualPath, problem })
  return (
    <>
      <TopBar>
        <PageTitle>{t("settings.gitMissing.title")}</PageTitle>
      </TopBar>
      <PageView>
        <div
          data-state="git-missing"
          role="alert"
          className="mt-2 flex flex-col items-start gap-3 rounded-2xl border border-line bg-card px-5 py-5"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-xl bg-err-soft text-err">
              <TerminalIcon className="size-4.5" />
            </div>
            <div>
              <p className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                <Dot tone="err" label={t("common.notice.error")} />
                {t("settings.gitMissing.heading")}
              </p>
              <p className="text-cap text-muted-foreground">{t("settings.gitMissing.why")}</p>
            </div>
          </div>
          <p className="max-w-2xl text-xs text-pretty [overflow-wrap:anywhere] text-fg-2">
            <TextWithPaths text={reason} paths={paths} form="tail" />
          </p>
          <Link
            to="/settings"
            className={buttonVariants({ variant: "default" })}
            data-action="open-settings"
          >
            <GearIcon />
            {t("settings.gitMissing.openSettings")}
          </Link>
        </div>
      </PageView>
    </>
  )
}
