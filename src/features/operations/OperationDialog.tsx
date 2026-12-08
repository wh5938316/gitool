import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"
import { useQueryClient } from "@tanstack/react-query"
import type * as React from "react"
import { Fragment, useId, useState } from "react"

import { ErrorNotice } from "@/components/error-notice"
import { ChevronRightIcon, CloneIcon, TerminalIcon } from "@/components/icons"
import { Dot } from "@/components/status"
import { copyAndAnnounce } from "@/components/status-pill"
import { Button } from "@/components/ui/button"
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
import { useStore } from "@/features/diff/store"
import {
  type StepOutput,
  lastLine,
  outputText,
  runningLabel,
  verb,
} from "@/features/operations/model"
import {
  type OperationDialog as DialogState,
  cancelOperation,
  closeOperation,
  confirmOperation,
  editForm,
  lookAgain,
  operationDialog,
} from "@/features/operations/runner"
import { PathLabel, TextWithPaths } from "@/features/paths/PathLabel"
import type { Operation } from "@/lib/bindings/Operation"
import type { Preview } from "@/lib/bindings/Preview"
import type { PullRequestForm } from "@/lib/bindings/PullRequestForm"
import type { RunResult } from "@/lib/bindings/RunResult"
import { cn } from "@/lib/utils"

