import { useState } from "react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { messageOf } from "@/features/diff/load"
import { PathLabel, TextWithPaths } from "@/features/paths/PathLabel"
import { useSetToolPath, useTools, useWatchStatus } from "@/features/settings/queries"
import type { PathSource } from "@/lib/bindings/PathSource"
import type { Tool } from "@/lib/bindings/Tool"
import type { ToolStatus } from "@/lib/bindings/ToolStatus"

const TOOL_NAMES: Record<Tool, string> = { git: "git", gh: "GitHub CLI (gh)" }
const PLACEHOLDERS: Record<Tool, string> = {
  git: "/opt/homebrew/bin/git",
  gh: "/opt/homebrew/bin/gh",
}

const SOURCE_BADGES: Record<PathSource["kind"], string> = {
  loginShell: "login shell",
  remembered: "remembered",
  fallback: "fallback",
  inherited: "inherited",
}

/** One line saying where PATH came from; the why and the folders on demand. */
function PathSourceLine({ source, entries }: { source: PathSource; entries: Array<string> }) {
  const asking = source.kind === "remembered" && source.reason === null
  const reason = source.kind === "fallback" || source.kind === "remembered" ? source.reason : null
  return (
    <section
      className="flex flex-col gap-1 text-sm"
      data-path-source={source.kind}
      data-path-asking={source.kind === "remembered" ? String(asking) : undefined}
    >
      <p className="flex min-w-0 items-center gap-2">
        <span className="font-medium">PATH</span>
        <Badge variant={source.kind === "fallback" ? "destructive" : "secondary"}>
          {SOURCE_BADGES[source.kind]}
        </Badge>
        <span className="truncate text-xs text-muted-foreground">
          {asking
            ? "asking your login shell again…"
            : reason !== null
              ? "your login shell could not be asked"
              : `${entries.length} folders`}
        </span>
      </p>
      <details className="text-xs text-muted-foreground" data-path-details>
        <summary className="cursor-pointer select-none">
          Where it comes from, and its folders
        </summary>
        <div className="mt-1 flex flex-col gap-1 pl-3">
          <p className="flex min-w-0 flex-wrap items-center gap-x-1">
            {source.kind === "fallback" ? (
              <>
                A fixed list of the usual folders:
                <PathLabel path={source.shell} form="tail" /> could not be asked.
              </>
            ) : source.kind === "remembered" ? (
              <>
                The PATH <PathLabel path={source.shell} form="tail" /> gave at an earlier launch,
                {asking ? " while it is asked again." : " as it could not be asked this time."}
              </>
            ) : source.kind === "loginShell" ? (
              <>
                From your login shell, <PathLabel path={source.shell} form="tail" />, at this
                launch.
              </>
            ) : (
              "This process's own PATH."
            )}
          </p>
          {reason !== null && <p data-path-reason>{reason}</p>}
          <ol className="font-mono">
            {entries.map((entry, index) => (
              // Folders can repeat in a PATH.
              // oxlint-disable-next-line react/no-array-index-key -- the list never reorders
              <li key={`${index}:${entry}`} className="flex min-w-0">
                <PathLabel path={entry} form="tail" />
              </li>
            ))}
          </ol>
        </div>
      </details>
    </section>
  )
}

function ToolStateBadge({ tool, status }: { tool: Tool; status: ToolStatus }) {
  if (status.problem === null) return <Badge variant="secondary">works</Badge>
  if (status.path === null && status.problem === "not found" && status.manualPath === null)
    return <Badge variant="outline">not found</Badge>
  return <Badge variant={tool === "git" ? "destructive" : "outline"}>cannot run</Badge>
}

