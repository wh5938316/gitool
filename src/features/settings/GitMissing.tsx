import { Link } from "@tanstack/react-router"
import { SettingsIcon, TerminalIcon } from "lucide-react"

import { PageTitle, PageView, TopBar } from "@/components/page"
import { Dot } from "@/components/status"
import { buttonVariants } from "@/components/ui/button"
import { TextWithPaths } from "@/features/paths/PathLabel"
import { describeSource } from "@/features/settings/queries"
import type { ToolsReport } from "@/lib/bindings/ToolsReport"

/**
 * Shown in place of any page that reads git when there is no git to run, so that the reason
 * is said once, with the way to fix it, rather than by every request failing on its own.
 */
export function GitMissing({ tools }: { tools: ToolsReport }) {
  const { git, pathSource } = tools
  const shell = pathSource.kind === "inherited" ? [] : [pathSource.shell]
  const paths = [git.path, git.manualPath, ...shell].filter((path): path is string => path !== null)
  const problem = git.problem ?? ""
  // The path once: the problem often names it already ("there is no file at …").
  const reason =
    git.manualPath === null
      ? git.path === null
        ? `No git was found on the PATH from ${describeSource(pathSource)}.`
        : problem.includes(git.path)
          ? `The git found does not work: ${problem}.`
          : `${git.path} does not work: ${problem}.`
      : problem.includes(git.manualPath)
        ? `The git chosen in Settings cannot be used: ${problem}.`
        : `The git chosen in Settings, ${git.manualPath}, cannot be used: ${problem}.`
  return (
    <>
      <TopBar>
        <PageTitle>git is missing</PageTitle>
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
                <Dot tone="err" label="Error" />
                gitool cannot run git
              </p>
              <p className="text-cap text-muted-foreground">
                Repositories are read with git, so their pages wait until it works.
              </p>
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
            <SettingsIcon />
            Open Settings
          </Link>
        </div>
      </PageView>
    </>
  )
}
