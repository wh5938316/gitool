import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, mustBeDrawn, trackedChecks } from "@/bench/frames"
import { entering, holdMachineAsks } from "@/bench/hold-still"
import { nextFrame } from "@/bench/measure"
import { key, press } from "@/bench/pointer"
import { pollUntil, seconds, sleep, within } from "@/bench/wait"
import * as dispatch from "@/features/machines/dispatch"
import { parentOf, startFolder } from "@/features/machines/folders"
import { thereOf } from "@/features/machines/list"
import { type There, machineRepo } from "@/features/machines/where"
import { queryKeys } from "@/features/repos/query"
import { backend } from "@/lib/backend"
import type { MachineStatus } from "@/lib/bindings/MachineStatus"
import type { Repository } from "@/lib/bindings/Repository"

/**
 * The `machines` self-test: other machines on screen, against bench/machines-selftest.mjs's
 * synthetic ones (helpers of this build in temporary folders, started as tests start them;
 * never ssh): `alpha` and `beta` with a helper each, `gamma` with none. One repository
 * (bench/make-machines-sample.mjs) is registered on this Mac and on alpha alike, each as its
 * own repository 1.
 *
 * Without machines the sidebar has no switcher. Settings › Machines: what the form refuses,
 * adding the three; the switcher and its states; registering the repository on alpha in the
 * sidebar's dialog; alpha's pages: no entry that changes a repository, Uncommitted only looked
 * at, sessions named in plain words with no "open" and no resume command to copy; a note
 * written on alpha stays alpha's and one on this Mac stays this Mac's; archiving on alpha moves
 * nothing of this Mac's or beta's; a change in the folder reaches alpha's open page; alpha's
 * helper killed (the runner, `machines-cue kill-alpha`): down, then connected again, its pages
 * read again; gamma's card; the details drawer; editing and removing a machine.
 */
