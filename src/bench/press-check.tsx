import { Menu } from "@base-ui/react/menu"
import { createRoot } from "react-dom/client"

import { key, press, pressDown, release, rightClick } from "@/bench/pointer"
import { animationsEnded, pollUntil } from "@/bench/wait"
import { ChevronRightIcon } from "@/components/icons"
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible"

/**
 * Pressing a popup's trigger (a menu's "…" on a branch page, a select in Settings), checked in the
 * `ui` self-test: the popup opens and closes on the release, never on the press, and the box it is placed
 * against does not scale while pressed, so the popup cannot move as the press springs back.
 *
 * A page cannot make `:active` (it comes from the real mouse), so the press is played from the
 * stylesheets themselves: every rule that applies only while pressed and scales or moves what it
 * matches is found (`pressRules`), and its transform is put inline on the elements it would match
 * under a press on the trigger (`playPress`). That is what the owner's mouse would draw, and what
 * the popup is then placed by. Two controls keep it honest: the same measurement does see a popup
 * move when the trigger itself is scaled, and a raw Base UI menu does open on a press alone.
 *
 * A fold's toggle (components/ui/collapsible.tsx), as wide as an operation's dialog, keeps its
 * box too and its own parts give, each toward its start; a button as wide that gives as a whole
 * is the control that shows the measurement sees its ends move.
 */

type Checks = Record<string, boolean>
type Report = Record<string, unknown>

/** A rule that applies only while pressed and changes how its element is drawn in place. */
type PressRule = { selector: string; bare: string; transform: string; scale: string }

const ACTIVE = /:active(?![\w-])/
const EVERY_ACTIVE = /:active(?![\w-])/g

/** Every rule of the page's stylesheets that scales or moves what it matches while `:active`. */
export function pressRules(): Array<PressRule> {
  const found: Array<PressRule> = []
  const visit = (rules: CSSRuleList, parent: string | undefined) => {
    for (const rule of Array.from(rules)) {
      let selector = parent
      if (rule instanceof CSSStyleRule) {
        // A nested rule's `&` is its parent's selector.
        selector =
          parent === undefined ? rule.selectorText : rule.selectorText.replaceAll("&", parent)
        const transform = rule.style.getPropertyValue("transform")
        const scale = rule.style.getPropertyValue("scale")
        const moves = [transform, scale].some((value) => value !== "" && value !== "none")
        if (moves && ACTIVE.test(selector))
          found.push({ selector, bare: selector.replaceAll(EVERY_ACTIVE, ""), transform, scale })
      }
      // @layer, @media, @supports and nested rules: their rules count as the sheet's.
      if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList) visit(rule.cssRules, selector)
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      visit(sheet.cssRules, undefined)
    } catch {
      // A sheet from elsewhere cannot be read; the app ships none.
    }
  }
  return found
}

