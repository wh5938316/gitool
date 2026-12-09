import { useQueryClient } from "@tanstack/react-query"
import type * as React from "react"
import { Fragment, useEffect, useId, useState } from "react"
import { Trans, useTranslation } from "react-i18next"

import { ErrorNotice } from "@/components/error-notice"
import { CloneIcon, TerminalIcon } from "@/components/icons"
import { Dot } from "@/components/status"
import { copyAndSay } from "@/components/status-pill"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input, Textarea } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useStore } from "@/features/diff/store"
import {
  COMMIT_SHORTCUT_ARIA,
  COMMIT_SHORTCUT_KEYS,
  type FocusPlace,
  SUMMARY_LIMIT,
  pressesCommit,
  summaryOverLimit,
} from "@/features/operations/commit-message"
import {
  type StepOutput,
  canConfirm,
  keepOffered,
  lastLine,
  outcomeLabel,
  outputText,
  runningLabel,
  verb,
} from "@/features/operations/model"
import {
  type OperationDialog as DialogState,
  cancelOperation,
  closeOperation,
  confirmKeepingChanges,
  editForm,
  editMessage,
  lookAgain,
  operationDialog,
  pressConfirm,
} from "@/features/operations/runner"
import { PathLabel, TextWithPaths } from "@/features/paths/PathLabel"
import type { CommitState } from "@/lib/bindings/CommitState"
import type { Operation } from "@/lib/bindings/Operation"
import type { Preview } from "@/lib/bindings/Preview"
import type { PullRequestForm } from "@/lib/bindings/PullRequestForm"
import type { RunResult } from "@/lib/bindings/RunResult"
import { cn } from "@/lib/utils"

/** A fold: one line that opens to show more (the commands, the output). */
function Fold({
  fold,
  label,
  summary,
  children,
}: {
  /** Which fold it is, for the self-tests (`data-fold`); not shown. */
  fold: string
  label: string
  /** Shown on the folded line, after the label: the output's last line, say. */
  summary?: React.ReactNode
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<div data-fold={fold} data-fold-open={open} className="flex min-w-0 flex-col" />}
    >
      <CollapsibleTrigger
        data-fold-toggle={fold}
        size="md"
        placement="line"
        label={label}
        summary={summary}
      />
      <CollapsiblePanel>{children}</CollapsiblePanel>
    </Collapsible>
  )
}

/**
 * A command line that wraps only between its words, never inside an option
 * (`--no-` / `edit`); its text is the command as it is.
 */
function CommandLine({ text, ...props }: { text: string } & React.ComponentProps<"code">) {
  const words = text.split(" ")
  return (
    <code {...props}>
      {words.map((word, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- the same word can come twice; their order never changes
        <Fragment key={index}>
          {index > 0 && " "}
          <span className="whitespace-nowrap">{word}</span>
        </Fragment>
      ))}
    </code>
  )
}

/**
 * Paths a run's words may name, shown short there as everywhere: the repository, the folders
 * the commands run in, and remotes that are folders on this machine.
 */
export function knownPaths(preview: Preview | null): Array<string> {
  if (preview === null) return []
  const remotes = preview.expected.remotes.flatMap((remote) =>
    [remote.fetchUrl, remote.pushUrl].filter((url): url is string => url?.startsWith("/") === true)
  )
  return [
    ...new Set([
      preview.expected.repository,
      ...preview.steps.map((step) => step.folder),
      ...remotes,
    ]),
  ]
}

/** The commands a preview would run, as a person would type them, and where. */
function Commands({ preview }: { preview: Preview }) {
  const { t } = useTranslation()
  if (preview.steps.length === 0) return null
  return (
    <Fold
      fold="commands"
      label={t(
        preview.steps.length === 1 ? "operations.dialog.command" : "operations.dialog.commands"
      )}
    >
      <ol className="mt-1 flex flex-col gap-1.5 rounded-lg bg-pill px-2.5 py-2">
        {preview.steps.map((step, index) => (
          <li key={step.display} className="flex min-w-0 flex-col gap-0.5">
            <CommandLine
              text={step.display}
              data-step-display={index}
              className="font-mono text-cap leading-relaxed text-fg"
            />
            <span className="flex items-center gap-1 text-cap text-muted-foreground">
              <Trans
                i18nKey="operations.dialog.runsIn"
                components={{ folder: <PathLabel path={step.folder} /> }}
              />
              {step.network && <span>· {t("operations.dialog.network")}</span>}
            </span>
          </li>
        ))}
      </ol>
    </Fold>
  )
}