export type MachinesArgs = {
  /** The shared repository (canonical), under the temporary folder. */
  repo: string
  branch: string
  changed: string
  untracked: string
  session: string
  sessionTitle: string
  home: string
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const PHASE_MS = 360_000
const WAIT_MS = 15_000
/** Connecting a helper: started, its welcome, its first answers. */
const CONNECT_MS = 30_000
/** A change from outside: the helper's watcher, its report, the page's reads. */
const OUTSIDE_MS = 20_000
/** Down and back: the first retry comes after a short pause. */
const BACK_MS = 45_000

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`machines +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

/** Asks bench/machines-selftest.mjs to change something from outside. */
async function cue(name: string) {
  await backend.selftestLog(`machines-cue ${name}`)
  await sleep(500)
}

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const attr = (value: string) => CSS.escape(value)

async function waitFor(what: string, condition: () => Promise<boolean> | boolean, ms = WAIT_MS) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

/** `condition` within `ms`, as a check's outcome rather than a stop. */
const eventually = (condition: () => Promise<boolean> | boolean, ms = WAIT_MS) =>
  pollUntil(condition, ms)

async function element(what: string, selector: string, ms = WAIT_MS): Promise<HTMLElement> {
  await waitFor(what, () => one(selector) !== null, ms)
  const found = one(selector)
  if (found === null) throw new Error(`${what} went away`)
  return found
}

async function frames(count = 3) {
  await mustBeDrawn()
  for (let frame = 0; frame < count; frame += 1)
    await within("an animation frame", nextFrame(), 5000)
}

/** Closes whatever popup is open, by Escape, and waits for it to go. */
async function closePopups() {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const open = one(
      "[role=menu][data-open], [role=listbox], [data-slot=tooltip-content], [data-slot=hover-card-content], [role=dialog], [role=alertdialog], [data-drawer]"
    )
    if (open === null) return
    key("Escape", open)
    await sleep(200)
  }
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

async function field(
  what: string,
  selector: string
): Promise<HTMLInputElement | HTMLTextAreaElement> {
  const found = await element(what, selector)
  if (found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement) return found
  throw new Error(`${what} is not a text field`)
}

/**
 * Where Settings' "Add a machine" fold is against the machines' card, in px from the card's
 * left edge (its border's outer edge): the toggle's box, the first field, and the panel.
 */
function addFoldEdges(): { toggle: number; field: number; panel: number } | undefined {
  const card = one("[data-machine-settings]")
  const toggle = one("[data-machine-add] [data-fold-toggle]")
  const input = one('[data-machine-add] [data-machine-field="target"] input')
  const panel = one("[data-machine-add] [data-fold-panel]")
  if (card === null || toggle === null || input === null || panel === null) return undefined
  const left = card.getBoundingClientRect().left
  const from = (box: HTMLElement) => Number((box.getBoundingClientRect().left - left).toFixed(2))
  return { toggle: from(toggle), field: from(input), panel: from(panel) }
}
const flush = (seen: ReturnType<typeof addFoldEdges>) =>
  seen !== undefined &&
  Math.abs(seen.toggle) <= 0.5 &&
  Math.abs(seen.field) <= 0.5 &&
  seen.panel <= -3

/**
 * How long the menus closed a moment ago stay in the page (Base UI takes one away once its
 * closing animations have ended), and what those animations were doing when it was first seen
 * closed: why a closed menu was still there seconds later.
 */
async function closedMenuStay(ms = 10_000) {
  const started = performance.now()
  await frames(1)
  const closed = all("[role=menu]:not([data-open])")
  const animations = closed.flatMap((menu) =>
    menu.getAnimations().map((animation) => ({
      name: animation instanceof CSSAnimation ? animation.animationName : animation.id,
      state: animation.playState,
      at: Number(animation.currentTime ?? Number.NaN),
    }))
  )
  const gone = await pollUntil(() => closed.every((menu) => !menu.isConnected), ms)
  return { closed: closed.length, animations, gone, ms: Math.round(performance.now() - started) }
}

/** The open menu's actions, in order. */
const menuActions = () =>
  all("[role=menu][data-open] [data-action]").map((item) => item.dataset["action"] ?? "")

/** The list of machines as the backend has it now, by name. */
async function machinesByName(): Promise<Map<string, MachineStatus>> {
  const list = await backend.machineList()
  return new Map(list.machines.map((status) => [status.entry.name, status]))
}

async function connected(name: string, ms = CONNECT_MS): Promise<There> {
  const found: { there?: There } = {}
  await waitFor(
    `${name} to be connected`,
    async () => {
      const status = (await machinesByName()).get(name)
      const there = status?.state.state === "connected" ? thereOf(status) : null
      if (there !== null) found.there = there
      return there !== null
    },
    ms
  )
  if (found.there === undefined) throw new Error(`${name} is not connected`)
  return found.there
}

async function idOf(name: string): Promise<string> {
  const status = (await machinesByName()).get(name)
  if (status === undefined) throw new Error(`${name} is not in the list`)
  return status.entry.id
}

/** Fills the "Add a machine" form and submits it. */
async function submitMachine(target: string, helperDir = "") {
  typeInto(
    await field("the target", '[data-machine-add] [data-machine-field="target"] input'),
    target
  )
  typeInto(
    await field("the helper folder", '[data-machine-add] [data-machine-field="helperDir"] input'),
    helperDir
  )
  await frames(1)
  press(await element("Add", '[data-machine-add] [data-action="machine-add"]'))
}

/** Chooses `option` (`here` or a machine's name) in the sidebar's switcher. */
async function choose(option: string) {
  press(await element("the switcher", "[data-machine-switcher] [data-machine-select]"))
  press(
    await element(
      `${option} in the switcher`,
      `${OPEN_LIST} [data-machine-option="${attr(option)}"]`
    )
  )
  // The select's list stays in the page while closed: closed is its open mark gone.
  await waitFor("the switcher to close", () => one(OPEN_LIST) === null, 5000)
  await element(`${option} chosen`, `[data-machine-select="${attr(option)}"]`)
}

/** The select's list while it is open (Base UI keeps it in the page while closed). */
const OPEN_LIST = '[data-slot="select-content"][data-open]'

const ADD_DIALOG = '[data-dialog="add-on-machine"]'
const BROWSER = `${ADD_DIALOG} [data-folder-browser]`

/** The folder the add dialog shows, once it is read (it is not while placeholders show). */
async function folderShown(what: string, ms = WAIT_MS): Promise<string> {
  await waitFor(what, () => one(`${BROWSER}[data-reading="false"]`) !== null, ms)
  return one(BROWSER)?.dataset["folderAt"] ?? ""
}

const tenth = (value: number) => Math.round(value * 10) / 10

/** The add dialog's edges and its list's, as drawn, to a tenth of a pixel. */
function addDialogEdges() {
  const dialog = one(ADD_DIALOG)
  const list = one(`${ADD_DIALOG} [data-folder-list]`)
  if (dialog === null || list === null) return undefined
  const box = dialog.getBoundingClientRect()
  const inner = list.getBoundingClientRect()
  return {
    top: tenth(box.top),
    left: tenth(box.left),
    width: tenth(box.width),
    height: tenth(box.height),
    listTop: tenth(inner.top),
    listHeight: tenth(inner.height),
  }
}
type Edges = NonNullable<ReturnType<typeof addDialogEdges>>
const EDGES = ["top", "left", "width", "height", "listTop", "listHeight"] as const
const sameEdges = (a: Edges | undefined, b: Edges | undefined) =>
  a !== undefined && b !== undefined && EDGES.every((edge) => Math.abs(a[edge] - b[edge]) <= 0.5)

const folderRows = () =>
  all(`${ADD_DIALOG} [data-folder-row]`).map((row) => ({
    name: row.dataset["folderRow"] ?? "",
    repository: row.dataset["folderRepository"] === "true",
  }))

const addButton = () => one(`${ADD_DIALOG} [data-action="add-on-machine"]`)
const addIsOff = () => {
  const button = addButton()
  return button instanceof HTMLButtonElement && button.disabled
}
const whyNot = () => one(`${ADD_DIALOG} [data-add-why]`)?.textContent.trim() ?? ""
/** The Add button and the line beside it, for the report. */
const addState = () => ({ off: addIsOff(), why: whyNot() })

/**
 * A folder of alpha's named by what it is to this test, for the report: the sample's paths
 * are a temporary folder's, not put in it whole.
 */
function placeOf(path: string | null, args: MachinesArgs): string {
  if (path === null || path === "") return "none"
  const sample = parentOf(args.repo) ?? "/"
  if (path === args.repo) return "the repository"
  if (path === sample) return "the repository's folder"
  if (path === args.home) return "home"
  if (args.home.startsWith(`${path}/`)) return "above home"
  if (path.startsWith(`${sample}/`))
    return `in the repository's folder: ${path.slice(sample.length + 1)}`
  return "elsewhere"
}

