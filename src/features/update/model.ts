import { perLanguage, t } from "@/i18n"
import type { CannotReplace } from "@/lib/bindings/CannotReplace"
import type { Ineligible } from "@/lib/bindings/Ineligible"
import type { RunningOperation } from "@/lib/bindings/RunningOperation"
import type { UpdateFailure } from "@/lib/bindings/UpdateFailure"
import type { UpdateState } from "@/lib/bindings/UpdateState"

/**
 * What the page makes of an update state (src-tauri/src/update.rs sends them; the rules are
 * crates/gitool-core/src/update.rs): the one line that says where updating stands, the one
 * button beside it, whether the sidebar shows its pill. Sentences are in the interface's
 * language as it is when asked for; a component that shows one calls `useTranslation()`.
 */

type Kind = UpdateState["state"]

/** The one button: what it does next. */
export type UpdateAction = "check" | "download" | "restart" | "retry" | "releasePage"

type Button = { action: UpdateAction; enabled: boolean }

/**
 * The button for each state; `null` in a build that does not update itself. While a step runs,
 * the button that comes after it is shown and cannot be pressed, so the button does not come
 * and go.
 */
const BUTTONS = {
  disabled: null,
  idle: { action: "check", enabled: true },
  upToDate: { action: "check", enabled: true },
  checking: { action: "check", enabled: false },
  available: { action: "download", enabled: true },
  downloading: { action: "restart", enabled: false },
  verifying: { action: "restart", enabled: false },
  installing: { action: "restart", enabled: false },
  ready: { action: "restart", enabled: true },
  failed: { action: "retry", enabled: true },
  cannotReplace: { action: "releasePage", enabled: true },
} as const satisfies Record<Kind, Button | null>

/** The button for a state, and whether it can be pressed now. */
export const actionOf = (state: UpdateState): Button | null => BUTTONS[state.state]

/**
 * Whether the sidebar's Settings row shows the update pill: a newer version is known, from
 * found to installed, also when its download failed or this copy cannot install it (the dialog
 * says what to do then).
 */
export function showsPill(state: UpdateState): boolean {
  return versionOf(state) !== null
}

/** The version a state is about, if any. */
export function versionOf(state: UpdateState): string | null {
  return "release" in state ? (state.release?.version ?? null) : null
}

/** How far a download is, 0 to 1, when the size is known. */
export function progressOf(state: UpdateState): number | null {
  if (state.state !== "downloading" || state.total === null || state.total === 0) return null
  return Math.min(1, state.received / state.total)
}

const clock = perLanguage(
  "en",
  (locale) =>
    new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
)
const percent = perLanguage(
  "en",
  (locale) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 })
)
const megabytes = perLanguage(
  "en",
  (locale) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit: "megabyte",
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    })
)
const list = perLanguage("en", (locale) => new Intl.ListFormat(locale, { type: "conjunction" }))
const day = perLanguage("en", (locale) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }))

/** A date (RFC 3339, or ms) in the interface's language; `null` when it cannot be read. */
export function formatDate(date: string | number): string | null {
  const time = typeof date === "number" ? date : Date.parse(date)
  return Number.isNaN(time) ? null : day().format(time)
}

/** A failed check, by its reason. */
const CHECK_FAILED = {
  network: "update.failed.checkNetwork",
  noManifest: "update.failed.noManifest",
  badManifest: "update.failed.checkUnreadable",
  badSignature: "update.failed.check",
  install: "update.failed.check",
  other: "update.failed.check",
} as const satisfies Record<UpdateFailure["reason"], string>

/** A failed download or install, by its reason; each names the version. */
const DOWNLOAD_FAILED = {
  network: "update.failed.downloadNetwork",
  noManifest: "update.failed.downloadUnreadable",
  badManifest: "update.failed.downloadUnreadable",
  badSignature: "update.failed.badSignature",
  install: "update.failed.install",
  other: "update.failed.download",
} as const satisfies Record<UpdateFailure["reason"], string>

/** The sentence for a failed step. */
export function failureSentence(failure: UpdateFailure, version: string | null): string {
  if (failure.step === "check") return t(CHECK_FAILED[failure.reason])
  const sentence =
    failure.step === "install" ? "update.failed.install" : DOWNLOAD_FAILED[failure.reason]
  return t(sentence, { version: version ?? "" })
}

const CANNOT_REPLACE = {
  translocated: "update.cannotReplace.translocated",
  readOnlyVolume: "update.cannotReplace.readOnlyVolume",
  notWritable: "update.cannotReplace.notWritable",
} as const satisfies Record<CannotReplace, string>

/** Why this copy cannot replace itself, and what to do. */
export const cannotReplaceSentence = (reason: CannotReplace): string => t(CANNOT_REPLACE[reason])

/** Why this build does not update itself. */
const DISABLED = {
  localBuild: "update.state.localBuild",
  notConfigured: "update.state.notConfigured",
  notInAppBundle: "update.state.notInAppBundle",
  offline: "update.state.offline",
} as const satisfies Record<Ineligible, string>

/** The states whose sentence takes the version and nothing else. */
const WITH_VERSION = {
  available: "update.state.available",
  verifying: "update.state.verifying",
  ready: "update.state.ready",
  installing: "update.state.installing",
  cannotReplace: "update.state.cannotReplace",
} as const

/** The one line for a state. */
export function stateSentence(state: UpdateState): string {
  if (state.state === "disabled") return t(DISABLED[state.reason])
  if (state.state === "idle") return t("update.state.idle")
  if (state.state === "checking") return t("update.state.checking")
  if (state.state === "upToDate")
    return t("update.state.upToDate", { time: clock().format(state.checkedAt) })
  if (state.state === "failed")
    return failureSentence(state.failure, state.release?.version ?? null)
  if (state.state === "downloading") {
    const version = state.release.version
    // Nothing has arrived yet, and the size is not known yet either: none of it.
    const done = state.received === 0 ? 0 : progressOf(state)
    return done === null
      ? t("update.state.downloadingSize", {
          version,
          size: megabytes().format(state.received / 1_000_000),
        })
      : t("update.state.downloadingPercent", { version, percent: percent().format(done) })
  }
  return t(WITH_VERSION[state.state], { version: state.release.version })
}

/** An operation a restart waits for, as an item of a list. */
const OPERATIONS = {
  fetch: "update.operation.fetch",
  pull: "update.operation.pull",
  push: "update.operation.push",
  merge: "update.operation.merge",
  openPullRequest: "update.operation.openPullRequest",
  stage: "update.operation.stage",
  unstage: "update.operation.unstage",
  commit: "update.operation.commit",
} as const satisfies Record<RunningOperation, string>

/** What a restart that did not happen waits for: each operation once, in the order they started. */
export function busySentence(operations: ReadonlyArray<RunningOperation>): string {
  const names = [...new Set(operations)].map((operation) => t(OPERATIONS[operation]))
  return t("update.restart.busy", { operations: list().format(names) })
}
