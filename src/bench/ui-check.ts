import type { QueryClient } from "@tanstack/react-query"
import type { AnyRouter } from "@tanstack/react-router"

import { judgeRun, mustBeDrawn, trackedChecks } from "@/bench/frames"
import { nextFrame, recordFrames } from "@/bench/measure"
import { hover, key, leave, press } from "@/bench/pointer"
import { checkPress, checkSelectPress, foldPress, pressRules } from "@/bench/press-check"
import { withoutPrimary } from "@/bench/row-press-probe"
import { animationsEnded, pollUntil, seconds, sleep, within } from "@/bench/wait"
import { setPreference } from "@/features/appearance/preferences"
import { detailDiffView } from "@/features/branches/detail-probe"
import { localRepo } from "@/features/machines/where"
import { replaceClipboard } from "@/features/paths/clipboard"
import { queryKeys } from "@/features/repos/query"
import { keeperOf } from "@/features/scroll/keeper"
import { readerTurn } from "@/features/scroll/reader"
import { type Language, i18n } from "@/i18n"
import { backend } from "@/lib/backend"

/**
 * The `ui` self-test: does the interface hold still, and do its motion and keys do what
 * docs/ui-magpie-reference.md says (rules 1 to 5, 11, 13, 14; the segmented control's thumb,
 * the sidebar's spring, reduced motion; where the focus goes when a row's menu closes; menus
 * and selects opening on the release, their boxes holding still when pressed; the language
 * switched in Settings without a reload)? In English throughout, but for that last switch.
 * Places are measured where they are on screen. Run by bench/ui-selftest.mjs on a sample with
 * 400 more branches, which adds and deletes a branch from outside when asked (`ui-cue`).
 */
export type UiArgs = {
  /** bench/make-branches-sample.mjs --bulk-branches 400's manifest. */
  repo: string
  doomed: string
}

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

const PHASE_MS = 300_000
const WAIT_MS = 15_000
/** How long a scripted scroll of the long list runs, in frames. */
const SCROLL_FRAMES = 240
/** How far each of those frames scrolls. */
const SCROLL_STEP_PX = 40

let step = "starting"
function log(next: string) {
  step = next
  void backend.selftestLog(`ui +${(performance.now() / 1000).toFixed(1)}s: ${next}`)
}

/** Asks bench/ui-selftest.mjs to change the sample from outside the app. */
const cue = (name: string) => backend.selftestLog(`ui-cue ${name}`)

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const attr = (value: string) => CSS.escape(value)

async function waitFor(what: string, condition: () => Promise<boolean> | boolean, ms = WAIT_MS) {
  if (!(await pollUntil(condition, ms)))
    throw new Error(`timed out after ${seconds(ms)} waiting for ${what}`)
}

async function element(what: string, selector: string): Promise<HTMLElement> {
  await waitFor(what, () => one(selector) !== null)
  const found = one(selector)
  if (found === null) throw new Error(`${what} went away`)
  return found
}

/** A few frames drawn: whatever was asked for is laid out and painted. */
async function frames(count = 3) {
  await mustBeDrawn()
  for (let frame = 0; frame < count; frame += 1)
    await within("an animation frame", nextFrame(), 5000)
}

const view = () => one("[data-page-view]")
const rows = () => all("[data-branch-row]")

/**
 * Scrolls `scroller` to `top` as a person's wheel would, as far as the page can tell: a wheel
 * event first (scripted ones do not scroll by themselves), then the scroll.
 */
function wheelTo(scroller: HTMLElement, top: number) {
  scroller.dispatchEvent(
    new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: top - scroller.scrollTop })
  )
  scroller.scrollTop = top
}

/** The row under a point of the view (left of its middle, half way down), and where it is. */
function rowAt(scroller: HTMLElement) {
  const box = scroller.getBoundingClientRect()
  const x = box.left + Math.min(240, box.width / 3)
  const y = box.top + scroller.clientHeight / 2
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-branch-row]")
  const top = row === null || row === undefined ? Number.NaN : row.getBoundingClientRect().top
  return {
    branch: row?.dataset["branchRow"],
    top,
    scrollTop: scroller.scrollTop,
    // Where the view is in the window, and where the row is in the view's content: a row
    // that moved on screen because the view scrolled, or because the page around it moved.
    viewTop: box.top,
    inContent: top - box.top + scroller.scrollTop,
    scrollHeight: scroller.scrollHeight,
  }
}

/** A scrolling box's width inside its scroll bar, the bar's, its content's, and whether it scrolls. */
const measureWidths = (box: HTMLElement, inner: HTMLElement) => ({
  client: box.clientWidth,
  bar: box.offsetWidth - box.clientWidth,
  // Its layout width: a page settling in may still be moving (a transform).
  content: inner.clientWidth,
  scrolls: box.scrollHeight > box.clientHeight,
})

/**
 * The page's view (and a control box) measured short and long: its width inside the scroll
 * bar, its content's, the room the bar takes, whether it scrolls, and whether a short one can
 * be scrolled at all. Each state is measured once it has been drawn, never in a scroll event.
 */
