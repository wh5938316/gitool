import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, trackedChecks } from "@/bench/frames"
import { press } from "@/bench/pointer"
import { animationsEnded, pollUntil, seconds, sleep, within } from "@/bench/wait"
import { restartAnswers } from "@/features/update/store"
import { backend } from "@/lib/backend"
import type { Rehearsal } from "@/lib/bindings/Rehearsal"
import type { UpdateRelease } from "@/lib/bindings/UpdateRelease"
import type { UpdateState } from "@/lib/bindings/UpdateState"

/**
 * The `update` self-test (bench/update-selftest.mjs): in-app updates on screen, offline. The
 * app is a self-test, so it starts as "updates are off while testing" and nothing asks the
 * network; the check then rehearses (`selftestUpdateSet`): what a check finds and how a
 * download ends are made up, and go through the backend's own state machine. A restart is
 * rehearsed too: everything is checked and nothing installed. Settings › About, the sidebar's
 * pill and the update dialog are checked as a person would use them, and that their boxes do
 * not move from one state to the next.
 */

type Report = Record<string, unknown>
type Box = { x: number; y: number; width: number; height: number }

const PHASE_MS = 120_000
const WAIT_MS = 10_000
const REPOSITORY = "someone/something"
const RELEASE_PAGE = `https://github.com/${REPOSITORY}/releases/latest`

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`update +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

const one = (selector: string) => document.querySelector<HTMLElement>(selector)

async function shown(what: string, condition: () => boolean, ms = WAIT_MS) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

async function element(what: string, selector: string): Promise<HTMLElement> {
  await shown(what, () => one(selector) !== null)
  const found = one(selector)
  if (found === null) throw new Error(`${what} went away`)
  return found
}

async function frames() {
  for (let frame = 0; frame < 2; frame += 1)
    await within("an animation frame", new Promise((done) => requestAnimationFrame(done)), 3000)
}

/**
 * Where `selector` is drawn, from the top left of `from`'s box when given: what is above the
 * About section (Settings' other sections, read meanwhile) may move the whole page.
 */
const boxOf = (selector: string, from?: string): Box | null => {
  const found = one(selector)
  if (found === null) return null
  const rect = found.getBoundingClientRect()
  const origin = from === undefined ? null : (one(from)?.getBoundingClientRect() ?? null)
  return {
    x: rect.x - (origin?.x ?? 0),
    y: rect.y - (origin?.y ?? 0),
    width: rect.width,
    height: rect.height,
  }
}

/** Two boxes within half a pixel of each other (`width`: compared too). */
const same = (a: Box | null, b: Box | null, width = true) =>
  a !== null &&
  b !== null &&
  Math.abs(a.x - b.x) <= 0.5 &&
  Math.abs(a.y - b.y) <= 0.5 &&
  (!width || Math.abs(a.width - b.width) <= 0.5) &&
  Math.abs(a.height - b.height) <= 0.5

/**
 * The order one check's states follow each other in, ending in one outcome; a state that lasts
 * only a moment may not be drawn.
 */
const ORDER = [
  "checking",
  "available",
  "downloading",
  "verifying",
  "upToDate",
  "failed",
  "cannotReplace",
  "ready",
]

/**
 * `seen` starts at `from` (whatever came before the check), ends at `to`, holds every one of
 * `through`, and in between never goes back.
 */
function wentThrough(
  seen: ReadonlyArray<string>,
  from: string,
  to: string,
  through: ReadonlyArray<string> = []
): boolean {
  const at = seen.slice(1).map((state) => ORDER.indexOf(state))
  return (
    seen[0] === from &&
    seen.at(-1) === to &&
    through.every((state) => seen.includes(state)) &&
    at.every((index, n) => index !== -1 && (n === 0 || index >= (at[n - 1] ?? 0)))
  )
}

/** The percentages in the download lines, in order; `null` for a line without one. */
const percents = (lines: ReadonlyArray<string>) =>
  lines.map((text) => {
    const found = /: (\d+)%$/.exec(text)
    return found?.[1] === undefined ? null : Number(found[1])
  })

const line = () => one("[data-about] [data-update-line]")
const lineState = () => line()?.dataset["updateLine"]
const actionButton = () => one("[data-about] [data-update-action]")
const pillText = () => one("[data-status-pill]")?.textContent ?? ""

const release = (
  version: string,
  notes: string | null = "Changes since v0.1.0:\n\n- one\n"
): UpdateRelease => ({
  version,
  notes,
  date: "2026-12-01T10:00:00.000Z",
})

/** Every state the About line goes through, from now until `stop` is called. */
function watchLine(): { seen: Array<string>; texts: Array<string>; stop: () => void } {
  const seen: Array<string> = []
  const texts: Array<string> = []
  const note = () => {
    const now = lineState()
    if (now !== undefined && seen.at(-1) !== now) seen.push(now)
    const text = line()?.textContent ?? ""
    if (text !== "" && texts.at(-1) !== text) texts.push(text)
  }
  const observer = new MutationObserver(note)
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["data-update-line"],
  })
  note()
  return { seen, texts, stop: () => observer.disconnect() }
}

async function set(change: { state?: UpdateState; rehearsal?: Rehearsal }) {
  await backend.selftestUpdateSet({ ...change, repository: REPOSITORY })
  if (change.state !== undefined) {
    const wanted = change.state.state
    await shown(`the About line to say ${wanted}`, () => lineState() === wanted)
  }
  await frames()
}

export async function runUpdateCheck(router: AnyRouter): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "update", checks }
  const run = async () => {
    // Settings asks whether each session folder is there; the defaults are a real person's.
    await backend.sessionRootsSet([])
    await within("the navigation to /settings", router.navigate({ to: "/settings" }), WAIT_MS)
    // The sections above About read what they show first; the page settles once they have.
    await element("git's row", '[data-tool="git"] [data-tool-state]')
    const about = await element("the About section", "[data-about]")
    // A wheel first, as a person scrolls: the page keeps its place otherwise (src/features/scroll).
    about.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }))
    about.scrollIntoView({ block: "end" })
    await animationsEnded()

    log("offline: a self-test checks nothing")
    await shown("the About line", () => lineState() !== undefined)
    const info = await backend.updateInfo()
    report["version"] = info.version
    checks["startsOfflineWithoutAButton"] =
      info.state.state === "disabled" &&
      info.state.reason === "offline" &&
      actionButton() === null &&
      one('[data-preference="autoCheck"]') === null &&
      one("[data-update-pill]") === null
    // Asking to check in a build that does not update itself changes nothing.
    const asked = await backend.updateCheck()
    checks["aCheckOfflineDoesNothing"] =
      asked.state === "disabled" && (await backend.updateInfo()).state.state === "disabled"
    checks["theVersionIsShown"] = one(`[data-app-version="${CSS.escape(info.version)}"]`) !== null

    log("each state keeps the boxes where they are")
    const sidebarLink = boxOf("[data-settings-link]")
    const states: Array<UpdateState> = [
      { state: "idle" },
      { state: "checking" },
      { state: "upToDate", checkedAt: Date.now() },
      { state: "available", release: release("0.2.0") },
      { state: "downloading", release: release("0.2.0"), received: 3_000_000, total: 9_000_000 },
      { state: "downloading", release: release("0.2.0"), received: 3_000_000, total: null },
      { state: "verifying", release: release("0.2.0") },
      { state: "ready", release: release("0.2.0") },
      { state: "installing", release: release("0.2.0") },
      {
        state: "failed",
        failure: { step: "download", reason: "network", detail: "error sending request" },
        release: release("0.2.0"),
      },
      { state: "cannotReplace", reason: "translocated", release: release("0.2.0") },
    ]
    const boxes: Array<{ state: string; card: Box | null; button: Box | null; line: Box | null }> =
      []
    const actions: Record<string, string> = {}
    for (const state of states) {
      await set({ state })
      boxes.push({
        state: state.state,
        card: boxOf("[data-about]", "[data-about]"),
        button: boxOf("[data-about] [data-update-action]", "[data-about]"),
        line: boxOf("[data-about] [data-update-line]", "[data-about]"),
      })
      const button = actionButton()
      actions[state.state] =
        `${button?.dataset["updateAction"] ?? "none"}${button instanceof HTMLButtonElement && button.disabled ? " (disabled)" : ""}`
    }
    report["actions"] = actions
    const [first] = boxes
    checks["theCardTheButtonAndTheLineStayPut"] =
      first !== undefined &&
      boxes.every(
        (box) =>
          same(box.card, first.card) &&
          same(box.button, first.button) &&
          same(box.line, first.line, false)
      )
    if (!checks["theCardTheButtonAndTheLineStayPut"]) report["boxes"] = boxes
    checks["eachStateHasItsButton"] =
      JSON.stringify(actions) ===
      JSON.stringify({
        idle: "check",
        checking: "check (disabled)",
        upToDate: "check",
        available: "download",
        downloading: "restart (disabled)",
        verifying: "restart (disabled)",
        ready: "restart",
        installing: "restart (disabled)",
        failed: "retry",
        cannotReplace: "releasePage",
      })
    checks["theSidebarLinkStaysPutWithThePill"] =
      one("[data-update-pill]") !== null && same(boxOf("[data-settings-link]"), sidebarLink)
    checks["detailsAreBehindTheInfoTip"] =
      one("[data-about] [data-update-line] [data-info-tip]") !== null

    log("a check that finds nothing")
    await set({
      state: { state: "idle" },
      rehearsal: {
        check: { kind: "nothingNewer" },
        download: { kind: "completes", total: 1, chunks: 1 },
      },
    })
    let watch = watchLine()
    press(await element("Check now", '[data-about] [data-update-action="check"]'))
    await shown("up to date", () => lineState() === "upToDate")
    watch.stop()
    report["seenWhenNothingIsFound"] = watch.seen
    checks["aCheckEndsUpToDate"] = wentThrough(watch.seen, "idle", "upToDate")
    checks["nothingFoundShowsNoPill"] = one("[data-update-pill]") === null

    log("a check that finds a version, which downloads by itself")
    await set({
      rehearsal: {
        check: {
          kind: "found",
          release: release("0.2.0", "Changes since v0.1.0:\n\n- <b>not bold</b>\n- two\n"),
        },
        download: { kind: "completes", total: 9_000_000, chunks: 4 },
      },
    })
    watch = watchLine()
    press(await element("Check now", '[data-about] [data-update-action="check"]'))
    await shown("ready", () => lineState() === "ready", 20_000)
    await shown("the status pill", () => pillText().includes("0.2.0"))
    watch.stop()
    report["seen"] = watch.seen
    report["downloadLines"] = watch.texts.filter((text) => text.startsWith("Downloading"))
    // Each step lasts about 150 ms; on a busy machine one may not be drawn on its own.
    checks["foundThenDownloadedThenReady"] = wentThrough(watch.seen, "upToDate", "ready", [
      "downloading",
    ])
    const shownPercents = percents(watch.texts.filter((text) => text.startsWith("Downloading")))
    checks["progressIsShownInPercent"] =
      shownPercents.length >= 2 &&
      shownPercents.every((value) => value !== null) &&
      shownPercents.every((value, n) => n === 0 || value >= (shownPercents[n - 1] ?? 0)) &&
      shownPercents[0] === 0 &&
      shownPercents.at(-1) === 100
    checks["theDownloadIsAnnounced"] = pillText().includes("gitool 0.2.0 is downloaded")
    const pill = await element("the sidebar's pill", '[data-update-pill="ready"]')

    log("the pill opens the dialog with the notes as plain text")
    press(pill)
    const dialog = await element("the update dialog", '[data-dialog="update"]')
    await animationsEnded()
    const notes = dialog.querySelector<HTMLElement>("[data-release-notes]")
    checks["theNotesArePlainText"] =
      notes !== null &&
      notes.querySelector("b") === null &&
      notes.textContent.includes("<b>not bold</b>")
    // `top` resolved: the dialog's place by the rule, against where it is drawn.
    const top = Number.parseFloat(getComputedStyle(dialog).top)
    report["dialogTop"] = { top: dialog.getBoundingClientRect().top, wanted: top }
    checks["theDialogSitsAtTheTop"] = Math.abs(dialog.getBoundingClientRect().top - top) <= 1

    log("restart to update: rehearsed, nothing installed")
    press(
      await element("Restart to update", '[data-dialog="update"] [data-update-action="restart"]')
    )
    await shown("the restart's answer", () => restartAnswers.length > 0)
    report["restartAnswers"] = restartAnswers.map((answer) => answer.kind)
    checks["aRestartIsRehearsedNotDone"] =
      restartAnswers.at(-1)?.kind === "rehearsed" &&
      (await backend.updateInfo()).state.state === "ready"
    press(await element("Later", "[data-update-later]"))
    await shown("the dialog to close", () => one('[data-dialog="update"]') === null)

    log("a download that fails, then a retry")
    await set({
      state: { state: "idle" },
      rehearsal: {
        check: { kind: "found", release: release("0.3.0") },
        download: { kind: "fails", reason: "network", detail: "error sending request for url" },
      },
    })
    press(await element("Check now", '[data-about] [data-update-action="check"]'))
    await shown("the failure", () => lineState() === "failed", 20_000)
    await shown("the failure's status pill", () => one('[data-status-pill="failed"]') !== null)
    checks["aFailedDownloadIsSaidWithItsDetail"] =
      (line()?.textContent ?? "").startsWith("The download of gitool 0.3.0 stopped") &&
      one("[data-about] [data-update-line] [data-info-tip]") !== null &&
      one('[data-update-pill="failed"]') !== null
    await set({
      rehearsal: {
        check: { kind: "nothingNewer" },
        download: { kind: "completes", total: 4, chunks: 2 },
      },
    })
    press(await element("Try again", '[data-about] [data-update-action="retry"]'))
    await shown("ready after the retry", () => lineState() === "ready", 20_000)
    checks["aRetryDownloadsAgain"] = (line()?.textContent ?? "").includes("0.3.0")

    log("a copy that cannot replace itself")
    await set({
      state: { state: "idle" },
      rehearsal: {
        check: { kind: "unreplaceable", release: release("0.4.0"), reason: "readOnlyVolume" },
        download: { kind: "completes", total: 1, chunks: 1 },
      },
    })
    press(await element("Check now", '[data-about] [data-update-action="check"]'))
    await shown("cannot replace", () => lineState() === "cannotReplace", 20_000)
    await sleep(500)
    checks["anUnreplaceableCopyIsNotDownloaded"] =
      lineState() === "cannotReplace" &&
      one('[data-about] [data-update-action="releasePage"]') !== null
    press(await element("the sidebar's pill", '[data-update-pill="cannotReplace"]'))
    const why = await element("the update dialog", '[data-dialog="update"]')
    await animationsEnded()
    report["dialogFocus"] =
      document.activeElement === why
        ? "the dialog"
        : (document.activeElement?.getAttribute("data-slot") ??
          document.activeElement?.tagName ??
          null)
    checks["theDialogWritesOutWhyAndKeepsTheFocusToItself"] =
      why.querySelector('[data-cannot-replace="readOnlyVolume"]') !== null &&
      why.querySelector("[data-info-tip]") === null &&
      why.querySelector('[data-update-action="releasePage"]') !== null &&
      document.activeElement === why
    press(await element("Later", "[data-update-later]"))
    await shown("the dialog to close", () => one('[data-dialog="update"]') === null)
    press(await element("Open release page", '[data-about] [data-update-action="releasePage"]'))
    checks["theReleasePageIsTheRepositorysOwn"] =
      (await backend.updateOpenReleasePage()) === RELEASE_PAGE

    log("automatic checks: off and on again")
    press(await element("Off", '[data-preference="autoCheck"] [data-value="off"]'))
    const offNow = await pollUntil(async () => !(await backend.updateInfo()).autoCheck, WAIT_MS)
    press(await element("On", '[data-preference="autoCheck"] [data-value="on"]'))
    const onAgain = await pollUntil(async () => (await backend.updateInfo()).autoCheck, WAIT_MS)
    checks["automaticChecksTurnOffAndOn"] = offNow && onAgain

    log("a build that does not update itself")
    await set({ state: { state: "disabled", reason: "localBuild" } })
    checks["aLocalBuildSaysWhyWithoutAButton"] =
      (line()?.textContent ?? "") === "This is a local build; it does not update itself." &&
      actionButton() === null &&
      one('[data-preference="autoCheck"]') === null &&
      one("[data-update-pill]") === null
  }
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run,
    what: "the update check to finish",
    limitMs: PHASE_MS,
  })
  return report
}
