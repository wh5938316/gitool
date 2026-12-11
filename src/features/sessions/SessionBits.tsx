import type * as React from "react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { ClaudeCodeIcon, ClaudeIcon, CodexIcon } from "@/components/brand-icons"
import {
  ArrowRightIcon,
  ChatBotIcon,
  CheckIcon,
  CloneIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  FolderXmarkIcon,
  IdBadgeIcon,
  TerminalIcon,
  TriangleWarningIcon,
  UndoIcon,
} from "@/components/icons"
import { MenuRow } from "@/components/row-menu"
import { announce, copyAndSay } from "@/components/status-pill"
import { Badge } from "@/components/ui/badge"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { messageOf } from "@/features/diff/load"
import type { Here, Where } from "@/features/machines/where"
import { copyText } from "@/features/paths/clipboard"
import { COPIED_FOR_MS, PathLabel } from "@/features/paths/PathLabel"
import { lastPart } from "@/features/paths/short-path"
import {
  SOURCES,
  canOpenNow,
  exactTime,
  folderLabel,
  notOpenedText,
  openHint,
  openedText,
  sessionFlags,
  sessionName,
  shortAgo,
} from "@/features/sessions/model"
import { openSessionFolder } from "@/features/sessions/open-folder"
import { openSession } from "@/features/sessions/open-session"
import type { Location } from "@/lib/bindings/Location"
import type { OpenWith } from "@/lib/bindings/OpenWith"
import type { SessionGroup } from "@/lib/bindings/SessionGroup"
import type { SessionInfo } from "@/lib/bindings/SessionInfo"
import type { SessionSource } from "@/lib/bindings/SessionSource"
import { cn } from "@/lib/utils"

/** A session row: its name and what is under it, 52px high (two lines). */
export const SESSION_ROW_HEIGHT = 52
/** A group's head in a long list. */
export const GROUP_ROW_HEIGHT = 40

/**
 * Each source's mark, sized to look the same: Claude Code's is wide and short, so it fills
 * the box; Codex's is a solid shape, so it is a little smaller than Claude's thin rays. Codex's
 * is in the text colour (set here, not inherited from a muted row).
 */
const MARKS: Record<SessionSource, React.ReactElement> = {
  claudeCode: <ClaudeCodeIcon className="size-4" />,
  claudeDesktop: <ClaudeIcon className="size-3.5" />,
  codex: <CodexIcon className="size-[13px] text-fg" />,
}

/** Which agent: its mark in a 16px box, the agent's name on hover and to screen readers. */
export function SourceMark({ source }: { source: SessionSource }) {
  useTranslation()
  const { name } = SOURCES[source]
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={name}
            data-source-mark={source}
            className="inline-flex size-4 shrink-0 items-center justify-center"
          />
        }
      >
        {MARKS[source]}
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  )
}

/**
 * "3 h ago", the exact time (and what it is) on hover. `what` names the time ("Last active",
 * the default), translated by the caller.
 */
export function TimeAgo({
  ms,
  now,
  what,
  extra,
  className,
}: {
  ms: number | null
  now: number
  what?: string
  extra?: React.ReactNode
  className?: string
}) {
  const { t } = useTranslation()
  if (ms === null)
    return <span className={cn("text-faint", className)}>{t("sessions.time.none")}</span>
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-time={ms}
            className={cn("shrink-0 rounded-xs whitespace-nowrap tabular-nums", className)}
          />
        }
      >
        {shortAgo(ms, now)}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5" data-time-tip>
        <span>
          {t("sessions.time.whatAndWhen", {
            what: what ?? t("sessions.time.lastActive"),
            time: exactTime(ms),
          })}
        </span>
        {extra}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * How many sessions worked on a branch (or ran in a checkout) and when the last one was active,
 * small: a bot, the count, the time. Opens the list on click. Nothing at all for none, so a
 * row without sessions looks as it did before there were any.
 */
