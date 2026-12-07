import type { QueryClient } from "@tanstack/react-query"

import { announce } from "@/components/status-pill"
import { messageOf } from "@/features/diff/load"
import { createStore } from "@/features/diff/store"
import { type StepOutput, addEvent } from "@/features/operations/model"
import { afterOperation } from "@/features/operations/queries"
import { backend } from "@/lib/backend"
import type { Operation } from "@/lib/bindings/Operation"
import type { Preview } from "@/lib/bindings/Preview"
import type { PullRequestForm } from "@/lib/bindings/PullRequestForm"
import type { RunResult } from "@/lib/bindings/RunResult"

/** How long the form rests before its commands and checks are previewed again. */
const FORM_PREVIEW_MS = 400

/** The confirmation dialog: one operation, from its preview to how it ended. */
export type OperationDialog = {
  /** A new number for every dialog opened, so answers for an older one are dropped. */
  key: number
  repositoryId: number
  operation: Operation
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

/** Changes the dialog, unless it has been closed or replaced since `key`. */
function patch(key: number, change: Partial<OperationDialog>) {
  operationDialog.update((current) => (current?.key === key ? { ...current, ...change } : current))
}

function withForm(operation: Operation, form: PullRequestForm | null): Operation {
  return operation.kind === "openPullRequest" ? { ...operation, form } : operation
}

async function readPreview(key: number, repositoryId: number, operation: Operation) {
  patch(key, { reading: true })
  try {
    const preview = await backend.operationPreview(repositoryId, operation)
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

/** Opens the confirmation dialog for `operation` and reads its preview. */
export function openOperation(repositoryId: number, operation: Operation) {
  nextKey += 1
  const key = nextKey
  operationDialog.set({
    key,
    repositoryId,
    operation,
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
  void readPreview(key, repositoryId, operation)
}

/** The pull request form changed: previewed again once typing rests. */
export function editForm(form: PullRequestForm) {
  const current = operationDialog.get()
  if (current === null || current.phase !== "preview") return
  patch(current.key, { form })
  clearTimeout(formTimer)
  formTimer = setTimeout(() => {
    void readPreview(current.key, current.repositoryId, withForm(current.operation, form))
  }, FORM_PREVIEW_MS)
}

/** Reads the preview again (after a refusal because the repository changed). */
export function lookAgain() {
  const current = operationDialog.get()
  if (current === null || current.phase === "running") return
  patch(current.key, { phase: "preview", result: null, steps: [], run: null })
  void readPreview(current.key, current.repositoryId, withForm(current.operation, current.form))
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

/** Runs what the dialog shows. Done: the dialog closes and says so below; otherwise it stays. */
export async function confirmOperation(client: QueryClient) {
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
      withForm(current.operation, current.form),
      current.preview.expected,
      (event) => {
        steps = addEvent(steps, event)
        patch(key, { steps })
      }
    )
  } catch (error) {
    patch(key, { phase: "ended", previewError: messageOf(error), run: null })
    return
  }
  void afterOperation(client, repositoryId)
  if (result.outcome.kind === "done") {
    if (operationDialog.get()?.key === key) operationDialog.set(null)
    announce(result.message.replace(/\.$/, ""))
    return
  }
  patch(key, { phase: "ended", result, run: null, cancelling: false })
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
      announce(`Not fetched: ${preview.blockers[0] ?? ""}`, true)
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
      announce("Stopped fetching")
      return
    }
    nextKey += 1
    operationDialog.set({
      key: nextKey,
      repositoryId,
      operation,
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
    announce(`Not fetched: ${messageOf(error)}`, true)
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
