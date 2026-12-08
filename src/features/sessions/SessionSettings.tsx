import { useState } from "react"

import { ErrorNotice } from "@/components/error-notice"
import {
  CloneIcon,
  FolderSearchIcon,
  PlusIcon,
  RefreshClockwiseIcon,
  TrashIcon,
} from "@/components/icons"
import { InfoTip } from "@/components/info-tip"
import { ListCard, ROW, SectionHead } from "@/components/page"
import { MenuRow } from "@/components/row-menu"
import { Dot } from "@/components/status"
import { copyAndAnnounce } from "@/components/status-pill"
import { Button } from "@/components/ui/button"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Segmented } from "@/components/ui/segmented"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { formatBytes, formatCount } from "@/features/diff/format"
import { messageOf } from "@/features/diff/load"
import { PathLabel } from "@/features/paths/PathLabel"
import { SOURCE_ORDER, SOURCES } from "@/features/sessions/model"
import {
  useScanNow,
  useSessionRoots,
  useSetSessionRoots,
  useSetTerminal,
  useTerminals,
} from "@/features/sessions/queries"
import { useScanStatus } from "@/features/sessions/scan-status"
import { SourceMark, TimeAgo } from "@/features/sessions/SessionBits"
import { Fold, SettingRow, toggleFoldOnClick } from "@/features/settings/rows"
import { useNow } from "@/features/tasks/use-now"
import { backend } from "@/lib/backend"
import type { ScanStatus } from "@/lib/bindings/ScanStatus"
import type { ScanSummary } from "@/lib/bindings/ScanSummary"
import type { SessionRootStatus } from "@/lib/bindings/SessionRootStatus"
import type { SessionSource } from "@/lib/bindings/SessionSource"
import type { SkipCounts } from "@/lib/bindings/SkipCounts"
import type { TerminalChoice } from "@/lib/bindings/TerminalChoice"
import { cn } from "@/lib/utils"

/** What each count of passed-over records is, in words (counts only, never a record). */
const SKIPPED: Record<keyof SkipCounts, [string, string]> = {
  badLines: ["line that is not a record", "lines that are not records"],
  partialLines: ["line still being written", "lines still being written"],
  oversizedLines: ["line over the size limit", "lines over the size limit"],
  foreignLines: [
    "line carried over from another session",
    "lines carried over from other sessions",
  ],
  sidechainLines: ["subagent line", "subagent lines"],
  unrecognizedFiles: ["file with no session in it", "files with no session in them"],
  unreadableFiles: ["file that could not be read", "files that could not be read"],
  emptyFiles: ["empty file", "empty files"],
  childThreads: ["thread started by another (not shown)", "threads started by others (not shown)"],
  recordsWithoutSessionId: ["Desktop record with no session", "Desktop records with no session"],
  unknownDeletions: ["deletion of a session never seen", "deletions of sessions never seen"],
}

const SKIP_KINDS: ReadonlyArray<keyof SkipCounts> = [
  "badLines",
  "partialLines",
  "oversizedLines",
  "foreignLines",
  "sidechainLines",
  "unrecognizedFiles",
  "unreadableFiles",
  "emptyFiles",
  "childThreads",
  "recordsWithoutSessionId",
  "unknownDeletions",
]

const PLACEHOLDERS: Record<SessionSource, string> = {
  claudeCode: "/Users/you/.claude",
  claudeDesktop: "/Users/you/Library/Application Support/Claude/claude-code-sessions",
  codex: "/Users/you/.codex",
}

const plural = (count: number, one: string, many: string) =>
  `${formatCount(count)} ${count === 1 ? one : many}`

