import type { QueryClient } from "@tanstack/react-query"

import { announce } from "@/components/status-pill"
import { messageOf } from "@/features/diff/load"
import { createStore } from "@/features/diff/store"
import { type StepOutput, addEvent, canConfirm, forLookingAgain } from "@/features/operations/model"
import { afterOperation } from "@/features/operations/queries"
import { t } from "@/i18n"
import { backend } from "@/lib/backend"
import type { Operation } from "@/lib/bindings/Operation"
import type { Preview } from "@/lib/bindings/Preview"
import type { PullRequest } from "@/lib/bindings/PullRequest"
import type { PullRequestForm } from "@/lib/bindings/PullRequestForm"
import type { RunResult } from "@/lib/bindings/RunResult"

/** How long the form rests before its commands and checks are previewed again. */
const FORM_PREVIEW_MS = 400

/** The confirmation dialog: one operation, from its preview to how it ended. */
export type OperationDialog = {
  /** A new number for every dialog opened, so answers for an older one are dropped. */
  key: number
  repositoryId: number
  /** The checkout an operation asked in one runs in (a commit); null for the others. */
  folder: string | null
  operation: Operation
  /** A commit's message as typed (kept as a draft per checkout until a commit is made). */
  message: string
  /** "preview": being read or waiting for a yes; "running"; "ended": refused, failed, cancelled. */
  phase: "preview" | "running" | "ended"
  preview: Preview | null
  previewError: string | null
  /** A preview is being read (the first, or again after the form changed). */
  reading: boolean
  /** The pull request form as edited; null for every other operation. */
  form: PullRequestForm | null
  /** The run's number, for cancelling it. */
  run: number | null
  cancelling: boolean
  steps: Array<StepOutput>
  result: RunResult | null
}

export const operationDialog = createStore<OperationDialog | null>(null)

/** Fetches running now: run number by repository. */
export const fetching = createStore<ReadonlyMap<number, number>>(new Map())

let nextKey = 0
let nextRun = 0
let formTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Commit messages typed and not yet committed, per checkout: closing the dialog keeps what was
 * typed for the next time it opens there. In memory only.
 */
const commitDrafts = new Map<string, string>()

/** Changes the dialog, unless it has been closed or replaced since `key`. */
function patch(key: number, change: Partial<OperationDialog>) {
  operationDialog.update((current) => (current?.key === key ? { ...current, ...change } : current))
}

function withForm(operation: Operation, form: PullRequestForm | null): Operation {
  return operation.kind === "openPullRequest" ? { ...operation, form } : operation
}

/**
 * What a run is asked with: the pull request's form, or the commit's message. A commit's
 * preview is read without the message (what would be committed does not depend on it), so
 * typing previews nothing again.
 */
function forRun(state: OperationDialog): Operation {
  if (state.operation.kind === "commit") return { kind: "commit", message: state.message }
  return withForm(state.operation, state.form)
}

async function readPreview(
  key: number,
  repositoryId: number,
  operation: Operation,
  folder: string | null
) {
  patch(key, { reading: true })
  try {
    const preview = await backend.operationPreview(repositoryId, operation, folder ?? undefined)
    const current = operationDialog.get()
    patch(key, {
      preview,
      previewError: null,
      reading: false,
      // The first preview of a pull request brings the defaults; after that the form is the
      // person's.
      form: current?.form ?? preview.form,
    })
  } catch (error) {
    patch(key, { previewError: messageOf(error), reading: false })
  }
}

/**
 * Opens the confirmation dialog for `operation` and reads its preview. `folder` names the
 * checkout of an operation asked in one (a commit).
 */
export function openOperation(repositoryId: number, operation: Operation, folder?: string) {
  nextKey += 1
  const key = nextKey
  operationDialog.set({
    key,
    repositoryId,
    folder: folder ?? null,
    operation,
    message: folder === undefined ? "" : (commitDrafts.get(folder) ?? ""),
    phase: "preview",
    preview: null,
    previewError: null,
    reading: true,
    form: null,
    run: null,
    cancelling: false,
    steps: [],
    result: null,
  })
  void readPreview(key, repositoryId, operation, folder ?? null)
}

/** The commit message changed: kept as the checkout's draft; nothing is read again. */
export function editMessage(message: string) {
  const current = operationDialog.get()
  if (current === null || current.phase !== "preview") return
  if (current.folder !== null) commitDrafts.set(current.folder, message)
  patch(current.key, { message })
}

/** The pull request form changed: previewed again once typing rests. */
export function editForm(form: PullRequestForm) {
  const current = operationDialog.get()
  if (current === null || current.phase !== "preview") return
  patch(current.key, { form })
  clearTimeout(formTimer)
  formTimer = setTimeout(() => {
    void readPreview(
      current.key,
      current.repositoryId,
      withForm(current.operation, form),
      current.folder
    )
  }, FORM_PREVIEW_MS)
}

/** Reads the preview again (after a refusal because the repository changed). */
export function lookAgain() {
  const current = operationDialog.get()
  if (current === null || current.phase === "running") return
  const operation = forLookingAgain(current.operation)
  patch(current.key, { phase: "preview", operation, result: null, steps: [], run: null })
  void readPreview(
    current.key,
    current.repositoryId,
    withForm(operation, current.form),
    current.folder
  )
}

