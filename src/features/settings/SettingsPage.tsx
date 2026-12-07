import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"
import { ChevronRightIcon } from "lucide-react"
import { useState } from "react"
import type * as React from "react"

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
  type Motion,
  setPreference,
  usePreferences,
} from "@/features/appearance/preferences"
import { messageOf } from "@/features/diff/load"
import { PathLabel, TextWithPaths } from "@/features/paths/PathLabel"
import type { PathForm } from "@/features/paths/short-path"
import { useSetToolPath, useTools, useWatchStatus } from "@/features/settings/queries"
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

const SOURCE_BADGES: Record<PathSource["kind"], string> = {
  loginShell: "login shell",
  remembered: "remembered",
  fallback: "fallback",
  inherited: "inherited",
}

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

/** What in a row is a control of its own, and the fold's content: a click there is theirs. */
const ROW_CONTROLS =
  "button, a, input, label, select, textarea, [role], [data-path-label], [data-fold-panel], [data-error-notice]"

/**
 * A row with a fold opens or closes it on a click anywhere on it that is not one of its
 * controls, as a disclosure row does on the Mac (Magpie's rule 13); the fold's own toggle
 * stays the control the keyboard and screen readers use, with its `aria-expanded`. A click
 * that ends a text selection does nothing.
 */
function toggleFoldOnClick(event: React.MouseEvent<HTMLElement>) {
  const target = event.target
  if (!(target instanceof Element) || target.closest(ROW_CONTROLS) !== null) return
  if (!(window.getSelection()?.isCollapsed ?? true)) return
  event.currentTarget.querySelector<HTMLElement>("[data-fold-toggle]")?.click()
}

/** A settings row: a name, a short description only where it helps (wrapping), and what is set. */
function SettingRow({
  name,
  description,
  children,
  className,
  ...props
}: {
  name: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
} & React.ComponentProps<"div">) {
  return (
    <div className={cn(ROW, "items-start gap-4 py-3", className)} {...props}>
      <div className="min-w-0 flex-1 pt-px">
        <div className="text-sm font-medium text-fg">{name}</div>
        {description !== undefined && (
          <div className="mt-0.5 text-cap text-pretty text-muted-foreground">{description}</div>
        )}
      </div>
      {children !== undefined && (
        <div className="flex max-w-[60%] min-w-0 shrink-0 flex-col items-end gap-1.5">
          {children}
        </div>
      )}
    </div>
  )
}

/**
 * A fold opened on demand under a row (Magpie's "advanced" helper): closed by default,
 * open by itself when what it holds is not the default or needs fixing.
 */
function Fold({
  label,
  defaultOpen,
  children,
  ...props
}: {
  label: string
  defaultOpen: boolean
  children: React.ReactNode
} & Record<`data-${string}`, string>) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <CollapsiblePrimitive.Root
      open={open}
      onOpenChange={setOpen}
      render={<div className="flex min-w-0 flex-col" {...props} />}
    >
      <CollapsiblePrimitive.Trigger
        data-fold-toggle
        className="mp-press -ml-1.5 flex h-6 w-fit items-center gap-1 rounded-md px-1.5 text-cap text-ctl outline-none hover:bg-pill hover:text-fg"
      >
        <ChevronRightIcon
          className={cn(
            "size-3 transition-transform duration-200 ease-mp-out",
            open && "rotate-90"
          )}
        />
        {label}
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Panel keepMounted className="mp-collapse" data-fold-panel>
        <div className="pt-1.5 pb-0.5">{children}</div>
      </CollapsiblePrimitive.Panel>
    </CollapsiblePrimitive.Root>
  )
}

/** Where PATH came from, in one line; the why and the folders in a fold. */
function PathRow({ source, entries }: { source: PathSource; entries: Array<string> }) {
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
              ? "Asking your login shell again…"
              : reason !== null
                ? "Your login shell could not be asked."
                : `${entries.length} folders, where git and the programs git runs are found.`}
          </div>
        </div>
        <Badge variant={source.kind === "fallback" ? "warn" : "secondary"}>
          {SOURCE_BADGES[source.kind]}
        </Badge>
      </div>
      <Fold label="Where it comes from, and its folders" defaultOpen={false} data-path-details="">
        <div className="flex flex-col gap-1.5 text-cap text-fg-2">
          <p className="min-w-0 text-pretty">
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
          {reason !== null && (
            <ErrorNotice title="The shell said" message={reason} data-path-reason="" />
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
  if (status.problem === null)
    return (
      <span className="flex items-center gap-1.5 text-xs text-fg-2">
        <Dot tone="ok" label="Works" />
        works
      </span>
    )
  if (status.path === null && status.problem === "not found" && status.manualPath === null)
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Dot tone="off" label="Not found" />
        not found
      </span>
    )
  return (
    <span
      className={cn("flex items-center gap-1.5 text-xs", tool === "git" ? "text-err" : "text-fg-2")}
    >
      <Dot tone="err" label="Cannot run" />
      cannot run
    </span>
  )
}

