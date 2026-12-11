import { describe, expect, it } from "vitest"

import { type PressNode, type RowPress, goesToPrimary } from "@/components/row-press"

/** An element as the decision sees it; tag names in the DOM's own case (upper for HTML). */
function node(
  tagName: string,
  parent: PressNode | null,
  attributes: Record<string, string> = {}
): PressNode {
  return {
    tagName,
    parentElement: parent,
    getAttribute: (name) => attributes[name] ?? null,
  }
}

/**
 * A branch row as the list draws it: the name a link (the primary) in its column with a badge,
 * the path a button that copies, the count of changes words with a tooltip, the "…" button with
 * its icon; and a menu drawn elsewhere in the page.
 */
const body = node("BODY", null)
const list = node("UL", body)
const row = node("LI", list, { "data-row-menu-row": "" })
const nameColumn = node("DIV", row)
const link = node("A", nameColumn, { href: "/repos/1/branch?branch=x", "data-row-primary": "" })
const linkText = node("SPAN", link)
const badge = node("SPAN", nameColumn)
const where = node("SPAN", row)
const folderIcon = node("svg", where)
const folderPath = node("path", folderIcon)
const pathLabel = node("BUTTON", where, { "data-path-label": "/x" })
const changes = node("SPAN", row)
const menuButton = node("BUTTON", row, { "data-row-menu": "" })
const dotsIcon = node("svg", menuButton)
const dotsPath = node("path", dotsIcon)
const menu = node("DIV", body, { role: "menu" })
const menuItem = node("DIV", menu, { role: "menuitem" })
const card = node("DIV", body)
const cardText = node("P", card)

/** A plain click: the main button, once, no keys, begun and let go on `target`. */
function click(target: PressNode | null, overrides: Partial<RowPress> = {}): RowPress {
  return {
    button: 0,
    detail: 1,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    target,
    began: target,
    ...overrides,
  }
}

describe("a press on a row", () => {
  it("goes to the primary from the row's own room and what only shows a tooltip", () => {
    for (const target of [row, nameColumn, badge, where, folderIcon, folderPath, changes])
      expect(goesToPrimary(click(target), row)).toBe(true)
  })

  it("is not passed on from inside a button, or from an icon inside one", () => {
    for (const target of [pathLabel, menuButton, dotsIcon, dotsPath])
      expect(goesToPrimary(click(target), row)).toBe(false)
  })

  it("is not passed on from the primary itself, so the click it is given stops there", () => {
    expect(goesToPrimary(click(link), row)).toBe(false)
    expect(goesToPrimary(click(linkText), row)).toBe(false)
    // Marked primary whatever its element: still its own.
    const plain = node("SPAN", row, { "data-row-primary": "" })
    expect(goesToPrimary(click(node("SPAN", plain)), row)).toBe(false)
  })

  it("is not passed on from what is drawn elsewhere in the page (a menu, a hover card)", () => {
    // Their clicks come to the row through React; their elements are not in the row.
    expect(goesToPrimary(click(cardText), row)).toBe(false)
    expect(goesToPrimary(click(card), row)).toBe(false)
    expect(goesToPrimary(click(menuItem), row)).toBe(false)
    // Nor from the list around the row, or from no element at all.
    expect(goesToPrimary(click(list), row)).toBe(false)
    expect(goesToPrimary(click(null), row)).toBe(false)
  })

  it("is not passed on with a modifier key", () => {
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const)
      expect(goesToPrimary(click(row, { [key]: true }), row)).toBe(false)
  })

  it("is not passed on for another button, a second click, or a click taken already", () => {
    expect(goesToPrimary(click(row, { button: 1 }), row)).toBe(false)
    expect(goesToPrimary(click(row, { button: 2 }), row)).toBe(false)
    expect(goesToPrimary(click(row, { detail: 2 }), row)).toBe(false)
    expect(goesToPrimary(click(row, { detail: 3 }), row)).toBe(false)
    expect(goesToPrimary(click(row, { defaultPrevented: true }), row)).toBe(false)
  })

  it("is not passed on when the press began on a control and was let go beside it", () => {
    // Down on the "…" button (or its icon), up on the padding: the browser clicks the row.
    expect(goesToPrimary(click(row, { began: menuButton }), row)).toBe(false)
    expect(goesToPrimary(click(row, { began: dotsPath }), row)).toBe(false)
    // Down outside the row (a menu's backdrop, a hover card), up on it.
    expect(goesToPrimary(click(row, { began: menuItem }), row)).toBe(false)
    expect(goesToPrimary(click(row, { began: cardText }), row)).toBe(false)
    // No press the row saw (a script's click).
    expect(goesToPrimary(click(row, { began: null }), row)).toBe(false)
    // Down on the badge, up on the padding: both the row's own.
    expect(goesToPrimary(click(row, { began: badge }), row)).toBe(true)
  })

  it("takes a link with no address, a role or an editable place for what they are", () => {
    expect(goesToPrimary(click(node("A", row)), row)).toBe(true)
    expect(goesToPrimary(click(node("SPAN", row, { role: "button" })), row)).toBe(false)
    expect(goesToPrimary(click(node("SPAN", row, { role: "img" })), row)).toBe(true)
    expect(goesToPrimary(click(node("DIV", row, { contenteditable: "" })), row)).toBe(false)
    expect(goesToPrimary(click(node("DIV", row, { contenteditable: "false" })), row)).toBe(true)
    expect(goesToPrimary(click(node("SPAN", row, { "data-own-press": "" })), row)).toBe(false)
    for (const tag of ["INPUT", "SELECT", "TEXTAREA", "LABEL", "SUMMARY", "OPTION"])
      expect(goesToPrimary(click(node(tag, row)), row)).toBe(false)
  })
})