/** Closes the dialog; never while a run is going (it would be left with nobody to report to). */
export function closeOperation() {
  if (operationDialog.get()?.phase === "running") return
  clearTimeout(formTimer)
  operationDialog.set(null)
}

/** Asks the running operation to stop at its network step. */
export function cancelOperation() {
  const current = operationDialog.get()
  if (current?.run === null || current?.run === undefined) return
  patch(current.key, { cancelling: true })
  void backend.operationCancel(current.run)
}

/**
 * The dialog's main button pressed: by a click, or by ⌘↩ in a commit's message. Runs what the
 * dialog shows if the button can be pressed as the dialog is now (`canConfirm`), else nothing.
 */
export function pressConfirm(client: QueryClient) {
  const current = operationDialog.get()
  if (current === null || !canConfirm(current)) return
  void confirmOperation(client)
}

/**
 * Runs what the dialog shows. Done: the dialog closes and says so below; otherwise it stays.
 * The page goes through `pressConfirm`, which checks first that the button can be pressed.
 */
async function confirmOperation(client: QueryClient) {
  const current = operationDialog.get()
  if (current?.phase !== "preview" || current.preview === null || current.reading) return
  clearTimeout(formTimer)
  nextRun += 1
  const run = nextRun
  const { key, repositoryId } = current
  patch(key, { phase: "running", run, steps: [], result: null, cancelling: false })
  let steps: Array<StepOutput> = []
  let result: RunResult
  try {
    result = await backend.operationRun(
      repositoryId,
      run,
      forRun(current),
      current.preview.expected,
      (event) => {
        steps = addEvent(steps, event)
        patch(key, { steps })
      },
      current.folder ?? undefined
    )
  } catch (error) {
    patch(key, { phase: "ended", previewError: messageOf(error), run: null })
    return
  }
  void afterOperation(client, repositoryId)
  // A commit made (even one whose post-commit hook failed afterwards) uses up its message.
  if (current.folder !== null && result.commit !== null) commitDrafts.delete(current.folder)
  if (result.outcome.kind === "done") {
    if (operationDialog.get()?.key === key) operationDialog.set(null)
    announce(result.message.replace(/\.$/, ""))
    return
  }
  patch(key, { phase: "ended", result, run: null, cancelling: false })
}

/**
 * Runs the pull that keeps the uncommitted changes, which the pull's preview offers when they
 * stand in its way: the dialog takes that pull and its own preview (its commands are the ones
 * shown in the offer), then runs it as any other.
 */
export async function confirmKeepingChanges(client: QueryClient) {
  const current = operationDialog.get()
  const keeping = current?.preview?.keepChanges
  if (current?.phase !== "preview" || current.reading || keeping === null || keeping === undefined)
    return
  if (keeping.blockers.length > 0) return
  patch(current.key, { operation: keeping.operation, preview: keeping })
  await confirmOperation(client)
}

/**
 * Fetches every remote of a repository at once, without asking. Done: says so below. When it
 * cannot run or fails, the dialog opens with what git said.
 */
export async function fetchNow(client: QueryClient, repositoryId: number) {
  if (fetching.get().has(repositoryId)) return
  nextRun += 1
  const run = nextRun
  const operation: Operation = { kind: "fetch" }
  fetching.update((map) => new Map(map).set(repositoryId, run))
  let steps: Array<StepOutput> = []
  let preview: Preview | null = null
  try {
    preview = await backend.operationPreview(repositoryId, operation)
    if (preview.blockers.length > 0) {
      announce(t("operations.fetch.notFetched", { reason: preview.blockers[0] ?? "" }), true)
      return
    }
    const result = await backend.operationRun(
      repositoryId,
      run,
      operation,
      preview.expected,
      (event) => {
        steps = addEvent(steps, event)
      }
    )
    void afterOperation(client, repositoryId)
    if (result.outcome.kind === "done") {
      announce(result.message.replace(/\.$/, ""))
      return
    }
    if (result.outcome.kind === "cancelled") {
      announce(t("operations.fetch.stopped"))
      return
    }
    nextKey += 1
    operationDialog.set({
      key: nextKey,
      repositoryId,
      folder: null,
      operation,
      message: "",
      phase: "ended",
      preview,
      previewError: null,
      reading: false,
      form: null,
      run: null,
      cancelling: false,
      steps,
      result,
    })
  } catch (error) {
    announce(t("operations.fetch.notFetched", { reason: messageOf(error) }), true)
  } finally {
    fetching.update((map) => {
      const next = new Map(map)
      next.delete(repositoryId)
      return next
    })
  }
}

/** Stops a fetch running in a repository. */
export function cancelFetch(repositoryId: number) {
  const run = fetching.get().get(repositoryId)
  if (run !== undefined) void backend.operationCancel(run)
}

/**
 * Opens a pull request in the browser (the backend finds its address) and says so. Here, not
 * beside the mark that calls it: what it says is read in the interface's language outside a
 * component.
 */
export async function openPullRequest(repositoryId: number, pull: PullRequest) {
  try {
    await backend.pullRequestOpen(repositoryId, pull.number)
    announce(t("operations.pullRequest.opened", { number: pull.number }))
  } catch (error) {
    announce(
      t("operations.pullRequest.notOpened", { number: pull.number, reason: messageOf(error) }),
      true
    )
  }
}
