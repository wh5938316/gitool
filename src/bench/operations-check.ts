import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, trackedChecks } from "@/bench/frames"
import {
  entering,
  entranceAllowance,
  framesForReport,
  holdPreviews,
  judgeEntrance,
  recordFrames,
} from "@/bench/hold-still"
import { hover, key as pressKey, leave, press, rightClick } from "@/bench/pointer"
import { pollUntil, seconds, sleep, within } from "@/bench/wait"
import { localRepo } from "@/features/machines/where"
import { replaceClipboard } from "@/features/paths/clipboard"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { RepositoryPullRequests } from "@/lib/bindings/RepositoryPullRequests"

/** What bench/make-operations-sample.mjs built, from its manifest.json. */
export type OperationsArgs = {
  root: string
  app: string
  hub: string
  gh: string
  appFolder: string
  pullRequests: { open: number; merged: number; moved: number; created: number }
  createdUrl: string
  conflictFile: string
  /** The folder feat/keep is checked out in, and the file with uncommitted changes there. */
  keepFolder: string
  keepFile: string
  /** The description typed into the pull request form; the runner compares gh's stdin. */
  body: string
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const RUN_MS = 300_000
const CALL_MS = 20_000
const UI_MS = 15_000

let step = "starting"
let timeouts: Array<string> = []
/** The page's query client, for what the menus left in its cache. */
let queries: QueryClient | undefined

function log(next: string) {
  step = next
  void backend.selftestLog(`operations +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

const ask = <T>(what: string, promise: Promise<T>) => within(what, promise, CALL_MS)

async function eventually(
  what: string,
  condition: () => Promise<boolean> | boolean,
  ms = UI_MS
): Promise<boolean> {
  const held = await pollUntil(condition, ms)
  if (!held) timeouts.push(`${what} (${seconds(ms)})`)
  return held
}

async function required(what: string, condition: () => Promise<boolean> | boolean, ms = UI_MS) {
  if (!(await eventually(what, condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const attr = (value: string) => CSS.escape(value)
const row = (branch: string) => one(`[data-branch-row="${attr(branch)}"]`)
const rowData = (branch: string, name: string) => row(branch)?.dataset[name]
const dialog = () => one('[data-dialog="operation"]')
const dialogText = () => dialog()?.textContent ?? ""
const pill = () => one("[data-status-pill]")
const openMenuItem = (action: string) =>
  one(`[role="menu"][data-open] [data-action="${attr(action)}"]`)
const openMenu = () => one('[role="menu"][data-open]')
// Its layout height: an opening transform does not change it.
const menuHeight = () => openMenu()?.offsetHeight ?? 0

/** The word "base" in a dialog: the confirmation names branches and folders instead. */
const saysBase = (text: string) => /\bbase\b/i.test(text)

async function noMenuOpen() {
  if (openMenu() !== null) pressKey("Escape")
  await required("the open menu to close", () => one('[role="menu"]') === null, 5000)
}

async function noDialog() {
  if (dialog() !== null) {
    const close =
      one('[data-dialog="operation"] [data-action="operation-close"]') ??
      one('[data-dialog="operation"] [data-action="operation-cancel"]')
    close?.click()
  }
  await required("the dialog to close", () => dialog() === null, 5000)
}

/** Opens `branch`'s "…" menu and waits for what its actions would do. */
async function openRowMenu(branch: string) {
  await noMenuOpen()
  const button = row(branch)?.querySelector<HTMLElement>("[data-row-menu]")
  if (button == null) throw new Error(`the ${branch} row has no menu button`)
  press(button)
  await required(`the menu of ${branch}`, () => openMenu() !== null)
}

const actionsReady = () =>
  all('[role="menu"][data-open] [data-action^="operation-"][data-available]').every(
    (item) => item.dataset["available"] !== ""
  )

/** Picks `action` from `branch`'s menu once the menu knows what each action would do. */
async function fromRowMenu(branch: string, action: string) {
  await openRowMenu(branch)
  await required(`the actions of ${branch} to be asked`, actionsReady)
  const item = openMenuItem(action)
  if (item === null) throw new Error(`the menu of ${branch} has no ${action}`)
  press(item)
}

/** At least this long between pressing an action and letting its preview's answer come. */
const HELD_MS = 450

const px = (value: number) => Math.round(value * 10) / 10

/** The open menu's box as laid out, and how many of its actions are still "Checking…". */
function menuBox() {
  const menu = openMenu()
  const rect = menu?.getBoundingClientRect()
  const actions = all('[role="menu"][data-open] [data-action^="operation-"]')
  return {
    left: px(rect?.left ?? Number.NaN),
    right: px(rect?.right ?? Number.NaN),
    top: px(rect?.top ?? Number.NaN),
    width: px(rect?.width ?? Number.NaN),
    height: menu?.offsetHeight ?? 0,
    items: actions.length,
    checking: actions.filter((item) => item.dataset["available"] === "").length,
  }
}

/** Until the open menu's own animations (its opening scale and fade) have ended. */
async function menuSettled() {
  const animations = openMenu()?.getAnimations() ?? []
  await Promise.race([
    Promise.all(animations.map((animation) => animation.finished.catch(() => undefined))),
    sleep(2000),
  ])
}

/**
 * Opens a menu (`open`) with the answers of its actions held back, measures it once it has
 * opened and while every action still says "Checking…", lets the answers come, and measures
 * it again: the two boxes, for the menu to keep its edges.
 */
async function menuWhileAsked(what: string, open: () => Promise<void>) {
  // A menu that opens before the last menu's previews have left the cache (a moment after it
  // is gone from the page) shows those at once, asking again behind them, and is never seen
  // "Checking…": the right-click menu was, twice in a few dozen runs. Wait for them to go,
  // as for anything the measurement assumes, before opening.
  await noMenuOpen()
  const cachedBefore = cachedPreviews()
  // Not required: if they stay, the measurement below says so (as `timeouts` and `cleared`).
  const cleared = await eventually(
    "the last menu's previews to leave the cache",
    () => cachedPreviews() === 0,
    5000
  )
  const held = holdPreviews()
  try {
    await open()
    await menuSettled()
    // Measured once every action says "Checking…" (as the answers are held, they all do
    // unless an earlier answer was shown), or after 2 s with what there is.
    await eventually(
      `every action of ${what} to say Checking…`,
      () => {
        const box = menuBox()
        return box.items > 0 && box.checking === box.items
      },
      2000
    )
    const asking = menuBox()
    held.release()
    await eventually(`the actions of ${what} to be asked`, actionsReady)
    await sleep(300)
    await menuSettled()
    return { asking, answered: menuBox(), asked: held.asked(), cachedBefore, cleared }
  } finally {
    held.release()
  }
}

/** The previews of branches' menus in the page's cache. */
const cachedPreviews = () =>
  (queries?.getQueryCache().findAll() ?? []).filter((query) =>
    query.queryKey.includes("menu-previews")
  ).length

/** Both boxes the same to a pixel, the first taken while every action was "Checking…". */
function keptItsEdges({
  asking,
  answered,
}: {
  asking: ReturnType<typeof menuBox>
  answered: ReturnType<typeof menuBox>
}) {
  const same = (key: "left" | "right" | "top" | "width") =>
    Math.abs(asking[key] - answered[key]) <= 1
  return (
    asking.items > 0 &&
    asking.checking === asking.items &&
    answered.checking === 0 &&
    asking.items === answered.items &&
    same("left") &&
    same("right") &&
    same("top") &&
    same("width")
  )
}

/**
 * Picks `action` from the open menu with its preview's answer held back, and records the
 * dialog's top edge on every frame from the press until half a second after the answer came:
 * the answer is let through once the dialog has finished coming in, and not before
 * `HELD_MS`. Leaves the dialog open, its preview read.
 */
async function dialogWhileAsked(what: string, action: string) {
  const item = openMenuItem(action)
  if (item === null) throw new Error(`the open menu has no ${action}`)
  const held = holdPreviews()
  const recorder = recordFrames(dialog)
  let heldMs = 0
  try {
    const pressed = performance.now()
    press(item)
    await eventually(
      `the ${what} dialog to come in`,
      () => dialog() !== null && !entering(dialog())
    )
    const left = HELD_MS - (performance.now() - pressed)
    if (left > 0) await sleep(left)
    heldMs = performance.now() - pressed
    held.release()
    await eventually(`the ${what} dialog's preview`, () => dialog()?.dataset["reading"] === "false")
    await sleep(500)
  } finally {
    held.release()
  }
  const recorded = recorder.stop()
  const shown = dialog()
  const allowed = shown === null ? 0 : entranceAllowance(shown)
  const verdict = judgeEntrance(recorded.frames, allowed)
  return {
    verdict,
    report: {
      ...verdict,
      heldMs: px(heldMs),
      transformOrigin: shown === null ? null : getComputedStyle(shown).transformOrigin,
      reducedMotion:
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        document.documentElement.dataset["motion"] === "reduce",
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      ...framesForReport(recorded),
    },
  }
}

/** Waits for the dialog's preview, opens its commands, and reports what it says. */
async function readDialog(what: string) {
  await required(
    `the ${what} dialog's preview`,
    () =>
      one('[data-dialog="operation"] [data-summary]') !== null ||
      one('[data-dialog="operation"] [data-blocker]') !== null
  )
  await required(`the ${what} preview to settle`, () => dialog()?.dataset["reading"] === "false")
  // No commands when nothing would run (a merge predicted to conflict).
  const commandsFold = one('[data-dialog="operation"] [data-fold="commands"]')
  const foldedAtFirst = commandsFold?.dataset["foldOpen"] === "false"
  if (commandsFold !== null) {
    one('[data-dialog="operation"] [data-fold-toggle="commands"]')?.click()
    await eventually(
      "the commands to unfold",
      () => one('[data-dialog="operation"] [data-fold="commands"]')?.dataset["foldOpen"] === "true"
    )
  }
  return {
    title: one("[data-operation-title]")?.textContent ?? "",
    text: dialogText(),
    steps: all("[data-dialog='operation'] [data-step-display]").map(
      (element) => element.textContent
    ),
    blockers: all("[data-dialog='operation'] [data-blocker]").map((element) => element.textContent),
    warnings: all("[data-dialog='operation'] [data-warning]").map((element) => element.textContent),
    conflicts: all("[data-dialog='operation'] [data-conflict]").map(
      (element) => element.dataset["conflict"] ?? ""
    ),
    confirmEnabled:
      one('[data-dialog="operation"] [data-action="operation-confirm"]')?.hasAttribute(
        "disabled"
      ) === false,
    foldedAtFirst,
  }
}

/** Presses the dialog's yes and waits for the pill saying it was done. */
async function confirmAndWaitDone(what: string, pillText: string): Promise<boolean> {
  one('[data-dialog="operation"] [data-action="operation-confirm"]')?.click()
  return eventually(
    `${what} to be done`,
    () => dialog() === null && pill()?.textContent.includes(pillText) === true,
    60_000
  )
}

async function goToRepository(router: AnyRouter, id: number) {
  await within(
    "the navigation to the repository",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(id) } }),
    UI_MS
  )
  await required("the branch list", () => one("[data-branch-row]") !== null)
}