export function SessionCount({
  group,
  now,
  onOpen,
  className,
}: {
  group: SessionGroup | undefined
  now: number
  onOpen: () => void
  className?: string
}) {
  const { t } = useTranslation()
  if (group === undefined || group.count === 0) return null
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-session-count={group.count}
            data-session-last={group.lastActiveAt ?? ""}
            aria-label={t("sessions.count.show", { count: group.count })}
            onClick={onOpen}
            className={cn(
              "mp-press inline-flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-cap whitespace-nowrap text-fg-2 tabular-nums hover:bg-pill hover:text-fg",
              className
            )}
          />
        }
      >
        <ChatBotIcon className="size-3 shrink-0 text-muted-foreground" />
        <span className="font-medium">{group.count}</span>
        {group.lastActiveAt !== null && (
          <span className="truncate text-muted-foreground">
            · {shortAgo(group.lastActiveAt, now)}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5" data-session-count-tip>
        <span>
          {group.lastActiveAt === null
            ? t("sessions.count.total", { count: group.count })
            : t("sessions.count.withLast", {
                count: group.count,
                time: shortAgo(group.lastActiveAt, now),
              })}
        </span>
        {group.lastActiveAt !== null && (
          <span className="opacity-70">{exactTime(group.lastActiveAt)}</span>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Opens a session where it was started and says so (or why not) in the status pill: the
 * terminal by the name the backend gives, since the one chosen in Settings decides.
 */
function openAndAnnounce(here: Here, session: number, target: OpenWith) {
  openSession(here, session).then(
    (opened) => announce(openedText(opened)),
    (error: unknown) => announce(notOpenedText(target, messageOf(error)), true)
  )
}

/**
 * A session's name. A click opens the session where it was started, as "Open session" in its
 * menu does, when it can be opened now (`canOpenNow`: its record, and for a terminal its
 * folder, still there); otherwise it copies the resume command, with "Copied" on the tooltip,
 * as a path label does. The tooltip shows the name and the command whole and says what a
 * click does; copying the command is in the menu.
 */
function SessionTitle({ where, info, now }: { where: Where; info: SessionInfo; now: number }) {
  if (where.kind !== "here") return <SessionTitleSeen info={info} now={now} />
  return <LocalSessionTitle where={where} info={info} now={now} />
}

/**
 * Another machine's session's name: plain words. The tooltip shows the name and the resume
 * command whole, to read only: what another machine says is never run or copied as a command.
 */
function SessionTitleSeen({ info, now }: { info: SessionInfo; now: number }) {
  const untitled = info.title === null || info.title.trim() === ""
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-session-title
            data-click="none"
            className={cn(
              "block max-w-full min-w-0 truncate font-medium tracking-[-0.005em]",
              untitled ? "text-fg-2" : "text-fg"
            )}
          />
        }
      >
        {sessionName(info, now)}
      </TooltipTrigger>
      <TooltipContent className="max-w-[min(36rem,calc(100vw-2rem))] flex-col items-start gap-1 py-1.5">
        <span className="font-medium whitespace-normal" data-title-tip>
          {sessionName(info, now)}
        </span>
        <span className="font-mono text-cap font-normal break-all whitespace-normal">
          {info.resumeCommand}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

function LocalSessionTitle({ where, info, now }: { where: Here; info: SessionInfo; now: number }) {
  const { t } = useTranslation()
  const [copy, setCopy] = useState<"copied" | "failed">()
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const show = (outcome: "copied" | "failed") => {
    setCopy(outcome)
    setOpen(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setCopy(undefined)
    }, COPIED_FOR_MS)
  }
  const here = where
  const opensWith = canOpenNow(info) ? info.opensWith : null
  const untitled = info.title === null || info.title.trim() === ""
  // Every line the hint can say, in one cell: the tooltip is as wide as the longest of them
  // and does not change size when "Copied" replaces the hint.
  const hints = [
    {
      key: "idle",
      text: opensWith === null ? t("sessions.title.clickToCopy") : openHint(opensWith),
      icon:
        opensWith === null ? (
          <CloneIcon className="size-3" />
        ) : (
          <ExternalLinkIcon className="size-3" />
        ),
    },
    ...(opensWith === null
      ? [
          { key: "copied", text: t("common.copy.copied"), icon: <CheckIcon className="size-3" /> },
          {
            key: "failed",
            text: t("common.copy.notCopied"),
            icon: <TriangleWarningIcon className="size-3" />,
          },
        ]
      : []),
  ]
  const shown = copy ?? "idle"
  return (
    <>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          closeOnClick={false}
          data-session-title
          data-click={opensWith === null ? "copy" : "open"}
          // Its row's primary only when it opens the session: a stray press beside a name that
          // copies is not a copy.
          data-row-primary={opensWith === null ? undefined : ""}
          data-copied={copy ?? ""}
          className={cn(
            "block max-w-full min-w-0 truncate rounded-xs text-left font-medium tracking-[-0.005em] decoration-faint decoration-dotted underline-offset-[3px] hover:underline",
            opensWith === null ? "cursor-copy" : "cursor-pointer",
            untitled ? "text-fg-2" : "text-fg"
          )}
          onClick={() => {
            if (opensWith !== null) {
              openAndAnnounce(here, info.key, opensWith)
              return
            }
            copyText(info.resumeCommand).then(
              () => show("copied"),
              () => show("failed")
            )
          }}
        >
          {sessionName(info, now)}
        </TooltipTrigger>
        <TooltipContent className="max-w-[min(36rem,calc(100vw-2rem))] flex-col items-start gap-1 py-1.5">
          {/* The name in full: the row cuts it short in a narrow drawer. */}
          <span className="font-medium whitespace-normal" data-title-tip>
            {sessionName(info, now)}
          </span>
          <span className="font-mono text-cap font-normal break-all whitespace-normal">
            {info.resumeCommand}
          </span>
          <span className="grid text-tiny opacity-70" data-resume-hint>
            {hints.map((hint) => (
              <span
                key={hint.key}
                aria-hidden={hint.key !== shown}
                data-hint-shown={hint.key === shown ? "" : undefined}
                className={cn(
                  "col-start-1 row-start-1 flex items-center gap-1 whitespace-nowrap",
                  hint.key !== shown && "invisible"
                )}
              >
                {hint.icon} {hint.text}
              </span>
            ))}
          </span>
        </TooltipContent>
      </Tooltip>
      <output className="sr-only">
        {copy === "copied"
          ? t("common.copy.copied")
          : copy === "failed"
            ? t("common.copy.notCopied")
            : ""}
      </output>
    </>
  )
}

/** Where a session ran: its folder short (the checkout's name for a checkout), whole on hover. */
export function SessionFolder({
  info,
  locations,
  className,
}: {
  info: SessionInfo
  locations: ReadonlyArray<Location>
  className?: string
}) {
  const { t } = useTranslation()
  if (info.directory === "") return <span className="text-faint">{t("sessions.folder.none")}</span>
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <PathLabel
        path={info.directory}
        label={folderLabel(info.directory, locations)}
        className={cn(!info.directoryExists && "text-muted-foreground line-through")}
      />
      {!info.directoryExists && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge variant="warn" data-badge="folder-missing">
                {t("sessions.folder.goneBadge")}
              </Badge>
            }
          />
          <TooltipContent>{t("sessions.folder.goneWhy")}</TooltipContent>
        </Tooltip>
      )}
    </span>
  )
}