const matches = (element: Element, selector: string) => {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

/**
 * The press rules that would apply to `trigger` and to what is inside it while it is pressed
 * (`:active` holds for the element under the pointer and everything around it, so for anything
 * in the trigger too).
 */
function pressedBy(trigger: HTMLElement, rules: ReadonlyArray<PressRule>) {
  const elements = [trigger, ...trigger.querySelectorAll<HTMLElement>("*")]
  return elements.flatMap((element) =>
    rules.filter((rule) => matches(element, rule.bare)).map((rule) => ({ element, rule }))
  )
}

/** Draws `trigger` as pressed, from the rules; returns what puts it back. */
export function playPress(trigger: HTMLElement, rules: ReadonlyArray<PressRule>) {
  const touched = new Map<HTMLElement, string>()
  for (const { element, rule } of pressedBy(trigger, rules)) {
    if (!touched.has(element)) touched.set(element, element.style.cssText)
    element.style.transition = "none"
    if (rule.transform !== "") element.style.transform = rule.transform
    if (rule.scale !== "") element.style.scale = rule.scale
  }
  return () => {
    for (const [element, cssText] of touched) element.style.cssText = cssText
  }
}

type Box = { x: number; y: number; width: number; height: number }
const tenth = (value: number) => Math.round(value * 10) / 10
const boxOf = (element: Element | null): Box | null => {
  if (element === null) return null
  const rect = element.getBoundingClientRect()
  return {
    x: tenth(rect.x),
    y: tenth(rect.y),
    width: tenth(rect.width),
    height: tenth(rect.height),
  }
}
/** How far apart two boxes are drawn: the larger of their corners' distances. */
const apart = (a: Box | null, b: Box | null) =>
  a === null || b === null
    ? Number.POSITIVE_INFINITY
    : tenth(
        Math.max(
          Math.abs(a.x - b.x),
          Math.abs(a.y - b.y),
          Math.abs(a.x + a.width - (b.x + b.width)),
          Math.abs(a.y + a.height - (b.y + b.height))
        )
      )

const isOpen = (trigger: HTMLElement) => trigger.getAttribute("aria-expanded") === "true"
/**
 * Escape to the open menu, only when it is open: on a branch page an Escape with nothing open
 * presses the way back, and a failed open would take the rest of the run off the page.
 */
function closeMenu(trigger: HTMLElement) {
  if (isOpen(trigger)) key("Escape", document.querySelector('[role="menu"][data-open]') ?? trigger)
}
/** Where the open menu and the open select list are placed: their positioners. */
const menuOpen = () => document.querySelector('[role="menu"][data-open]')?.parentElement ?? null
const listOpen = () =>
  document.querySelector('[data-slot="select-content"][data-open]')?.parentElement ?? null

type Helpers = {
  /** A few animation frames drawn (fails the run when the window is not drawn). */
  frames: (count?: number) => Promise<void>
  log: (step: string) => void
}

/**
 * Has the popups reposition now: they follow their anchor on a resize of the window (Floating
 * UI's autoUpdate), which a script can send; then waits until that is drawn.
 */
async function reposition(frames: Helpers["frames"]) {
  window.dispatchEvent(new Event("resize"))
  await frames(4)
}

/**
 * Presses `trigger` from the stylesheets while its popup (`positioner()`) is open, and once more
 * scales the trigger itself, which an anchor that gives would do: the popup must hold still the
 * first time and move the second (the measurement can see a move).
 */
async function holdsStill(
  trigger: HTMLElement,
  positioner: () => Element | null,
  rules: ReadonlyArray<PressRule>,
  { frames }: Helpers
) {
  await animationsEnded()
  await frames()
  const pressed = pressedBy(trigger, rules)
  // A menu's button gives through its face; a select through its own parts (its value).
  const face =
    trigger.querySelector<HTMLElement>("[data-press-face]") ??
    trigger.querySelector<HTMLElement>(":scope > :not(svg)")
  const before = { popup: boxOf(positioner()), trigger: boxOf(trigger), face: boxOf(face) }

  const undo = playPress(trigger, rules)
  await reposition(frames)
  const during = { popup: boxOf(positioner()), trigger: boxOf(trigger), face: boxOf(face) }
  undo()
  await reposition(frames)

  const kept = trigger.style.cssText
  trigger.style.transition = "none"
  trigger.style.transform = "scale(0.9)"
  await reposition(frames)
  const control = boxOf(positioner())
  trigger.style.cssText = kept
  await reposition(frames)

  const faceShrank =
    before.face !== null && during.face !== null && during.face.width <= before.face.width * 0.98
  const result = {
    rulesOnTheAnchor: pressed.filter(({ element }) => element === trigger).map(({ rule }) => rule),
    rulesInside: pressed
      .filter(({ element }) => element !== trigger)
      .map(({ element, rule }) => ({
        element: element.dataset["pressFace"] === undefined ? element.tagName : "face",
        ...rule,
      })),
    before,
    during,
    popupMoved: apart(before.popup, during.popup),
    triggerMoved: apart(before.trigger, during.trigger),
    faceShrank,
    controlPopupMoved: apart(before.popup, control),
  }
  return {
    ...result,
    holds:
      result.rulesOnTheAnchor.length === 0 &&
      result.rulesInside.length > 0 &&
      faceShrank &&
      result.triggerMoved <= 0.25 &&
      result.popupMoved <= 0.5 &&
      result.controlPopupMoved >= 0.5,
  }
}

/** Press only, then release; then, open, press only again, then release. */
async function opensAndClosesOnRelease(trigger: HTMLElement, { frames }: Helpers) {
  pressDown(trigger)
  await frames(4)
  const openWhileDown = isOpen(trigger)
  release(trigger)
  const openAfterRelease = await pollUntil(() => isOpen(trigger), 3000)
  await frames()
  pressDown(trigger)
  await frames(4)
  const stillOpenWhileDown = isOpen(trigger)
  return {
    openWhileDown,
    openAfterRelease,
    stillOpenWhileDown,
    /** Releases the second press; resolves with whether that closed the popup. */
    finish: async () => {
      release(trigger)
      return pollUntil(() => !isOpen(trigger), 3000)
    },
  }
}

/**
 * A raw Base UI menu, with none of the app's handlers, pressed and not released: it opens, so a
 * press alone on the app's menu would have been seen to open it within the same frames.
 */
async function rawMenuOpensOnThePress({ frames }: Helpers) {
  const host = document.createElement("div")
  host.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:40"
  document.body.append(host)
  const root = createRoot(host)
  root.render(
    <Menu.Root>
      <Menu.Trigger data-raw-menu-trigger>raw</Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner>
          <Menu.Popup data-raw-menu>
            <Menu.Item>one</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
  try {
    const appeared = await pollUntil(
      () => host.querySelector("[data-raw-menu-trigger]") !== null,
      3000
    )
    const trigger = host.querySelector<HTMLElement>("[data-raw-menu-trigger]")
    if (!appeared || trigger === null) return false
    await frames()
    pressDown(trigger)
    await frames(4)
    const opened = isOpen(trigger)
    release(trigger)
    await frames()
    if (isOpen(trigger)) key("Escape", document.querySelector("[data-raw-menu]") ?? trigger)
    await pollUntil(() => !isOpen(trigger), 3000)
    return opened
  } finally {
    root.unmount()
    host.remove()
  }
}

/** How far apart two boxes start, sideways. */
const movedSideways = (a: Box | null, b: Box | null) =>
  a === null || b === null ? Number.POSITIVE_INFINITY : tenth(Math.abs(a.x - b.x))

/**
 * A fold's toggle drawn pressed, from the rules: which rules land on its box and on its parts,
 * how far its box moved, how far its chevron and its label's start moved, and whether the
 * label gave.
 */
export function foldPress(trigger: HTMLElement, rules: ReadonlyArray<PressRule>) {
  const chevron = trigger.querySelector<SVGElement>(":scope > svg")
  const label = trigger.querySelector<HTMLElement>(":scope > span")
  const pressed = pressedBy(trigger, rules)
  const measure = () => ({ box: boxOf(trigger), chevron: boxOf(chevron), label: boxOf(label) })
  const before = measure()
  const undo = playPress(trigger, rules)
  const during = measure()
  undo()
  const labelGave =
    before.label !== null &&
    during.label !== null &&
    during.label.width <= before.label.width * 0.98
  const result = {
    // Its turn as it opens: index.css must not take it over.
    chevronTransition:
      chevron === null
        ? null
        : `${getComputedStyle(chevron).transitionProperty} ${getComputedStyle(chevron).transitionDuration}`,
    rulesOnTheBox: pressed
      .filter(({ element }) => element === trigger)
      .map(({ rule }) => rule.selector),
    rulesOnItsParts: pressed
      .filter(({ element }) => element !== trigger)
      .map(({ element, rule }) => `${element.tagName.toLowerCase()}: ${rule.selector}`),
    before,
    during,
    boxMoved: apart(before.box, during.box),
    labelGave,
    chevronMoved: movedSideways(before.chevron, during.chevron),
    labelStartMoved: movedSideways(before.label, during.label),
  }
  return {
    ...result,
    holds:
      result.rulesOnTheBox.length === 0 &&
      result.rulesOnItsParts.length > 0 &&
      result.boxMoved <= 0.25 &&
      labelGave &&
      result.chevronTransition !== null &&
      result.chevronTransition.includes("rotate") &&
      result.chevronMoved <= 1 &&
      result.labelStartMoved <= 1,
  }
}

/**
 * The shared fold toggle across an operation's dialog (1000px) with a summary long enough to
 * be cut, and a button as wide that gives as a whole (the control): pressed, the toggle's box,
 * chevron and label's start hold still and the summary is still cut; the control's ends move.
 */
async function stretchedFoldPress(rules: ReadonlyArray<PressRule>, { frames }: Helpers) {
  const host = document.createElement("div")
  host.style.cssText =
    "position:fixed;left:8px;top:8px;width:1000px;display:flex;flex-direction:column;opacity:0;pointer-events:none;z-index:-1"
  document.body.append(host)
  const root = createRoot(host)
  root.render(
    <>
      <Collapsible render={<div className="flex min-w-0 flex-col" />}>
        <CollapsibleTrigger
          data-test-fold
          size="md"
          placement="line"
          label="Output"
          summary={"a last line of output long enough to be cut short at the end ".repeat(4)}
        />
      </Collapsible>
      <button
        type="button"
        data-test-wide
        className="mp-press -mx-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs"
      >
        <ChevronRightIcon className="size-3 shrink-0" />
        <span className="shrink-0 font-medium">Commands</span>
      </button>
    </>
  )
  try {
    await pollUntil(() => host.querySelector("[data-test-wide]") !== null, 3000)
    await frames()
    const fold = host.querySelector<HTMLElement>("[data-test-fold]")
    const wide = host.querySelector<HTMLElement>("[data-test-wide]")
    const summary = host.querySelector<HTMLElement>("[data-test-fold] [data-fold-summary]")
    if (fold === null || wide === null || summary === null) return null
    const pressed = foldPress(fold, rules)
    const cut = summary.scrollWidth > summary.clientWidth
    const wideBefore = boxOf(wide)
    const undo = playPress(wide, rules)
    const wideDuring = boxOf(wide)
    undo()
    return {
      fold: pressed,
      summaryCut: cut,
      control: { before: wideBefore, during: wideDuring, moved: apart(wideBefore, wideDuring) },
    }
  } finally {
    root.unmount()
    host.remove()
  }
}

/**
 * The checks, on a branch page (its top bar's "…" and its status select). `plain` is a button
 * that opens no popup: it must still give as a whole when pressed.
 */
export async function checkPress(
  { menu, plain }: { menu: HTMLElement; plain: HTMLElement },
  checks: Checks,
  report: Report,
  helpers: Helpers
) {
  const { frames, log } = helpers
  const rules = pressRules()
  report["pressRules"] = rules.map((rule) => rule.selector)

  log("press: the raw menu (control)")
  const rawOpened = await rawMenuOpensOnThePress(helpers)
  checks["pressControlRawMenuOpensOnAPressAlone"] = rawOpened

  log("press: the branch's menu")
  const menuSteps = await opensAndClosesOnRelease(menu, helpers)
  const menuStill = await holdsStill(menu, menuOpen, rules, helpers)
  const menuClosed = await menuSteps.finish()
  closeMenu(menu)
  await pollUntil(() => document.querySelector('[role="menu"]') === null, 3000)
  await frames()

  // A right-click first (no menu there: the top bar is not a row): the next left click opens.
  rightClick(menu)
  await frames()
  press(menu)
  const openAfterRightClick = await pollUntil(() => isOpen(menu), 3000)
  closeMenu(menu)
  await pollUntil(() => !isOpen(menu), 3000)
  await frames()
  // The keyboard as before: an arrow key, and the click Enter and Space make (no pointer, detail 0).
  key("ArrowDown", menu)
  const openByArrow = await pollUntil(() => isOpen(menu), 3000)
  closeMenu(menu)
  await pollUntil(() => !isOpen(menu), 3000)
  await frames()
  menu.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }))
  const openByKeyClick = await pollUntil(() => isOpen(menu), 3000)
  const firstItemHighlighted =
    document
      .querySelector('[role="menu"][data-open] [role="menuitem"]')
      ?.hasAttribute("data-highlighted") ?? false
  closeMenu(menu)
  await pollUntil(() => !isOpen(menu), 3000)
  await pollUntil(() => document.querySelector('[role="menu"]') === null, 3000)
  await frames()

  report["pressMenu"] = {
    rawOpened,
    openWhileDown: menuSteps.openWhileDown,
    openAfterRelease: menuSteps.openAfterRelease,
    stillOpenWhileDown: menuSteps.stillOpenWhileDown,
    closedAfterRelease: menuClosed,
    still: menuStill,
    openAfterRightClick,
    openByArrow,
    openByKeyClick,
    firstItemHighlighted,
  }
  checks["pressMenuOpensOnTheReleaseNotThePress"] =
    !menuSteps.openWhileDown && menuSteps.openAfterRelease
  checks["pressMenuClosesOnTheReleaseNotThePress"] = menuSteps.stillOpenWhileDown && menuClosed
  checks["pressMenuAnchorHoldsStillWhileItsFaceGives"] = menuStill.holds
  checks["pressMenuOpensAfterARightClick"] = openAfterRightClick
  checks["pressMenuStillOpensFromTheKeyboard"] = openByArrow && openByKeyClick

  // A button that opens nothing gives as a whole, as before.
  const plainRules = pressedBy(plain, rules)
  const plainBefore = boxOf(plain)
  const undo = playPress(plain, rules)
  const plainDuring = boxOf(plain)
  undo()
  report["pressPlainButton"] = {
    rules: plainRules.filter(({ element }) => element === plain).map(({ rule }) => rule.selector),
    before: plainBefore,
    during: plainDuring,
  }
  checks["pressPlainButtonStillGivesAsAWhole"] =
    plainRules.some(({ element }) => element === plain) &&
    plainBefore !== null &&
    plainDuring !== null &&
    plainDuring.width <= plainBefore.width * 0.95

  log("press: a fold's toggle across a dialog's width")
  const stretched = await stretchedFoldPress(rules, helpers)
  report["pressFold"] = stretched
  checks["pressFoldBoxHoldsStillWhileItsFaceGives"] =
    stretched !== null && stretched.fold.holds && stretched.summaryCut
  checks["pressControlWideButtonMovesItsEnds"] = stretched !== null && stretched.control.moved >= 10
}