async function appPhase(
  router: AnyRouter,
  args: OperationsArgs,
  app: number,
  checks: Checks,
  report: Report,
  copied: Array<string>
) {
  await goToRepository(router, app)
  log("app: rows")
  await required("main to show how far behind it is", () => rowData("main", "pushPull") === "0,2")
  checks["mergedByAMergeCommitReadsMerged"] =
    rowData("feat/merged", "merged") === "true" &&
    rowData("feat/merged", "mergedBy") === "base" &&
    row("feat/merged")?.querySelector("[data-against-base]") !== null
  checks["aJustCreatedBranchIsNotMerged"] =
    rowData("fresh", "merged") === "false" &&
    row("fresh")?.querySelector("[data-against-base]") === null
  checks["upstreamCountsShowOnlyWhenApart"] =
    rowData("feat/clean", "pushPull") === "1,0" &&
    rowData("feat/behind", "pushPull") === "0,1" &&
    rowData("feat/merged", "pushPull") === "" &&
    row("feat/merged")?.querySelector("[data-push-pull-mark]") === null
  // Made from origin/main: its upstream is the base, so no "1 to push" on the row.
  checks["aBranchNotPushedYetShowsNoUpstreamCounts"] =
    rowData("feat/new", "ownUpstream") === "false" &&
    rowData("feat/new", "pushPull") === "" &&
    row("feat/new")?.querySelector("[data-push-pull-mark]") === null
  checks["noPullRequestBitsWithoutGitHub"] =
    one("[data-pull-request]") === null && one("[data-pull-requests-problem]") === null
  report["appRows"] = Object.fromEntries(
    all("[data-branch-row]").map((element) => [
      element.dataset["branchRow"],
      `${element.dataset["merged"] ?? ""}|${element.dataset["pushPull"] ?? ""}`,
    ])
  )

  log("app: fetch")
  const fetchButton = one('[data-action="fetch"]')
  if (fetchButton === null) throw new Error("the top bar has no Fetch")
  // The sample was fetched when it was made: the time is known once it was read.
  await eventually("the last fetch time", () => (fetchButton.dataset["lastFetched"] ?? "") !== "")
  const before = Number(fetchButton.dataset["lastFetched"] ?? "0")
  hover(fetchButton)
  checks["fetchSaysWhenItLastRan"] =
    before > 0 &&
    (await eventually(
      "the Fetch tooltip",
      () => one("[data-fetch-tooltip]")?.textContent.includes("Last fetched") === true
    ))
  leave(fetchButton)
  press(fetchButton)
  checks["fetchRunsAtOnceAndSaysSo"] = await eventually(
    "the fetch to be done",
    () => pill()?.textContent.includes("Fetched every remote") === true && dialog() === null,
    60_000
  )
  checks["fetchBringsWhatIsNew"] = await eventually(
    "main to be 3 behind after the fetch",
    () => rowData("main", "pushPull") === "0,3"
  )
  checks["fetchTimeMoves"] = await eventually(
    "the last fetch time to move",
    () => Number(one('[data-action="fetch"]')?.dataset["lastFetched"] ?? "0") > before
  )

  log("app: the menu of a branch, its answers held back")
  const rowMenu = await menuWhileAsked("feat/conflict's menu", () => openRowMenu("feat/conflict"))
  report["menu"] = rowMenu
  await required("the actions of feat/conflict to be asked", actionsReady)
  // Off GitHub there is no "Open pull request…": three actions.
  checks["menuHoldsStillWhenTheAnswersCome"] =
    rowMenu.asking.items === 3 &&
    rowMenu.answered.items === 3 &&
    Math.abs(rowMenu.asking.height - rowMenu.answered.height) < 1 &&
    Math.abs(menuHeight() - rowMenu.answered.height) < 1
  checks["menuKeepsItsEdgesWhenTheAnswersCome"] = keptItsEdges(rowMenu)
  checks["noPullRequestActionOffGitHub"] = openMenuItem("operation-openPullRequest") === null
  const item = (action: string) => openMenuItem(action)
  const detail = (action: string) =>
    item(action)?.querySelector("[data-action-detail]")?.textContent ?? ""
  report["conflictMenu"] = Object.fromEntries(
    ["pull", "push", "merge", "openPullRequest"].map((kind) => [
      kind,
      `${item(`operation-${kind}`)?.dataset["available"] ?? ""}: ${detail(`operation-${kind}`)}`,
    ])
  )
  checks["mergeNamesTheBranchItGoesInto"] =
    item("operation-merge")?.textContent.includes("Merge into main…") === true
  checks["unavailableActionsSayWhy"] =
    item("operation-merge")?.dataset["available"] === "false" &&
    /conflict/.test(detail("operation-merge")) &&
    item("operation-pull")?.dataset["available"] === "false" &&
    /diverged/.test(detail("operation-pull")) &&
    item("operation-push")?.dataset["available"] === "true"
  const merge = item("operation-merge")
  if (merge !== null) press(merge)
  const conflict = await readDialog("conflicting merge")
  report["conflictDialog"] = conflict
  checks["predictedConflictsAreListedAndTheMergeCannotRun"] =
    conflict.title === `Merge feat/conflict into main, in ${args.appFolder}` &&
    conflict.conflicts.includes(args.conflictFile) &&
    conflict.blockers.length > 0 &&
    !conflict.confirmEnabled
  await noDialog()

  log("app: the right-click menu of a branch, its answers held back")
  const contextMenu = await menuWhileAsked("feat/conflict's right-click menu", async () => {
    await noMenuOpen()
    const target = row("feat/conflict")
    if (target === null) throw new Error("no feat/conflict row")
    rightClick(target)
    await required("the right-click menu of feat/conflict", () => openMenu() !== null)
  })
  report["contextMenu"] = contextMenu
  checks["rightClickMenuKeepsItsEdgesWhenTheAnswersCome"] = keptItsEdges(contextMenu)
  await noMenuOpen()

  log("app: pull main, in its folder")
  await fromRowMenu("main", "operation-pull")
  const pullMain = await readDialog("pull")
  report["pullMain"] = pullMain
  checks["commandsAreAFoldAway"] = pullMain.foldedAtFirst
  checks["pullNamesBranchAndFolder"] =
    pullMain.title === `Pull main, in ${args.appFolder}` && !saysBase(pullMain.text)
  checks["pullFastForwardsInTheFolder"] =
    pullMain.confirmEnabled &&
    pullMain.steps.some((display) => display.includes("merge --ff-only")) &&
    (await confirmAndWaitDone("pulling main", "main moved forward to origin/main")) &&
    (await eventually("main to be even", () => rowData("main", "pushPull") === ""))

  log("app: pull a branch checked out nowhere")
  await fromRowMenu("feat/behind", "operation-pull")
  const pullBehind = await readDialog("pull")
  checks["pullMovesABranchCheckedOutNowhere"] =
    pullBehind.steps.some((display) => display.includes("--no-write-fetch-head .")) &&
    (await confirmAndWaitDone("pulling feat/behind", "feat/behind moved forward")) &&
    (await eventually("feat/behind to be even", () => rowData("feat/behind", "pushPull") === ""))

  log("app: a pull with uncommitted changes in its way, keeping them")
  await openRowMenu("feat/keep")
  await required("the actions of feat/keep to be asked", actionsReady)
  const keepItem = openMenuItem("operation-pull")
  report["keepMenu"] =
    `${keepItem?.dataset["available"] ?? ""}: ${keepItem?.querySelector("[data-action-detail]")?.textContent ?? ""}`
  checks["aPullItsChangesStandInTheWayOfStaysOfferedInTheMenu"] =
    keepItem?.dataset["available"] === "true" &&
    keepItem.querySelector("[data-action-detail]")?.textContent === "Can keep your changes and pull"
  if (keepItem !== null) press(keepItem)
  await required("the offer to keep the changes", () => one("[data-keep-changes]") !== null)
  const keepPull = await readDialog("pull keeping changes")
  report["keepPull"] = keepPull
  const keepButton = () => one('[data-dialog="operation"] [data-action="operation-keep-changes"]')
  checks["aPullTheChangesStandInTheWayOfOffersToKeepThem"] =
    keepPull.title === `Pull feat/keep, in ${args.keepFolder}` &&
    keepPull.blockers.some((line) =>
      line.includes(`would overwrite uncommitted changes to ${args.keepFile}`)
    ) &&
    one('[data-keep-changes="available"]') !== null &&
    one(`[data-keep-file="${attr(args.keepFile)}"]`) !== null &&
    keepPull.steps.some((display) => display.includes("merge --ff-only --no-squash --autostash")) &&
    one('[data-dialog="operation"] [data-action="operation-confirm"]') === null &&
    keepButton()?.hasAttribute("disabled") === false
  // The change is staged: offered all the same, with a warning that it comes back unstaged.
  checks["stagedChangesAreKeptWithAWarning"] =
    one("[data-keep-warning]")?.textContent.includes(`${args.keepFile} has staged changes`) ===
      true && keepButton()?.hasAttribute("disabled") === false
  keepButton()?.click()
  checks["keepingChangesPullsAndPutsThemBack"] =
    (await eventually(
      "pulling feat/keep, keeping the changes, to be done",
      () =>
        dialog() === null &&
        pill()?.textContent.includes("your uncommitted changes were put back") === true,
      60_000
    )) && (await eventually("feat/keep to be even", () => rowData("feat/keep", "pushPull") === ""))

  log("app: uncommitted changes that would conflict are not kept")
  await fromRowMenu("feat/keep-clash", "operation-pull")
  await required("the offer to keep the changes", () => one("[data-keep-changes]") !== null)
  const clash = await readDialog("pull with changes that would conflict")
  report["keepClash"] = clash
  checks["changesThatWouldConflictAreNotKept"] =
    one('[data-keep-changes="unavailable"]') !== null &&
    one(`[data-keep-changes] [data-conflict="${attr(args.keepFile)}"]`) !== null &&
    all("[data-keep-blocker]").some((line) => line.textContent.includes("would conflict")) &&
    keepButton()?.hasAttribute("disabled") === true
  await noDialog()

  log("app: push")
  await fromRowMenu("feat/clean", "operation-push")
  const push = await readDialog("push")
  report["push"] = push
  checks["pushSendsWhatIsNotPushed"] =
    push.title === "Push feat/clean to origin/feat/clean" &&
    push.steps.length === 1 &&
    push.steps.every((display) => !display.includes("--force")) &&
    (await confirmAndWaitDone("pushing feat/clean", "Pushed feat/clean")) &&
    (await eventually("feat/clean to be even", () => rowData("feat/clean", "pushPull") === ""))

  log("app: the first push of a branch made from origin/main")
  await fromRowMenu("feat/new", "operation-push")
  const first = await readDialog("first push")
  report["firstPush"] = first
  checks["aFirstPushSaysWhatTheBranchWillFollow"] =
    first.title === "Push feat/new to origin/feat/new" &&
    first.text.includes(
      "feat/new follows origin/main now; after this push it follows origin/feat/new"
    ) &&
    first.steps.some((display) =>
      display.includes("--set-upstream origin refs/heads/feat/new:refs/heads/feat/new")
    )
  checks["aFirstPushMakesTheBranchFollowItsOwnName"] =
    (await confirmAndWaitDone("pushing feat/new", "Pushed feat/new")) &&
    (await eventually(
      "feat/new to follow its own name",
      () => rowData("feat/new", "ownUpstream") === "true"
    ))

  log("app: merge, its preview held back, then push main")
  await openRowMenu("feat/clean")
  await required("the actions of feat/clean to be asked", actionsReady)
  const mergeOpening = await dialogWhileAsked("merge", "operation-merge")
  report["mergeDialogFrames"] = mergeOpening.report
  checks["mergeDialogTopHoldsStill"] = mergeOpening.verdict.holds
  const mergeClean = await readDialog("merge")
  report["merge"] = mergeClean
  checks["mergeConfirmationNamesBranchAndFolderNeverBase"] =
    mergeClean.title === `Merge feat/clean into main, in ${args.appFolder}` &&
    mergeClean.text.includes("with a merge commit") &&
    !saysBase(mergeClean.text)
  checks["mergeRuns"] = await confirmAndWaitDone(
    "merging feat/clean",
    "Merged feat/clean into main"
  )
  await required("main to have something to push", () =>
    /^[1-9]\d*,0$/.test(rowData("main", "pushPull") ?? "")
  )
  await fromRowMenu("main", "operation-push")
  await readDialog("push main")
  checks["aMergedBranchReadsMergedOnceItsMergeIsPushed"] =
    (await confirmAndWaitDone("pushing main", "Pushed main")) &&
    (await eventually(
      "feat/clean to read merged",
      () =>
        rowData("feat/clean", "merged") === "true" && rowData("feat/clean", "mergedBy") === "base"
    ))

  log("app: a push that cannot sign in")
  await fromRowMenu("feat/creds", "operation-push")
  await readDialog("push without credentials")
  one('[data-dialog="operation"] [data-action="operation-confirm"]')?.click()
  await required(
    "the push to fail",
    () => one('[data-dialog="operation"] [data-outcome="failed"]') !== null,
    60_000
  )
  const failed = dialogText()
  report["signIn"] = failed
  checks["aFailureStaysWithGitsWords"] =
    dialog()?.dataset["phase"] === "ended" &&
    one("[data-run-details]")?.textContent.includes("terminal prompts disabled") === true
  checks["lackingCredentialsSaysToRunTheCommandInATerminal"] =
    failed.includes("Run the command below once in a terminal, then try again") &&
    one("[data-sign-in-display]")?.textContent.startsWith("git push ") === true
  one('[data-action="copy-sign-in"]')?.click()
  checks["theSignInCommandCopiesWithItsFolder"] = await eventually(
    "the command copied",
    () =>
      copied.at(-1)?.startsWith(`cd ${args.app} && git push `) === true ||
      copied.at(-1)?.startsWith(`cd '${args.app}' && git push `) === true
  )
  one('[data-action="copy-words"]')?.click()
  checks["gitsWordsCopy"] = await eventually(
    "git's words copied",
    () => copied.at(-1)?.includes("terminal prompts disabled") === true
  )
  checks["noWholePathInTheDialog"] = !failed.includes(args.app)
  await noDialog()

  log("app: cancelling a push")
  await fromRowMenu("feat/slow", "operation-push")
  await readDialog("slow push")
  one('[data-dialog="operation"] [data-action="operation-confirm"]')?.click()
  await required(
    "Cancel while it runs",
    () => one('[data-dialog="operation"] [data-action="operation-stop"]') !== null
  )
  checks["outputIsAFoldAwayWhileRunning"] = await eventually(
    "the output's last line",
    () =>
      one('[data-dialog="operation"] [data-fold="output"]')?.dataset["foldOpen"] === "false" &&
      one("[data-fold-summary]")?.textContent.includes("waiting for the remote") === true
  )
  one('[data-dialog="operation"] [data-action="operation-stop"]')?.click()
  checks["cancelStopsANetworkStep"] = await eventually(
    "the push to stop",
    () => one('[data-dialog="operation"] [data-outcome="cancelled"]') !== null,
    20_000
  )
  await noDialog()

  log("app: what diverged")
  await openRowMenu("feat/diverged")
  await required("the actions of feat/diverged", actionsReady)
  checks["divergedCanNeitherPullNorPush"] =
    openMenuItem("operation-pull")?.dataset["available"] === "false" &&
    openMenuItem("operation-push")?.dataset["available"] === "false"
  await noMenuOpen()
}