/** What the commands printed, a fold away; its last line shows on the folded line. */
function Output({ steps, paths }: { steps: Array<StepOutput>; paths: Array<string> }) {
  const { t } = useTranslation()
  if (steps.length === 0) return null
  const last = lastLine(steps)
  return (
    <Fold
      fold="output"
      label={t("operations.dialog.output")}
      summary={last === "" ? undefined : <TextWithPaths text={last} paths={paths} />}
    >
      <div className="mt-1 flex max-h-64 flex-col gap-2 overflow-auto rounded-lg bg-pill px-2.5 py-2">
        {steps.map((step, index) => (
          <div key={step.display} className="flex min-w-0 flex-col" data-output-step={index}>
            <CommandLine text={`$ ${step.display}`} className="font-mono text-cap text-fg" />
            {step.skipped !== null && (
              <span className="text-cap text-muted-foreground">
                {t("operations.dialog.skipped", { reason: step.skipped })}
              </span>
            )}
            {step.lines.length > 0 && (
              <pre className="font-mono text-cap leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-fg-2">
                <TextWithPaths
                  text={step.lines.map((line) => line.text).join("\n")}
                  paths={paths}
                />
              </pre>
            )}
          </div>
        ))}
        <button
          type="button"
          data-action="copy-output"
          onClick={() => {
            void copyAndSay(
              outputText(steps),
              t("operations.dialog.outputCopied"),
              t("operations.dialog.outputNotCopied")
            )
          }}
          className="mp-press flex h-6 items-center gap-1 self-start rounded-md px-1.5 text-cap text-ctl hover:bg-card hover:text-fg"
        >
          <CloneIcon className="size-3" />
          {t("operations.dialog.copyOutput")}
        </button>
      </div>
    </Fold>
  )
}

/** One line with a dot, for warnings and for what stands in the way. */
function Line({
  tone,
  label,
  children,
  ...props
}: {
  tone: "warn" | "off"
  label: string
  children: React.ReactNode
} & React.ComponentProps<"li">) {
  return (
    <li className="flex min-w-0 items-baseline gap-2 text-xs text-fg-2" {...props}>
      <Dot tone={tone} label={label} className="translate-y-[-1px]" />
      <span className="min-w-0 text-pretty">{children}</span>
    </li>
  )
}

/** A bar inside a field, where a value from the preview will be. */
function ValueBar({ className }: { className: string }) {
  return (
    <Skeleton
      aria-hidden
      className={cn("pointer-events-none absolute top-1/2 left-2 h-3 -translate-y-1/2", className)}
    />
  )
}

const NO_FORM: PullRequestForm = { title: "", body: "", base: "", draft: false }

/**
 * The pull request's title, description, target branch and draft, as GitHub asks for them.
 * Without a form (its preview, which brings the defaults, is still read): the same fields,
 * disabled and empty, with a bar where the title and the target branch will be; the same
 * elements then take the values, so nothing above them moves.
 */