/** A fold: one line that opens to show more (the commands, the output). */
function Fold({
  name,
  label,
  summary,
  children,
}: {
  name: string
  label: string
  /** Shown on the folded line, after the label: the output's last line, say. */
  summary?: React.ReactNode
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <CollapsiblePrimitive.Root
      open={open}
      onOpenChange={setOpen}
      render={<div data-fold={name} data-fold-open={open} className="flex min-w-0 flex-col" />}
    >
      <CollapsiblePrimitive.Trigger
        data-fold-toggle={name}
        className="mp-press -mx-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-ctl outline-none hover:bg-pill hover:text-fg focus-visible:outline-2 focus-visible:outline-tint"
      >
        <ChevronRightIcon
          className={cn(
            "size-3 shrink-0 transition-transform duration-200 ease-mp-out",
            open && "rotate-90"
          )}
        />
        <span className="shrink-0 font-medium">{label}</span>
        {summary !== undefined && summary !== null && summary !== "" && (
          <span
            className="min-w-0 truncate font-mono text-cap text-muted-foreground"
            data-fold-summary
          >
            {summary}
          </span>
        )}
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Panel keepMounted className="mp-collapse">
        {children}
      </CollapsiblePrimitive.Panel>
    </CollapsiblePrimitive.Root>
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
  if (preview.steps.length === 0) return null
  return (
    <Fold name="commands" label={preview.steps.length === 1 ? "Command" : "Commands"}>
      <ol className="mt-1 flex flex-col gap-1.5 rounded-lg bg-pill px-2.5 py-2">
        {preview.steps.map((step, index) => (
          <li key={step.display} className="flex min-w-0 flex-col gap-0.5">
            <CommandLine
              text={step.display}
              data-step-display={index}
              className="font-mono text-cap leading-relaxed text-fg"
            />
            <span className="flex items-center gap-1 text-cap text-muted-foreground">
              in <PathLabel path={step.folder} />
              {step.network && <span>· uses the network</span>}
            </span>
          </li>
        ))}
      </ol>
    </Fold>
  )
}

/** What the commands printed, a fold away; its last line shows on the folded line. */
function Output({ steps, paths }: { steps: Array<StepOutput>; paths: Array<string> }) {
  if (steps.length === 0) return null
  const last = lastLine(steps)
  return (
    <Fold
      name="output"
      label="Output"
      summary={last === "" ? undefined : <TextWithPaths text={last} paths={paths} />}
    >
      <div className="mt-1 flex max-h-64 flex-col gap-2 overflow-auto rounded-lg bg-pill px-2.5 py-2">
        {steps.map((step, index) => (
          <div key={step.display} className="flex min-w-0 flex-col" data-output-step={index}>
            <CommandLine text={`$ ${step.display}`} className="font-mono text-cap text-fg" />
            {step.skipped !== null && (
              <span className="text-cap text-muted-foreground">skipped: {step.skipped}</span>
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
            void copyAndAnnounce(outputText(steps), "the output")
          }}
          className="mp-press flex h-6 items-center gap-1 self-start rounded-md px-1.5 text-cap text-ctl outline-none hover:bg-card hover:text-fg focus-visible:outline-2 focus-visible:outline-tint"
        >
          <CloneIcon className="size-3" />
          Copy output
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
          Title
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
          Description
        </label>
        <Textarea
          id={`${id}-body`}
          value={shown.body}
          disabled={off}
          data-field={reading ? undefined : "body"}
          placeholder={reading ? undefined : "Optional"}
          className="max-h-40"
          onChange={(event) => {
            edit({ body: event.target.value })
          }}
        />
      </div>
      <div className="flex items-end gap-3">
        <div className={cn(field, "w-56")}>
          <label htmlFor={`${id}-base`} className={label}>
            Into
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
          Draft
        </label>
      </div>
    </div>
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
function readingShape(kind: Operation["kind"]) {
  return (
    <div className="flex flex-col gap-3" data-state="loading">
      {kind === "openPullRequest" && <PullRequestFields form={null} disabled />}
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
      <div className="flex h-7 items-center" aria-hidden>
        <Skeleton className="h-3 w-24" />
      </div>
    </div>
  )
}

/** How a run that did not go through ended: the plain words, git's own, what to do next. */
function Ending({ result, paths }: { result: RunResult; paths: Array<string> }) {
  const { outcome } = result
  const who = result.steps.at(-1)?.display.startsWith("gh ") === true ? "gh" : "git"
  return (
    <div className="flex flex-col gap-2.5" data-outcome={outcome.kind}>
      <p className="flex items-baseline gap-2 text-sm text-fg" data-run-message>
        <Dot
          tone={outcome.kind === "failed" ? "err" : outcome.kind === "cancelled" ? "off" : "warn"}
          label={outcome.kind}
          className="translate-y-[-1px]"
        />
        <span className="text-pretty">{result.message}</span>
      </p>
      {outcome.kind === "refused" && outcome.reasons.length > 0 && !outcome.changed && (
        <ul className="flex flex-col gap-1">
          {outcome.reasons.map((reason) => (
            <Line key={reason} tone="off" label="Reason" data-refusal>
              {reason}
            </Line>
          ))}
        </ul>
      )}
      {outcome.kind === "failed" && outcome.restored === true && (
        <p className="text-xs text-fg-2" data-restored="true">
          The folder is as it was before.
        </p>
      )}
      {outcome.kind === "failed" && outcome.restored === false && (
        <p className="text-xs text-warn" data-restored="false">
          The folder could not be put back as it was; look at it in a terminal.
        </p>
      )}
      {result.signIn !== null && (
        <div className="flex flex-col gap-1.5 rounded-lg bg-pill px-2.5 py-2" data-sign-in>
          <span className="flex items-center gap-1.5 text-cap text-muted-foreground">
            <TerminalIcon className="size-3" />
            Once in a terminal, in <PathLabel path={result.signIn.folder} />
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
              if (result.signIn !== null) void copyAndAnnounce(result.signIn.command, "the command")
            }}
          >
            <CloneIcon />
            Copy command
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
              void copyAndAnnounce(result.details.trim(), `what ${who} said`)
            }}
            className="mp-press flex h-6 items-center gap-1 self-start rounded-md px-1.5 text-cap text-ctl outline-none hover:bg-pill hover:text-fg focus-visible:outline-2 focus-visible:outline-tint"
          >
            <CloneIcon className="size-3" />
            Copy what {who} said
          </button>
        </div>
      )}
    </div>
  )
}

function Body({ state }: { state: DialogState }) {
  const { preview, phase, result } = state
  if (preview === null) {
    if (state.previewError !== null)
      return <ErrorNotice title="Could not read the repository" message={state.previewError} />
    return readingShape(state.operation.kind)
  }
  const form = state.form
  const paths = knownPaths(preview)
  return (
    <div className="flex flex-col gap-3">
      {form !== null && (phase === "preview" || state.operation.kind === "openPullRequest") && (
        <PullRequestFields form={form} disabled={phase !== "preview"} />
      )}
      {phase === "ended" && result !== null && <Ending result={result} paths={paths} />}
      {phase === "ended" && state.previewError !== null && (
        <ErrorNotice title="The run could not start" message={state.previewError} />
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
            <Line key={blocker} tone="off" label="Not possible now" data-blocker>
              {blocker}
            </Line>
          ))}
          {preview.warnings.map((warning) => (
            <Line key={warning} tone="warn" label="Warning" data-warning>
              {warning}
            </Line>
          ))}
        </ul>
      )}
      {phase !== "ended" && preview.conflicts.length > 0 && (
        <div className="flex flex-col gap-1" data-conflicts={preview.conflicts.length}>
          <span className="text-xs text-fg-2">Would conflict in:</span>
          <ul className="flex flex-col gap-0.5 pl-2">
            {preview.conflicts.map((file) => (
              <li key={file} className="text-xs" data-conflict={file}>
                <PathLabel path={file} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col">
        <Commands preview={preview} />
        <Output steps={state.steps} paths={paths} />
      </div>
    </div>
  )
}

function Footer({ state }: { state: DialogState }) {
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
            {state.cancelling ? "Stopping…" : "Cancel"}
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
          Close
        </Button>
        {result?.outcome.kind !== "cancelled" && state.operation.kind !== "fetch" && (
          <Button data-action="operation-look-again" onClick={lookAgain}>
            {result?.outcome.kind === "refused" && result.outcome.changed
              ? "Look again"
              : "Try again"}
          </Button>
        )}
      </DialogFooter>
    )
  const available = preview !== null && preview.blockers.length === 0 && !state.reading
  return (
    <DialogFooter>
      <Button variant="outline" data-action="operation-cancel" onClick={closeOperation}>
        Cancel
      </Button>
      <Button
        data-action="operation-confirm"
        disabled={!available}
        onClick={() => {
          void confirmOperation(client)
        }}
      >
        {verb(state.operation)}
      </Button>
    </DialogFooter>
  )
}

/**
 * The confirmation of an operation: what it does and where in plain words, the commands a
 * fold away, a yes; then its output a fold away while it runs, Cancel for a network step;
 * done, it closes and the status pill says so; anything else stays with git's own words.
 */
export function OperationDialog() {
  const state = useStore(operationDialog)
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