async function viewWidths() {
  const scroller = view()
  const content = scroller?.firstElementChild
  if (scroller === null || !(content instanceof HTMLElement))
    throw new Error("the page has no view")
  const short = measureWidths(scroller, content)
  if (short.scrolls) throw new Error("the second repository's list is long enough to scroll")
  scroller.scrollTop = 40
  await frames(2)
  const scrollTopAfterTrying = scroller.scrollTop
  const capsule = one("[data-scroll-ends]")?.dataset["on"]
  const spacer = document.createElement("div")
  spacer.style.cssText = `height:${scroller.clientHeight * 2}px;flex:none`
  content.append(spacer)
  await frames(2)
  const long = measureWidths(scroller, content)
  spacer.remove()
  await frames(2)

  const box = document.createElement("div")
  box.style.cssText =
    "position:fixed;left:0;top:0;width:300px;height:100px;opacity:0;pointer-events:none;overflow-y:auto;scrollbar-gutter:stable"
  const inner = document.createElement("div")
  inner.style.height = "50px"
  box.append(inner)
  document.body.append(box)
  await frames(2)
  const controlShort = measureWidths(box, inner)
  inner.style.height = "300px"
  await frames(2)
  const controlLong = measureWidths(box, inner)
  box.remove()
  return {
    short: { ...short, scrollTopAfterTrying, capsule },
    long,
    control: { short: controlShort, long: controlLong },
  }
}

/**
 * A scrolling box (a drawer's body, a dialog's, the sidebar's list) measured as it is and with a
 * spacer made for the test at the foot of its content: its width inside the scroll bar and the
 * bar's, each once drawn. Short, it must not scroll already (or the measurement says nothing).
 */
async function boxWidths(box: HTMLElement) {
  const measure = () => ({
    client: box.clientWidth,
    bar: box.offsetWidth - box.clientWidth,
    scrolls: box.scrollHeight > box.clientHeight,
  })
  const short = measure()
  const spacer = document.createElement("div")
  // Taller than the window: a dialog grows with its content up to the window's height before
  // its body scrolls.
  spacer.style.cssText = `height:${Math.max(box.clientHeight, window.innerHeight) * 2}px;flex:none`
  box.append(spacer)
  await frames(2)
  const long = measure()
  spacer.remove()
  await frames(2)
  return { short, long }
}

/** The same width short and long, and the long one does scroll. */
const asWide = (widths: Awaited<ReturnType<typeof boxWidths>>) =>
  !widths.short.scrolls && widths.long.scrolls && widths.short.client === widths.long.client

/** How an inner box takes the wheel at its ends: `contain` while it is marked `.holds`. */
const holds = (box: HTMLElement) => getComputedStyle(box).overscrollBehaviorY

const sameRowSamePlace = (before: ReturnType<typeof rowAt>, after: ReturnType<typeof rowAt>) =>
  before.branch !== undefined &&
  before.branch === after.branch &&
  Math.abs(before.top - after.top) <= 1

const repoIdOf = async (path: string) => {
  const found = (await backend.repoList()).find((repository) => repository.path === path)
  if (found === undefined) throw new Error(`${path} is not registered`)
  return found.id
}

async function openList(router: AnyRouter, id: number) {
  await within(
    "the navigation to the branch list",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(id) } }),
    WAIT_MS
  )
  await waitFor("the branch list's rows", () => rows().length > 400)
  await frames()
}

/** The thumb of the segmented control on the branch page, and the tab it should be under. */
function thumbState() {
  const thumb = one("[data-slot=tabs-list] > [data-seg-thumb]")
  const active = one("[data-slot=tabs-list] > [data-active]")
  return {
    gliding: thumb?.getAnimations().some((animation) => animation.playState === "running"),
    x: thumb === null ? Number.NaN : new DOMMatrixReadOnly(getComputedStyle(thumb).transform).m41,
    width: thumb?.offsetWidth,
    target: active?.offsetLeft,
    targetWidth: active?.offsetWidth,
  }
}

/** The mouse's side button `button` (3 back, 4 forward), pressed and released. */
function side(button: number) {
  for (const type of ["mousedown", "mouseup"])
    document.body.dispatchEvent(new MouseEvent(type, { button, bubbles: true, cancelable: true }))
}

