import { mustBeDrawn } from "@/bench/frames"
import { hover, leave } from "@/bench/pointer"
import { animationsEnded, pollUntil } from "@/bench/wait"
import { replaceClipboard } from "@/features/paths/clipboard"

/** Hovering waits for the tooltip's delay (300 ms) and its opening. */
const TOOLTIP_MS = 3000

/** The paths of `paths` whose whole text a person can read on the page now. */
export function pathsShownWhole(paths: ReadonlyArray<string>): Array<string> {
  const text = document.body.innerText
  return paths.filter((path) => text.includes(path))
}

/** The whole path in the tooltip that is open, if one is. */
const tooltipPath = () =>
  document.querySelector<HTMLElement>("[data-path-full]")?.textContent ?? undefined

/**
 * Waits until the page is drawn and nothing on it animates, so that a place measured next
 * is where things rest. Without frames an animation never ends: `animationsEnded` gives up
 * and a page still sliding in (its 5px settle) would be measured mid-way, then seen to move
 * once frames came back. A window not drawn for long ends the check as void
 * (`mustBeDrawn`). Says whether it came to rest.
 */
async function atRest(): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await mustBeDrawn()
    if (await animationsEnded()) return true
  }
  return false
}

/** Where an element is on screen, rounded, to compare before and after. */
const placeOf = (element: Element) => {
  const rect = element.getBoundingClientRect()
  return [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(",")
}

/**
 * Whether the open tooltip shows its path whole: nothing cut off sideways, and the popup
 * inside the window.
 */
function tooltipWhole(): boolean {
  const full = document.querySelector<HTMLElement>("[data-path-full]")
  const popup = full?.closest<HTMLElement>("[data-slot=tooltip-content]")
  if (full === null || popup === null || popup === undefined) return false
  const rect = popup.getBoundingClientRect()
  return (
    full.scrollWidth <= full.clientWidth &&
    rect.left >= 0 &&
    rect.top >= 0 &&
    rect.right <= window.innerWidth &&
    rect.bottom <= window.innerHeight
  )
}

/** What hovering `element` shows as its whole path; undefined when no tooltip opened. */
export async function hoveredPath(element: HTMLElement): Promise<string | undefined> {
  return (await hoverLooks(element)).path
}

/**
 * Hovers `element` and says what its tooltip showed, whether whole, and whether the
 * element and what holds it stayed where they were.
 */
async function hoverLooks(element: HTMLElement) {
  const holder = element.parentElement ?? element
  // Measured at rest: a page that has just opened is still sliding in.
  const rested = await atRest()
  const before = [placeOf(element), placeOf(holder)].join(";")
  const moving = movingNow()
  hover(element)
  const opened = await pollUntil(() => tooltipPath() !== undefined, TOOLTIP_MS)
  const path = opened ? tooltipPath() : undefined
  const whole = opened && tooltipWhole()
  const during = [placeOf(element), placeOf(holder)].join(";")
  leave(element)
  await pollUntil(() => tooltipPath() === undefined, TOOLTIP_MS)
  return { path, whole, stayed: before === during, places: { rested, moving, before, during } }
}

/** The animations running now, by name or property: what may move a measured box. */
const movingNow = () =>
  document
    .getAnimations()
    .filter((animation) => animation.playState === "running")
    .map((animation) =>
      animation instanceof CSSAnimation
        ? animation.animationName
        : animation instanceof CSSTransition
          ? animation.transitionProperty
          : "script"
    )

/**
 * Clicks a path label with the clipboard replaced (the real one belongs to whoever is at the
 * machine) and returns what it was given and the feedback shown.
 */
export async function clickToCopy(label: HTMLElement) {
  const copied: Array<string> = []
  replaceClipboard(async (text) => {
    copied.push(text)
  })
  const holder = label.parentElement ?? label
  const rested = await atRest()
  const before = [placeOf(label), placeOf(holder)].join(";")
  const moving = movingNow()
  try {
    label.click()
    const confirmed = await pollUntil(() => label.dataset["copied"] === "copied", TOOLTIP_MS)
    const hint = document.querySelector("[data-path-hint]")?.textContent ?? ""
    const after = [placeOf(label), placeOf(holder)].join(";")
    const stayed = after === before
    const places = { rested, moving, before, after }
    return { copied, confirmed, hint, tooltip: tooltipPath(), stayed, places }
  } finally {
    replaceClipboard(undefined)
    leave(label)
    // The feedback goes by itself; later checks start from a closed tooltip.
    await pollUntil(() => tooltipPath() === undefined && label.dataset["copied"] === "", 5000)
  }
}

/**
 * The checks every page with paths gets: none of `paths` readable whole, and `label` (the
 * label of `path`) showing it whole on hover and copying it whole on click, with feedback.
 */
export async function checkPathLabel(
  label: HTMLElement | null,
  path: string,
  paths: ReadonlyArray<string>
) {
  const shownWhole = pathsShownWhole(paths)
  const looks = label === null ? undefined : await hoverLooks(label)
  const click = label === null ? undefined : await clickToCopy(label)
  return {
    report: {
      shownWhole,
      label: label?.dataset["pathLabel"],
      shortText: label?.textContent,
      hovered: looks?.path,
      tooltipWhole: looks?.whole,
      stayedOnHover: looks?.stayed,
      stayedOnCopy: click?.stayed,
      // Where the label and what holds it were, and what was animating when measured.
      placesOnHover: looks?.places,
      placesOnCopy: click?.places,
      copied: click?.copied,
      hint: click?.hint,
    },
    noWholePathOnThePage: shownWhole.length === 0,
    hoverShowsTheWholePath: label?.dataset["pathLabel"] === path && looks?.path === path,
    tooltipShowsItUncut: looks?.whole === true,
    nothingMovesOnHoverOrCopy:
      looks?.stayed === true &&
      click?.stayed === true &&
      looks.places.rested &&
      click.places.rested,
    clickCopiesTheWholePath:
      click !== undefined &&
      click.confirmed &&
      click.copied.length === 1 &&
      click.copied[0] === path &&
      click.hint.includes("Copied"),
  }
}