function ToolRow({ tool, status }: { tool: Tool; status: ToolStatus }) {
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
    <section
      className="flex flex-col gap-2 rounded-lg border p-3"
      data-tool={tool}
      data-tool-path={status.path ?? ""}
      data-tool-version={status.version ?? ""}
      data-tool-manual={status.manualPath ?? ""}
      data-tool-problem={status.problem ?? ""}
    >
      {/* What one looks at: which program, which version, whether it works. */}
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="text-sm font-medium">{TOOL_NAMES[tool]}</h2>
        <ToolStateBadge tool={tool} status={status} />
        {notFound ? (
          <span className="text-sm text-muted-foreground" data-tool-state="not-found">
            Not found on PATH.{tool === "gh" && " Not needed yet; pull requests will use it."}
          </span>
        ) : status.problem === null && status.path !== null ? (
          <span className="flex min-w-0 items-center gap-1 text-sm" data-tool-state="ok">
            <PathLabel path={status.path} form="tail" className="font-mono" />
            <span className="shrink-0 text-muted-foreground">{status.version}</span>
          </span>
        ) : null}
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {manual ? "chosen by hand" : "found on PATH"}
        </span>
      </div>
      {!notFound && status.problem !== null && (
        <p
          className={tool === "git" ? "text-sm text-destructive" : "text-sm"}
          data-tool-state="problem"
        >
          <TextWithPaths
            text={`${manual ? `${status.manualPath ?? ""} cannot be used` : (status.path ?? tool)}: ${status.problem}`}
            paths={paths}
            form="tail"
          />
        </p>
      )}
      <details
        className="text-xs"
        data-tool-choose={tool}
        // Open by itself when a path was chosen or the tool cannot run: that is what to fix.
        open={manual || (status.problem !== null && tool === "git") || undefined}
      >
        <summary className="cursor-pointer text-muted-foreground select-none">
          Choose by hand
        </summary>
        <form
          className="mt-2 flex items-center gap-2"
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
            aria-label={`Path of ${TOOL_NAMES[tool]}`}
            className="max-w-md font-mono text-xs"
            data-tool-input={tool}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={set.isPending || typed.trim() === ""}
            data-action="tool-use-path"
          >
            Use this path
          </Button>
          {manual && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={set.isPending}
              data-action="tool-use-automatic"
              onClick={() => {
                set.mutate({ tool, path: null })
              }}
            >
              Find on PATH
            </Button>
          )}
        </form>
        {set.isError && (
          <p role="alert" className="mt-1 text-destructive" data-tool-error={tool}>
            <TextWithPaths text={messageOf(set.error)} paths={paths} form="tail" />
          </p>
        )}
      </details>
    </section>
  )
}

function Watching() {
  const status = useWatchStatus()
  if (status.data === undefined) return null
  const { repositories, folders, unwatched, errors } = status.data
  return (
    <section className="flex flex-col gap-1 text-sm" data-watch-status>
      <h2 className="font-medium">Watching for changes</h2>
      <p className="text-muted-foreground">
        {repositories} {repositories === 1 ? "repository" : "repositories"} in {folders}{" "}
        {folders === 1 ? "folder" : "folders"}
        {unwatched > 0 && `; ${unwatched} not watched (folder missing or unreadable)`}.
      </p>
      {errors.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">
            {errors.length} {errors.length === 1 ? "problem" : "problems"}
          </summary>
          <ul className="mt-1 pl-3">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

/** Which git and gh gitool runs, where their PATH came from, and choosing them by hand. */
export function SettingsPage() {
  const tools = useTools()
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto" data-page="settings">
      <header className="border-b px-4 py-2">
        <h1 className="text-sm font-medium">Settings</h1>
        <p className="text-xs text-muted-foreground">
          gitool runs your own git, with the PATH your login shell sets up, so your config,
          credentials and hooks apply.
        </p>
      </header>
      <div className="flex max-w-3xl flex-col gap-4 p-4">
        {tools.isPending ? (
          <Skeleton className="h-24" />
        ) : tools.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Could not read the environment</AlertTitle>
            <AlertDescription>{messageOf(tools.error)}</AlertDescription>
          </Alert>
        ) : (
          <>
            <ToolRow tool="git" status={tools.data.git} />
            <ToolRow tool="gh" status={tools.data.gh} />
            <PathSourceLine source={tools.data.pathSource} entries={tools.data.pathEntries} />
          </>
        )}
        <Watching />
      </div>
    </div>
  )
}
