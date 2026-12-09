import { t } from "@/i18n"
import type { Operation } from "@/lib/bindings/Operation"
import type { Outcome } from "@/lib/bindings/Outcome"
import type { OutputLine } from "@/lib/bindings/OutputLine"
import type { Preview } from "@/lib/bindings/Preview"
import type { PullRequest } from "@/lib/bindings/PullRequest"
import type { RunEvent } from "@/lib/bindings/RunEvent"
import type { Upstream } from "@/lib/bindings/Upstream"

/** The operations a branch's menu offers, in its order. */
export const MENU_KINDS = ["pull", "push", "merge", "openPullRequest"] as const
export type MenuKind = (typeof MENU_KINDS)[number]

/**
 * The operations a branch's menu offers: no "Open pull request…" where there can be none (off
 * GitHub, or with one open). While it is not known yet whether the repository is on GitHub
 * (its pull requests not read), it is offered, and its preview says why it cannot run.
 */
export function menuKinds(
  onGitHub: boolean | undefined,
  pullRequestOpen: boolean
): Array<MenuKind> {
  return MENU_KINDS.filter(
    (kind) => kind !== "openPullRequest" || (onGitHub !== false && !pullRequestOpen)
  )
}

export function operationFor(kind: MenuKind, branch: string): Operation {
  if (kind === "pull") return { kind, branch, keepChanges: false }
  return kind === "openPullRequest" ? { kind, branch, form: null } : { kind, branch }
}

/** The pull that keeps the uncommitted changes a fast-forward would overwrite. */
export const keepsChanges = (operation: Operation): boolean =>
  operation.kind === "pull" && operation.keepChanges

/**
 * Whether a preview offers the pull that keeps the uncommitted changes in its way and that
 * pull can run: the plain pull is then blocked by those changes, and the dialog offers this
 * one instead.
 */
export const keepOffered = (preview: Preview): boolean =>
  preview.keepChanges !== null && preview.keepChanges.blockers.length === 0

/** What of an operation's dialog (`runner.ts`) decides whether its main button can be pressed. */
export type ConfirmState = {
  operation: Operation
  phase: "preview" | "running" | "ended"
  preview: Preview | null
  reading: boolean
  message: string
}

/**
 * Whether the dialog's main button (Commit, Push…) can be pressed now: the preview is in, says
 * nothing stands in the way and is not being read again, and a commit has a message. One test
 * for the button's `disabled` and for ⌘↩ in a commit's message. While the pull that keeps the
 * changes is offered, its own button is the main one, not this.
 */
export const canConfirm = (state: ConfirmState): boolean =>
  state.phase === "preview" &&
  state.preview !== null &&
  state.preview.keepChanges === null &&
  state.preview.blockers.length === 0 &&
  !state.reading &&
  !(state.operation.kind === "commit" && state.message.trim() === "")

/**
 * What "Look again" or "Try again" reads after a run: a pull that kept the changes goes back
 * to the plain pull, whose preview offers keeping them again if they are still in the way.
 */
export const forLookingAgain = (operation: Operation): Operation =>
  operation.kind === "pull" && operation.keepChanges
    ? { ...operation, keepChanges: false }
    : operation

type Kind = Operation["kind"]

// Keys, not words: each is read in the interface's language when it is shown, so a component
// calling these subscribes to the language itself (`useTranslation`).
const VERBS = {
  fetch: "operations.verb.fetch",
  pull: "operations.verb.pull",
  push: "operations.verb.push",
  merge: "operations.verb.merge",
  openPullRequest: "operations.verb.openPullRequest",
  stage: "operations.verb.stage",
  unstage: "operations.verb.unstage",
  commit: "operations.verb.commit",
} as const satisfies Record<Kind, string>

const RUNNING = {
  fetch: "operations.running.fetch",
  pull: "operations.running.pull",
  push: "operations.running.push",
  merge: "operations.running.merge",
  openPullRequest: "operations.running.openPullRequest",
  stage: "operations.running.stage",
  unstage: "operations.running.unstage",
  commit: "operations.running.commit",
} as const satisfies Record<Kind, string>

/** The word on the button that runs it. */
export const verb = (operation: Operation): string =>
  keepsChanges(operation) ? t("operations.verb.pullKeepingChanges") : t(VERBS[operation.kind])

