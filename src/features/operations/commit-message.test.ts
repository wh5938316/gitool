import { describe, expect, it } from "vitest"

import {
  type KeyPress,
  SUMMARY_LIMIT,
  isCommitShortcut,
  pressesCommit,
  summaryLength,
  summaryOverLimit,
} from "@/features/operations/commit-message"

const press = (change: Partial<KeyPress> = {}): KeyPress => ({
  key: "Enter",
  metaKey: true,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  keyCode: 13,
  ...change,
})

describe("⌘↩ in a commit's message", () => {
  it("is ⌘ and Return, nothing else held", () => {
    expect(isCommitShortcut(press())).toBe(true)
  })

  it("leaves plain Return, and Return with other modifiers, to the box", () => {
    expect(isCommitShortcut(press({ metaKey: false }))).toBe(false)
    expect(isCommitShortcut(press({ metaKey: false, ctrlKey: true }))).toBe(false)
    expect(isCommitShortcut(press({ shiftKey: true }))).toBe(false)
    expect(isCommitShortcut(press({ altKey: true }))).toBe(false)
    expect(isCommitShortcut(press({ ctrlKey: true }))).toBe(false)
  })

  it("is only Return", () => {
    expect(isCommitShortcut(press({ key: "a" }))).toBe(false)
    expect(isCommitShortcut(press({ key: " " }))).toBe(false)
  })

  it("is not a key held down and repeating", () => {
    expect(isCommitShortcut(press({ repeat: true }))).toBe(false)
  })

  it("is not taken while an input method composes, nor by the key that ends it", () => {
    expect(isCommitShortcut(press({ isComposing: true }))).toBe(false)
    // WebKit: the Return that picks a candidate comes after compositionend, isComposing false.
    expect(isCommitShortcut(press({ keyCode: 229 }))).toBe(false)
  })
})

const letters = (count: number) => "a".repeat(count)

describe("where ⌘↩ presses Commit", () => {
  it("presses it with the focus in the message or on the dialog itself", () => {
    expect(pressesCommit(press(), "message")).toBe(true)
    // On no control: after a click on a fold's toggle, the dialog holds the focus.
    expect(pressesCommit(press(), "dialog")).toBe(true)
  })

  it("leaves another control its own keys", () => {
    expect(pressesCommit(press(), "control")).toBe(false)
  })

  it("takes only ⌘↩ wherever the focus is", () => {
    expect(pressesCommit(press({ metaKey: false }), "dialog")).toBe(false)
    expect(pressesCommit(press({ isComposing: true }), "message")).toBe(false)
    expect(pressesCommit(press({ repeat: true }), "dialog")).toBe(false)
  })
})

describe("a commit's first line counted", () => {
  it("counts nothing in an empty message", () => {
    expect(summaryLength("")).toBe(0)
    expect(summaryLength("\n\n  \n")).toBe(0)
    expect(summaryOverLimit("")).toBeNull()
  })

  it("counts a message of one line", () => {
    expect(summaryLength("Fix the tick")).toBe(12)
  })

  it("counts only the first line of several", () => {
    expect(summaryLength(`Fix the tick\n\n${letters(200)}`)).toBe(12)
    expect(summaryOverLimit(`Fix the tick\n\n${letters(200)}`)).toBeNull()
  })

  it("takes the first line git keeps: blank lines before it out, spaces after it", () => {
    expect(summaryLength("\n  \nFix the tick   \nmore")).toBe(12)
  })

  it("counts a Chinese character as one", () => {
    expect(summaryLength("修复勾选状态")).toBe(6)
    expect(summaryOverLimit("提".repeat(73))).toBe(73)
  })

  it("counts an emoji as one, however many code points it has", () => {
    // A family (four people joined by zero-width joiners), a flag, a thumb with a skin tone.
    expect(summaryLength("👨‍👩‍👧‍👦🇨🇳👍🏽")).toBe(3)
    // A letter and its accent as two code points.
    expect(summaryLength("e\u0301")).toBe(1)
    expect(summaryOverLimit(`${letters(72)}🇨🇳`)).toBe(73)
  })

  it("shows the count past the limit only", () => {
    expect(SUMMARY_LIMIT).toBe(72)
    expect(summaryOverLimit(letters(72))).toBeNull()
    expect(summaryOverLimit(letters(73))).toBe(73)
    expect(summaryOverLimit(`${letters(73)}\nbody`)).toBe(73)
  })
})
