import { Link } from "@tanstack/react-router"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { TextWithPaths } from "@/features/paths/PathLabel"
import { describeSource } from "@/features/settings/queries"
import type { ToolsReport } from "@/lib/bindings/ToolsReport"

/**
 * Shown in place of any page that reads git when there is no git to run, so that the reason
 * is said once, with the way to fix it, rather than by every request failing on its own.
 */
export function GitMissing({ tools }: { tools: ToolsReport }) {
  const { git, pathSource } = tools
  return (
    <div className="p-4" data-state="git-missing">
      <Alert variant="destructive">
        <AlertTitle>gitool cannot run git</AlertTitle>
        <AlertDescription>
          <p>
            {git.manualPath === null ? (
              git.path === null ? (
                `No git was found on the PATH from ${describeSource(pathSource)}.`
              ) : (
                <TextWithPaths
                  text={`${git.path} does not work: ${git.problem ?? ""}.`}
                  paths={[git.path]}
                  form="tail"
                />
              )
            ) : (
              <TextWithPaths
                text={`The git chosen in Settings, ${git.manualPath}, cannot be used: ${git.problem ?? ""}.`}
                paths={[git.manualPath]}
                form="tail"
              />
            )}{" "}
            Repositories are read with git, so their pages are not shown until it works.
          </p>
          <p>
            <Link to="/settings" className="underline" data-action="open-settings">
              Open Settings
            </Link>{" "}
            to choose the git to use.
          </p>
        </AlertDescription>
      </Alert>
    </div>
  )
}