async function run(
  router: AnyRouter,
  queryClient: QueryClient,
  args: UiArgs,
  checks: Checks,
  report: Report
) {
  log("registering the sample")
  await within("adding the sample", backend.repoAdd(args.repo), WAIT_MS)
  await within("adding the second repository", backend.repoAdd(args.doomed), WAIT_MS)
  await queryClient.invalidateQueries()
  const id = await repoIdOf(args.repo)
  const second = await repoIdOf(args.doomed)
  await openList(router, id)
  const scroller = view()
  if (scroller === null) throw new Error("the branch list has no scrolling view")
  report["rows"] = rows().length

  // The long list scrolled as a person would, a frame at a time.
  log("scrolling the long list")
  await animationsEnded()
  const scrolled = await recordFrames(SCROLL_FRAMES, (frame) => {
    const down = frame < SCROLL_FRAMES / 2
    wheelTo(scroller, scroller.scrollTop + (down ? SCROLL_STEP_PX : -SCROLL_STEP_PX))
  })
  report["longListScroll"] = { ...scrolled, rows: rows().length, stepPx: SCROLL_STEP_PX }

  // Rule 5: the capsule after a screen, gone at the top.
  log("the scroll capsule")
  const ends = await element("the scroll capsule", "[data-scroll-ends]")
  wheelTo(scroller, 0)
  await frames()
  const atTop = ends.dataset["on"]
  wheelTo(scroller, Math.round(scroller.clientHeight * 0.6))
  await frames()
  const underAScreen = ends.dataset["on"]
  wheelTo(scroller, scroller.clientHeight * 3)
  await frames()
  const pastAScreen = ends.dataset["on"]
  const upDisabledMidway = one("[data-action=scroll-to-top]")?.getAttribute("aria-disabled")
  press(await element("Scroll to top", "[data-action=scroll-to-top]"))
  const backAtTop = await pollUntil(() => scroller.scrollTop === 0, 5000)
  await frames(4)
  // It stays while it has the focus (or the pointer), as Magpie's does; then goes.
  const heldWhileFocused = ends.dataset["on"]
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  await frames(4)
  const afterTop = ends.dataset["on"]
  wheelTo(scroller, scroller.scrollHeight)
  await frames()
  const atFoot = ends.dataset["on"]
  report["capsule"] = {
    atTop,
    underAScreen,
    pastAScreen,
    upDisabledMidway,
    backAtTop,
    heldWhileFocused,
    afterTop,
    atFoot,
  }
  checks["capsuleShowsPastAScreen"] =
    atTop === "false" && underAScreen === "false" && pastAScreen === "true"
  checks["capsuleStaysWhileItHasTheFocus"] = heldWhileFocused === "true"
  checks["capsuleScrollsToTheTopAndGoes"] =
    backAtTop && afterTop === "false" && upDisabledMidway === "false"
  checks["capsuleKeepsClearOfTheFoot"] = atFoot === "false"

  // Rule 3: a live refresh adds a row above the reader, then takes it away again.
  log("a live refresh while scrolled")
  wheelTo(scroller, Math.round(scroller.scrollHeight / 3))
  await frames(4)
  const before = rowAt(scroller)
  const count = rows().length
  // What the keeper heard and did while each change came in, so a failure explains itself.
  const keeper = keeperOf(scroller)
  const watched = () => {
    if (keeper === undefined) return () => ({ keeper: "none" })
    const { putBack, held, pinned, restored } = keeper.stats
    const start = {
      anchors: keeper.anchorsNow(),
      readerOpen: readerTurn(),
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
    }
    keeper.trace = []
    return () => {
      const trace = keeper.trace ?? []
      keeper.trace = undefined
      return {
        start,
        trace,
        did: {
          putBack: keeper.stats.putBack - putBack,
          held: keeper.stats.held - held,
          pinned: keeper.stats.pinned - pinned,
          restored: keeper.stats.restored - restored,
        },
        anchorsAfter: keeper.anchorsNow(),
        notice: one("[data-error-notice]") !== null,
      }
    }
  }
  let done = watched()
  await cue("new-branch")
  await waitFor("the new branch's row", () => rows().length === count + 1, 20_000)
  await frames(4)
  const added = { ...rowAt(scroller), keeper: done() }
  done = watched()
  await cue("drop-branch")
  await waitFor("the branch's row to go", () => rows().length === count, 20_000)
  await frames(4)
  const dropped = { ...rowAt(scroller), keeper: done() }
  report["liveRefresh"] = { before, added, dropped }
  checks["rowAddedAboveMovesNothing"] =
    sameRowSamePlace(before, added) && added.scrollTop > before.scrollTop
  checks["rowTakenAwayAboveMovesNothing"] = sameRowSamePlace(before, dropped)

  // Rule 1: a click scrolls nothing; what was clicked stays under the pointer.
  log("clicks")
  const middle = rowAt(scroller)
  const target = one(`[data-branch-row="${attr(middle.branch ?? "")}"]`)
  const menuButton = target?.querySelector<HTMLElement>("[data-row-menu]")
  if (target === null || menuButton === null || menuButton === undefined)
    throw new Error("no row under the middle of the list")
  const buttonTop = menuButton.getBoundingClientRect().top
  press(menuButton)
  await element("the row's menu", '[role="menu"][data-open]')
  await frames()
  const withMenu = { scrollTop: scroller.scrollTop, top: menuButton.getBoundingClientRect().top }
  // A pick that shows a pill at the foot of the window.
  replaceClipboard(async () => {})
  try {
    press(await element("Copy branch name", '[role="menu"][data-open] [data-action="copy-branch"]'))
    await element("the status pill", "[data-status-pill]")
  } finally {
    replaceClipboard(undefined)
  }
  // The menu gone (its closing animation played): where the focus went, closed with the mouse.
  await waitFor("the menu to close", () => one('[role="menu"]') === null, 5000)
  await frames()
  const afterPick = { scrollTop: scroller.scrollTop, top: menuButton.getBoundingClientRect().top }
  const focusAfterMouseClose = document.activeElement
  report["clicks"] = {
    middle,
    buttonTop,
    withMenu,
    afterPick,
    focusAfterMouseClose:
      focusAfterMouseClose instanceof HTMLElement
        ? focusAfterMouseClose.dataset["branchLink"] !== undefined
          ? "the row's link"
          : focusAfterMouseClose.matches("[data-row-menu]")
            ? "the menu button"
            : focusAfterMouseClose.outerHTML.slice(0, 160)
        : null,
  }
  checks["openingAMenuScrollsNothing"] =
    withMenu.scrollTop === middle.scrollTop && Math.abs(withMenu.top - buttonTop) <= 1
  checks["pickingFromAMenuScrollsNothing"] =
    afterPick.scrollTop === middle.scrollTop && Math.abs(afterPick.top - buttonTop) <= 1
  checks["mouseCloseLeavesTheFocusOnTheRowsLink"] =
    focusAfterMouseClose instanceof HTMLElement &&
    focusAfterMouseClose.dataset["branchLink"] === middle.branch
  // Closed from the keyboard (Escape): back on the button, as Magpie does.
  await pollUntil(() => one('[role="menu"]') === null, 3000)
  press(menuButton)
  const reopened = await pollUntil(() => one('[role="menu"][data-open]') !== null, 3000)
  key("Escape", one('[role="menu"][data-open]') ?? menuButton)
  await pollUntil(() => one('[role="menu"]') === null, 3000)
  await frames()
  report["keyboardClose"] = { reopened, focusIsTheButton: document.activeElement === menuButton }
  checks["escapeReturnsTheFocusToTheMenuButton"] = reopened && document.activeElement === menuButton

  // A click on a row, then a row comes in above it while the click holds it.
  const held = rowAt(scroller)
  const heldRow = one(`[data-branch-row="${attr(held.branch ?? "")}"]`)
  // Its middle part, not a control in it. Such a press opens the branch now (row-press.ts), so the
  // row's name is not its primary for the moment: the press only holds the row, as it did before.
  const heldPart = heldRow?.querySelector<HTMLElement>(":scope > div") ?? heldRow
  if (heldPart === null) throw new Error("no row to click")
  const pressedAlone = await withoutPrimary(heldRow, async () => {
    press(heldPart)
    return true
  })
  if (pressedAlone === undefined) press(heldPart)
  const heldCount = rows().length
  await cue("new-branch")
  await waitFor("the new branch's row", () => rows().length === heldCount + 1, 20_000)
  await frames(4)
  const whileHeld = rowAt(scroller)
  report["clickHold"] = { held, whileHeld }
  checks["clickedRowStaysUnderThePointer"] = sameRowSamePlace(held, whileHeld)
  await cue("drop-branch")
  await waitFor("the branch's row to go", () => rows().length === heldCount, 20_000)
  await frames(4)

  // Rule 3: to a branch and back, with the list still cached, then without it.
  for (const cache of ["warm", "evicted"] as const) {
    log(`to a branch and back (${cache} cache)`)
    const listView = view()
    if (listView === null) throw new Error("the list has no view")
    wheelTo(listView, Math.round(listView.scrollHeight / 2))
    await frames(4)
    const left = rowAt(listView)
    const link = await element("the row's link", `[data-branch-link="${attr(left.branch ?? "")}"]`)
    const previous = detailDiffView.get()
    press(link)
    await waitFor("the branch's page", () => one("[data-back]") !== null)
    await waitFor(
      "its diff view",
      () => detailDiffView.get() !== null && detailDiffView.get() !== previous
    )
    await frames()
    if (cache === "evicted")
      queryClient.removeQueries({ queryKey: queryKeys.overview(localRepo(id)) })
    // Back by the keyboard: Escape for one, ⌘[ for the other (rule 14).
    if (cache === "warm") key("Escape", document.body)
    else
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "[", metaKey: true, bubbles: true, cancelable: true })
      )
    await waitFor(
      "the list again",
      () => rows().length > 400 && one("[data-back]") === null,
      20_000
    )
    const restored = await pollUntil(() => {
      const again = view()
      return again !== null && sameRowSamePlace(left, rowAt(again))
    }, 10_000)
    await frames(4)
    const back = view()
    const after = back === null ? undefined : rowAt(back)
    report[`backAndForth_${cache}`] = { left, after }
    checks[
      cache === "warm"
        ? "backToTheListFindsItWhereItWasLeft"
        : "backToAListReadAgainFindsItWhereItWasLeft"
    ] = restored && after !== undefined && sameRowSamePlace(left, after)
  }

  // Rule 14: forward again with ⌘], back with the mouse's back button, forward with its forward one.
  log("back and forward")
  const listHref = router.state.location.href
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "]", metaKey: true, bubbles: true, cancelable: true })
  )
  const forwardByKey = await pollUntil(() => one("[data-back]") !== null, 10_000)
  await frames()
  side(3)
  const backByMouse = await pollUntil(() => router.state.location.href === listHref, 10_000)
  await waitFor("the list again", () => rows().length > 400)
  await frames()
  side(4)
  const forwardByMouse = await pollUntil(() => one("[data-back]") !== null, 10_000)
  await frames()
  report["backForward"] = { forwardByKey, backByMouse, forwardByMouse }
  checks["commandBracketsGoBackAndForward"] = forwardByKey
  checks["mouseSideButtonsGoBackAndForward"] = backByMouse && forwardByMouse

  // The base branch: checked out in the main checkout, so its page has the Uncommitted and
  // Commits tabs, and a drawer.
  await within(
    "the navigation to the base branch",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(id) },
      search: { branch: "main" },
    }),
    WAIT_MS
  )
  await waitFor("the base branch's page", () => one('[data-tab="uncommitted"]') !== null)
  await frames()

  // Rule 5 over the diff: the runner left a long new file in the main checkout, so the
  // Uncommitted diff runs past a screen. The capsule lies over the diff and scrolls the diff's
  // own scroller.
  log("the capsule over a diff")
  await waitFor("the diff view", () => detailDiffView.get() !== null)
  await within(
    "the diff to load",
    detailDiffView.get()?.probe.loaded() ?? Promise.resolve(),
    30_000
  )
  const diffScroller = detailDiffView.get()?.probe.scroller() ?? null
  if (diffScroller === null) throw new Error("the diff has no scroller")
  await waitFor(
    "the diff to run past a screen",
    () => diffScroller.scrollHeight > diffScroller.clientHeight * 2
  )
  const diffEnds = await element("the diff's capsule", "[role=tabpanel] [data-scroll-ends]")
  await frames()
  const diffAtTop = diffEnds.dataset["on"]
  wheelTo(diffScroller, Math.round(diffScroller.clientHeight * 1.5))
  await frames(4)
  const diffPastAScreen = diffEnds.dataset["on"]
  press(await element("the diff's Scroll to top", "[role=tabpanel] [data-action=scroll-to-top]"))
  const diffBackAtTop = await pollUntil(() => diffScroller.scrollTop === 0, 5000)
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  await frames(4)
  const diffAfterTop = diffEnds.dataset["on"]
  report["diffCapsule"] = {
    scrollHeight: diffScroller.scrollHeight,
    clientHeight: diffScroller.clientHeight,
    diffAtTop,
    diffPastAScreen,
    diffBackAtTop,
    diffAfterTop,
  }
  checks["capsuleOverTheDiffShowsPastAScreen"] = diffAtTop === "false" && diffPastAScreen === "true"
  checks["capsuleOverTheDiffScrollsItToTheTop"] = diffBackAtTop && diffAfterTop === "false"

  // Escape in a menu closes the menu only: the page's back control is not pressed with it.
  log("Escape in a menu")
  const hrefBefore = router.state.location.href
  press(await element("the branch's menu", "[data-top-bar] [data-row-menu]"))
  const pageMenu = await element("the branch's menu", '[role="menu"][data-open]')
  key("Escape", pageMenu)
  await waitFor("the menu to close", () => one('[role="menu"]') === null, 5000)
  await frames(4)
  report["escapeInAMenu"] = {
    hrefBefore,
    hrefAfter: router.state.location.href,
    backShown: one("[data-back]") !== null,
  }
  checks["escapeInAMenuStaysOnThePage"] =
    router.state.location.href === hrefBefore && one("[data-back]") !== null

  // Pressing the page's "…": it opens and closes on the release, and the box its menu is placed
  // against holds still while pressed (press-check.tsx). A select is pressed in Settings.
  await checkPress(
    {
      menu: await element("the branch's menu", "[data-top-bar] [data-row-menu]"),
      plain: await element("the Reload button", '[data-top-bar] [data-action="reload"]'),
    },
    checks,
    report,
    { frames, log }
  )

  // A dialog's body and the sidebar's list keep the scroll bar's room too: their content is as
  // wide when they scroll as when they do not (a drawer's body is measured below). Escape in the
  // dialog closes the dialog only: the page's back control (which Escape presses otherwise) is
  // not pressed with it.
  log("a dialog's body and the sidebar's list, short and long")
  press(await element("the branch's menu", "[data-top-bar] [data-row-menu]"))
  const pushItem = await element(
    "the menu's Push",
    '[role="menu"][data-open] [data-action="operation-push"]'
  )
  pushItem.click()
  const dialogBody = await element(
    "the operation's dialog",
    '[data-dialog="operation"] [data-slot="dialog-body"]'
  )
  await waitFor(
    "the dialog's preview",
    () => one('[data-dialog="operation"]')?.dataset["reading"] === "false"
  )
  await frames()
  const dialogWidths = await boxWidths(dialogBody)
  const dialogHref = router.state.location.href
  key("Escape", document.activeElement ?? dialogBody)
  const dialogClosedByEscape = await pollUntil(
    () => one('[data-dialog="operation"]') === null,
    5000
  )
  if (!dialogClosedByEscape) {
    press(await element("the dialog's Cancel", '[data-action="operation-cancel"]'))
    await waitFor("the dialog to close", () => one('[data-dialog="operation"]') === null)
  }
  await frames(4)
  report["escapeInADialog"] = {
    closed: dialogClosedByEscape,
    hrefBefore: dialogHref,
    hrefAfter: router.state.location.href,
    backShown: one("[data-back]") !== null,
  }
  checks["escapeClosesTheDialogOnly"] =
    dialogClosedByEscape && router.state.location.href === dialogHref && one("[data-back]") !== null
  const sidebarWidths = await boxWidths(
    await element("the sidebar's list", 'aside nav[aria-label="Repository list"]')
  )
  report["boxWidths"] = { dialog: dialogWidths, sidebar: sidebarWidths }
  checks["dialogBodyIsAsWideWhenItScrollsAsWhenItDoesNot"] = asWide(dialogWidths)
  checks["sidebarListIsAsWideWhenItScrollsAsWhenItDoesNot"] = asWide(sidebarWidths)

  // The segmented control's thumb glides to a new tab, and stands still with less motion.
  log("the tabs' thumb")
  const tab = (name: string) => one(`[data-tab="${name}"]`)
  await element("the Commits tab", '[data-tab="commits"]')
  press(tab("commits") ?? document.body)
  await frames(2)
  const gliding = thumbState()
  await pollUntil(() => thumbState().gliding === false, 3000)
  await frames()
  const landed = thumbState()
  setPreference("motion", "reduce")
  await frames()
  const reduced = document.documentElement.dataset["motion"]
  press(tab("uncommitted") ?? document.body)
  await frames(2)
  const still = thumbState()
  setPreference("motion", "system")
  await frames()
  report["thumb"] = {
    gliding,
    landed,
    reduced,
    still,
    motionAfter: document.documentElement.dataset["motion"] ?? null,
  }
  checks["thumbGlidesToTheChosenTab"] =
    gliding.gliding === true &&
    landed.gliding === false &&
    Math.abs(landed.x - (landed.target ?? -1)) <= 1
  checks["thumbStandsStillWithLessMotion"] =
    reduced === "reduce" && still.gliding === false && Math.abs(still.x - (still.target ?? -1)) <= 1
  checks["motionSettingCanBeUndone"] = document.documentElement.dataset["motion"] === undefined

  // A page's view is as wide when it scrolls as when it does not: the room for the scroll bar
  // is the same in both (Magpie: nothing moves). Measured on the second repository's short
  // list, then with a spacer made for the test at the foot of its content; and, to show the
  // measurement catches the fault, on a box made for the test with the room kept as it was
  // (`scrollbar-gutter: stable` with `overflow-y: auto`).
  log("a page's width, short and long")
  await within(
    "the navigation",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(second) } }),
    WAIT_MS
  )
  // One branch: its list is short. Waited for until the long list's rows are gone.
  await waitFor("the second repository's list", () => rows().length > 0 && rows().length < 5)
  await frames()
  const widths = await viewWidths()
  report["viewWidth"] = widths
  checks["pageViewIsAsWideWhenItScrollsAsWhenItDoesNot"] =
    !widths.short.scrolls &&
    widths.long.scrolls &&
    widths.short.client === widths.long.client &&
    widths.short.content === widths.long.content
  checks["shortPageViewDoesNotScrollAtAll"] =
    widths.short.scrollTopAfterTrying === 0 && widths.short.capsule === "false"
  checks["controlGutterAsBeforeChangesWidth"] =
    widths.control.short.client !== widths.control.long.client

  // The sidebar's selection springs from row to row.
  log("the sidebar's spring")
  await within(
    "the navigation",
    router.navigate({ to: "/repos/$repoId", params: { repoId: String(second) } }),
    WAIT_MS
  )
  const shape = await element("the sidebar's highlight", "aside ul > [data-nav-hl]")
  const secondRow = await element(
    "the second repository's row",
    `aside [data-repository-path="${attr(args.doomed)}"]`
  )
  await pollUntil(
    () => Math.abs(new DOMMatrixReadOnly(shape.style.transform).m42 - secondRow.offsetTop) < 0.5,
    3000
  )
  const firstRow = await element(
    "the first repository's row",
    `aside [data-repository-path="${attr(args.repo)}"]`
  )
  const positions: Array<number> = []
  const goingTo = router.navigate({ to: "/repos/$repoId", params: { repoId: String(id) } })
  for (let frame = 0; frame < 40; frame += 1) {
    await within("an animation frame", nextFrame(), 5000)
    positions.push(Math.round(new DOMMatrixReadOnly(shape.style.transform).m42 * 10) / 10)
  }
  await within("the navigation", goingTo, WAIT_MS)
  const between = positions.filter(
    (y) =>
      y > Math.min(firstRow.offsetTop, secondRow.offsetTop) + 0.5 &&
      y < Math.max(firstRow.offsetTop, secondRow.offsetTop) - 0.5
  ).length
  report["sidebarSpring"] = {
    from: secondRow.offsetTop,
    to: firstRow.offsetTop,
    positions,
    framesBetween: between,
  }
  checks["sidebarHighlightSpringsToTheChosenRow"] =
    between >= 3 && Math.abs((positions.at(-1) ?? Number.NaN) - firstRow.offsetTop) < 0.5

  // Rule 11: a drawer open (a branch's, from its row's menu: a branch's page has none), the top bar
  // and the sidebar are inert; Escape closes the drawer alone and leaves the page where it is.
  log("the drawer")
  await waitFor("the list", () => rows().length > 400, 20_000)
  const drawerHref = router.state.location.href
  const drawerMenu = rows()[0]?.querySelector<HTMLElement>("[data-row-menu]")
  if (drawerMenu == null) throw new Error("the list's first row has no menu")
  press(drawerMenu)
  press(
    await element("Details and note…", '[role="menu"][data-open] [data-action="branch-details"]')
  )
  await element("the drawer", '[data-drawer="branch"]')
  await frames()
  // Its body is as wide when it scrolls as when it does not, like a page's view.
  const drawerWidths = await boxWidths(
    await element("the drawer's body", '[data-drawer="branch"] [data-slot="sheet-body"]')
  )
  const inertWithDrawer = {
    sidebar: one("aside")?.inert,
    topBar: one("[data-top-bar]")?.inert,
  }
  key("Escape", document.activeElement ?? document.body)
  await waitFor("the drawer to close", () => one("[data-modal-popup]") === null)
  await frames()
  const inertAfter = { sidebar: one("aside")?.inert, topBar: one("[data-top-bar]")?.inert }
  const stillOnTheList = router.state.location.href === drawerHref && rows().length > 400
  report["drawer"] = { inertWithDrawer, inertAfter, stillOnTheList, widths: drawerWidths }
  checks["shellIsInertUnderTheDrawer"] =
    inertWithDrawer.sidebar === true && inertWithDrawer.topBar === true
  checks["shellComesBackAfterTheDrawer"] =
    inertAfter.sidebar === false && inertAfter.topBar === false
  checks["escapeClosesTheDrawerOnly"] = stillOnTheList
  checks["drawerBodyIsAsWideWhenItScrollsAsWhenItDoesNot"] = asWide(drawerWidths)

  // Rule 4: an inner box takes the wheel only while it overflows. A box made for the test
  // inside the page: scripted wheel events do not scroll, so only the marking is checked.
  log("inner scrollers")
  await openList(router, id)
  const page = view()?.firstElementChild
  if (!(page instanceof HTMLElement)) throw new Error("the list has no content")
  const box = (tall: boolean) => {
    const outer = document.createElement("div")
    outer.style.cssText = "height:80px;overflow-y:auto"
    const inner = document.createElement("div")
    inner.style.height = tall ? "300px" : "40px"
    outer.append(inner)
    page.prepend(outer)
    return outer
  }
  const overflowing = box(true)
  const short = box(false)
  // Boxes are marked once the frame after the pointer came over them has been drawn, and not
  // while a wheel gesture goes on (holds.ts): no wheel for a while, then each box in turn.
  await sleep(400)
  hover(
    overflowing.firstElementChild instanceof HTMLElement
      ? overflowing.firstElementChild
      : overflowing
  )
  const overflowingMarked = await pollUntil(() => holds(overflowing) === "contain", 2000)
  hover(short.firstElementChild instanceof HTMLElement ? short.firstElementChild : short)
  await frames(3)
  await sleep(100)
  const marks = {
    overflowing: holds(overflowing),
    overflowingMarked,
    short: holds(short),
  }
  leave(short)
  overflowing.remove()
  short.remove()
  report["innerScrollers"] = marks
  checks["innerScrollerHoldsTheWheelOnlyWhenItOverflows"] =
    marks.overflowing === "contain" && marks.short !== "contain"

  // Rule 2 and rule 13, in Settings.
  log("settings: typing and rows that open")
  await within("the navigation to /settings", router.navigate({ to: "/settings" }), WAIT_MS)
  const pathRow = await element("PATH's row", "[data-path-source]")
  const toggle = pathRow.querySelector<HTMLElement>("[data-fold-toggle]")
  const words = pathRow.querySelector<HTMLElement>(".text-muted-foreground")
  if (toggle === null || words === null) throw new Error("PATH's row has no fold")
  // A fold's toggle in place: pressed, its box holds still and its face gives (press-check).
  const foldPressed = foldPress(toggle, pressRules())
  report["pressSettingsFold"] = foldPressed
  checks["pressSettingsFoldBoxHoldsStillWhileItsFaceGives"] = foldPressed.holds
  const expandedBefore = toggle.getAttribute("aria-expanded")
  press(words)
  await frames()
  const expandedByRow = toggle.getAttribute("aria-expanded")
  const label = pathRow.querySelector<HTMLElement>("[data-fold-panel] [data-path-label]")
  replaceClipboard(async () => {})
  try {
    if (label !== null) label.click()
    await frames()
  } finally {
    replaceClipboard(undefined)
  }
  const expandedAfterLabel = toggle.getAttribute("aria-expanded")
  report["disclosureRow"] = { expandedBefore, expandedByRow, expandedAfterLabel }
  checks["rowClickOpensItsFold"] = expandedBefore === "false" && expandedByRow === "true"
  checks["aControlInTheRowKeepsItsClick"] = label !== null && expandedAfterLabel === "true"
  // The page is now taller than the window (PATH's folders open): type where it is scrolled.
  const settingsView = view()
  if (settingsView === null) throw new Error("Settings has no view")
  const choose = await element("git's fold", '[data-tool-choose="git"] [data-fold-toggle]')
  press(choose)
  const input = await element("git's path field", '[data-tool-input="git"]')
  await frames(6)
  const inputAt =
    settingsView.scrollTop +
    input.getBoundingClientRect().top -
    settingsView.getBoundingClientRect().top
  wheelTo(settingsView, Math.max(0, inputAt - 120))
  await frames(4)
  const typedFrom = { scrollTop: settingsView.scrollTop, top: input.getBoundingClientRect().top }
  input.focus()
  for (const letter of "/nonexistent/gitool/git") {
    document.execCommand("insertText", false, letter)
    await within("an animation frame", nextFrame(), 5000)
  }
  await frames()
  const typedTo = { scrollTop: settingsView.scrollTop, top: input.getBoundingClientRect().top }
  report["typing"] = {
    typedFrom,
    typedTo,
    scrollable: settingsView.scrollHeight > settingsView.clientHeight,
  }
  checks["typingMovesNothing"] =
    settingsView.scrollHeight > settingsView.clientHeight &&
    typedFrom.scrollTop === typedTo.scrollTop &&
    Math.abs(typedFrom.top - typedTo.top) <= 1
  report["keeper"] = {
    matchMediaReducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  }

  // Pressing a select (the app's one: the terminal sessions open in): its list opens and closes
  // on the release, and the box it is placed against holds still while pressed. Scrolled to as a
  // reader would (a wheel), to the middle of the window, so that its list has room on both
  // sides and is placed against it, not against the window's edge.
  log("settings: a select pressed")
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  const terminalSelect = await element("the terminal select", "[data-terminal-select]")
  const selectAt =
    settingsView.scrollTop +
    terminalSelect.getBoundingClientRect().top -
    settingsView.getBoundingClientRect().top
  wheelTo(settingsView, Math.max(0, Math.round(selectAt - settingsView.clientHeight / 2)))
  await frames(4)
  report["selectPlace"] = {
    top: Math.round(terminalSelect.getBoundingClientRect().top),
    window: window.innerHeight,
  }
  await checkSelectPress(terminalSelect, checks, report, { frames, log })

  await languageSwitch(router, id, checks, report)
}