function PullRequestFields({
  form,
  disabled,
}: {
  form: PullRequestForm | null
  disabled: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const reading = form === null
  const shown = form ?? NO_FORM
  const off = disabled || reading
  const edit = (change: Partial<PullRequestForm>) => {
    if (form !== null) editForm({ ...form, ...change })
  }
  const field = "flex flex-col gap-1"
  const label = "text-cap font-medium text-muted-foreground"
  return (
    <div
      className="flex flex-col gap-2.5"
      data-pull-request-form={reading ? undefined : true}
      data-pull-request-form-reading={reading ? true : undefined}
    >
      <div className={field}>
        <label htmlFor={`${id}-title`} className={label}>
          {t("operations.form.title")}
        </label>
        <div className="relative">
          <Input
            id={`${id}-title`}
            value={shown.title}
            disabled={off}
            data-field={reading ? undefined : "title"}
            onChange={(event) => {
              edit({ title: event.target.value })
            }}
          />
          {reading && <ValueBar className="w-56" />}
        </div>
      </div>
      <div className={field}>
        <label htmlFor={`${id}-body`} className={label}>
          {t("operations.form.description")}
        </label>
        <Textarea
          id={`${id}-body`}
          value={shown.body}
          disabled={off}
          data-field={reading ? undefined : "body"}
          placeholder={reading ? undefined : t("operations.form.optional")}
          className="max-h-40"
          onChange={(event) => {
            edit({ body: event.target.value })
          }}
        />
      </div>
      <div className="flex items-end gap-3">
        <div className={cn(field, "w-56")}>
          <label htmlFor={`${id}-base`} className={label}>
            {t("operations.form.into")}
          </label>
          <div className="relative">
            <Input
              id={`${id}-base`}
              value={shown.base}
              disabled={off}
              data-field={reading ? undefined : "base"}
              onChange={(event) => {
                edit({ base: event.target.value })
              }}
            />
            {reading && <ValueBar className="w-16" />}
          </div>
        </div>
        <label className="flex h-7 items-center gap-1.5 text-xs text-fg-2">
          <input
            type="checkbox"
            checked={shown.draft}
            disabled={off}
            data-field={reading ? undefined : "draft"}
            className="accent-tint"
            onChange={(event) => {
              edit({ draft: event.target.checked })
            }}
          />
          {t("operations.form.draft")}
        </label>
      </div>
    </div>
  )
}

/**
 * The commit's message: one box, the summary on its first line. It takes typing from the start
 * (nothing in it comes from the preview), and the same element stays while the preview is read
 * and after, so nothing typed or focused is lost when it comes (⌘↩ in it presses Commit: see
 * `OperationDialog`). A first line past 72 characters is counted on the label's line, at its end:
 * room no one uses, held whether or not the count is there (it takes no room of its own), so
 * nothing moves when it comes or goes.
 */
function CommitFields({ message, disabled }: { message: string; disabled: boolean }) {
  const { t } = useTranslation()
  const id = useId()
  const length = summaryOverLimit(message)
  return (
    <div className="relative flex flex-col gap-1" data-commit-form>
      <label htmlFor={`${id}-message`} className="text-cap font-medium text-muted-foreground">
        {t("staging.commit.message")}
      </label>
      {length !== null && <SummaryLength id={`${id}-length`} length={length} />}
      <Textarea
        id={`${id}-message`}
        value={message}
        disabled={disabled}
        data-field="message"
        placeholder={t("staging.commit.messagePlaceholder")}
        aria-describedby={length === null ? undefined : `${id}-length`}
        className="max-h-48 min-h-20"
        onChange={(event) => {
          editMessage(event.target.value)
        }}
      />
    </div>
  )
}

/**
 * The first line's length past the limit ("73/72"), in the warning's colour, why on hover. Only a
 * reminder: the commit can be made all the same. Read out by its name when it is reached (it is
 * also the message box's description), not as it changes: no live region, so a screen reader
 * does not speak at every key.
 */
function SummaryLength({ id, length }: { id: string; length: number }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-summary-length={length}
            className="absolute top-0 right-0 text-cap font-medium text-warn tabular-nums"
          />
        }
      >
        <span aria-hidden>
          {length}/{SUMMARY_LIMIT}
        </span>
        {/* The box's description points here (Base UI gives the trigger an id of its own). */}
        <span id={id} className="sr-only">
          {t("staging.commit.summaryLength", { length, limit: SUMMARY_LIMIT })}
        </span>
      </TooltipTrigger>
      <TooltipContent className="text-pretty">
        {t("staging.commit.summaryLongHelp", { limit: SUMMARY_LIMIT })}
      </TooltipContent>
    </Tooltip>
  )
}

/** The most staged files the commit's list shows; the rest are counted. */
const FILES_SHOWN = 200