/**
 * Registers the sample's repository on alpha in the sidebar's dialog, going through alpha's
 * folders: from the helper's home folder (nothing in it but hidden ones) up to the temporary
 * folder, into the sample, into the repository, Add. Going up, the answer is held back until
 * the placeholders have been measured: the dialog and its list keep their edges through it.
 */
async function chooseTheRepositoryOnAlpha(args: MachinesArgs, checks: Checks, report: Report) {
  press(await element("the add button", '[data-action="add-repository"]'))
  await element("the dialog", ADD_DIALOG)
  await waitFor("the dialog to come in", () => !entering(one(ADD_DIALOG)))
  const home = await folderShown("alpha's home folder", CONNECT_MS)
  checks["startsAtHomeWhereOnlyHiddenFoldersAre"] =
    home === args.home && one(`${ADD_DIALOG} [data-folder-empty]`) !== null
  // Home is a folder like any other that is not a repository: Add is off and says why.
  const atHome = addState()
  await frames(2)
  const atRest = addDialogEdges()
  const held = holdMachineAsks("folders")
  let reading: Edges | undefined
  let placeholders = 0
  try {
    press(await element("the enclosing folder button", `${ADD_DIALOG} [data-action="folder-up"]`))
    await waitFor(
      "the placeholders",
      () =>
        one(`${BROWSER}[data-reading="true"]`) !== null &&
        one(`${ADD_DIALOG} [data-folder-placeholder]`) !== null,
      5000
    )
    await frames(2)
    reading = addDialogEdges()
    placeholders = all(`${ADD_DIALOG} [data-folder-placeholder]`).length
  } finally {
    held.release()
  }
  const above = await folderShown("the folder above home")
  await frames(2)
  const answered = addDialogEdges()
  report["addDialogEdges"] = { atRest, reading, answered, placeholders, asked: held.asked() }
  checks["wentUpToTheFolderAboveHome"] = args.home.startsWith(`${above}/`)
  checks["addDialogHoldsStillWhileAFolderIsRead"] =
    held.asked() >= 1 &&
    placeholders > 0 &&
    sameEdges(atRest, reading) &&
    sameEdges(reading, answered)
  // Control: a list as high as what it holds makes the same reading see the dialog move.
  checks["addDialogControlSeesAListThatFollowsItsRows"] = (() => {
    const list = one(`${ADD_DIALOG} [data-folder-list]`)
    if (list === null) return false
    list.style.height = "auto"
    const grown = addDialogEdges()
    list.style.height = ""
    return !sameEdges(answered, grown)
  })()

  press(await element("the sample's folder", `${ADD_DIALOG} [data-folder-row="sample"]`))
  const sample = await folderShown("the sample's folder")
  const rows = folderRows()
  report["sampleFolderRows"] = rows
  // A plain folder and the repository; the hidden folder and the file are not listed.
  checks["onlyFoldersListedAndTheRepositoryMarked"] =
    JSON.stringify(rows) ===
    JSON.stringify([
      { name: "scratch", repository: false },
      { name: "shared", repository: true },
    ])
  const inSample = addState()
  checks["addIsOffOutsideARepositoryAndSaysWhy"] = inSample.off && inSample.why !== ""
  checks["addIsOffAtHomeAndSaysWhy"] =
    atHome.off && atHome.why !== "" && atHome.why === inSample.why
  press(await element("the repository's folder", `${ADD_DIALOG} [data-folder-row="shared"]`))
  await waitFor(
    "the repository's folder",
    async () => (await folderShown("the repository's folder")) === args.repo
  )
  const inRepository = addState()
  report["addButton"] = {
    atHome: { ...atHome, place: placeOf(home, args) },
    inSample: { ...inSample, place: placeOf(sample, args) },
    inRepository: { ...inRepository, place: placeOf(args.repo, args) },
  }
  checks["wentIntoTheRepository"] = sample !== "" && args.repo.startsWith(`${sample}/`)
  checks["addIsOnInARepository"] = !inRepository.off && inRepository.why === ""
  await frames(1)
  press(await element("Add", `${ADD_DIALOG} [data-action="add-on-machine"]`))
}