type Words = {
  lang: string
  settingsLink: string | null
  repositoriesHeading: string | null
  languageControl: string | null
  systemChoice: string | null
}

/** A few words on screen in Settings and the sidebar, and the document's language. */
function wordsOnScreen(): Words {
  return {
    lang: document.documentElement.lang,
    settingsLink: one("[data-settings-link] span")?.textContent ?? null,
    repositoriesHeading: one("aside nav h2")?.textContent ?? null,
    languageControl: one('[data-preference="language"]')?.getAttribute("aria-label") ?? null,
    systemChoice: one('[data-preference="colorScheme"] [data-value="system"]')?.textContent ?? null,
  }
}

/** Those words as the catalog has them in `language`. */
function wordsIn(language: Language): Words {
  const words = i18n.getFixedT(language)
  return {
    lang: language,
    settingsLink: words("settings.page.title"),
    repositoriesHeading: words("repos.sidebar.repositories"),
    languageControl: words("settings.appearance.language"),
    systemChoice: words("settings.appearance.system"),
  }
}

const sameWords = (a: Words, b: Words) => JSON.stringify(a) === JSON.stringify(b)

type CommitWords = { lang: string; tab: string | null; commit: string | null }

/** Words of the commit interface on a branch's page: the Uncommitted tab's name, the Commit… button. */
function commitWordsOnScreen(): CommitWords {
  return {
    lang: document.documentElement.lang,
    // The tab's own name, before the count that follows it.
    tab: one('[data-tab="uncommitted"]')?.firstChild?.textContent ?? null,
    commit: one('[data-action="commit"]')?.textContent ?? null,
  }
}