/** What is unusual about a session, as small badges whose why is on hover. */
function Flags({ info }: { info: SessionInfo }) {
  useTranslation()
  return (
    <>
      {sessionFlags(info).map((flag) => (
        <Tooltip key={flag.flag}>
          <TooltipTrigger
            render={
              <Badge
                variant={flag.flag === "moved" ? "default" : "secondary"}
                data-session-flag={flag.flag}
              />
            }
          >
            {flag.label}
          </TooltipTrigger>
          <TooltipContent className="max-w-72 whitespace-normal">{flag.why}</TooltipContent>
        </Tooltip>
      ))}
    </>
  )
}

/**
 * A session's actions, in its row's menu and its right-click menu alike. "Open session" comes
 * first and opens it where it was started, as the backend's `opensWith` says (the row's mark
 * already says which tool a session is from, so the item does not name the app or the
 * terminal); only for a session that can be opened, greyed out once its record is gone or,
 * for a terminal, its folder (`canOpenNow`).
 */
export function SessionMenuItems({
  where,
  info,
  now,
  onMove,
  onPutBack,
}: {
  /** The machine the session is on: only this Mac's open (the session, its folder) here. */
  where: Where
  info: SessionInfo
  now: number
  onMove: () => void
  onPutBack: () => void
}) {
  const { t } = useTranslation()
  const name = sessionName(info, now)
  const opensWith = info.opensWith
  const here = where.kind === "here" ? where : null
  return (
    <>
      {here !== null && opensWith !== null && (
        <DropdownMenuItem
          data-action="open-session"
          data-opens-with={opensWith}
          disabled={!canOpenNow(info)}
          onClick={() => {
            openAndAnnounce(here, info.key, opensWith)
          }}
        >
          <ExternalLinkIcon />
          {t("sessions.menu.openSession")}
        </DropdownMenuItem>
      )}
      {/* Another machine's resume command is shown, never copied as a command. */}
      {here !== null && (
        <DropdownMenuItem
          data-action="copy-resume"
          onClick={() => {
            void copyAndSay(
              info.resumeCommand,
              t("sessions.menu.resumeCopied"),
              t("sessions.menu.resumeNotCopied")
            )
          }}
        >
          <TerminalIcon />
          {t("sessions.menu.copyResume")}
        </DropdownMenuItem>
      )}
      {here === null ? null : info.directoryExists ? (
        <DropdownMenuItem
          data-action="open-folder"
          onClick={() => {
            openSessionFolder(here, info.key).then(
              (folder) => announce(t("sessions.menu.folderOpened", { folder: lastPart(folder) })),
              () => announce(t("sessions.menu.folderNotOpened", { session: name }), true)
            )
          }}
        >
          <FolderOpenIcon />
          {t("sessions.menu.openFolder")}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem data-action="open-folder" disabled>
          <FolderXmarkIcon />
          {t("sessions.menu.folderGone")}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        data-action="copy-session-id"
        onClick={() => {
          void copyAndSay(
            info.sessionId,
            t("sessions.menu.idCopied"),
            t("sessions.menu.idNotCopied")
          )
        }}
      >
        <IdBadgeIcon />
        {t("sessions.menu.copyId")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem data-action="session-move" onClick={onMove}>
        <ArrowRightIcon />
        {t("sessions.menu.move")}
      </DropdownMenuItem>
      {info.binding !== null && (
        <DropdownMenuItem data-action="session-put-back" onClick={onPutBack}>
          <UndoIcon />
          {t("sessions.menu.putBack")}
        </DropdownMenuItem>
      )}
    </>
  )
}

/**
 * One session: its source, its name (a click opens it, or copies the resume command when it
 * cannot be opened now), when it was last active, where it ran, and its flags; the rest in its
 * menu ("…", or a right-click). A press anywhere on the row but its controls is a press on a
 * name that opens (row-press.ts); beside one that copies, or another machine's, it does nothing.
 * `aside` is a wide row's extra column (where it ran, or the branches it worked on).
 */
export function SessionRow({
  where,
  info,
  lastAt,
  startedAt,
  now,
  locations,
  aside,
  style,
  first,
  scrollKey,
  group,
  onMove,
  onPutBack,
}: {
  /** The machine the session is on. */
  where: Where
  info: SessionInfo
  /** When it was last active here (on this branch, in this checkout). */
  lastAt: number | null
  startedAt: number | null
  now: number
  locations: ReadonlyArray<Location>
  aside?: React.ReactNode
  style?: React.CSSProperties
  first: boolean
  scrollKey: string
  /** The group it is listed in (`kind:key`), for the self-tests. */
  group: string
  onMove: () => void
  onPutBack: () => void
}) {
  const { t } = useTranslation()
  const items = (
    <SessionMenuItems where={where} info={info} now={now} onMove={onMove} onPutBack={onPutBack} />
  )
  return (
    <MenuRow
      label={t("sessions.row.actions", { session: sessionName(info, now) })}
      items={items}
      render={
        <div
          // A card's row (page.tsx's ROW) whose line above is set by its place in the list,
          // not by being the first child: a long list's rows come and go.
          className={cn(
            "group/row relative flex items-center gap-3 border-line-2 py-[7px] pr-3 pl-3.5",
            !first && "border-t"
          )}
          style={{ ...style, height: SESSION_ROW_HEIGHT }}
          data-session-row={info.sessionId}
          data-session-key={info.key}
          data-session-source={info.source}
          data-scroll-key={scrollKey}
          data-in-group={group}
          data-folder-exists={info.directoryExists}
          data-bound={info.binding?.branch ?? ""}
        />
      }
    >
      <SourceMark source={info.source} />
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <SessionTitle where={where} info={info} now={now} />
        <div className="mt-px flex min-w-0 items-center gap-1.5 text-cap text-muted-foreground">
          {aside === undefined ? (
            <SessionFolder info={info} locations={locations} className="min-w-0" />
          ) : (
            <span className="truncate">{SOURCES[info.source].name}</span>
          )}
          <Flags info={info} />
        </div>
      </div>
      {aside !== undefined && (
        <div className="flex w-48 min-w-0 shrink-0 items-center text-xs text-fg-2">{aside}</div>
      )}
      <TimeAgo
        ms={lastAt ?? info.lastActiveAt}
        now={now}
        className="w-16 text-right text-cap text-muted-foreground"
        extra={
          startedAt !== null && (
            <span className="opacity-70">
              {t("sessions.row.started", { time: exactTime(startedAt) })}
            </span>
          )
        }
      />
    </MenuRow>
  )
}