/**
 * The dialog again, once alpha has a repository: it starts in the folder that repository is
 * in; a typed path is gone to with Enter, a missing one says so, one that is not absolute is
 * not gone to. It is opened as a person would open it: once the first one has left the page
 * (a popup opened again while it is still leaving is the same one, still in the folder it
 * was left in) and come in.
 */
async function addingAgain(
  args: MachinesArgs,
  checks: Checks,
  report: Report,
  queryClient: QueryClient,
  alpha: There
) {
  log("the add dialog again: beside the repository, typed paths")
  const before = one(ADD_DIALOG)
  const reopen: Record<string, unknown> = {
    firstStillThere:
      before === null
        ? null
        : {
            open: before.hasAttribute("data-open"),
            closed: before.hasAttribute("data-closed"),
            ending: before.hasAttribute("data-ending-style"),
          },
  }
  report["reopen"] = reopen
  const leaving = performance.now()
  await waitFor("the first dialog to leave", () => one(ADD_DIALOG) === null, 5000)
  reopen["firstLeftAfterMs"] = Math.round(performance.now() - leaving)
  const cached = queryClient.getQueryData<Array<Repository>>(queryKeys.repositories(alpha))
  reopen["listedAtOpening"] = cached?.map((each) => ({
    id: each.id,
    addedAt: each.addedAt,
    place: placeOf(each.path, args),
  }))
  reopen["startFromTheList"] = placeOf(startFolder(cached), args)
  press(await element("the add button", '[data-action="add-repository"]'))
  await element("the dialog", ADD_DIALOG)
  await waitFor("the dialog to come in", () => !entering(one(ADD_DIALOG)))
  const start = await folderShown("the folder the dialog starts in", CONNECT_MS)
  reopen["start"] = placeOf(start, args)
  checks["reopensWhereTheLatestRepositoryIs"] =
    start !== "" &&
    args.repo.startsWith(`${start}/`) &&
    !args.repo.slice(start.length + 1).includes("/")
  const path = await field("the path", `${ADD_DIALOG} [data-folder-path]`)
  typeInto(path, `${start}/no-such-folder`)
  key("Enter", path)
  checks["aMissingFolderSaysSo"] = await eventually(
    () => one(`${ADD_DIALOG} [data-folder-problem="notFound"]`) !== null
  )
  const missing = one(BROWSER)?.dataset["folderAt"] ?? ""
  typeInto(path, "relative/folder")
  key("Enter", path)
  checks["aRelativePathIsNotGoneTo"] = await eventually(
    () =>
      (one(`${ADD_DIALOG} [data-folder-note]`)?.textContent.includes("/") ?? false) &&
      one(BROWSER)?.dataset["folderAt"] === missing
  )
  await closePopups()
  await waitFor("the dialog to close", () => one(ADD_DIALOG) === null, 5000)
}

