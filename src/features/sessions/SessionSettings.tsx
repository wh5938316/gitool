import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"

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
import { copyAndSay } from "@/components/status-pill"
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
import { useNow } from "@/features/branches/use-now"
import { formatBytes, formatCount } from "@/features/diff/format"
import { messageOf } from "@/features/diff/load"
import { HERE, type Where } from "@/features/machines/where"
import { PathLabel } from "@/features/paths/PathLabel"
import { SOURCE_ORDER, SOURCES, terminalName } from "@/features/sessions/model"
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
import { backend } from "@/lib/backend"
import type { ScanStatus } from "@/lib/bindings/ScanStatus"
import type { ScanSummary } from "@/lib/bindings/ScanSummary"
import type { SessionRootStatus } from "@/lib/bindings/SessionRootStatus"
import type { SessionSource } from "@/lib/bindings/SessionSource"
import type { SkipCounts } from "@/lib/bindings/SkipCounts"
import type { TerminalChoice } from "@/lib/bindings/TerminalChoice"
import type { TerminalOption } from "@/lib/bindings/TerminalOption"
import { cn } from "@/lib/utils"

/** What each count of passed-over records is, in words (counts only, never a record). */
const SKIPPED = {
  badLines: "sessions.skipped.badLines",
  partialLines: "sessions.skipped.partialLines",
  oversizedLines: "sessions.skipped.oversizedLines",
  foreignLines: "sessions.skipped.foreignLines",
  sidechainLines: "sessions.skipped.sidechainLines",
  unrecognizedFiles: "sessions.skipped.unrecognizedFiles",
  unreadableFiles: "sessions.skipped.unreadableFiles",
  emptyFiles: "sessions.skipped.emptyFiles",
  childThreads: "sessions.skipped.childThreads",
  recordsWithoutSessionId: "sessions.skipped.recordsWithoutSessionId",
  unknownDeletions: "sessions.skipped.unknownDeletions",
} as const satisfies Record<keyof SkipCounts, string>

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