/** What went wrong, saying where unless git's (or the check's) own words already do. */
function problemText(path: string | null, problem: string) {
  return path === null || problem.includes(path) ? problem : `${path}: ${problem}`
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
                Not found on PATH.{tool === "gh" && " Not needed yet; pull requests will use it."}
              </span>
            ) : manual ? (
              "Chosen by hand."
            ) : (
              "Found on PATH."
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
              ? `The ${TOOL_NAMES[tool]} chosen cannot be used`
              : `${TOOL_NAMES[tool]} cannot run`
          }
          message={problemText(manual ? status.manualPath : status.path, status.problem)}
          paths={paths}
          pathForm="tail"
          className="my-1"
        />
      )}
      <Fold
        label="Choose by hand"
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
            aria-label={`Path of ${TOOL_NAMES[tool]}`}
            className="max-w-md flex-1 basis-60 font-mono text-cap"
            data-tool-input={tool}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={set.isPending || typed.trim() === ""}
            data-action="tool-use-path"
          >
            Use this path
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
              Find on PATH
            </Button>
          )}
        </form>
        {set.isError && (
          <ErrorNotice
            title="Not used"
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
  const status = useWatchStatus()
  if (status.data === undefined) return null
  const { repositories, folders, unwatched, errors } = status.data
  return (
    <>
      <SectionHead label="Watching" className="mt-4" />
      <ListCard data-watch-status>
        <SettingRow
          data-scroll-key="setting:watch"
          name="Changes made outside gitool"
          description={
            <>
              {repositories} {repositories === 1 ? "repository" : "repositories"} in {folders}{" "}
              {folders === 1 ? "folder" : "folders"}
              {unwatched > 0 && `; ${unwatched} not watched (folder missing or unreadable)`}.
            </>
          }
        >
          {errors.length > 0 ? (
            <span className="flex items-center gap-1.5 text-xs text-fg-2">
              <Dot tone="warn" label="Problems" />
              {errors.length} {errors.length === 1 ? "problem" : "problems"}
            </span>
          ) : (
            <span className="flex items-center gap-1.5 text-xs text-fg-2">
              <Dot tone="ok" label="Watching" />
              watching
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
            <Fold label="The latest problems" defaultOpen={false} data-watch-problems="">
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

const SCHEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const satisfies ReadonlyArray<{ value: ColorScheme; label: string }>

const MOTIONS = [
  { value: "system", label: "System" },
  { value: "reduce", label: "Reduced" },
] as const satisfies ReadonlyArray<{ value: Motion; label: string }>

/** The colour scheme and motion, each following the system unless chosen here. */
function Appearance() {
  const chosen = usePreferences()
  return (
    <>
      <SectionHead label="Appearance" className="mt-4" />
      <ListCard data-appearance>
        <SettingRow
          name="Colour scheme"
          className="items-center"
          data-scroll-key="setting:color-scheme"
        >
          <Segmented
            label="Colour scheme"
            value={chosen.colorScheme}
            options={SCHEMES}
            onChange={(value) => {
              setPreference("colorScheme", value)
            }}
            data-preference="colorScheme"
          />
        </SettingRow>
        <SettingRow
          data-scroll-key="setting:motion"
          name="Motion"
          description="Reduced: nothing slides or springs, as with the system's Reduce Motion."
          className="items-center"
        >
          <Segmented
            label="Motion"
            value={chosen.motion}
            options={MOTIONS}
            onChange={(value) => {
              setPreference("motion", value)
            }}
            data-preference="motion"
          />
        </SettingRow>
      </ListCard>
    </>
  )
}

/** Which git and gh gitool runs, where their PATH came from, and choosing them by hand. */
export function SettingsPage() {
  const tools = useTools()
  return (
    <>
      <TopBar>
        <PageTitle>Settings</PageTitle>
      </TopBar>
      <PageView data-page="settings">
        <SectionHead label="Tools">
          <InfoTip>
            gitool runs your own git, with the PATH your login shell sets up, so your config,
            credentials and hooks apply.
          </InfoTip>
        </SectionHead>
        {tools.isPending ? (
          <ListCard>
            <div className={ROW}>
              <Skeleton className="h-3.5 w-48" />
            </div>
          </ListCard>
        ) : tools.isError ? (
          <ErrorNotice title="Could not read the environment" message={messageOf(tools.error)} />
        ) : (
          <ListCard>
            <ToolRow tool="git" status={tools.data.git} />
            <ToolRow tool="gh" status={tools.data.gh} />
            <PathRow source={tools.data.pathSource} entries={tools.data.pathEntries} />
          </ListCard>
        )}
        <Watching />
        <Appearance />
      </PageView>
    </>
  )
}
