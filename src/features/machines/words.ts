import type { TFunction } from "i18next"

import type { Tone } from "@/components/status"
import { messageOf } from "@/features/diff/load"
import type { LinkProblem } from "@/lib/bindings/LinkProblem"
import type { LinkState } from "@/lib/bindings/LinkState"
import type { MachineChangeError } from "@/lib/bindings/MachineChangeError"
import type { MachineEntry } from "@/lib/bindings/MachineEntry"
import type { MachineFormField } from "@/lib/bindings/MachineFormField"
import type { MachineFormProblem } from "@/lib/bindings/MachineFormProblem"

/** Where the helper is when the form leaves its folder empty (the core's `DEFAULT_HELPER_DIR`). */
export const DEFAULT_HELPER_DIR = "~/.local/share/gitool-helper"

/** A state's dot: green connected, grey on its way, amber retrying by itself, red needs the person. */
export function stateTone(state: LinkState): Tone {
  if (state.state === "connected") return "ok"
  if (state.state !== "down") return "off"
  return state.retryAt === null ? "err" : "warn"
}

/** A state in a few words (beside its dot). */
export function stateWords(state: LinkState, t: TFunction): string {
  if (state.state === "connected") return t("machines.state.connected")
  if (state.state === "connecting") return t("machines.state.connecting")
  if (state.state === "waiting") return t("machines.state.waiting")
  return state.retryAt === null ? t("machines.state.needsYou") : t("machines.state.retrying")
}

/** The reasons whose sentence has a "what to do" of its own; the others retry by themselves. */
const ADVICE = [
  "sshMissing",
  "hostKeyUnknown",
  "hostKeyChanged",
  "authFailed",
  "helperMissing",
  "helperNotRunnable",
  "helperRefused",
  "helperTooOld",
  "appTooOld",
  "protocol",
  "sameAsOther",
] as const satisfies ReadonlyArray<LinkProblem>
type AdviceProblem = (typeof ADVICE)[number]
const ADVISED: ReadonlySet<LinkProblem> = new Set(ADVICE)
const advised = (problem: LinkProblem): problem is AdviceProblem => ADVISED.has(problem)

/**
 * Why a machine is down, in a sentence, and what to do about it (`null`: nothing beyond
 * Retry). The target and folder are the person's own values, shown as typed.
 */
export function problemWords(
  problem: LinkProblem,
  entry: MachineEntry,
  retrying: boolean,
  t: TFunction
): { why: string; what: string | null } {
  const values = {
    machine: entry.name,
    target: entry.target,
    folder: entry.helperDir ?? DEFAULT_HELPER_DIR,
  }
  const why = t(`machines.problem.${problem}`, values)
  if (advised(problem)) return { why, what: t(`machines.advice.${problem}`, values) }
  return { why, what: retrying ? t("machines.advice.retrying") : null }
}

/** What is wrong with a field of the machine form, in a sentence. */
export function formProblemWords(
  field: MachineFormField,
  problem: MachineFormProblem,
  t: TFunction
): string {
  const key = `machines.formProblem.${field}.${problem}`
  return formKey(key) ? t(key) : t("machines.formProblem.other")
}

const FORM_PROBLEM_KEYS = [
  "machines.formProblem.target.empty",
  "machines.formProblem.target.tooLong",
  "machines.formProblem.target.leadingDash",
  "machines.formProblem.target.character",
  "machines.formProblem.target.twoAts",
  "machines.formProblem.target.taken",
  "machines.formProblem.target.notOffered",
  "machines.formProblem.name.tooLong",
  "machines.formProblem.name.character",
  "machines.formProblem.name.taken",
  "machines.formProblem.helperDir.tooLong",
  "machines.formProblem.helperDir.character",
  "machines.formProblem.helperDir.notAbsolute",
  "machines.formProblem.helperDir.noFolder",
  "machines.formProblem.helperDir.parentStep",
  "machines.formProblem.machine.unknown",
] as const
type FormProblemKey = (typeof FORM_PROBLEM_KEYS)[number]
const FORM_PROBLEMS: ReadonlySet<string> = new Set(FORM_PROBLEM_KEYS)
const formKey = (key: string): key is FormProblemKey => FORM_PROBLEMS.has(key)

/** Whether a rejection is the backend's answer to a change of the list of machines. */
export function isChangeError(error: unknown): error is MachineChangeError {
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    (error.kind === "form" || error.kind === "store")
  )
}

/** What went wrong in changing the list of machines, in a sentence. */
export function changeErrorWords(error: unknown, t: TFunction): string {
  if (isChangeError(error))
    return error.kind === "form" ? formProblemWords(error.field, error.problem, t) : error.message
  return messageOf(error)
}