/** What a commit takes, a fold away: each staged file, those the folder no longer shows marked. */
function StagedFiles({ commit }: { commit: CommitState }) {
  const { t } = useTranslation()
  if (commit.fileCount === 0) return null
  const shown = commit.files.slice(0, FILES_SHOWN)
  return (
    <Fold fold="staged-files" label={t("staging.commit.files", { count: commit.fileCount })}>
      <ul className="mt-1 flex max-h-48 flex-col gap-0.5 overflow-y-scroll rounded-lg bg-pill py-1.5 pr-0.5 pl-2.5">
        {shown.map((file) => (
          <li
            key={`${file.previousPath ?? ""}\u0000${file.path}`}
            className="flex min-w-0 items-center gap-2 text-cap"
            data-staged-file={file.path}
          >
            <PathLabel path={file.path} />
            {file.hidden && (
              <span className="shrink-0 text-warn" data-staged-hidden>
                {t("staging.commit.notInFolder")}
              </span>
            )}
            <span className="ml-auto shrink-0 pr-2 font-mono tabular-nums">
              {file.added !== null && file.added > 0 && (
                <span className="text-ok">+{file.added}</span>
              )}
              {file.added !== null &&
                file.added > 0 &&
                file.removed !== null &&
                file.removed > 0 &&
                " "}
              {file.removed !== null && file.removed > 0 && (
                <span className="text-err">−{file.removed}</span>
              )}
            </span>
          </li>
        ))}
        {commit.fileCount > shown.length && (
          <li className="text-cap text-muted-foreground">
            {t("staging.commit.moreFiles", { count: commit.fileCount - shown.length })}
          </li>
        )}
      </ul>
    </Fold>
  )
}

/**
 * About how many lines each operation's preview says before its commands, item by item, at
 * the dialog's width (as the samples' previews come out; a longer name wraps sooner).
 */
const LINES_EXPECTED: Record<Operation["kind"], ReadonlyArray<number>> = {
  fetch: [2],
  pull: [1, 1],
  push: [2],
  merge: [2],
  openPullRequest: [2, 1],
  stage: [1],
  unstage: [1],
  commit: [2, 1, 1],
}

/**
 * What stands in for the preview while it is read, in the shape of what is coming: the pull
 * request's fields, as many lines as the operation usually says, and the commands' fold. The
 * dialog is about as tall from the start, and what difference there is shows at its foot.
 * Called as a function, not mounted as a component: its outer element and the fields are then
 * the very ones `Body` goes on with once the preview comes.
 */
function readingShape(kind: Operation["kind"], message: string) {
  return (
    <div className="flex flex-col gap-3" data-state="loading">
      {kind === "openPullRequest" && <PullRequestFields form={null} disabled />}
      {kind === "commit" && <CommitFields message={message} disabled={false} />}
      <ul className="flex flex-col gap-1 text-sm" aria-hidden>
        {LINES_EXPECTED[kind].map((lines, item) => (
          // oxlint-disable-next-line react/no-array-index-key -- a fixed list of placeholders, never reordered
          <li key={item} className="flex flex-col">
            {Array.from({ length: lines }, (_, line) => (
              <span key={line} className="flex h-lh items-center">
                <Skeleton className={cn("h-3", line === lines - 1 ? "w-3/5" : "w-11/12")} />
              </span>
            ))}
          </li>
        ))}
      </ul>
      <div className="flex flex-col" aria-hidden>
        {/* A commit's preview brings the staged files' fold before the commands'. */}
        {kind === "commit" && (
          <div className="flex h-7 items-center">
            <Skeleton className="h-3 w-20" />
          </div>
        )}
        <div className="flex h-7 items-center">
          <Skeleton className="h-3 w-24" />
        </div>
      </div>
    </div>
  )
}