/**
 * Pressing a select (`select`, a `SelectTrigger`, in view with room for its list on both sides):
 * the list opens and closes on the release, and the trigger's box holds still while its content
 * gives, so the list placed against it does not move (with the same control as the menu's).
 */
export async function checkSelectPress(
  select: HTMLElement,
  checks: Checks,
  report: Report,
  helpers: Helpers
) {
  const { frames, log } = helpers
  const rules = pressRules()
  log("press: a select")
  const selectSteps = await opensAndClosesOnRelease(select, helpers)
  const selectStill = await holdsStill(select, listOpen, rules, helpers)
  const selectClosed = await selectSteps.finish()
  // Left open by a failure, the list would cover what the run does next.
  if (isOpen(select))
    key("Escape", document.querySelector('[data-slot="select-content"][data-open]') ?? select)
  await pollUntil(() => document.querySelector('[data-slot="select-content"]') === null, 3000)
  await frames()
  report["pressSelect"] = {
    openWhileDown: selectSteps.openWhileDown,
    openAfterRelease: selectSteps.openAfterRelease,
    stillOpenWhileDown: selectSteps.stillOpenWhileDown,
    closedAfterRelease: selectClosed,
    still: selectStill,
  }
  checks["pressSelectOpensOnTheReleaseNotThePress"] =
    !selectSteps.openWhileDown && selectSteps.openAfterRelease
  checks["pressSelectClosesOnTheReleaseNotThePress"] =
    selectSteps.stillOpenWhileDown && selectClosed
  checks["pressSelectBoxHoldsStillWhileItsContentGives"] = selectStill.holds
}
