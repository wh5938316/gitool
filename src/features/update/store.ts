import { announce } from "@/components/status-pill"
import { messageOf } from "@/features/diff/load"
import { createStore, useStore } from "@/features/diff/store"
import { busySentence, failureSentence, type UpdateAction } from "@/features/update/model"
import { t } from "@/i18n"
import { backend } from "@/lib/backend"
import type { RestartAnswer } from "@/lib/bindings/RestartAnswer"
import type { UpdateInfo } from "@/lib/bindings/UpdateInfo"
import type { UpdateState } from "@/lib/bindings/UpdateState"

/**
 * Updating, for the whole page: one subscription to the backend's update states (it keeps only
 * one; a second would replace the first), the build's version and the automatic-check setting,
 * whether the update dialog is open, and what the one button does. The download finishing or
 * failing is said in the status pill, wherever the person is.
 */

const info = createStore<UpdateInfo | null>(null)
const dialogOpen = createStore(false)
let started = false
/** When a restart was last held back because another dialog is open: a second press goes on. */
let warnedAt: number | undefined
/** How long that second press may wait. */
const CONFIRM_MS = 5000
/** Self-tests: every answer a restart gave. */
export const restartAnswers: Array<RestartAnswer> = []

function noteState(state: UpdateState): void {
  const before = info.get()?.state
  info.update((current) => (current === null ? current : { ...current, state }))
  if (before === undefined) return
  // What happens by itself, out of sight: a download ending, an install failing.
  const wasDownloading = before.state === "downloading" || before.state === "verifying"
  if (wasDownloading && state.state === "ready")
    announce(t("update.announce.ready", { version: state.release.version }))
  if ((wasDownloading || before.state === "installing") && state.state === "failed")
    announce(failureSentence(state.failure, state.release?.version ?? null), true)
}

/** Subscribes once per page load (later calls do nothing). Takes no database lock. */
export function startUpdates(): void {
  if (started) return
  started = true
  let heard: UpdateState | undefined
  void backend
    .updateSubscribe((state) => {
      if (info.get() === null) heard = state
      else noteState(state)
    })
    .then(() => backend.updateInfo())
    .then((answer) => {
      // A state the subscription brought meanwhile is newer than the answer's.
      info.set(heard === undefined ? answer : { ...answer, state: heard })
    })
    .catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- the page has no other log; the self-test forwards warnings to stderr
      console.warn(`updates are not followed: ${String(error)}`)
    })
}

/** The build's version and where updating stands; `null` until the backend has answered. */
export function useUpdate(): UpdateInfo | null {
  return useStore(info)
}

export function useUpdateDialogOpen(): boolean {
  return useStore(dialogOpen)
}

export function setUpdateDialogOpen(open: boolean): void {
  dialogOpen.set(open)
}

/**
 * Turns automatic checks on or off: shown at once and kept by the backend; put back, and said in
 * the status pill, when it could not be kept.
 */
export async function setAutoCheck(on: boolean): Promise<void> {
  const before = info.get()
  info.update((current) => (current === null ? current : { ...current, autoCheck: on }))
  try {
    await backend.updateAutoSet(on)
  } catch (error) {
    info.update((current) =>
      current === null || before === null ? current : { ...current, autoCheck: before.autoCheck }
    )
    announce(t("settings.about.autoCheckNotSaved", { reason: messageOf(error) }), true)
  }
}

/** Whether a dialog other than the update dialog is open (or still closing). */
const otherDialogOpen = () =>
  [...document.querySelectorAll("[data-modal-popup][data-open]")].some(
    (popup) => !(popup instanceof HTMLElement) || popup.dataset["dialog"] !== "update"
  )

/**
 * Installs and restarts. Not while an operation runs (the backend says which; the status pill
 * repeats it), and with another dialog open only on a second press within a few seconds: a
 * restart would lose what is in it.
 */
async function restart(): Promise<void> {
  if (otherDialogOpen() && (warnedAt === undefined || Date.now() - warnedAt > CONFIRM_MS)) {
    warnedAt = Date.now()
    announce(t("update.restart.dialogOpen"), true)
    return
  }
  warnedAt = undefined
  let answer: RestartAnswer
  try {
    answer = await backend.updateRestart()
  } catch (error) {
    announce(t("update.restart.error", { reason: messageOf(error) }), true)
    return
  }
  restartAnswers.push(answer)
  // Restarting: gitool is going. Failed: the install's failure comes as a state, said there.
  if (answer.kind === "busy") announce(busySentence(answer.operations), true)
  else if (answer.kind === "notReady") announce(t("update.restart.notReady"), true)
  else if (answer.kind === "cannotReplace") announce(t("update.restart.cannotReplace"), true)
}

async function openReleasePage(): Promise<void> {
  try {
    await backend.updateOpenReleasePage()
  } catch (error) {
    announce(t("update.announce.releasePageNotOpened", { reason: messageOf(error) }), true)
  }
}

/** Asks for a check or a download; what follows comes as states. */
async function ask(request: () => Promise<UpdateState>): Promise<void> {
  try {
    await request()
  } catch (error) {
    announce(t("update.announce.notAsked", { reason: messageOf(error) }), true)
  }
}

/**
 * What the one button does (Settings › About, the update dialog: the same action). The states
 * that follow come through the subscription, in order; a command's own answer could be older
 * than one already heard, so it is not used.
 */
export async function press(action: UpdateAction): Promise<void> {
  const state = info.get()?.state
  if (action === "check") await ask(backend.updateCheck)
  else if (action === "download") await ask(backend.updateDownload)
  else if (action === "retry") {
    const again = state?.state === "failed" && state.failure.step !== "check"
    await ask(again ? backend.updateDownload : backend.updateCheck)
  } else if (action === "restart") await restart()
  else await openReleasePage()
}