async function hubPhase(
  router: AnyRouter,
  queryClient: QueryClient,
  args: OperationsArgs,
  hub: number,
  checks: Checks,
  report: Report,
  copied: Array<string>
) {
  await goToRepository(router, hub)
  log("hub: pull requests on the rows")
  const mark = (branch: string) => row(branch)?.querySelector<HTMLElement>("[data-pull-request]")
  await required("the pull request marks", () => mark("feat/open-pr") != null)
  report["hubRows"] = Object.fromEntries(
    all("[data-branch-row]").map((element) => [
      element.dataset["branchRow"],
      `${element.dataset["merged"] ?? ""}|${element.dataset["mergedBy"] ?? ""}|${
        element.querySelector<HTMLElement>("[data-pull-request]")?.dataset["pullRequestState"] ?? ""
      }`,
    ])
  )
  checks["anOpenPullRequestShowsOnItsRow"] =
    mark("feat/open-pr")?.dataset["pullRequest"] === String(args.pullRequests.open) &&
    mark("feat/open-pr")?.dataset["pullRequestState"] === "open"
  checks["aMergedPullRequestReadsMerged"] =
    mark("feat/pr-merged")?.dataset["pullRequestState"] === "merged" &&
    rowData("feat/pr-merged", "merged") === "true" &&
    rowData("feat/pr-merged", "mergedBy") === "pullRequest" &&
    row("feat/pr-merged")?.querySelector("[data-against-base]") !== null
  checks["aBranchMovedAfterItsMergedPullRequestIsNotMerged"] =
    mark("feat/pr-moved")?.dataset["pullRequestState"] === "merged" &&
    rowData("feat/pr-moved", "merged") === "false"
  checks["noProblemWhenPullRequestsWereRead"] = one("[data-pull-requests-problem]") === null

  log("hub: pull requests are not read again on every refresh")
  const readAt = () =>
    queryClient.getQueryData<RepositoryPullRequests>(queryKeys.pullRequests(localRepo(hub)))?.readAt
  const firstRead = readAt()
  for (let round = 0; round < 3; round += 1) {
    await queryClient.refetchQueries({ queryKey: queryKeys.overview(localRepo(hub)) })
    window.dispatchEvent(new Event("focus"))
    await sleep(300)
  }
  checks["pullRequestsAreNotReadOnEveryRefresh"] = firstRead !== undefined && readAt() === firstRead

  log("hub: an open pull request")
  await openRowMenu("feat/open-pr")
  checks["anOpenPullRequestIsOpenedNotOpenedTwice"] =
    openMenuItem("pull-request-open") !== null &&
    openMenuItem("pull-request-copy-link") !== null &&
    openMenuItem("operation-openPullRequest") === null
  const copyLink = openMenuItem("pull-request-copy-link")
  if (copyLink !== null) press(copyLink)
  checks["copyLinkCopiesTheAddress"] = await eventually(
    "the link copied",
    () => copied.at(-1) === `https://github.com/acme/hub/pull/${args.pullRequests.open}`
  )
  await openRowMenu("feat/open-pr")
  const openItem = openMenuItem("pull-request-open")
  if (openItem !== null) press(openItem)
  checks["openOnGitHubOpensIt"] = await eventually(
    "the pull request opened",
    () => pill()?.textContent.includes(`Opened #${args.pullRequests.open} on GitHub`) === true
  )
  const merged = mark("feat/pr-merged")
  if (merged != null) press(merged)
  checks["thePullRequestMarkOpensIt"] = await eventually(
    "the merged pull request opened",
    () => pill()?.textContent.includes(`Opened #${args.pullRequests.merged} on GitHub`) === true
  )

  log("hub: opening a pull request, its preview held back")
  await openRowMenu("feat/ready")
  await required("the actions of feat/ready to be asked", actionsReady)
  const pullRequestOpening = await dialogWhileAsked("pull request", "operation-openPullRequest")
  report["pullRequestDialogFrames"] = pullRequestOpening.report
  checks["pullRequestDialogTopHoldsStill"] = pullRequestOpening.verdict.holds
  // The form as its preview filled it in, not what stands in for it while it is read.
  await required(
    "the form",
    () => one("[data-pull-request-form]") !== null && dialog()?.dataset["reading"] === "false"
  )
  const title = one('[data-field="title"]')
  const body = one('[data-field="body"]')
  checks["theFormStartsFromTheLastCommit"] =
    title instanceof HTMLInputElement && title.value === "Add the ready feature"
  if (title instanceof HTMLInputElement) typeInto(title, "Ready, for review")
  if (body instanceof HTMLTextAreaElement) typeInto(body, args.body)
  checks["theCommandFollowsTheForm"] = await eventually("the preview of the edited form", () =>
    all("[data-dialog='operation'] [data-step-display]").some((element) =>
      element.textContent.includes("'--title=Ready, for review'")
    )
  )
  const ready = await readDialog("pull request")
  report["pullRequest"] = ready
  checks["openingAPullRequestPushesFirst"] =
    ready.steps.length === 2 &&
    ready.steps[0]?.startsWith("git push ") === true &&
    ready.steps[1]?.startsWith("gh pr create ") === true &&
    !saysBase(ready.text.replace(/--base=/g, ""))
  checks["aPullRequestOpens"] = await confirmAndWaitDone(
    "opening the pull request",
    `Opened pull request #${args.pullRequests.created}`
  )
  checks["itsMarkShowsAfterwards"] = await eventually(
    "the new pull request's mark",
    () => mark("feat/ready")?.dataset["pullRequest"] === String(args.pullRequests.created)
  )

  log("hub: a fetch that fails")
  one('[data-action="fetch"]')?.click()
  await required(
    "the failed fetch's dialog",
    () => one('[data-dialog="operation"] [data-outcome="failed"]') !== null,
    60_000
  )
  report["failedFetch"] = one("[data-run-details]")?.textContent ?? ""
  checks["aFailedFetchShowsGitsWords"] =
    one("[data-run-details]")?.textContent.includes("not allowed") === true
  await noDialog()

  log("hub: the branch page")
  await within(
    "the navigation to the branch page",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(hub) },
      search: { branch: "feat/open-pr" },
    }),
    UI_MS
  )
  await required("the branch page", () => one('[data-state="ready"]') !== null)
  checks["theBranchPageShowsThePullRequest"] = await eventually(
    "the branch page's mark",
    () =>
      one(`[data-top-bar] [data-pull-request="${args.pullRequests.open}"]`) !== null ||
      one(`[data-pull-request="${args.pullRequests.open}"]`) !== null
  )
  const pageMenu = one("[data-top-bar] [data-row-menu]")
  const branchPageMenu = await menuWhileAsked("the branch page's menu", async () => {
    if (pageMenu !== null) press(pageMenu)
    await required("the branch page's menu", () => openMenu() !== null)
  })
  report["branchPageMenu"] = branchPageMenu
  checks["branchPageMenuKeepsItsEdgesWhenTheAnswersCome"] = keptItsEdges(branchPageMenu)
  checks["theBranchPageMenuHasTheActions"] = await eventually(
    "the branch page's actions",
    () => openMenuItem("operation-pull") !== null && openMenuItem("pull-request-open") !== null
  )
  await noMenuOpen()
}