/** What the last scan did, a line per source. */
function ScanDetails({ last }: { last: ScanSummary }) {
  return (
    <ul className="flex flex-col gap-1.5 text-cap text-fg-2" data-scan-details>
      {last.sources.map((source) => {
        const skipped = SKIP_KINDS.filter((kind) => source.skipped[kind] > 0).map((kind) =>
          plural(source.skipped[kind], ...SKIPPED[kind])
        )
        return (
          <li
            key={source.source}
            className="flex flex-col gap-0.5"
            data-scan-source={source.source}
          >
            <span>
              <span className="font-medium text-fg">{SOURCES[source.source].name}</span>
              {" · "}
              {plural(source.roots, "folder", "folders")}
              {source.rootsMissing > 0 && ` (${formatCount(source.rootsMissing)} missing)`}
              {" · "}
              {plural(source.files, "file", "files")}: {formatCount(source.filesRead)} read,{" "}
              {formatCount(source.filesUnchanged)} unchanged
              {source.filesGone > 0 && `, ${formatCount(source.filesGone)} gone`}
              {" · "}
              {formatBytes(source.bytesRead)} read
              {" · "}
              {plural(source.sessionsTouched, "session", "sessions")} added or changed
            </span>
            {skipped.length > 0 && (
              <span className="text-muted-foreground">Passed over: {skipped.join(", ")}</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Whether a scan runs and how far it got, what the last one found, and Scan now. */
function ScanRow({ status, now }: { status: ScanStatus | null; now: number }) {
  const scan = useScanNow()
  const last = status?.last ?? null
  const state =
    status === null ? "unknown" : status.running ? "running" : status.pending ? "pending" : "idle"
  const description =
    status === null ? (
      "…"
    ) : status.running ? (
      status.progress === null ? (
        "Scanning…"
      ) : (
        <>
          Scanning… {plural(status.progress.filesSeen, "file", "files")} looked at,{" "}
          {formatCount(status.progress.filesRead)} read ({formatBytes(status.progress.bytesRead)}).
        </>
      )
    ) : status.pending ? (
      "A scan is about to start."
    ) : last === null ? (
      "No scan since gitool started."
    ) : (
      <>
        <TimeAgo ms={last.startedAt} now={now} what="Started" />:{" "}
        {/* Both counts leave out threads started by another thread (see ScanSummary). */}
        {plural(last.sessionsTotal, "session", "sessions")} in the index; this scan added{" "}
        {formatCount(last.sessionsNew)} and took{" "}
        {last.durationMs < 1000
          ? `${Math.round(last.durationMs)} ms`
          : `${(last.durationMs / 1000).toFixed(1)} s`}
        .
      </>
    )
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut only: the fold's own toggle button is the keyboard's and screen readers' control (rule 13)
    <div
      className={cn(ROW, "flex-col items-stretch gap-1 py-3")}
      data-scroll-key="setting:session-scan"
      onClick={toggleFoldOnClick}
      data-scan-state={state}
      data-scan-completed={status?.completed ?? ""}
      data-scan-total={last?.sessionsTotal ?? ""}
    >
      <div className="flex min-w-0 items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg">Last scan</div>
          <div className="mt-0.5 text-cap text-pretty text-muted-foreground" data-scan-says>
            {description}
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          data-action="scan-now"
          disabled={status === null || status.running || status.pending || scan.isPending}
          onClick={() => {
            scan.mutate()
          }}
        >
          <RefreshClockwiseIcon className={cn(status?.running === true && "animate-spin")} />
          {status?.running === true ? "Scanning…" : "Scan now"}
        </Button>
      </div>
      {last?.error !== null && last?.error !== undefined && (
        <ErrorNotice title="The last scan stopped early" message={last.error} className="my-1" />
      )}
      {scan.isError && (
        <ErrorNotice
          title="Could not start a scan"
          message={messageOf(scan.error)}
          className="my-1"
        />
      )}
      {last !== null && (
        <Fold label="What it read" defaultOpen={false} data-scan-fold="">
          <ScanDetails last={last} />
        </Fold>
      )}
    </div>
  )
}

/** One folder scanned: its source, its name (whole on hover), whether it is there. */
function RootRow({
  root,
  onRemove,
  busy,
}: {
  root: SessionRootStatus
  onRemove: () => void
  busy: boolean
}) {
  const items = (
    <>
      <DropdownMenuItem
        data-action="copy-root-path"
        onClick={() => {
          void copyAndAnnounce(root.path, "the path")
        }}
      >
        <CloneIcon />
        Copy path
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-action="root-remove"
        variant="destructive"
        disabled={busy}
        onClick={onRemove}
      >
        <TrashIcon />
        Stop scanning this folder
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={`Actions for ${root.path}`}
      items={items}
      render={
        <div
          className={cn(ROW, "min-h-10")}
          data-scroll-key={`setting:root:${root.source}:${root.path}`}
          data-session-root={root.path}
          data-root-source={root.source}
          data-root-exists={root.exists}
        />
      }
    >
      <SourceMark source={root.source} />
      <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
        <PathLabel path={root.path} className="font-medium text-fg" />
        <span className="shrink-0 text-cap text-muted-foreground">{SOURCES[root.source].name}</span>
      </div>
      {root.exists ? (
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-fg-2">
          <Dot tone="ok" label="Found" />
          found
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Dot tone="off" label="Not there" />
          not there
        </span>
      )}
    </MenuRow>
  )
}

/** A folder added by hand: which agent's it is, and where (typed, or chosen in a dialog). */
function AddRoot({ roots }: { roots: ReadonlyArray<SessionRootStatus> }) {
  const set = useSetSessionRoots()
  const [source, setSource] = useState<SessionSource>("claudeCode")
  const [typed, setTyped] = useState("")
  const add = (path: string) => {
    set.mutate(
      [
        ...roots.map((root) => ({ source: root.source, path: root.path })),
        { source, path: path.trim() },
      ],
      {
        onSuccess: () => {
          setTyped("")
        },
      }
    )
  }
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- a pointer shortcut only: the fold's own toggle button is the keyboard's and screen readers' control (rule 13)
    <div
      className={cn(ROW, "min-h-0 py-2")}
      data-scroll-key="setting:root-add"
      onClick={toggleFoldOnClick}
    >
      <Fold label="Add a folder" defaultOpen={false} data-root-add="">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            add(typed)
          }}
        >
          <Segmented
            label="Whose records"
            value={source}
            options={SOURCE_ORDER.map((value) => ({ value, label: SOURCES[value].name }))}
            onChange={setSource}
            data-root-source-choice=""
          />
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={typed}
              onChange={(event) => {
                setTyped(event.target.value)
              }}
              placeholder={PLACEHOLDERS[source]}
              aria-label="Folder to scan"
              className="max-w-md flex-1 basis-60 font-mono text-cap"
              data-root-input=""
            />
            <Button
              type="button"
              variant="ghost"
              data-action="root-choose"
              disabled={set.isPending}
              onClick={() => {
                void backend.pickFolder(`Choose a ${SOURCES[source].name} folder`).then((path) => {
                  if (typeof path === "string") setTyped(path)
                })
              }}
            >
              <FolderSearchIcon />
              Choose…
            </Button>
            <Button
              type="submit"
              variant="outline"
              data-action="root-add"
              disabled={set.isPending || typed.trim() === ""}
            >
              <PlusIcon />
              Add
            </Button>
          </div>
        </form>
        {set.isError && (
          <ErrorNotice
            title="Not added"
            message={messageOf(set.error)}
            className="mt-2"
            data-root-error=""
          />
        )}
      </Fold>
    </div>
  )
}

/**
 * The terminal a session started in a terminal is resumed in ("Open session"). The list is
 * the one there was when the select opened: a look at what is installed that lands while it
 * is open changes nothing in it. A terminal that is not installed cannot be picked; one
 * picked before it was removed stays chosen and says so (opening then refuses, and never
 * uses another terminal instead).
 */
function TerminalRow() {
  const terminals = useTerminals()
  const set = useSetTerminal()
  const [frozen, setFrozen] = useState<TerminalChoice | null>(null)
  const shown = frozen ?? terminals.data
  const chosen = shown?.terminals.find((option) => option.terminal === shown.chosen)
  return (
    <SettingRow
      data-scroll-key="setting:terminal"
      data-terminal-setting={shown?.chosen ?? ""}
      name="Terminal"
      description="Where a session started in a terminal resumes when opened."
      className="items-center"
    >
      {shown === undefined ? (
        terminals.isError ? (
          <span role="alert" className="text-cap text-err">
            Could not look: {messageOf(terminals.error)}
          </span>
        ) : (
          <Skeleton className="h-7 w-40" />
        )
      ) : (
        <Select
          items={shown.terminals.map((option) => ({ value: option.terminal, label: option.name }))}
          value={shown.chosen}
          onOpenChange={(open) => {
            setFrozen(open ? (terminals.data ?? null) : null)
          }}
          onValueChange={(value) => {
            const picked = shown.terminals.find((option) => option.terminal === value)
            if (picked !== undefined) set.mutate(picked.terminal)
          }}
        >
          <SelectTrigger
            aria-label="Terminal"
            data-terminal-select
            aria-invalid={chosen?.installed === false || set.isError || undefined}
            className="w-40"
          >
            <SelectValue>
              {() => (
                <>
                  {chosen?.installed === false && <Dot tone="err" label="Not installed" />}
                  {chosen?.name ?? shown.chosen}
                </>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {shown.terminals.map((option) => (
              <SelectItem
                key={option.terminal}
                value={option.terminal}
                disabled={!option.installed && option.terminal !== shown.chosen}
                data-terminal-option={option.terminal}
                data-installed={String(option.installed)}
              >
                {option.name}
                {!option.installed && (
                  <span className="ml-auto pl-3 text-cap text-faint">not installed</span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {chosen?.installed === false && (
        <span data-terminal-missing className="text-cap text-err">
          {chosen.name} is not installed: sessions will not open.
        </span>
      )}
      {set.isError && (
        <span role="alert" className="text-cap text-err">
          Not changed: {messageOf(set.error)}
        </span>
      )}
    </SettingRow>
  )
}

/**
 * Agent sessions: the folders their records are read from (the defaults, or a list chosen
 * here), and the scan's state with Scan now. Changing the folders starts no scan. Then the
 * terminal sessions started in a terminal resume in.
 */
export function SessionSettings() {
  const roots = useSessionRoots()
  const set = useSetSessionRoots()
  const status = useScanStatus()
  const now = useNow()
  const remove = (gone: SessionRootStatus) => {
    const kept = (roots.data?.roots ?? [])
      .filter((root) => !(root.source === gone.source && root.path === gone.path))
      .map((root) => ({ source: root.source, path: root.path }))
    set.mutate(kept)
  }
  return (
    <>
      <SectionHead label="Agent sessions" className="mt-4">
        <InfoTip>
          gitool reads the records Claude Code, Claude Code Desktop and Codex keep, to link each
          session to the task and checkout it worked in. It only reads them, and never what a
          session said.
        </InfoTip>
      </SectionHead>
      <ListCard data-session-settings>
        <ScanRow status={status} now={now} />
        {roots.isPending ? (
          <div className={ROW}>
            <Skeleton className="h-3.5 w-48" />
          </div>
        ) : roots.isError ? (
          <div className={cn(ROW, "py-3")}>
            <ErrorNotice
              title="Could not read the folders scanned"
              message={messageOf(roots.error)}
              className="flex-1"
            />
          </div>
        ) : (
          <>
            <SettingRow
              data-scroll-key="setting:session-roots"
              data-session-roots={roots.data.custom ? "custom" : "defaults"}
              name="Folders scanned"
              description={
                roots.data.custom
                  ? "Chosen here. A change counts from the next scan."
                  : "The defaults, found in your home folder."
              }
              className="items-center"
            >
              {roots.data.custom && (
                <Button
                  type="button"
                  variant="ghost"
                  data-action="roots-defaults"
                  disabled={set.isPending}
                  onClick={() => {
                    set.mutate(null)
                  }}
                >
                  Use the defaults
                </Button>
              )}
            </SettingRow>
            {roots.data.roots.length === 0 && (
              <div className={cn(ROW, "min-h-10 text-xs text-muted-foreground")}>
                No folder: nothing is scanned.
              </div>
            )}
            {roots.data.roots.map((root) => (
              <RootRow
                key={`${root.source}:${root.path}`}
                root={root}
                busy={set.isPending}
                onRemove={() => {
                  remove(root)
                }}
              />
            ))}
            {set.isError && (
              <div className={cn(ROW, "py-2")}>
                <ErrorNotice
                  title="Not changed"
                  message={messageOf(set.error)}
                  className="flex-1"
                />
              </div>
            )}
            <AddRoot roots={roots.data.roots} />
          </>
        )}
        <TerminalRow />
      </ListCard>
    </>
  )
}