async function run(
  router: AnyRouter,
  queryClient: QueryClient,
  args: MachinesArgs,
  checks: Checks,
  report: Report
) {
  // Settings shows this Mac's session folders: none of anyone's own.
  await backend.sessionRootsSet([])

  log("no machines: no switcher")
  await within("the home page", router.navigate({ to: "/" }), WAIT_MS)
  await element("the sidebar's add button", '[data-action="add-repository"]')
  await frames()
  checks["noSwitcherWithoutMachines"] =
    one("[data-machine-switcher]") === null && (await backend.machineList()).machines.length === 0

  log("Settings › Machines: what the form refuses")
  await within("Settings", router.navigate({ to: "/settings" }), WAIT_MS)
  await element("the machines section", "[data-machine-settings]")
  const toggle = await element("the add fold", "[data-machine-add] [data-fold-toggle]")
  press(toggle)
  // Under the card: the toggle's box (its hover ground, not its chevron) and the fields it
  // opens on the card's edge, and the panel that clips them 3px out for a field's focus glow.
  checks["addFoldIsOnTheCardsEdge"] = await eventually(() => flush(addFoldEdges()))
  report["addFoldEdges"] = addFoldEdges()
  // Control: the toggle set off 6px, as every fold was before 2026-12-10: the same reading is wrong.
  checks["addFoldControlSeesTheOldPlacementOff"] = (() => {
    const before = toggle.style.marginLeft
    toggle.style.marginLeft = "-6px"
    const seen = addFoldEdges()
    toggle.style.marginLeft = before
    return seen !== undefined && !flush(seen)
  })()
  await submitMachine("-x")
  checks["aTargetNotOfferedIsRefused"] = await eventually(
    () => one('[data-machine-field-problem="target"]') !== null
  )
  await submitMachine("alpha", "~/it's")
  checks["aFolderWithAQuoteIsRefused"] = await eventually(
    () => one('[data-machine-field-problem="helperDir"]') !== null
  )
  checks["nothingRefusedIsListed"] = (await backend.machineList()).machines.length === 0

  log("adding alpha, beta and gamma")
  for (const target of ["alpha", "beta", "gamma"]) {
    await submitMachine(target)
    await element(`${target}'s row`, `[data-machine-row="${target}"]`)
  }
  const alpha = await connected("alpha")
  const beta = await connected("beta")
  checks["gammaSaysItsHelperIsMissing"] = await eventually(
    async () => (await machinesByName()).get("gamma")?.state.state === "down",
    CONNECT_MS
  )
  checks["rowsShowTheStates"] = await eventually(
    () =>
      one('[data-machine-row="alpha"][data-machine-state="connected"]') !== null &&
      one('[data-machine-row="beta"][data-machine-state="connected"]') !== null &&
      one('[data-machine-row="gamma"][data-machine-state="down"]') !== null
  )

  log("the switcher")
  await element("the switcher", "[data-machine-switcher]")
  press(await element("the switcher", "[data-machine-switcher] [data-machine-select]"))
  await element("its list", "[data-machine-option]")
  const options = all("[data-machine-option]").map((option) => ({
    option: option.dataset["machineOption"],
    state: option.dataset["machineState"] ?? "",
  }))
  report["switcher"] = options
  checks["switcherListsThisMacAndEachMachineWithItsState"] =
    JSON.stringify(options) ===
    JSON.stringify([
      { option: "here", state: "" },
      { option: "alpha", state: "connected" },
      { option: "beta", state: "connected" },
      { option: "gamma", state: "down" },
    ])
  await closePopups()

  log("registering the repository on alpha")
  await choose("alpha")
  const alphaId = await idOf("alpha")
  checks["choosingAlphaOpensItsPage"] = await eventually(
    () => router.state.location.pathname === `/machines/${alphaId}`
  )
  await chooseTheRepositoryOnAlpha(args, checks, report)
  await element("alpha's branch list", `[data-branch-row="${attr(args.branch)}"]`, CONNECT_MS)
  const onAlpha = (await dispatch.repositories(alpha)).find((each) => each.path === args.repo)
  // The same folder on this Mac: its own repository, with the same id.
  const local = await backend.repoAdd(args.repo)
  report["ids"] = { alpha: onAlpha?.id, here: local.repository.id }
  checks["sameFolderSameIdOnBoth"] = onAlpha !== undefined && onAlpha.id === local.repository.id
  if (onAlpha === undefined) throw new Error("the repository is not registered on alpha")
  const repo = machineRepo(alpha, onAlpha.id)
  checks["crumbNamesAlpha"] = one('[data-machine-crumb="alpha"]') !== null
  await addingAgain(args, checks, report, queryClient, alpha)

  log("alpha's branch list: no entry that changes a repository")
  checks["noFetchOnAnotherMachine"] = one('[data-action="fetch"]') === null
  const row = await element("the branch row", `[data-branch-row="${attr(args.branch)}"]`)
  press(row.querySelector<HTMLElement>("[data-row-menu]") ?? row)
  await element("the row's menu", "[role=menu][data-open]")
  const rowActions = menuActions()
  report["rowMenu"] = rowActions
  checks["rowMenuChangesNothing"] =
    rowActions.length > 0 &&
    !rowActions.some(
      (action) => action.startsWith("operation-") || action.startsWith("pull-request-")
    )
  await closePopups()

  log("alpha's branch page: Uncommitted only looked at")
  await within(
    "alpha's branch page",
    router.navigate({
      to: "/machines/$machineId/repos/$repoId/branch",
      params: { machineId: alphaId, repoId: String(repo.id) },
      search: { branch: args.branch, tab: "uncommitted" },
    }),
    WAIT_MS
  )
  await element("the read-only line", "[data-read-only]")
  checks["uncommittedIsOnlyLookedAt"] =
    one("[data-commit-bar]") === null && one("[data-staging-list]") === null
  checks["branchMenuChangesNothing"] = await (async () => {
    const button = one("[data-top-bar] [data-row-menu]")
    if (button === null) return false
    press(button)
    await element("the branch's menu", "[role=menu][data-open]")
    const actions = menuActions()
    report["branchMenu"] = actions
    await closePopups()
    return actions.length > 0 && !actions.some((action) => action.startsWith("operation-"))
  })()

  log("alpha's sessions: plain names, nothing opened or copied as a command")
  await within("a scan on alpha", dispatch.scanSessions(alpha), CONNECT_MS)
  press(await element("the Sessions tab", '[data-tab="sessions"]'))
  const sessionRow = await element(
    "the session",
    `[data-session-row="${attr(args.session)}"]`,
    OUTSIDE_MS
  )
  checks["sessionNameIsPlainWords"] =
    sessionRow.querySelector('[data-session-title][data-click="none"]') !== null &&
    sessionRow.querySelector("button[data-session-title]") === null
  press(sessionRow.querySelector<HTMLElement>("[data-row-menu]") ?? sessionRow)
  await element("the session's menu", "[role=menu][data-open]")
  const sessionActions = menuActions()
  report["sessionMenu"] = sessionActions
  checks["sessionMenuOpensNothing"] =
    sessionActions.includes("copy-session-id") &&
    !sessionActions.some((action) =>
      ["open-session", "open-folder", "copy-resume"].includes(action)
    )
  await closePopups()

  log("a note on alpha stays alpha's, one on this Mac stays this Mac's")
  press(await element("the Info tab", '[data-tab="info"]'))
  const note = await field("the note", "[data-branch-info] [data-note-description]")
  typeInto(note, "Written on alpha")
  note.blur()
  checks["noteOnAlphaIsAlphas"] = await eventually(async () =>
    (await dispatch.branchNotes(repo)).some(
      (each) => each.branch === args.branch && each.description === "Written on alpha"
    )
  )
  checks["noteOnAlphaIsNotThisMacs"] = !(await backend.branchNotes(local.repository.id)).some(
    (each) => each.branch === args.branch
  )
  await backend.branchNoteSet(local.repository.id, args.branch, "Written here")
  await queryClient.invalidateQueries()
  await sleep(500)
  checks["noteHereIsNotAlphas"] = (await dispatch.branchNotes(repo)).some(
    (each) => each.branch === args.branch && each.description === "Written on alpha"
  )
  checks["pageShowsAlphasNote"] = note.value === "Written on alpha"

  log("a change in the folder reaches alpha's open page")
  press(await element("the Uncommitted tab", '[data-tab="uncommitted"]'))
  await element("the read-only line", "[data-read-only]")
  await cue("touch-alpha")
  checks["changeFromOutsideReachesAlphasPage"] = await eventually(
    () => document.body.innerText.includes("from-outside.txt"),
    OUTSIDE_MS
  )

  log("alpha's helper killed: down, then back, read again")
  const seen = { down: false, faded: false }
  const watching = (async () => {
    const until = performance.now() + BACK_MS
    while (performance.now() < until) {
      const state = (await machinesByName()).get("alpha")?.state.state
      if (state !== undefined && state !== "connected") seen.down = true
      if (one("[data-machine-down]") !== null) seen.faded = true
      if (seen.down && state === "connected") return true
      await sleep(50)
    }
    return false
  })()
  await cue("kill-alpha")
  const back = await watching
  checks["alphaGoesDownAndComesBack"] = seen.down && back
  report["alphaFadedWhileDown"] = seen.faded
  const again = await connected("alpha", BACK_MS)
  report["alphaHelperAfter"] = again.helper
  checks["alphasPageIsReadAgain"] = await eventually(
    () => one("[data-read-only]") !== null && one("[data-machine-down]") === null,
    OUTSIDE_MS
  )

  log("archiving on alpha moves nothing of this Mac's or beta's")
  const hereBefore = (await backend.repoList()).map((each) => each.id)
  await dispatch.archiveRepository(machineRepo(again, repo.id))
  checks["archivedOnAlpha"] = await eventually(async () =>
    (await dispatch.archivedRepositories(again)).some((each) => each.id === repo.id)
  )
  checks["thisMacsListUnmoved"] =
    JSON.stringify((await backend.repoList()).map((each) => each.id)) === JSON.stringify(hereBefore)
  checks["betasListUnmoved"] = (await dispatch.repositories(beta)).length === 0
  await dispatch.restoreRepository(machineRepo(again, repo.id))
  checks["restoredOnAlpha"] = await eventually(async () =>
    (await dispatch.repositories(again)).some((each) => each.id === repo.id)
  )
  await queryClient.invalidateQueries()

  log("gamma's card")
  await choose("gamma")
  await element("gamma's card", '[data-state="machine-not-reached"]')
  checks["gammaShowsWhyAndWhatToDo"] =
    one('[data-machine-problem="helperMissing"]') !== null &&
    one('[data-machine-problem] [data-action="machine-retry"]') !== null
  checks["sidebarListsNothingOfGamma"] = all("[data-repository-path]").length === 0
  checks["addingOnGammaIsOff"] = await (async () => {
    const button = one('[data-action="add-repository"]')
    return button instanceof HTMLButtonElement && button.disabled
  })()

  log("alpha's details")
  await choose("alpha")
  press(await element("the switcher's menu", "[data-machine-switcher] [data-row-menu]"))
  press(await element("Details…", '[role=menu][data-open] [data-action="machine-details"]'))
  const drawer = await element("the drawer", '[data-drawer="machine"]')
  await element("the tools", '[data-drawer="machine"] [data-machine-tool="git"]', CONNECT_MS)
  checks["drawerShowsHelperToolsWatchingAndSessions"] =
    drawer.querySelector("[data-machine-connection]") !== null &&
    drawer.querySelector("[data-machine-watching]") !== null &&
    drawer.querySelector("[data-machine-sessions]") !== null &&
    !drawer.innerText.includes(again.helper)
  await closePopups()

  log("Settings: edit and remove")
  await within("Settings", router.navigate({ to: "/settings" }), WAIT_MS)
  const betaRow = await element("beta's row", '[data-machine-row="beta"]')
  press(betaRow.querySelector<HTMLElement>("[data-row-menu]") ?? betaRow)
  press(await element("Edit…", '[role=menu][data-open] [data-action="machine-edit"]'))
  const stay = closedMenuStay()
  const name = await field(
    "the name",
    '[data-dialog="edit-machine"] [data-machine-field="name"] input'
  )
  typeInto(name, "beta box")
  await frames(1)
  press(await element("Save", '[data-action="machine-save"]'))
  checks["renamedInPlace"] = await eventually(
    () =>
      one('[data-machine-row="beta box"]') !== null && one('[data-dialog="edit-machine"]') === null
  )
  checks["renameKeepsTheConnection"] =
    (await machinesByName()).get("beta box")?.state.state === "connected"
  const gammaRow = await element("gamma's row", '[data-machine-row="gamma"]')
  press(gammaRow.querySelector<HTMLElement>("[data-row-menu]") ?? gammaRow)
  press(await element("Remove…", '[role=menu][data-open] [data-action="machine-remove"]'))
  const confirmation = await element("the confirmation", '[data-action="confirm-remove-machine"]')
  // Menus in the page as it is pressed: one closed a moment ago may still be there (in the
  // run that found this, beta went instead of gamma: most likely Remove… was pressed in beta's
  // menu, closed after Edit… but not yet gone).
  const menus = { all: all("[role=menu]").length, open: all("[role=menu][data-open]").length }
  const asked = one('[data-dialog="remove-machine"]')?.innerText.split("\n")[0] ?? null
  log("removing gamma")
  press(confirmation)
  checks["removedFromTheList"] = await eventually(
    async () => one('[data-machine-row="gamma"]') === null && !(await machinesByName()).has("gamma")
  )
  // What there is to see when it is not: whether the press reached the dialog, what it says,
  // and what the list holds (the names are the sample's).
  const dialog = one('[data-dialog="remove-machine"]')
  report["removal"] = {
    menus,
    asked,
    dialogOpen: dialog !== null,
    dialogSays: dialog?.innerText.slice(0, 300) ?? null,
    confirmationStillThere: confirmation.isConnected,
    confirmationDisabled: confirmation instanceof HTMLButtonElement && confirmation.disabled,
    rowShown: one('[data-machine-row="gamma"]') !== null,
    listed: [...(await machinesByName()).keys()],
  }
  report["closedMenuStay"] = await stay
}

export async function runMachinesCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: MachinesArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "machines", checks }
  step = "starting"
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run: () => run(router, queryClient, args, checks, report),
    what: "the machines check to finish",
    limitMs: PHASE_MS,
  })
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  return report
}