/** The files a merge, or putting changes back, would conflict in. */
function Conflicts({ files }: { files: Array<string> }) {
  const { t } = useTranslation()
  if (files.length === 0) return null
  return (
    <div className="flex flex-col gap-1" data-conflicts={files.length}>
      <span className="text-xs text-fg-2">{t("operations.dialog.wouldConflict")}</span>
      <ul className="flex flex-col gap-0.5 pl-2">
        {files.map((file) => (
          <li key={file} className="text-xs" data-conflict={file}>
            <PathLabel path={file} />
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * The pull that keeps the uncommitted changes standing in the plain pull's way, offered in
 * its place (the footer's button runs it): what it does in the core's words, the files whose
 * changes git merges back, or why it cannot run; its own commands a fold away.
 */
function KeepChanges({ keeping }: { keeping: Preview }) {
  const { t } = useTranslation()
  const available = keeping.blockers.length === 0
  const merged = available ? (keeping.expected.fastForward?.merged ?? []) : []
  return (
    <section
      className="flex flex-col gap-2 rounded-lg border border-line px-3 py-2.5"
      data-keep-changes={available ? "available" : "unavailable"}
    >
      <h3 className="text-xs font-medium text-fg">{t("operations.keep.title")}</h3>
      <ul className="flex flex-col gap-1 text-sm text-fg" data-keep-summary>
        {keeping.summary.map((line) => (
          <li key={line} className="text-pretty">
            {line}
          </li>
        ))}
      </ul>
      {merged.length > 0 && (
        <div className="flex flex-col gap-1" data-keep-merged={merged.length}>
          <span className="text-xs text-fg-2">{t("operations.keep.merged")}</span>
          <ul className="flex flex-col gap-0.5 pl-2">
            {merged.map((file) => (
              <li key={file.path} className="text-xs" data-keep-file={file.path}>
                <PathLabel path={file.path} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {(keeping.blockers.length > 0 || keeping.warnings.length > 0) && (
        <ul className="flex flex-col gap-1">
          {keeping.blockers.map((blocker) => (
            <Line key={blocker} tone="off" label={t("operations.dialog.blocker")} data-keep-blocker>
              {blocker}
            </Line>
          ))}
          {/* What the pull keeping the changes does to what is staged, for one. */}
          {keeping.warnings.map((warning) => (
            <Line
              key={warning}
              tone="warn"
              label={t("operations.dialog.warning")}
              data-keep-warning
            >
              {warning}
            </Line>
          ))}
        </ul>
      )}
      <Conflicts files={keeping.conflicts} />
      <div className="flex flex-col">
        <Commands preview={keeping} />
      </div>
    </section>
  )
}

/** How a run that did not go through ended: the plain words, git's own, what to do next. */
function Ending({ result, paths }: { result: RunResult; paths: Array<string> }) {
  const { t } = useTranslation()
  const { outcome } = result
  const who = result.steps.at(-1)?.display.startsWith("gh ") === true ? "gh" : "git"
  return (
    <div className="flex flex-col gap-2.5" data-outcome={outcome.kind}>
      <p className="flex items-baseline gap-2 text-sm text-fg" data-run-message>
        <Dot
          tone={outcome.kind === "failed" ? "err" : outcome.kind === "cancelled" ? "off" : "warn"}
          label={outcomeLabel(outcome.kind)}
          className="translate-y-[-1px]"
        />
        <span className="text-pretty">{result.message}</span>
      </p>
      {outcome.kind === "refused" && outcome.reasons.length > 0 && !outcome.changed && (
        <ul className="flex flex-col gap-1">
          {outcome.reasons.map((reason) => (
            <Line key={reason} tone="off" label={t("operations.dialog.reason")} data-refusal>
              {reason}
            </Line>
          ))}
        </ul>
      )}
      {outcome.kind === "failed" && outcome.restored === true && (
        <p className="text-xs text-fg-2" data-restored="true">
          {t("operations.ending.restored")}
        </p>
      )}
      {outcome.kind === "failed" && outcome.restored === false && (
        <p className="text-xs text-warn" data-restored="false">
          {t("operations.ending.notRestored")}
        </p>
      )}
      {result.signIn !== null && (
        <div className="flex flex-col gap-1.5 rounded-lg bg-pill px-2.5 py-2" data-sign-in>
          <span className="flex items-center gap-1.5 text-cap text-muted-foreground">
            <TerminalIcon className="size-3" />
            <Trans
              i18nKey="operations.ending.signInWhere"
              components={{ folder: <PathLabel path={result.signIn.folder} /> }}
            />
          </span>
          <CommandLine
            text={result.signIn.display}
            className="font-mono text-cap text-fg"
            data-sign-in-display
          />
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            data-action="copy-sign-in"
            onClick={() => {
              if (result.signIn !== null)
                void copyAndSay(
                  result.signIn.command,
                  t("operations.ending.commandCopied"),
                  t("operations.ending.commandNotCopied")
                )
            }}
          >
            <CloneIcon />
            {t("operations.ending.copyCommand")}
          </Button>
        </div>
      )}
      {result.details.trim() !== "" && outcome.kind !== "refused" && (
        <div className="flex flex-col gap-1">
          <pre
            data-run-details
            className="max-h-48 overflow-auto rounded-lg bg-pill px-2.5 py-2 font-mono text-cap leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-fg-2 select-text"
          >
            <TextWithPaths text={result.details.trim()} paths={paths} />
          </pre>
          <button
            type="button"
            data-action="copy-words"
            onClick={() => {
              void copyAndSay(
                result.details.trim(),
                t("operations.ending.saidCopied", { tool: who }),
                t("operations.ending.saidNotCopied", { tool: who })
              )
            }}
            className="mp-press flex h-6 items-center gap-1 self-start rounded-md px-1.5 text-cap text-ctl hover:bg-pill hover:text-fg"
          >
            <CloneIcon className="size-3" />
            {t("operations.ending.copySaid", { tool: who })}
          </button>
        </div>
      )}
    </div>
  )
}

function Body({ state }: { state: DialogState }) {
  const { t } = useTranslation()
  const { preview, phase, result } = state
  if (preview === null) {
    if (state.previewError !== null)
      return <ErrorNotice title={t("operations.dialog.unreadable")} message={state.previewError} />
    return readingShape(state.operation.kind, state.message)
  }
  const form = state.form
  const paths = knownPaths(preview)
  const committing = state.operation.kind === "commit"
  const offering = phase === "preview" ? preview.keepChanges : null
  return (
    <div className="flex flex-col gap-3">
      {form !== null && (phase === "preview" || state.operation.kind === "openPullRequest") && (
        <PullRequestFields form={form} disabled={phase !== "preview"} />
      )}
      {committing && <CommitFields message={state.message} disabled={phase !== "preview"} />}
      {phase === "ended" && result !== null && <Ending result={result} paths={paths} />}
      {phase === "ended" && state.previewError !== null && (
        <ErrorNotice title={t("operations.dialog.couldNotStart")} message={state.previewError} />
      )}
      {phase !== "ended" && (
        <ul className="flex flex-col gap-1 text-sm text-fg" data-summary>
          {preview.summary.map((line) => (
            <li key={line} className="text-pretty">
              {line}
            </li>
          ))}
        </ul>
      )}
      {phase === "preview" && (preview.blockers.length > 0 || preview.warnings.length > 0) && (
        <ul className="flex flex-col gap-1">
          {preview.blockers.map((blocker) => (
            <Line key={blocker} tone="off" label={t("operations.dialog.blocker")} data-blocker>
              {blocker}
            </Line>
          ))}
          {preview.warnings.map((warning) => (
            <Line key={warning} tone="warn" label={t("operations.dialog.warning")} data-warning>
              {warning}
            </Line>
          ))}
        </ul>
      )}
      {phase !== "ended" && <Conflicts files={preview.conflicts} />}
      {/* The plain pull cannot run: what is offered instead, with its own commands. */}
      {offering !== null && <KeepChanges keeping={offering} />}
      <div className="flex flex-col">
        {committing && preview.expected.commit !== null && (
          <StagedFiles commit={preview.expected.commit} />
        )}
        {offering === null && <Commands preview={preview} />}
        <Output steps={state.steps} paths={paths} />
      </div>
    </div>
  )
}

function Footer({ state }: { state: DialogState }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { preview, phase, result } = state
  if (phase === "running")
    return (
      <DialogFooter>
        {preview?.cancellable === true && (
          <Button
            variant="outline"
            data-action="operation-stop"
            disabled={state.cancelling}
            onClick={cancelOperation}
          >
            {state.cancelling ? t("operations.dialog.stopping") : t("common.dialog.cancel")}
          </Button>
        )}
        <Button disabled data-action="operation-confirm" data-running>
          {runningLabel(state.operation)}
        </Button>
      </DialogFooter>
    )
  if (phase === "ended")
    return (
      <DialogFooter>
        <Button variant="outline" data-action="operation-close" onClick={closeOperation}>
          {t("common.dialog.close")}
        </Button>
        {result?.outcome.kind !== "cancelled" && state.operation.kind !== "fetch" && (
          <Button data-action="operation-look-again" onClick={lookAgain}>
            {result?.outcome.kind === "refused" && result.outcome.changed
              ? t("operations.dialog.lookAgain")
              : t("operations.dialog.tryAgain")}
          </Button>
        )}
      </DialogFooter>
    )
  // A pull the uncommitted changes stand in the way of: the pull that keeps them is the only
  // action (the plain one would stop without changing anything).
  if (preview?.keepChanges !== null && preview?.keepChanges !== undefined)
    return (
      <DialogFooter>
        <Button variant="outline" data-action="operation-cancel" onClick={closeOperation}>
          {t("common.dialog.cancel")}
        </Button>
        <Button
          data-action="operation-keep-changes"
          disabled={!keepOffered(preview) || state.reading}
          onClick={() => {
            void confirmKeepingChanges(client)
          }}
        >
          {verb(preview.keepChanges.operation)}
        </Button>
      </DialogFooter>
    )
  // A commit's message is checked here (`canConfirm`), not by previewing again on every key.
  const commit = state.operation.kind === "commit"
  const confirm = (
    <Button
      data-action="operation-confirm"
      disabled={!canConfirm(state)}
      aria-keyshortcuts={commit ? COMMIT_SHORTCUT_ARIA : undefined}
      onClick={() => {
        pressConfirm(client)
      }}
    >
      {verb(state.operation)}
    </Button>
  )
  return (
    <DialogFooter>
      <Button variant="outline" data-action="operation-cancel" onClick={closeOperation}>
        {t("common.dialog.cancel")}
      </Button>
      {commit ? (
        // The shortcut's keys only, no words. The dialog opens with the message focused (the
        // first control in it), so this does not show on its own when the dialog opens.
        <Tooltip>
          <TooltipTrigger render={confirm} />
          <TooltipContent data-commit-shortcut>{COMMIT_SHORTCUT_KEYS}</TooltipContent>
        </Tooltip>
      ) : (
        confirm
      )}
    </DialogFooter>
  )
}

/** Where in the commit dialog a key was pressed (`dialog`: the popup the handler is on). */
function focusPlace(target: EventTarget, dialog: EventTarget): FocusPlace {
  if (target === dialog) return "dialog"
  return target instanceof HTMLTextAreaElement && target.dataset["field"] === "message"
    ? "message"
    : "control"
}

/**
 * The confirmation of an operation: what it does and where in plain words, the commands a
 * fold away, a yes; then its output a fold away while it runs, Cancel for a network step;
 * done, it closes and the status pill says so; anything else stays with git's own words.
 *
 * A commit's dialog takes ⌘↩ as a press of Commit (`pressConfirm`: nothing while the button
 * cannot be pressed), with the focus in the message or on no control (`pressesCommit`): on the
 * dialog itself (heard on its element), or on the page's body, as after a click on a fold's
 * toggle, if the focus falls there (heard on the document, only while a commit's dialog is open).
 */
export function OperationDialog() {
  // Subscribed for the title: until the preview comes it is the verb, in the interface's language.
  useTranslation()
  const client = useQueryClient()
  const state = useStore(operationDialog)
  const committing = state?.operation.kind === "commit"
  useEffect(() => {
    if (!committing) return undefined
    const onKey = (event: KeyboardEvent) => {
      // Only a focus on no element: what is inside the dialog comes through its own handler.
      if (event.target !== document.body && event.target !== document.documentElement) return
      if (event.defaultPrevented || !pressesCommit(event, "dialog")) return
      event.preventDefault()
      pressConfirm(client)
    }
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("keydown", onKey)
    }
  }, [committing, client])
  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) closeOperation()
      }}
    >
      {state !== null && (
        <DialogContent
          data-dialog="operation"
          data-operation={state.operation.kind}
          data-phase={state.phase}
          data-reading={state.reading}
          showCloseButton={state.phase !== "running"}
          onKeyDown={
            state.operation.kind === "commit"
              ? (event) => {
                  if (
                    !pressesCommit(event.nativeEvent, focusPlace(event.target, event.currentTarget))
                  )
                    return
                  // Never a new line, whether or not the commit can be made now.
                  event.preventDefault()
                  pressConfirm(client)
                }
              : undefined
          }
        >
          <DialogHeader className="pr-12">
            <DialogTitle data-operation-title>
              {state.preview?.title ?? verb(state.operation)}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <Body state={state} />
          </DialogBody>
          <Footer state={state} />
        </DialogContent>
      )}
    </Dialog>
  )
}