/** What the button says while it runs. */
export const runningLabel = (operation: Operation): string => t(RUNNING[operation.kind])

const OUTCOMES = {
  done: "operations.outcome.done",
  failed: "operations.outcome.failed",
  cancelled: "operations.outcome.cancelled",
  refused: "operations.outcome.refused",
} as const satisfies Record<Outcome["kind"], string>

/** How a run ended, in a word (the name of the dot before its sentence, for screen readers). */
export const outcomeLabel = (kind: Outcome["kind"]): string => t(OUTCOMES[kind])

/**
 * The menu item's words, as the brief has them: every one asks before it runs, and those
 * that ask for more than a yes end in "…". Merge names the branch it goes into, never "the
 * base".
 */
export function menuLabel(kind: MenuKind, into: string | undefined): string {
  if (kind === "merge")
    return into === undefined
      ? t("operations.menu.merge")
      : t("operations.menu.mergeInto", { into })
  return kind === "openPullRequest" ? t("operations.menu.openPullRequest") : t(VERBS[kind])
}

/**
 * How far a branch and its upstream are apart, for the row: only when the branch was pushed
 * (it follows its own name; one made from `origin/main` follows the base until its first
 * push, and "ahead of its upstream" would only repeat how far it is ahead of the base), and
 * only when they differ.
 */
export function pushPull(upstream: Upstream | null): { ahead: number; behind: number } | null {
  if (upstream === null || !upstream.ownName || upstream.gone) return null
  if (upstream.ahead === 0 && upstream.behind === 0) return null
  return { ahead: upstream.ahead, behind: upstream.behind }
}

const PULL_REQUEST_STATES = {
  open: "operations.pullRequest.open",
  draft: "operations.pullRequest.draft",
  merged: "operations.pullRequest.merged",
  closed: "operations.pullRequest.closed",
} as const satisfies Record<PullRequest["state"], string>

/** A pull request's state in a word, in the interface's language (GitHub's own word in English). */
export const pullRequestState = (pull: PullRequest): string => t(PULL_REQUEST_STATES[pull.state])

export const isOpen = (pull: PullRequest | null | undefined): pull is PullRequest =>
  pull !== null && pull !== undefined && (pull.state === "open" || pull.state === "draft")

/** One command of a run as the dialog shows it: its line, and what it printed. */
export type StepOutput = {
  display: string
  lines: Array<OutputLine>
  /** The command's exit code once it ended; null while it runs or when it never started. */
  code: number | null
  ended: boolean
  skipped: string | null
}

/** Most lines kept per command: a long fetch prints thousands of progress lines. */
export const LINES_KEPT = 400

/**
 * What a run printed so far, with `event` added. A transient line (progress, which a
 * terminal redraws in place) replaces the transient line before it, as a terminal shows it.
 */
export function addEvent(steps: Array<StepOutput>, event: RunEvent): Array<StepOutput> {
  const next = [...steps]
  const at = (index: number): StepOutput =>
    next[index] ?? { display: "", lines: [], code: null, ended: false, skipped: null }
  switch (event.kind) {
    case "started":
      next[event.index] = { ...at(event.index), display: event.display }
      break
    case "output": {
      const step = at(event.index)
      const lines =
        step.lines.at(-1)?.transient === true
          ? [...step.lines.slice(0, -1), event.line]
          : [...step.lines, event.line]
      next[event.index] = { ...step, lines: lines.slice(-LINES_KEPT) }
      break
    }
    case "skipped":
      next[event.index] = { ...at(event.index), skipped: event.reason, ended: true }
      break
    case "ended":
      next[event.index] = { ...at(event.index), code: event.code, ended: true }
      break
  }
  return next
}

/** The last line printed, for the folded output's summary. */
export function lastLine(steps: Array<StepOutput>): string {
  for (const step of steps.toReversed()) {
    const line = step.lines.findLast((candidate) => candidate.text.trim() !== "")
    if (line !== undefined) return line.text.trim()
  }
  return ""
}

/** The whole output as text, for copying. */
export function outputText(steps: Array<StepOutput>): string {
  return steps
    .map((step) => [`$ ${step.display}`, ...step.lines.map((line) => line.text)].join("\n"))
    .join("\n\n")
}