function commitWordsIn(language: Language): CommitWords {
  const words = i18n.getFixedT(language)
  return {
    lang: language,
    tab: words("staging.tab.uncommitted"),
    commit: words("staging.bar.commit"),
  }
}

/**
 * The language, chosen in Settings: Simplified Chinese, then English again. `<html lang>`
 * follows, the page does not reload (the same time origin, the same elements, the path typed
 * into git's field before still there), and a few words on screen turn Chinese and back. Then
 * the same on the base branch's page for the commit interface's words (switched by the
 * preference, as Settings does: its control is not on that page). Last of all, and English
 * again whatever happens: the rest of the check reads English words.
 */
async function languageSwitch(router: AnyRouter, id: number, checks: Checks, report: Report) {
  log("settings: the language, to Chinese and back")
  const choice = (value: string) =>
    element(`the language choice ${value}`, `[data-preference="language"] [data-value="${value}"]`)
  const origin = performance.timeOrigin
  const appearance = await element("the Appearance section", "[data-appearance]")
  const typed = document.querySelector<HTMLInputElement>('[data-tool-input="git"]')?.value ?? null
  const before = wordsOnScreen()
  let chinese: Words
  let english: Words
  try {
    press(await choice("zh-Hans"))
    await waitFor("the page in Chinese", () => document.documentElement.lang === "zh-Hans")
    await frames()
    chinese = wordsOnScreen()
    press(await choice("en"))
    await waitFor("the page in English again", () => document.documentElement.lang === "en")
    await frames()
    english = wordsOnScreen()
  } finally {
    setPreference("language", "en")
  }
  const typedAfter =
    document.querySelector<HTMLInputElement>('[data-tool-input="git"]')?.value ?? null
  const stayed = {
    timeOrigin: performance.timeOrigin === origin,
    sameSection: appearance.isConnected,
    // Only when the typing before filled the field (`typingMovesNothing` checks where it is,
    // not what it holds): an empty field says nothing about a reload.
    typed: typed === null || typed === "" ? null : typedAfter === typed,
  }
  report["languageSwitch"] = { before, chinese, english, expected: wordsIn("zh-Hans"), stayed }
  checks["languageSwitchFollowsTheChoice"] =
    before.lang === "en" && chinese.lang === "zh-Hans" && english.lang === "en"
  checks["languageSwitchDoesNotReload"] =
    stayed.timeOrigin && stayed.sameSection && stayed.typed !== false
  checks["languageSwitchChangesTheWords"] =
    sameWords(before, wordsIn("en")) &&
    sameWords(chinese, wordsIn("zh-Hans")) &&
    sameWords(english, wordsIn("en"))

  log("the base branch: the commit interface's words, to Chinese and back")
  await within(
    "the navigation to the base branch",
    router.navigate({
      to: "/repos/$repoId/branch",
      params: { repoId: String(id) },
      search: { branch: "main" },
    }),
    WAIT_MS
  )
  await element("the Uncommitted tab", '[data-tab="uncommitted"]')
  await element("the Commit button", '[data-action="commit"]')
  const commitBefore = commitWordsOnScreen()
  let commitChinese: CommitWords
  let commitEnglish: CommitWords
  try {
    setPreference("language", "zh-Hans")
    await waitFor("the page in Chinese", () => document.documentElement.lang === "zh-Hans")
    await frames()
    commitChinese = commitWordsOnScreen()
    setPreference("language", "en")
    await waitFor("the page in English again", () => document.documentElement.lang === "en")
    await frames()
    commitEnglish = commitWordsOnScreen()
  } finally {
    setPreference("language", "en")
  }
  report["languageSwitchCommitWords"] = {
    before: commitBefore,
    chinese: commitChinese,
    english: commitEnglish,
    expected: commitWordsIn("zh-Hans"),
  }
  const sameCommitWords = (a: CommitWords, b: CommitWords) =>
    JSON.stringify(a) === JSON.stringify(b)
  checks["languageSwitchChangesTheCommitWords"] =
    sameCommitWords(commitBefore, commitWordsIn("en")) &&
    sameCommitWords(commitChinese, commitWordsIn("zh-Hans")) &&
    sameCommitWords(commitEnglish, commitWordsIn("en"))
}

/** Runs the check; see `UiArgs`. Reports every check by name; `error` lists the failed ones. */
export async function runUiCheck(
  router: AnyRouter,
  queryClient: QueryClient,
  args: UiArgs
): Promise<Report> {
  const { checks, decidedAt } = trackedChecks()
  const report: Report = { check: "ui", checks }
  step = "starting"
  await judgeRun({
    report,
    checks,
    decidedAt,
    step: () => step,
    run: async () => {
      // Settings lists the folders scanned for agent sessions and asks whether each is there;
      // the defaults are this person's own, so point it at none before Settings is opened.
      await backend.sessionRootsSet([])
      await run(router, queryClient, args, checks, report)
    },
    what: "the ui check to finish",
    limitMs: PHASE_MS,
  })
  report["viewport"] = `${window.innerWidth}x${window.innerHeight}`
  report["hasFocus"] = document.hasFocus()
  return report
}