/** How long a scan took: "340 ms", "2.5 s". */
const duration = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`

/** What the last scan did, a line per source. */
function ScanDetails({ last }: { last: ScanSummary }) {
  const { t } = useTranslation()
  return (
    <ul className="flex flex-col gap-1.5 text-cap text-fg-2" data-scan-details>
      {last.sources.map((source) => {
        const skipped = SKIP_KINDS.filter((kind) => source.skipped[kind] > 0).map((kind) =>
          t(SKIPPED[kind], { count: source.skipped[kind] })
        )
        const folders = t("sessions.scan.folders", { count: source.roots })
        const files = t("sessions.scan.files", { count: source.files })
        const read = formatCount(source.filesRead)
        const unchanged = formatCount(source.filesUnchanged)
        const parts = [
          source.rootsMissing > 0
            ? t("sessions.scan.foldersMissing", {
                folders,
                missing: formatCount(source.rootsMissing),
              })
            : folders,
          source.filesGone > 0
            ? t("sessions.scan.filesGone", {
                files,
                read,
                unchanged,
                gone: formatCount(source.filesGone),
              })
            : t("sessions.scan.filesRead", { files, read, unchanged }),
          t("sessions.scan.bytesRead", { size: formatBytes(source.bytesRead) }),
          t("sessions.scan.sessionsChanged", { count: source.sessionsTouched }),
        ]
        return (
          <li
            key={source.source}
            className="flex flex-col gap-0.5"
            data-scan-source={source.source}
          >
            <span>
              <span className="font-medium text-fg">{SOURCES[source.source].name}</span>
              {" · "}
              {parts.join(" · ")}
            </span>
            {skipped.length > 0 && (
              <span className="text-muted-foreground">
                {t("sessions.scan.passedOver", {
                  list: skipped.join(t("common.list.separator")),
                })}
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Whether a scan runs and how far it got, what the last one found, and Scan now. */
function ScanRow({ where, status, now }: { where: Where; status: ScanStatus | null; now: number }) {
  const { t } = useTranslation()
  const scan = useScanNow(where)
  const last = status?.last ?? null
  const state =
    status === null ? "unknown" : status.running ? "running" : status.pending ? "pending" : "idle"
  const description =
    status === null ? (
      "…"
    ) : status.running ? (
      status.progress === null ? (
        t("sessions.scan.scanning")
      ) : (
        t("sessions.scan.progress", {
          count: status.progress.filesSeen,
          read: formatCount(status.progress.filesRead),
          size: formatBytes(status.progress.bytesRead),
        })
      )
    ) : status.pending ? (
      t("sessions.scan.pending")
    ) : last === null ? (
      t("sessions.scan.none")
    ) : (
      // Both counts leave out threads started by another thread (see ScanSummary).
      <Trans
        i18nKey="sessions.scan.last"
        count={last.sessionsTotal}
        values={{ added: formatCount(last.sessionsNew), duration: duration(last.durationMs) }}
        components={{
          when: <TimeAgo ms={last.startedAt} now={now} what={t("sessions.scan.started")} />,
        }}
      />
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
          <div className="text-sm font-medium text-fg">{t("sessions.scan.title")}</div>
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
          {status?.running === true ? t("sessions.scan.scanning") : t("sessions.scan.now")}
        </Button>
      </div>
      {last?.error !== null && last?.error !== undefined && (
        <ErrorNotice
          title={t("sessions.scan.stoppedEarly")}
          message={last.error}
          className="my-1"
        />
      )}
      {scan.isError && (
        <ErrorNotice
          title={t("sessions.scan.couldNotStart")}
          message={messageOf(scan.error)}
          className="my-1"
        />
      )}
      {last !== null && (
        <Fold label={t("sessions.scan.details")} defaultOpen={false} data-scan-fold="">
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
  const { t } = useTranslation()
  const items = (
    <>
      <DropdownMenuItem
        data-action="copy-root-path"
        onClick={() => {
          void copyAndSay(root.path, t("common.copy.pathCopied"), t("common.copy.pathNotCopied"))
        }}
      >
        <CloneIcon />
        {t("common.menu.copyPath")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-action="root-remove"
        variant="destructive"
        disabled={busy}
        onClick={onRemove}
      >
        <TrashIcon />
        {t("sessions.roots.stop")}
      </DropdownMenuItem>
    </>
  )
  return (
    <MenuRow
      label={t("common.row.actions", { name: root.path })}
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
          <Dot tone="ok" label={t("sessions.roots.foundLabel")} />
          {t("sessions.roots.found")}
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Dot tone="off" label={t("sessions.roots.missingLabel")} />
          {t("sessions.roots.missing")}
        </span>
      )}
    </MenuRow>
  )
}

/** A folder added by hand: which agent's it is, and where (typed, or chosen in a dialog). */
function AddRoot({ where, roots }: { where: Where; roots: ReadonlyArray<SessionRootStatus> }) {
  const { t } = useTranslation()
  const set = useSetSessionRoots(where)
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
      <Fold label={t("sessions.roots.add")} defaultOpen={false} data-root-add="">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            add(typed)
          }}
        >
          <Segmented
            label={t("sessions.roots.whose")}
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
              aria-label={t("sessions.roots.folder")}
              // A line of its own, Choose… and Add on the next: the three never fit on one line
              // (the fold is as wide as they are side by side at the field's own width, which is
              // narrower than any useful field), and Choose… beside the field was only the font
              // size happening to leave room for it.
              className="basis-full font-mono text-cap"
              data-root-input=""
            />
            {/* This Mac's own folder picker: another machine's folders are typed. */}
            {where.kind === "here" && (
              <Button
                type="button"
                variant="ghost"
                data-action="root-choose"
                disabled={set.isPending}
                onClick={() => {
                  void backend
                    .pickFolder(t("sessions.roots.pickerTitle", { source: SOURCES[source].name }))
                    .then((path) => {
                      if (typeof path === "string") setTyped(path)
                    })
                }}
              >
                <FolderSearchIcon />
                {t("sessions.roots.choose")}
              </Button>
            )}
            <Button
              type="submit"
              variant="outline"
              data-action="root-add"
              disabled={set.isPending || typed.trim() === ""}
            >
              <PlusIcon />
              {t("sessions.roots.addButton")}
            </Button>
          </div>
        </form>
        {set.isError && (
          <ErrorNotice
            title={t("sessions.roots.notAdded")}
            message={messageOf(set.error)}
            className="mt-2"
            data-root-error=""
          />
        )}
      </Fold>
    </div>
  )
}

/** A terminal by name: macOS's own Terminal in the interface's language, the others as named. */
const nameOf = (option: TerminalOption) => terminalName(option.terminal, option.name) ?? option.name

/**
 * The terminal a session started in a terminal is resumed in ("Open session"). The list is
 * the one there was when the select opened: a look at what is installed that lands while it
 * is open changes nothing in it. A terminal that is not installed cannot be picked; one
 * picked before it was removed stays chosen and says so (opening then refuses, and never
 * uses another terminal instead).
 */
function TerminalRow() {
  const { t } = useTranslation()
  const terminals = useTerminals()
  const set = useSetTerminal()
  const [frozen, setFrozen] = useState<TerminalChoice | null>(null)
  const shown = frozen ?? terminals.data
  const chosen = shown?.terminals.find((option) => option.terminal === shown.chosen)
  return (
    <SettingRow
      data-scroll-key="setting:terminal"
      data-terminal-setting={shown?.chosen ?? ""}
      name={t("sessions.terminal.row")}
      description={t("sessions.terminal.help")}
      className="items-center"
    >
      {shown === undefined ? (
        terminals.isError ? (
          <span role="alert" className="text-cap text-err">
            {t("sessions.terminal.unreadable", { reason: messageOf(terminals.error) })}
          </span>
        ) : (
          <Skeleton className="h-7 w-40" />
        )
      ) : (
        <Select
          items={shown.terminals.map((option) => ({
            value: option.terminal,
            label: nameOf(option),
          }))}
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
            aria-label={t("sessions.terminal.row")}
            data-terminal-select
            aria-invalid={chosen?.installed === false || set.isError || undefined}
            className="w-40"
          >
            <SelectValue>
              {() => (
                <>
                  {chosen?.installed === false && (
                    <Dot tone="err" label={t("sessions.terminal.notInstalledLabel")} />
                  )}
                  {chosen === undefined ? shown.chosen : nameOf(chosen)}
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
                {nameOf(option)}
                {!option.installed && (
                  <span className="ml-auto pl-3 text-cap text-faint">
                    {t("sessions.terminal.notInstalled")}
                  </span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {chosen?.installed === false && (
        <span data-terminal-missing className="text-cap text-err">
          {t("sessions.terminal.chosenMissing", { terminal: nameOf(chosen) })}
        </span>
      )}
      {set.isError && (
        <span role="alert" className="text-cap text-err">
          {t("sessions.terminal.notChanged", { reason: messageOf(set.error) })}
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
  const { t } = useTranslation()
  return (
    <>
      <SectionHead label={t("sessions.settings.title")} className="mt-4">
        <InfoTip>{t("sessions.settings.help")}</InfoTip>
      </SectionHead>
      <ListCard data-session-settings>
        <SessionRootRows where={HERE} />
        <TerminalRow />
      </ListCard>
    </>
  )
}

/**
 * The scan's state with Scan now, and the folders session records are read from, on the
 * machine `where`: in Settings for this Mac, in a machine's drawer for another.
 */
export function SessionRootRows({ where }: { where: Where }) {
  const { t } = useTranslation()
  const roots = useSessionRoots(where)
  const set = useSetSessionRoots(where)
  const status = useScanStatus(where)
  const now = useNow()
  const remove = (gone: SessionRootStatus) => {
    const kept = (roots.data?.roots ?? [])
      .filter((root) => !(root.source === gone.source && root.path === gone.path))
      .map((root) => ({ source: root.source, path: root.path }))
    set.mutate(kept)
  }
  return (
    <>
      <ScanRow where={where} status={status} now={now} />
      {roots.isPending ? (
        <div className={ROW}>
          <Skeleton className="h-3.5 w-48" />
        </div>
      ) : roots.isError ? (
        <div className={cn(ROW, "py-3")}>
          <ErrorNotice
            title={t("sessions.roots.unreadable")}
            message={messageOf(roots.error)}
            className="flex-1"
          />
        </div>
      ) : (
        <>
          <SettingRow
            data-scroll-key="setting:session-roots"
            data-session-roots={roots.data.custom ? "custom" : "defaults"}
            name={t("sessions.roots.title")}
            description={
              roots.data.custom ? t("sessions.roots.custom") : t("sessions.roots.defaults")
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
                {t("sessions.roots.useDefaults")}
              </Button>
            )}
          </SettingRow>
          {roots.data.roots.length === 0 && (
            <div className={cn(ROW, "min-h-10 text-xs text-muted-foreground")}>
              {t("sessions.roots.none")}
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
                title={t("sessions.roots.notChanged")}
                message={messageOf(set.error)}
                className="flex-1"
              />
            </div>
          )}
          <AddRoot where={where} roots={roots.data.roots} />
        </>
      )}
    </>
  )
}