/** Types into a field so that React sees it. */
function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.focus()
  input.select()
  // Deprecated, but the one way for a script to type with real input events.
  document.execCommand("insertText", false, value)
  if (input.value !== value) {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }
}

/**
 * The self-test of the operations on screen, against bench/make-operations-sample.mjs:
 * fetch, pull, push, merge and pull requests through the menus and dialogs a person uses,
 * with a fake gh chosen in Settings. Never writes the real clipboard; opens no browser.
 */
export async function runOperationsCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: OperationsArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "operations", visibility: document.visibilityState, checks }
  step = "starting"
  timeouts = []
  queries = queryClient
  const copied: Array<string> = []
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  const run = async () => {
    log("choosing the fake gh")
    const tools = await ask("choosing gh", backend.toolPathSet("gh", args.gh))
    checks["theFakeGhIsUsable"] = tools.gh.path === args.gh && tools.gh.problem === null
    const app = (await ask("adding app", backend.repoAdd(args.app))).repository.id
    const hub = (await ask("adding hub", backend.repoAdd(args.hub))).repository.id
    await appPhase(router, args, app, checks, report, copied)
    await hubPhase(router, queryClient, args, hub, checks, report, copied)
  }
  try {
    await judgeRun({
      report,
      checks,
      decidedAt,
      step: () => step,
      run,
      what: "the operations check to finish",
      limitMs: RUN_MS,
    })
  } finally {
    replaceClipboard(undefined)
  }
  if (timeouts.length > 0) report["timeouts"] = timeouts
  return report
}
